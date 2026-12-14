'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { requireApproved } from '@/lib/auth'
import {
  fetchBusinessPerformanceTargetRows,
  getQuarterMonthKeys,
  getYearMonthKeys,
  isBusinessTargetPeriodType,
  isValidBusinessTargetPeriodKey,
  shiftBusinessTargetPeriodKey,
} from '@/lib/business-performance-targets'
import type { BusinessPerformanceTargetRow, BusinessTargetPeriodType } from '@/types'
import type { ActionResult } from './products'

const periodTypeSchema = z.enum(['month', 'quarter', 'year'])

const periodInputSchema = z
  .object({
    periodType: periodTypeSchema,
    periodKey: z.string().trim().min(1),
  })
  .strict()
  .refine(
    (value) => isValidBusinessTargetPeriodKey(value.periodType, value.periodKey),
    { message: '目标周期格式无效', path: ['periodKey'] },
  )

const saveEntriesSchema = z
  .array(
    z
      .object({
        salespersonId: z.string().uuid('业务员不存在'),
        targetAmountCny: z
          .number({ invalid_type_error: '目标金额必须是数字' })
          .finite('目标金额必须是有效数字')
          .min(0, '目标金额不能为负数')
          .max(999999999999, '目标金额超出允许范围'),
      })
      .strict(),
  )
  .max(500, '目标数据过多')

const saveInputSchema = z
  .object({
    periodType: periodTypeSchema,
    periodKey: z.string().trim().min(1),
    entries: saveEntriesSchema,
  })
  .strict()
  .refine(
    (value) => isValidBusinessTargetPeriodKey(value.periodType, value.periodKey),
    { message: '目标周期格式无效', path: ['periodKey'] },
  )

export interface BusinessPerformanceTargetsResult extends ActionResult {
  rows?: BusinessPerformanceTargetRow[]
}

const suggestionInputSchema = z
  .object({
    periodType: periodTypeSchema,
    periodKey: z.string().trim().min(1),
    mode: z.enum(['copyPrevious', 'sumSubperiods']),
  })
  .strict()
  .refine(
    (value) =>
      isValidBusinessTargetPeriodKey(value.periodType, value.periodKey) &&
      (value.periodType === 'month'
        ? value.mode === 'copyPrevious'
        : value.mode === 'sumSubperiods'),
    { message: '目标周期参数无效', path: ['periodKey'] },
  )

interface TargetSuggestionRow {
  salesperson_id: string
  target_amount_cny: number
}

export async function getBusinessPerformanceTargets(input: {
  periodType: BusinessTargetPeriodType
  periodKey: string
}): Promise<BusinessPerformanceTargetsResult> {
  await requireApproved()
  const parsed = periodInputSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const supabase = await createClient()
  try {
    const rows = await fetchBusinessPerformanceTargetRows(
      supabase,
      parsed.data.periodType,
      parsed.data.periodKey,
    )
    return { ok: true, rows }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '读取业绩目标失败' }
  }
}

/** 弹窗辅助填充：月度沿用上月目标，季度/年度按周期内月度目标合计。 */
export async function getBusinessPerformanceTargetSuggestion(input: {
  periodType: BusinessTargetPeriodType
  periodKey: string
  mode: 'copyPrevious' | 'sumSubperiods'
}): Promise<ActionResult & { rows?: TargetSuggestionRow[] }> {
  await requireApproved()
  const parsed = suggestionInputSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const { periodType, periodKey, mode } = parsed.data
  let sourcePeriodKeys: string[]
  if (periodType === 'month') {
    sourcePeriodKeys = [
      shiftBusinessTargetPeriodKey('month', periodKey, -1),
    ]
  } else if (periodType === 'quarter') {
    sourcePeriodKeys = getQuarterMonthKeys(periodKey)
  } else {
    sourcePeriodKeys = getYearMonthKeys(periodKey)
  }
  if (mode === 'copyPrevious' && periodType !== 'month') {
    return { ok: false, error: '当前周期不支持沿用上一周期' }
  }

  const supabase = await createClient()
  try {
    const results = await Promise.all(
      sourcePeriodKeys.map((key) =>
        fetchBusinessPerformanceTargetRows(supabase, 'month', key),
      ),
    )
    const totals = new Map<string, number>()
    for (const rows of results) {
      for (const row of rows) {
        if (row.target_amount_cny <= 0) continue
        totals.set(
          row.salesperson_id,
          (totals.get(row.salesperson_id) ?? 0) + row.target_amount_cny,
        )
      }
    }
    return {
      ok: true,
      rows: [...totals.entries()].map(([salesperson_id, target_amount_cny]) => ({
        salesperson_id,
        target_amount_cny: Math.round(target_amount_cny * 100) / 100,
      })),
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '读取月度目标失败' }
  }
}

export async function saveBusinessPerformanceTargets(input: {
  periodType: BusinessTargetPeriodType
  periodKey: string
  entries: Array<{ salespersonId: string; targetAmountCny: number }>
}): Promise<ActionResult & { saved?: number; deleted?: number }> {
  const profile = await requireApproved()
  if (profile.status !== 'approved') {
    return { ok: false, error: '账号未通过审核' }
  }
  if (profile.role !== 'admin' && profile.role !== 'finance') {
    return { ok: false, error: '只有管理员和财务可以设置业绩目标' }
  }
  if (!isBusinessTargetPeriodType(input.periodType)) {
    return { ok: false, error: '目标周期类型无效' }
  }
  const parsed = saveInputSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('save_business_performance_targets', {
    p_period_type: parsed.data.periodType,
    p_period_key: parsed.data.periodKey,
    p_entries: parsed.data.entries.map((entry) => ({
      salesperson_id: entry.salespersonId,
      target_amount_cny: Math.round(entry.targetAmountCny * 100) / 100,
    })),
  })
  if (error) {
    if (error.code === '42501') {
      return { ok: false, error: '只有管理员和财务可以设置业绩目标' }
    }
    return { ok: false, error: error.message }
  }

  revalidatePath('/finance/performance')
  revalidatePath('/dashboard')
  const result = (data ?? {}) as { saved?: number; deleted?: number }
  return {
    ok: true,
    saved: Number(result.saved ?? 0),
    deleted: Number(result.deleted ?? 0),
  }
}
