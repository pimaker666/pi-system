'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireFinanceAccess, requireFinancePage } from '@/lib/auth'
import {
  queryBusinessOrderProfitRows,
  type BusinessOrderProfitRow,
} from '@/lib/business-order-profit-query'
import {
  allocateByWeights,
  shopStatsFromRows,
  weightsForBasis,
  type ProfitAllocationBasis,
  type ProfitExpenseAllocation,
  type ProfitExpenseCategory,
  type ProfitExpenseCategoryOption,
  type ProfitExpenseEntry,
  type ProfitExpenseOverview,
  type ProfitExpenseScope,
  type ProfitExpenseShop,
  type ProfitExpenseYearBoard,
} from '@/lib/profit-expenses'
import { createClient } from '@/lib/supabase/server'

const periodSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, '归属月份格式无效')

const allocationSchema = z.object({
  shop_id: z.string().uuid().nullable(),
  shop_name: z.string().trim().min(1, '店铺名称不能为空').max(200),
  ratio: z.coerce.number().min(0).max(1),
  amount_cny: z.coerce.number().min(0).max(999999999999),
})

const saveSchema = z.object({
  entryId: z.string().uuid().nullable().optional(),
  period: periodSchema,
  category: z.string().trim().regex(/^[a-z0-9_]{1,64}$/, '费用科目无效'),
  title: z.string().trim().min(1, '项目名称不能为空').max(200, '项目名称最多 200 个字符'),
  amountCny: z.coerce.number().positive('费用金额必须大于 0').max(999999999999),
  scope: z.enum(['direct', 'shared', 'company']),
  directShopId: z.string().uuid().nullable().optional(),
  allocationBasis: z.enum(['revenue', 'order_count', 'profit', 'manual']).nullable().optional(),
  note: z.string().trim().max(500, '备注最多 500 个字符').nullable().optional(),
  allocationShopIds: z.array(z.string()).optional(),
  allocations: z.array(allocationSchema).min(1, '缺少分摊明细'),
})

interface SaveProfitExpenseInput {
  entryId?: string | null
  period: string
  category: ProfitExpenseCategory
  title: string
  amountCny: number
  scope: ProfitExpenseScope
  directShopId?: string | null
  allocationBasis?: ProfitAllocationBasis | null
  note?: string | null
  allocationShopIds?: string[]
  allocations: ProfitExpenseAllocation[]
}

function normalizeAllocations(
  rows: Array<{
    shop_id: string | null
    shop_name_snapshot: string
    ratio: number | string
    amount_cny: number | string
    sort_order: number | null
  }>,
) {
  return [...rows]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((row) => ({
      shop_id: row.shop_id,
      shop_name: row.shop_name_snapshot,
      ratio: Number(row.ratio),
      amount_cny: Number(row.amount_cny),
    }))
}

function normalizeShopId(shopId: string | null) {
  return shopId === '__unassigned__' ? null : shopId
}

