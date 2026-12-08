'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { hasCurrentPermission, requireApproved, requireFinanceAccess } from '@/lib/auth'
import { saveBusinessOrderCommissionExchangeRate } from './commission'
import { resolveOrderOperators, type OperatorRuleInput } from '@/lib/operator-commission'
import type { ActionResult } from './products'

const CHUNK_SIZE = 100

function chunkIds(ids: string[]): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += CHUNK_SIZE) {
    chunks.push(ids.slice(index, index + CHUNK_SIZE))
  }
  return chunks
}

const percentRate = z
  .number({ invalid_type_error: '提点必须是数字' })
  .min(0, '提点不能为负')
  .max(100, '提点不能超过 100')
  .refine((value) => value === Math.round(value * 10000) / 10000, '提点最多保留 4 位小数')

// 份额按人独立：既可以多人合计 100% 分摊，也可以每人各拿 100%。
const sharePercent = z
  .number({ invalid_type_error: '份额必须是数字' })
  .gt(0, '份额必须大于 0')
  .max(100, '份额不能超过 100')
  .refine((value) => value === Math.round(value * 10000) / 10000, '份额最多保留 4 位小数')

const operatorRuleSchema = z.object({
  operator_id: z.string().uuid('运营人员 ID 无效'),
  share_percent: sharePercent,
  product_commission_rate: percentRate,
  rate_mode: z.enum(['fixed', 'rules']).default('fixed'),
})

const shopOperatorRulesSchema = z.object({
  shop_id: z.string().uuid('店铺 ID 无效'),
  rules: z.array(operatorRuleSchema).max(50, '单个店铺最多配置 50 位运营'),
})

const orderOperatorAssignmentsSchema = z.object({
  business_order_id: z.string().uuid('订单 ID 无效'),
  rules: z.array(operatorRuleSchema).max(50, '单个订单最多指定 50 位运营'),
})

const clearanceItemSchema = z.object({
  business_order_id: z.string().uuid('订单 ID 无效'),
  operator_id: z.string().uuid('运营人员 ID 无效'),
})

const operatorClearanceSchema = z.object({
  items: z.array(clearanceItemSchema).min(1, '至少选择一条运营提成记录').max(500, '一次最多处理 500 条'),
  period: z.string().regex(/^\d{4}-\d{2}$/, '结清月份格式应为 YYYY-MM'),
  direct: z.boolean().optional(),
})

const clearanceActionSchema = z.object({
  items: z.array(clearanceItemSchema).min(1, '至少选择一条运营提成记录').max(500, '一次最多处理 500 条'),
})

const clearanceRejectSchema = clearanceActionSchema.extend({
  reason: z.string().trim().min(1, '请填写驳回原因').max(500, '驳回原因最多 500 字'),
})

const operatorExchangeRateSchema = z.object({
  business_order_ids: z.array(z.string().uuid('订单 ID 无效')).min(1).max(500),
  settlement_exchange_rate_to_cny: z.number().positive('汇率必须大于 0').max(1000, '汇率超出允许范围'),
})

const operatorCommissionOverrideSchema = z.object({
  business_order_id: z.string().uuid('订单 ID 无效'),
  operator_id: z.string().uuid('运营人员 ID 无效'),
  product_commission_rate: percentRate.nullable(),
  share_percent: sharePercent.nullable(),
  commission_amount: z
    .number({ invalid_type_error: '提成金额必须是数字' })
    .min(0, '提成金额不能为负')
    .max(999999999999, '提成金额超出允许范围')
    .refine((value) => value === Math.round(value * 10000) / 10000, '提成金额最多保留 4 位小数')
    .nullable(),
  note: z.string().trim().max(200, '备注最多 200 字').optional().nullable(),
})

const operatorCommissionItemRateSchema = z.object({
  business_order_id: z.string().uuid('订单 ID 无效'),
  operator_id: z.string().uuid('运营人员 ID 无效'),
  business_order_item_ids: z
    .array(z.string().uuid('产品行 ID 无效'))
    .min(1, '缺少产品行')
    .max(100, '单次最多调整 100 个产品行'),
  product_commission_rate: percentRate.nullable(),
})

function revalidateOperatorCommission() {
  revalidatePath('/finance/commission')
  revalidatePath('/finance/commission/settled')
  revalidatePath('/finance/my-commission')
}

