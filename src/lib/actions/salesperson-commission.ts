'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { requireFinanceAccess } from '@/lib/auth'
import { displayProfileName } from '@/lib/utils'
import type { Profile, SalespersonCommissionMode } from '@/types'
import type { ActionResult } from './products'

const fixedRateSchema = z
  .number({ invalid_type_error: '固定提点必须是数字' })
  .min(0, '固定提点不能为负')
  .max(100, '固定提点不能超过 100')
  .refine((value) => value === Math.round(value * 10000) / 10000, '固定提点最多保留 4 位小数')

const saveSchema = z
  .object({
    salesperson_id: z.string().uuid('请选择业务员'),
    mode: z.enum(['rule', 'none', 'fixed', 'batch'], {
      errorMap: () => ({ message: '提成方式无效' }),
    }),
    fixed_rate: fixedRateSchema.nullable().optional(),
    note: z.string().trim().max(200).optional(),
  })
  .refine((data) => data.mode !== 'fixed' || data.fixed_rate != null, {
    message: '固定提点必须填写比例',
    path: ['fixed_rate'],
  })

export interface SalespersonCommissionSettingsRow {
  salesperson_id: string
  salesperson_name: string
  mode: SalespersonCommissionMode
  fixed_rate: number | null
  note: string | null
  updated_at: string
}

export interface SalespersonCommissionSettingsResult extends ActionResult {
  settings?: SalespersonCommissionSettingsRow[]
  salespeople?: Array<{ id: string; name: string }>
}

type PersonRow = Pick<Profile, 'id' | 'full_name' | 'chinese_name' | 'email'>

export async function getSalespersonCommissionSettings(): Promise<SalespersonCommissionSettingsResult> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const [settingsResult, peopleResult] = await Promise.all([
    supabase
      .from('finance_salesperson_commission_settings')
      .select(
        'salesperson_id, mode, fixed_rate, note, updated_at, salesperson:profiles!salesperson_id(chinese_name, full_name, email)',
      )
      .order('updated_at', { ascending: false }),
    supabase
      .from('profiles')
      .select('id, chinese_name, full_name, email, role')
      .eq('status', 'approved')
      .in('role', ['admin', 'supervisor', 'sales'])
      .order('chinese_name', { ascending: true }),
  ])
  if (settingsResult.error) {
    return { ok: false, error: `业务员提成方式读取失败：${settingsResult.error.message}` }
  }
  if (peopleResult.error) {
    return { ok: false, error: `人员列表读取失败：${peopleResult.error.message}` }
  }

  const settings = ((settingsResult.data ?? []) as unknown as Array<{
    salesperson_id: string
    mode: SalespersonCommissionMode
    fixed_rate: number | string | null
    note: string | null
    updated_at: string
    salesperson: PersonRow | null
  }>).map((row) => ({
    salesperson_id: row.salesperson_id,
    salesperson_name: displayProfileName(row.salesperson),
    mode: row.mode,
    fixed_rate: row.fixed_rate == null ? null : Number(row.fixed_rate),
    note: row.note,
    updated_at: row.updated_at,
  }))

  const people = (peopleResult.data ?? []) as Array<PersonRow & { role: string }>
  return {
    ok: true,
    settings,
    salespeople: people.map((person) => ({ id: person.id, name: displayProfileName(person) })),
  }
}

export async function saveSalespersonCommissionSetting(raw: unknown): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = saveSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const data = parsed.data

  const supabase = await createClient()
  const { data: person, error: peopleError } = await supabase
    .from('profiles')
    .select('id, role, status')
    .eq('id', data.salesperson_id)
    .maybeSingle()
  if (peopleError) return { ok: false, error: `人员读取失败：${peopleError.message}` }
  if (
    !person ||
    person.status !== 'approved' ||
    (person.role !== 'sales' && person.role !== 'supervisor' && person.role !== 'admin')
  ) {
    return { ok: false, error: '业务员必须是已启用的业务、主管或管理员账号' }
  }

  const values = {
    salesperson_id: data.salesperson_id,
    mode: data.mode,
    fixed_rate: data.mode === 'fixed' ? data.fixed_rate ?? 0 : null,
    note: data.note?.trim() || null,
    updated_by: profile.id,
  }

  const { data: existing, error: existingError } = await supabase
    .from('finance_salesperson_commission_settings')
    .select('salesperson_id')
    .eq('salesperson_id', data.salesperson_id)
    .maybeSingle()
  if (existingError) {
    return { ok: false, error: `业务员提成方式读取失败：${existingError.message}` }
  }

  const { error } = existing
    ? await supabase
        .from('finance_salesperson_commission_settings')
        .update(values)
        .eq('salesperson_id', data.salesperson_id)
    : await supabase
        .from('finance_salesperson_commission_settings')
        .insert({ ...values, created_by: profile.id })
  if (error) return { ok: false, error: `业务员提成方式保存失败：${error.message}` }

  revalidateSalespersonCommission()
  return { ok: true }
}

export async function deleteSalespersonCommissionSetting(salespersonId: string): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = z.string().uuid().safeParse(salespersonId)
  if (!parsed.success) return { ok: false, error: '业务员 ID 无效' }
  const supabase = await createClient()
  const { error } = await supabase
    .from('finance_salesperson_commission_settings')
    .delete()
    .eq('salesperson_id', parsed.data)
  if (error) return { ok: false, error: `删除失败：${error.message}` }
  revalidateSalespersonCommission()
  return { ok: true }
}

function revalidateSalespersonCommission() {
  revalidatePath('/finance/commission')
  revalidatePath('/finance/commission/settled')
  revalidatePath('/finance/my-commission')
  revalidatePath('/finance/payroll')
}