/** 页面读取：当月费用、分摊明细、店铺列表和锁定状态。 */
export async function getProfitExpenseOverview(period: string): Promise<ProfitExpenseOverview> {
  await requireFinancePage('profit')
  const parsed = periodSchema.safeParse(period)
  const normalizedPeriod = parsed.success ? parsed.data : period
  const supabase = await createClient()

  const [entriesResult, shopsResult, lockResult, categoriesResult] = await Promise.all([
    supabase
      .from('finance_profit_expense_entries')
      .select(
        'id, period, category, title, amount_cny, scope, direct_shop_id, allocation_basis, note, voided_at, created_at, updated_at, allocations:finance_profit_expense_allocations(shop_id, shop_name_snapshot, ratio, amount_cny, sort_order)',
      )
      .eq('period', `${normalizedPeriod}-01`)
      .is('voided_at', null)
      .order('created_at', { ascending: false }),
    supabase
      .from('finance_daily_order_shops')
      .select('id, name, is_active')
      .is('deleted_at', null)
      .order('is_active', { ascending: false })
      .order('name'),
    supabase
      .from('finance_profit_period_locks')
      .select('locked_at, unlocked_at')
      .eq('period', `${normalizedPeriod}-01`)
      .maybeSingle(),
    supabase
      .from('finance_profit_expense_categories')
      .select('code, name, sort_order, is_active')
      .order('is_active', { ascending: false })
      .order('sort_order')
      .order('name'),
  ])

  if (entriesResult.error) {
    throw new Error(`利润费用读取失败：${entriesResult.error.message}`)
  }
  if (shopsResult.error) {
    throw new Error(`店铺列表读取失败：${shopsResult.error.message}`)
  }
  if (lockResult.error) {
    throw new Error(`利润费用锁定状态读取失败：${lockResult.error.message}`)
  }
  if (categoriesResult.error) {
    throw new Error(`费用科目读取失败：${categoriesResult.error.message}`)
  }

  const categories = (categoriesResult.data ?? []) as ProfitExpenseCategoryOption[]
  const categoryNames = new Map(categories.map((category) => [category.code, category.name]))

  const entries: ProfitExpenseEntry[] = (entriesResult.data ?? []).map((row) => {
    const record = row as unknown as ProfitExpenseEntry & {
      allocations: Array<{
        shop_id: string | null
        shop_name_snapshot: string
        ratio: number | string
        amount_cny: number | string
        sort_order: number | null
      }>
    }
    return {
      id: record.id,
      period: String(record.period).slice(0, 7),
      category: record.category,
      category_name: categoryNames.get(record.category) ?? record.category,
      title: record.title,
      amount_cny: Number(record.amount_cny),
      scope: record.scope,
      direct_shop_id: record.direct_shop_id,
      allocation_basis: record.allocation_basis,
      note: record.note,
      voided_at: record.voided_at,
      created_at: record.created_at,
      updated_at: record.updated_at,
      allocations: normalizeAllocations(record.allocations ?? []),
    }
  })

  const lock = lockResult.data as { locked_at: string | null; unlocked_at: string | null } | null
  const active = Boolean(lock?.locked_at && !lock.unlocked_at)

  return {
    entries,
    locked: active,
    locked_at: active ? lock?.locked_at ?? null : null,
    shops: (shopsResult.data ?? []) as ProfitExpenseShop[],
    categories,
  }
}