function overrideWriteError(message: string) {
  return message.includes('locked by an active clearance')
    ? '已提交或已确认结清，请先撤回结清后再修改运营提成'
    : message
}

function dedupeRules(rules: z.infer<typeof operatorRuleSchema>[]): z.infer<typeof operatorRuleSchema>[] {
  const map = new Map<string, z.infer<typeof operatorRuleSchema>>()
  for (const rule of rules) map.set(rule.operator_id, rule)
  return [...map.values()]
}

/** 运营只能由「运营」或「管理员」账号承担，与页面候选口径一致。 */
async function assertValidOperators(
  supabase: Awaited<ReturnType<typeof createClient>>,
  operatorIds: string[],
): Promise<ActionResult | null> {
  if (operatorIds.length === 0) return null
  const valid: string[] = []
  for (const chunk of chunkIds([...new Set(operatorIds)])) {
    const { data, error } = await supabase
      .from('profiles')
      .select('id')
      .in('id', chunk)
      .eq('status', 'approved')
      .in('role', ['operations', 'admin'])
    if (error) return { ok: false, error: error.message }
    valid.push(...((data ?? []) as Array<{ id: string }>).map((row) => row.id))
  }
  if (valid.length !== new Set(operatorIds).size) {
    return { ok: false, error: '运营人员必须是已审批的运营或管理员账号' }
  }
  return null
}