/** 利润页年度看板：一次取回全年费用、店铺、科目和各月锁定状态，月份切换在浏览器本地完成。 */
export async function getProfitExpenseYearBoard(periodsInput: string[]): Promise<ProfitExpenseYearBoard> {
  await requireFinancePage('profit')
  const normalized = [
    ...new Set(
      periodsInput
        .filter((period) => periodSchema.safeParse(period).success)
        .slice(0, 24),
    ),
  ].sort()
  if (normalized.length === 0) {
    return { entries: [], shops: [], categories: [], locks: {} }
  }

  const periodDates = normalized.map((period) => `${period}-01`)
  const supabase = await createClient()
  const [entriesResult, shopsResult, categoriesResult, locksResult] = await Promise.all([
    supabase
      .from('finance_profit_expense_entries')
      .select(
        'id, period, category, title, amount_cny, scope, direct_shop_id, allocation_basis, note, voided_at, created_at, updated_at, allocations:finance_profit_expense_allocations(shop_id, shop_name_snapshot, ratio, amount_cny, sort_order)',
      )
      .in('period', periodDates)
      .is('voided_at', null)
      .order('period', { ascending: true })
      .order('created_at', { ascending: false }),
    supabase
      .from('finance_daily_order_shops')
      .select('id, name, is_active')
      .is('deleted_at', null)
      .order('is_active', { ascending: false })
      .order('name'),
    supabase
      .from('finance_profit_expense_categories')
      .select('code, name, sort_order, is_active')
      .order('is_active', { ascending: false })
      .order('sort_order')
      .order('name'),
    supabase
      .from('finance_profit_period_locks')
      .select('period, locked_at, unlocked_at')
      .in('period', periodDates),
  ])

  if (entriesResult.error) {
    throw new Error(`利润费用读取失败：${entriesResult.error.message}`)
  }
  if (shopsResult.error) {
    throw new Error(`店铺列表读取失败：${shopsResult.error.message}`)
  }
  if (categoriesResult.error) {
    throw new Error(`费用科目读取失败：${categoriesResult.error.message}`)
  }
  if (locksResult.error) {
    throw new Error(`利润费用锁定状态读取失败：${locksResult.error.message}`)
  }

  const categories = (categoriesResult.data ?? []) as ProfitExpenseCategoryOption[]
  const categoryNames = new Map(categories.map((category) => [category.code, category.name]))

  const entries: ProfitExpenseEntry[] = (entriesResult.data ?? []).map((row) => {
    const record = row as unknown as ProfitExpenseEntry & {
      allocations: Array<{
        shop_id: string | null
        shop_name_snapshot: string
        ratio: number | string
        amount_cny: number | string
        sort_order: number | null
      }>
    }
    return {
      id: record.id,
      period: String(record.period).slice(0, 7),
      category: record.category,
      category_name: categoryNames.get(record.category) ?? record.category,
      title: record.title,
      amount_cny: Number(record.amount_cny),
      scope: record.scope,
      direct_shop_id: record.direct_shop_id,
      allocation_basis: record.allocation_basis,
      note: record.note,
      voided_at: record.voided_at,
      created_at: record.created_at,
      updated_at: record.updated_at,
      allocations: normalizeAllocations(record.allocations ?? []),
    }
  })

  const locks: ProfitExpenseYearBoard['locks'] = {}
  for (const row of (locksResult.data ?? []) as Array<{
    period: string
    locked_at: string | null
    unlocked_at: string | null
  }>) {
    const period = String(row.period).slice(0, 7)
    const active = Boolean(row.locked_at && !row.unlocked_at)
    locks[period] = {
      locked: active,
      locked_at: active ? row.locked_at : null,
    }
  }

  return {
    entries,
    shops: (shopsResult.data ?? []) as ProfitExpenseShop[],
    categories,
    locks,
  }
}

/** 年度看板读取：一次取回选中月份的费用条目，用于区间汇总。 */
export async function getProfitExpenseEntriesForPeriods(
  periods: string[],
): Promise<ProfitExpenseEntry[]> {
  await requireFinancePage('profit')
  const normalized = [
    ...new Set(
      periods
        .filter((period) => periodSchema.safeParse(period).success)
        .slice(0, 24),
    ),
  ].sort()
  if (normalized.length === 0) return []

  const supabase = await createClient()
  const [entriesResult, categoriesResult] = await Promise.all([
    supabase
      .from('finance_profit_expense_entries')
      .select(
        'id, period, category, title, amount_cny, scope, direct_shop_id, allocation_basis, note, voided_at, created_at, updated_at, allocations:finance_profit_expense_allocations(shop_id, shop_name_snapshot, ratio, amount_cny, sort_order)',
      )
      .in('period', normalized.map((period) => `${period}-01`))
      .is('voided_at', null)
      .order('period', { ascending: true })
      .order('created_at', { ascending: false }),
    supabase
      .from('finance_profit_expense_categories')
      .select('code, name'),
  ])

  if (entriesResult.error) {
    throw new Error(`利润费用读取失败：${entriesResult.error.message}`)
  }
  if (categoriesResult.error) {
    throw new Error(`费用科目读取失败：${categoriesResult.error.message}`)
  }

  const categoryNames = new Map(
    ((categoriesResult.data ?? []) as Array<{ code: string; name: string }>).map((category) => [
      category.code,
      category.name,
    ]),
  )

  return (entriesResult.data ?? []).map((row) => {
    const record = row as unknown as ProfitExpenseEntry & {
      allocations: Array<{
        shop_id: string | null
        shop_name_snapshot: string
        ratio: number | string
        amount_cny: number | string
        sort_order: number | null
      }>
    }
    return {
      id: record.id,
      period: String(record.period).slice(0, 7),
      category: record.category,
      category_name: categoryNames.get(record.category) ?? record.category,
      title: record.title,
      amount_cny: Number(record.amount_cny),
      scope: record.scope,
      direct_shop_id: record.direct_shop_id,
      allocation_basis: record.allocation_basis,
      note: record.note,
      voided_at: record.voided_at,
      created_at: record.created_at,
      updated_at: record.updated_at,
      allocations: normalizeAllocations(record.allocations ?? []),
    }
  })
}