/** 保存店铺运营规则：先写入新规则，再清理被移除的运营，避免中途失败使整店规则消失。 */
export async function saveShopOperatorRules(input: {
  shop_id: string
  rules: Array<{ operator_id: string; share_percent: number; product_commission_rate: number; rate_mode?: 'fixed' | 'rules' }>
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = shopOperatorRulesSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const supabase = await createClient()
  const rules = dedupeRules(parsed.data.rules)
  const invalidOperator = await assertValidOperators(supabase, rules.map((rule) => rule.operator_id))
  if (invalidOperator) return invalidOperator

  const now = new Date().toISOString()
  if (rules.length > 0) {
    const { error } = await supabase.from('finance_shop_operator_rules').upsert(
      rules.map((rule) => ({
        shop_id: parsed.data.shop_id,
        operator_id: rule.operator_id,
        share_percent: rule.share_percent,
        product_commission_rate: rule.product_commission_rate,
        rate_mode: rule.rate_mode,
        created_by: profile.id,
        updated_at: now,
      })),
      { onConflict: 'shop_id,operator_id' },
    )
    if (error) return { ok: false, error: error.message }
  }

  const { data: existing, error: existingError } = await supabase
    .from('finance_shop_operator_rules')
    .select('id, operator_id')
    .eq('shop_id', parsed.data.shop_id)
  if (existingError) return { ok: false, error: existingError.message }
  const keep = new Set(rules.map((rule) => rule.operator_id))
  const removeIds = ((existing ?? []) as Array<{ id: string; operator_id: string }>)
    .filter((row) => !keep.has(row.operator_id))
    .map((row) => row.id)
  for (const chunk of chunkIds(removeIds)) {
    const { error } = await supabase.from('finance_shop_operator_rules').delete().in('id', chunk)
    if (error) return { ok: false, error: error.message }
  }

  revalidateOperatorCommission()
  return { ok: true }
}

/** 订单级指定运营：指定即替代店铺规则；传空数组即清除指定、恢复店铺规则。 */
export async function saveOrderOperatorAssignments(input: {
  business_order_id: string
  rules: Array<{ operator_id: string; share_percent: number; product_commission_rate: number; rate_mode?: 'fixed' | 'rules' }>
}): Promise<ActionResult> {
  const profile = await requireApproved()
  const parsed = orderOperatorAssignmentsSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { data: order, error: orderError } = await supabase
    .from('business_orders')
    .select('id, salesperson_id, voided_at')
    .eq('id', parsed.data.business_order_id)
    .maybeSingle()
  if (orderError) return { ok: false, error: orderError.message }
  if (!order) return { ok: false, error: '订单不存在' }
  if (order.voided_at) return { ok: false, error: '已作废订单不能指定运营' }
  const canManage = profile.role === 'admin' || profile.role === 'finance'
  if (!canManage && order.salesperson_id !== profile.id) {
    return { ok: false, error: '只能为自己负责的订单指定运营' }
  }

  const rules = dedupeRules(parsed.data.rules)
  const invalidOperator = await assertValidOperators(supabase, rules.map((rule) => rule.operator_id))
  if (invalidOperator) return invalidOperator

  const now = new Date().toISOString()
  if (rules.length > 0) {
    const { error } = await supabase.from('finance_business_order_operator_assignments').upsert(
      rules.map((rule) => ({
        business_order_id: parsed.data.business_order_id,
        operator_id: rule.operator_id,
        share_percent: rule.share_percent,
        product_commission_rate: rule.product_commission_rate,
        rate_mode: rule.rate_mode,
        assigned_by: profile.id,
        updated_at: now,
      })),
      { onConflict: 'business_order_id,operator_id' },
    )
    if (error) return { ok: false, error: error.message }
  }

  const { data: existing, error: existingError } = await supabase
    .from('finance_business_order_operator_assignments')
    .select('id, operator_id')
    .eq('business_order_id', parsed.data.business_order_id)
  if (existingError) return { ok: false, error: existingError.message }
  const keep = new Set(rules.map((rule) => rule.operator_id))
  const removeIds = ((existing ?? []) as Array<{ id: string; operator_id: string }>)
    .filter((row) => !keep.has(row.operator_id))
    .map((row) => row.id)
  for (const chunk of chunkIds(removeIds)) {
    const { error } = await supabase
      .from('finance_business_order_operator_assignments')
      .delete()
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
  }

  revalidateOperatorCommission()
  return { ok: true }
}

/**
 * 手动调整某订单 × 运营人的运营提成。
 * 提点 / 份额 / 金额三者至少填一项；全部传 null 即恢复自动计算。
 * 已提交或已确认结清时锁定，必须先撤回结清。
 */
export async function saveOperatorCommissionOverride(input: {
  business_order_id: string
  operator_id: string
  product_commission_rate: number | null
  share_percent: number | null
  commission_amount: number | null
  note?: string | null
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = operatorCommissionOverrideSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const supabase = await createClient()

  // 复用结清上下文校验：订单已审核未作废，且该运营确实归属此订单。
  const context = await loadClearanceContext(supabase, [
    {
      business_order_id: parsed.data.business_order_id,
      operator_id: parsed.data.operator_id,
    },
  ])
  if (!context.ok) return { ok: false, error: context.error }

  const { data: clearance, error: clearanceError } = await supabase
    .from('finance_business_order_operator_commission_clearances')
    .select('status')
    .eq('business_order_id', parsed.data.business_order_id)
    .eq('operator_id', parsed.data.operator_id)
    .maybeSingle()
  if (clearanceError) return { ok: false, error: clearanceError.message }
  if (clearance?.status === 'pending' || clearance?.status === 'confirmed') {
    return { ok: false, error: '已提交或已确认结清，请先撤回结清后再修改运营提成' }
  }

  const hasValue =
    parsed.data.product_commission_rate != null ||
    parsed.data.share_percent != null ||
    parsed.data.commission_amount != null

  if (!hasValue) {
    const { error } = await supabase
      .from('finance_business_order_operator_commission_overrides')
      .delete()
      .eq('business_order_id', parsed.data.business_order_id)
      .eq('operator_id', parsed.data.operator_id)
    if (error) return { ok: false, error: overrideWriteError(error.message) }
    revalidateOperatorCommission()
    return { ok: true }
  }

  const { data: existing, error: existingError } = await supabase
    .from('finance_business_order_operator_commission_overrides')
    .select('business_order_id')
    .eq('business_order_id', parsed.data.business_order_id)
    .eq('operator_id', parsed.data.operator_id)
    .maybeSingle()
  if (existingError) return { ok: false, error: existingError.message }

  const now = new Date().toISOString()
  const { error } = await supabase
    .from('finance_business_order_operator_commission_overrides')
    .upsert(
      {
        business_order_id: parsed.data.business_order_id,
        operator_id: parsed.data.operator_id,
        product_commission_rate: parsed.data.product_commission_rate,
        share_percent: parsed.data.share_percent,
        commission_amount: parsed.data.commission_amount,
        note: parsed.data.note?.trim() || null,
        updated_by: profile.id,
        updated_at: now,
        ...(existing ? {} : { created_by: profile.id }),
      },
      { onConflict: 'business_order_id,operator_id' },
    )
  if (error) return { ok: false, error: overrideWriteError(error.message) }

  revalidateOperatorCommission()
  return { ok: true }
}

/**
 * 按产品行手动调整运营提点。
 * 一次保存覆盖该合并产品行下的全部明细行；提成金额由服务端按
 * 「产品实收 × 提点% × 份额%」自动重算。传 null 即恢复自动提点。
 * 已提交或已确认结清时锁定，必须先撤回结清。
 */
export async function saveOperatorCommissionItemRate(input: {
  business_order_id: string
  operator_id: string
  business_order_item_ids: string[]
  product_commission_rate: number | null
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = operatorCommissionItemRateSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const supabase = await createClient()
  const itemIds = [...new Set(parsed.data.business_order_item_ids)]

  // 产品行必须属于该订单，避免跨订单写入提点。
  const { data: items, error: itemsError } = await supabase
    .from('business_order_items')
    .select('id, order_id')
    .in('id', itemIds)
  if (itemsError) return { ok: false, error: itemsError.message }
  const owned = new Set(
    ((items ?? []) as Array<{ id: string; order_id: string }>)
      .filter((row) => row.order_id === parsed.data.business_order_id)
      .map((row) => row.id),
  )
  if (owned.size !== itemIds.length) {
    return { ok: false, error: '产品行不存在或与订单不匹配，请刷新页面后重试' }
  }

  const context = await loadClearanceContext(supabase, [
    {
      business_order_id: parsed.data.business_order_id,
      operator_id: parsed.data.operator_id,
    },
  ])
  if (!context.ok) return { ok: false, error: context.error }

  const { data: clearance, error: clearanceError } = await supabase
    .from('finance_business_order_operator_commission_clearances')
    .select('status')
    .eq('business_order_id', parsed.data.business_order_id)
    .eq('operator_id', parsed.data.operator_id)
    .maybeSingle()
  if (clearanceError) return { ok: false, error: clearanceError.message }
  if (clearance?.status === 'pending' || clearance?.status === 'confirmed') {
    return { ok: false, error: '已提交或已确认结清，请先撤回结清后再修改运营提点' }
  }

  const table = 'finance_business_order_operator_commission_item_rates'

  if (parsed.data.product_commission_rate == null) {
    const { error } = await supabase
      .from(table)
      .delete()
      .eq('business_order_id', parsed.data.business_order_id)
      .eq('operator_id', parsed.data.operator_id)
      .in('business_order_item_id', itemIds)
    if (error) return { ok: false, error: overrideWriteError(error.message) }
    revalidateOperatorCommission()
    return { ok: true }
  }

  const { data: existing, error: existingError } = await supabase
    .from(table)
    .select('business_order_item_id')
    .eq('business_order_id', parsed.data.business_order_id)
    .eq('operator_id', parsed.data.operator_id)
    .in('business_order_item_id', itemIds)
  if (existingError) return { ok: false, error: existingError.message }
  const existingIds = new Set(
    ((existing ?? []) as Array<{ business_order_item_id: string }>).map(
      (row) => row.business_order_item_id,
    ),
  )

  const now = new Date().toISOString()
  const { error } = await supabase.from(table).upsert(
    itemIds.map((itemId) => ({
      business_order_id: parsed.data.business_order_id,
      operator_id: parsed.data.operator_id,
      business_order_item_id: itemId,
      product_commission_rate: parsed.data.product_commission_rate,
      updated_by: profile.id,
      updated_at: now,
      ...(existingIds.has(itemId) ? {} : { created_by: profile.id }),
    })),
    { onConflict: 'business_order_item_id,operator_id' },
  )
  if (error) return { ok: false, error: overrideWriteError(error.message) }

  revalidateOperatorCommission()
  return { ok: true }
}

interface PendingOrderRow {
  id: string
  currency: string
  status: string
  voided_at: string | null
  shop_id: string | null
}

function clearanceKey(orderId: string, operatorId: string) {
  return `${orderId}\u0000${operatorId}`
}

/**
 * 服务端核对「订单 × 运营人」归属是否成立：必须来自订单指定或该店铺规则。
 * 同时返回美元订单结清所需汇率（与业务提成共用 finance_business_order_commissions 的锁定汇率）。
 */
async function loadClearanceContext(
  supabase: Awaited<ReturnType<typeof createClient>>,
  items: Array<{ business_order_id: string; operator_id: string }>,
): Promise<
  | { ok: false; error: string }
  | {
      ok: true
      orders: Map<string, PendingOrderRow>
      exchangeRates: Map<string, number | null>
    }
> {
  const orderIds = [...new Set(items.map((item) => item.business_order_id))]
  const orders: PendingOrderRow[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('business_orders')
      .select('id, currency, status, voided_at, shop_id')
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    orders.push(...((data ?? []) as PendingOrderRow[]))
  }
  const orderMap = new Map(orders.map((order) => [order.id, order]))
  if (orderMap.size !== orderIds.length) return { ok: false, error: '部分订单不存在' }

  for (const order of orders) {
    if (order.voided_at || !['approved', 'completed'].includes(order.status)) {
      return { ok: false, error: '只有已审核且未作废的订单才能处理运营提成结清' }
    }
  }

  const assignments: Array<{ business_order_id: string; operator_id: string; share_percent: number; product_commission_rate: number; rate_mode: string | null }> = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_assignments')
      .select('business_order_id, operator_id, share_percent, product_commission_rate, rate_mode')
      .in('business_order_id', chunk)
    if (error) return { ok: false, error: error.message }
    assignments.push(...(data ?? []))
  }

  const shopIds = [...new Set(orders.map((order) => order.shop_id).filter((id): id is string => !!id))]
  const shopRules: Array<{ shop_id: string; operator_id: string; share_percent: number; product_commission_rate: number; rate_mode: string | null }> = []
  for (const chunk of chunkIds(shopIds)) {
    const { data, error } = await supabase
      .from('finance_shop_operator_rules')
      .select('shop_id, operator_id, share_percent, product_commission_rate, rate_mode')
      .in('shop_id', chunk)
    if (error) return { ok: false, error: error.message }
    shopRules.push(...(data ?? []))
  }

  const assignmentsByOrder = new Map<string, OperatorRuleInput[]>()
  for (const row of assignments) {
    const list = assignmentsByOrder.get(row.business_order_id) ?? []
    list.push({
      operator_id: row.operator_id,
      share_percent: Number(row.share_percent),
      product_commission_rate: Number(row.product_commission_rate),
      rate_mode: row.rate_mode === 'rules' ? 'rules' : 'fixed',
    })
    assignmentsByOrder.set(row.business_order_id, list)
  }
  const rulesByShop = new Map<string, OperatorRuleInput[]>()
  for (const row of shopRules) {
    const list = rulesByShop.get(row.shop_id) ?? []
    list.push({
      operator_id: row.operator_id,
      share_percent: Number(row.share_percent),
      product_commission_rate: Number(row.product_commission_rate),
      rate_mode: row.rate_mode === 'rules' ? 'rules' : 'fixed',
    })
    rulesByShop.set(row.shop_id, list)
  }

  for (const item of items) {
    const order = orderMap.get(item.business_order_id) as PendingOrderRow
    const resolved = resolveOrderOperators(
      order.shop_id,
      assignmentsByOrder.get(order.id) ?? [],
      order.shop_id ? rulesByShop.get(order.shop_id) ?? [] : [],
    )
    if (!resolved.some((row) => row.operator_id === item.operator_id)) {
      return { ok: false, error: '部分运营归属已变更，请刷新页面后重新提交' }
    }
  }

  const exchangeRates = new Map<string, number | null>()
  const usdOrderIds = orders.filter((order) => order.currency === 'USD').map((order) => order.id)
  for (const chunk of chunkIds(usdOrderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_commissions')
      .select('business_order_id, settlement_exchange_rate_to_cny')
      .in('business_order_id', chunk)
    if (error) return { ok: false, error: error.message }
    for (const row of (data ?? []) as Array<{
      business_order_id: string
      settlement_exchange_rate_to_cny: number | null
    }>) {
      exchangeRates.set(
        row.business_order_id,
        row.settlement_exchange_rate_to_cny == null ? null : Number(row.settlement_exchange_rate_to_cny),
      )
    }
  }

  return { ok: true, orders: orderMap, exchangeRates }
}

/**
 * 维护运营提成结清汇率：与业务提成共用 finance_business_order_commissions 的订单汇率。
 * 运营提成一旦提交/确认结清，汇率即视为锁定，避免已结清金额被追溯改写。
 */
export async function saveOperatorCommissionExchangeRate(input: {
  business_order_ids: string[]
  settlement_exchange_rate_to_cny: number
}): Promise<ActionResult & { appliedCount?: number; skippedCount?: number }> {
  await requireApproved()
  if (!await hasCurrentPermission('finance.exchange_rate')) {
    return { ok: false, error: '当前账号没有维护结清汇率权限' }
  }
  const parsed = operatorExchangeRateSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const orderIds = [...new Set(parsed.data.business_order_ids)]
  const supabase = await createClient()

  const lockedOrders = new Set<string>()
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_clearances')
      .select('business_order_id')
      .in('business_order_id', chunk)
      .in('status', ['pending', 'confirmed'])
    if (error) return { ok: false, error: error.message }
    for (const row of (data ?? []) as Array<{ business_order_id: string }>) {
      lockedOrders.add(row.business_order_id)
    }
  }
  if (lockedOrders.size > 0) {
    return {
      ok: false,
      error: `${lockedOrders.size} 个订单的运营提成已提交结清，请先撤回结清后再改汇率`,
    }
  }

  return saveBusinessOrderCommissionExchangeRate({
    business_order_ids: orderIds,
    settlement_exchange_rate_to_cny: parsed.data.settlement_exchange_rate_to_cny,
  })
}

/** 提交运营提成结清：财务/管理员可提交为待确认，direct 时直接确认并锁定美元汇率。 */
export async function submitOperatorCommissionClearance(input: {
  items: Array<{ business_order_id: string; operator_id: string }>
  period: string
  direct?: boolean
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = operatorClearanceSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const supabase = await createClient()

  const uniqueItems = [
    ...new Map(
      parsed.data.items.map((item) => [clearanceKey(item.business_order_id, item.operator_id), item]),
    ).values(),
  ]
  const context = await loadClearanceContext(supabase, uniqueItems)
  if (!context.ok) return { ok: false, error: context.error }

  const direct = parsed.data.direct === true
  const hasMissingRate = uniqueItems.some((item) => {
    const order = context.orders.get(item.business_order_id)
    if (order?.currency !== 'USD') return false
    const rate = context.exchangeRates.get(item.business_order_id)
    return rate == null || !Number.isFinite(rate) || rate <= 0
  })
  if (hasMissingRate) {
    return { ok: false, error: '美元订单请先保存美元兑人民币汇率，计算运营提成后再提交结清' }
  }

  // 已确认的记录不能被旧页面请求重新拉回待确认。
  for (const item of uniqueItems) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_clearances')
      .select('status')
      .eq('business_order_id', item.business_order_id)
      .eq('operator_id', item.operator_id)
      .maybeSingle()
    if (error) return { ok: false, error: error.message }
    if (data?.status === 'confirmed') {
      return { ok: false, error: '部分提成已结清，请刷新页面后再提交' }
    }
  }

  const now = new Date().toISOString()
  const periodDate = `${parsed.data.period}-01`
  const { error } = await supabase.from('finance_business_order_operator_commission_clearances').upsert(
    uniqueItems.map((item) => ({
      business_order_id: item.business_order_id,
      operator_id: item.operator_id,
      period: periodDate,
      status: (direct ? 'confirmed' : 'pending') as 'confirmed' | 'pending',
      settlement_exchange_rate_to_cny:
        context.orders.get(item.business_order_id)?.currency === 'USD'
          ? context.exchangeRates.get(item.business_order_id) ?? null
          : null,
      submitted_by: profile.id,
      submitted_at: now,
      confirmed_by: direct ? profile.id : null,
      confirmed_at: direct ? now : null,
      rejected_reason: null,
      updated_at: now,
    })),
    { onConflict: 'business_order_id,operator_id' },
  )
  if (error) return { ok: false, error: error.message }

  revalidateOperatorCommission()
  return { ok: true }
}

async function assertCanActOnOperatorClearances(
  operatorIds: string[],
  profile: { id: string; role: string },
): Promise<ActionResult | null> {
  const isFinanceOrAdmin = profile.role === 'admin' || profile.role === 'finance'
  if (isFinanceOrAdmin) return null
  if (operatorIds.every((id) => id === profile.id)) return null
  return { ok: false, error: '只能处理本人的运营提成结清' }
}

export async function confirmOperatorCommissionClearance(input: {
  items: Array<{ business_order_id: string; operator_id: string }>
}): Promise<ActionResult> {
  const profile = await requireApproved()
  const parsed = clearanceActionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const permissionError = await assertCanActOnOperatorClearances(
    parsed.data.items.map((item) => item.operator_id),
    profile,
  )
  if (permissionError) return permissionError

  const supabase = await createClient()
  const now = new Date().toISOString()
  for (const item of parsed.data.items) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_clearances')
      .update({ status: 'confirmed', confirmed_by: profile.id, confirmed_at: now, updated_at: now })
      .eq('business_order_id', item.business_order_id)
      .eq('operator_id', item.operator_id)
      .eq('status', 'pending')
      .select('business_order_id')
    if (error) return { ok: false, error: error.message }
    if ((data?.length ?? 0) === 0) {
      return { ok: false, error: '部分记录不在待确认状态，请刷新页面后重试' }
    }
  }

  revalidateOperatorCommission()
  return { ok: true }
}

export async function rejectOperatorCommissionClearance(input: {
  items: Array<{ business_order_id: string; operator_id: string }>
  reason: string
}): Promise<ActionResult> {
  const profile = await requireApproved()
  const parsed = clearanceRejectSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const permissionError = await assertCanActOnOperatorClearances(
    parsed.data.items.map((item) => item.operator_id),
    profile,
  )
  if (permissionError) return permissionError

  const supabase = await createClient()
  const now = new Date().toISOString()
  for (const item of parsed.data.items) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_clearances')
      .update({
        status: 'rejected',
        rejected_reason: parsed.data.reason,
        rejected_read_at: null,
        updated_at: now,
      })
      .eq('business_order_id', item.business_order_id)
      .eq('operator_id', item.operator_id)
      .eq('status', 'pending')
      .select('business_order_id')
    if (error) return { ok: false, error: error.message }
    if ((data?.length ?? 0) === 0) {
      return { ok: false, error: '部分记录不在待确认状态，请刷新页面后重试' }
    }
  }

  revalidateOperatorCommission()
  return { ok: true }
}

/** 撤回未确认的运营提成结清记录，恢复为待结清；已确认的记录不允许撤回。 */
export async function resetOperatorCommissionClearance(input: {
  items: Array<{ business_order_id: string; operator_id: string }>
}): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = clearanceActionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const supabase = await createClient()
  for (const item of parsed.data.items) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_clearances')
      .delete()
      .eq('business_order_id', item.business_order_id)
      .eq('operator_id', item.operator_id)
      .neq('status', 'confirmed')
      .select('business_order_id')
    if (error) return { ok: false, error: error.message }
    if ((data?.length ?? 0) === 0) {
      return { ok: false, error: '部分记录已结清或不存在，请刷新页面后重试' }
    }
  }

  revalidateOperatorCommission()
  return { ok: true }
}

/**
 * 取消已确认结清的运营提成：删除已结清记录，回退为未结清，可重新调整并再次提交。
 * 仅财务/管理员可操作。
 */
export async function cancelOperatorCommissionClearance(input: {
  items: Array<{ business_order_id: string; operator_id: string }>
}): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = clearanceActionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const items = [
    ...new Map(
      parsed.data.items.map((item) => [
        clearanceKey(item.business_order_id, item.operator_id),
        item,
      ]),
    ).values(),
  ]
  const orderIds = [...new Set(items.map((item) => item.business_order_id))]
  const { data: rows, error: readError } = await supabase
    .from('finance_business_order_operator_commission_clearances')
    .select('business_order_id, operator_id, status')
    .in('business_order_id', orderIds)
  if (readError) return { ok: false, error: readError.message }

  const confirmedKeys = new Set(
    (rows ?? [])
      .filter((row) => row.status === 'confirmed')
      .map((row) => clearanceKey(row.business_order_id, row.operator_id)),
  )
  const missingCount = items.filter(
    (item) => !confirmedKeys.has(clearanceKey(item.business_order_id, item.operator_id)),
  ).length
  if (missingCount > 0) {
    return { ok: false, error: `有 ${missingCount} 条记录未结清或不存在，请刷新页面后重试` }
  }

  for (const item of items) {
    const { error } = await supabase
      .from('finance_business_order_operator_commission_clearances')
      .delete()
      .eq('business_order_id', item.business_order_id)
      .eq('operator_id', item.operator_id)
      .eq('status', 'confirmed')
    if (error) return { ok: false, error: error.message }
  }

  revalidateOperatorCommission()
  return { ok: true }
}