/** 按当前双结清订单数据重算自动分摊，避免前端权重与服务器口径不一致。 */
async function buildServerAllocations(
  input: SaveProfitExpenseInput,
): Promise<ProfitExpenseAllocation[]> {
  if (input.scope === 'company') {
    return [
      {
        shop_id: null,
        shop_name: '公司',
        ratio: 1,
        amount_cny: input.amountCny,
      },
    ]
  }
  if (input.scope === 'direct') {
    const allocation = input.allocations[0]
    return [
      {
        shop_id: input.directShopId ?? allocation.shop_id,
        shop_name: allocation.shop_name,
        ratio: 1,
        amount_cny: input.amountCny,
      },
    ]
  }

  if (input.allocationBasis === 'manual') {
    return input.allocations.map((allocation) => ({
      ...allocation,
      shop_id: normalizeShopId(allocation.shop_id),
    }))
  }

  const basis = input.allocationBasis
  if (!basis) throw new Error('共同费用必须选择有效分摊方式')

  const supabase = await createClient()
  const rows: BusinessOrderProfitRow[] = await queryBusinessOrderProfitRows(supabase, {
    period: input.period,
  })
  const selectedIds =
    input.allocationShopIds !== undefined
      ? input.allocationShopIds
      : input.allocations
          .map((allocation) => allocation.shop_id)
          .filter((shopId): shopId is string => Boolean(shopId))
  const stats = shopStatsFromRows(rows)
  const weights = weightsForBasis(stats, basis, selectedIds)
  const computed = allocateByWeights(input.amountCny, weights)
  if (computed.length === 0) {
    throw new Error('当前月份没有可分摊的订单数据，请改用手工指定')
  }
  return computed.map((allocation) => ({
    ...allocation,
    shop_id: normalizeShopId(allocation.shop_id),
  }))
}

export async function saveProfitExpense(input: SaveProfitExpenseInput) {
  await requireFinanceAccess()
  const parsed = saveSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? '费用信息无效' }
  }
  const data = parsed.data
  if (Math.abs(Math.round(data.amountCny * 100) - data.amountCny * 100) > 1e-4) {
    return { ok: false as const, error: '费用金额最多保留两位小数' }
  }
  if (data.scope === 'direct') {
    if (!data.directShopId) {
      return { ok: false as const, error: '直接费用必须选择店铺' }
    }
    if (data.allocations.length !== 1) {
      return { ok: false as const, error: '直接费用只能有一个店铺分摊' }
    }
    if (data.allocations[0].shop_id !== data.directShopId) {
      return { ok: false as const, error: '直接费用分摊店铺与所选店铺不一致' }
    }
  } else if (data.scope === 'company') {
    if (data.allocations.length !== 1 || data.allocations[0].shop_id !== null) {
      return { ok: false as const, error: '公司费用不能归属或分摊到店铺' }
    }
  } else if (!data.allocationBasis) {
    return { ok: false as const, error: '共同费用必须选择有效分摊方式' }
  }

  const total = data.allocations.reduce((sum, allocation) => sum + allocation.amount_cny, 0)
  if (Math.abs(total - data.amountCny) > 0.005) {
    return { ok: false as const, error: '分摊金额合计必须等于费用金额' }
  }

  let allocations: ProfitExpenseAllocation[]
  try {
    allocations = await buildServerAllocations({
      ...data,
      entryId: data.entryId ?? null,
      directShopId: data.directShopId ?? null,
      allocationBasis: data.allocationBasis ?? null,
      note: data.note ?? null,
    } as SaveProfitExpenseInput)
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : '分摊计算失败',
    }
  }

  const supabase = await createClient()
  const { data: entryId, error } = await supabase.rpc('save_finance_profit_expense', {
    p_entry_id: data.entryId ?? null,
    p_period: `${data.period}-01`,
    p_category: data.category,
    p_title: data.title,
    p_amount: data.amountCny,
    p_scope: data.scope,
    p_direct_shop_id: data.scope === 'direct' ? data.directShopId ?? null : null,
    p_allocation_basis: data.scope === 'shared' ? data.allocationBasis ?? null : null,
    p_note: data.note ?? null,
    p_allocations: allocations.map((allocation, index) => ({
      shop_id: allocation.shop_id,
      shop_name: allocation.shop_name,
      ratio: allocation.ratio,
      amount_cny: allocation.amount_cny,
      sort_order: index,
    })),
  })
  if (error) return { ok: false as const, error: error.message }

  revalidatePath('/finance/profit')
  return { ok: true as const, entryId: entryId as string }
}

export async function voidProfitExpense(entryId: string, reason?: string) {
  await requireFinanceAccess()
  const parsedId = z.string().uuid().safeParse(entryId)
  if (!parsedId.success) return { ok: false as const, error: '费用记录无效' }
  const supabase = await createClient()
  const { error } = await supabase.rpc('void_finance_profit_expense', {
    p_entry_id: parsedId.data,
    p_reason: reason?.trim() || null,
  })
  if (error) return { ok: false as const, error: error.message }
  revalidatePath('/finance/profit')
  return { ok: true as const }
}

const categorySchema = z.object({
  code: z.string().trim().regex(/^[a-z0-9_]{1,64}$/, '费用科目无效').nullable().optional(),
  name: z.string().trim().min(1, '科目名称不能为空').max(30, '科目名称最多 30 个字符'),
  isActive: z.boolean().nullable().optional(),
})

/** 新增、重命名或启用/停用费用科目；code 为空表示新增。 */
export async function saveProfitExpenseCategory(input: {
  code?: string | null
  name: string
  isActive?: boolean | null
}) {
  await requireFinanceAccess()
  const parsed = categorySchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false as const, error: parsed.error.issues[0]?.message ?? '科目信息无效' }
  }
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('save_finance_profit_expense_category', {
    p_name: parsed.data.name,
    p_code: parsed.data.code ?? null,
    p_sort_order: null,
    p_is_active: parsed.data.isActive ?? null,
  })
  if (error) return { ok: false as const, error: error.message }
  revalidatePath('/finance/profit')
  return { ok: true as const, code: data as string }
}

/** 删除费用科目；已有历史费用引用时自动改为停用。 */
export async function deleteProfitExpenseCategory(code: string) {
  await requireFinanceAccess()
  const parsedCode = z.string().trim().regex(/^[a-z0-9_]{1,64}$/).safeParse(code)
  if (!parsedCode.success) return { ok: false as const, error: '费用科目无效' }
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('delete_finance_profit_expense_category', {
    p_code: parsedCode.data,
  })
  if (error) return { ok: false as const, error: error.message }
  revalidatePath('/finance/profit')
  return { ok: true as const, action: (data as 'deleted' | 'archived') ?? 'deleted' }
}

export async function setProfitPeriodLock(period: string, locked: boolean) {
  await requireFinanceAccess()
  const parsed = periodSchema.safeParse(period)
  if (!parsed.success) return { ok: false as const, error: '归属月份格式无效' }
  const supabase = await createClient()
  const { error } = await supabase.rpc('set_finance_profit_period_lock', {
    p_period: `${parsed.data}-01`,
    p_locked: locked,
  })
  if (error) return { ok: false as const, error: error.message }
  revalidatePath('/finance/profit')
  return { ok: true as const }
}