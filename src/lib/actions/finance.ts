'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { hasCurrentPermission, requireFinanceAccess, requireFinancePage } from '@/lib/auth'
import { chinaToday } from '@/lib/daily-order-costs-server'
import {
  isMergedBusinessDailyItemFullyPaid,
  isMergedBusinessDailyItemPaidAndShipped,
  mergeBusinessDailyItems,
  type BusinessDailyLedgerOrder,
} from '@/lib/business-daily-orders'
import {
  REIMBURSEMENT_CATEGORY_NAME,
  extractReimburseeFromSummary,
  isUsableNameAlias,
  normalizeMatchText,
} from '@/lib/finance-journal'
import {
  businessOrderItemCostOverrideSchema,
  businessOrderItemSettlementSchema,
  businessOrderItemUnsettleSchema,
  dailyOrderCostOverrideSchema,
  financeCostSchema,
  financeJournalAccountSchema,
  financeJournalCategorySchema,
  financeJournalEntriesBulkVoidSchema,
  financeJournalEntryLineSchema,
  financeJournalEntrySchema,
  financeJournalEntryVoidSchema,
  financeJournalImportConfirmSchema,
  financeJournalImportPreviewSchema,
  financeJournalImportRuleSchema,
  financeTransactionSchema,
  settledOrderCostAdjustmentQuerySchema,
  settledOrderCostAdjustmentSchema,
  type FinanceJournalImportRowInput,
} from '@/schemas/finance'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { approvalRequiredKey, requestApprovalForAction } from '@/lib/approval-gate'
import type { ActionResult } from './products'
import type { CurrencyCode, SettledCostAdjustment } from '@/types'

function revalidateFinance() {
  revalidatePath('/finance')
  revalidatePath('/finance/transactions')
  revalidatePath('/finance/costs')
  revalidatePath('/finance/performance')
  revalidatePath('/finance/journal')
}

function normalizedRate(currency: CurrencyCode, rate: number) {
  return currency === 'CNY' ? 1 : rate
}

export async function createFinanceTransaction(formData: FormData): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = financeTransactionSchema.safeParse({
    transaction_type: formData.get('transaction_type'),
    category: formData.get('category'),
    transaction_date: formData.get('transaction_date'),
    amount_original: formData.get('amount_original'),
    currency: formData.get('currency'),
    exchange_rate_to_cny: formData.get('exchange_rate_to_cny'),
    finance_order_id: formData.get('finance_order_id'),
    salesperson_id: formData.get('salesperson_id'),
    reference_no: formData.get('reference_no') || '',
    description: formData.get('description') || '',
  })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  let salespersonId = parsed.data.salesperson_id ?? null
  let salespersonName: string | null = null

  if (parsed.data.finance_order_id) {
    const { data: order, error: orderError } = await supabase
      .from('finance_orders')
      .select('salesperson_id, salesperson_name_snapshot')
      .eq('id', parsed.data.finance_order_id)
      .single()
    if (orderError || !order) return { ok: false, error: '关联订单不存在' }
    salespersonId = order.salesperson_id
    salespersonName = order.salesperson_name_snapshot
  } else if (salespersonId) {
    const { data: salesperson } = await supabase
      .from('profiles')
      .select('full_name, email')
      .eq('id', salespersonId)
      .single()
    salespersonName = salesperson?.full_name || salesperson?.email || null
  }

  const { error } = await supabase.from('finance_transactions').insert({
    transaction_type: parsed.data.transaction_type,
    category: parsed.data.category,
    transaction_date: parsed.data.transaction_date,
    amount_original: parsed.data.amount_original,
    currency: parsed.data.currency,
    exchange_rate_to_cny: normalizedRate(
      parsed.data.currency,
      parsed.data.exchange_rate_to_cny,
    ),
    finance_order_id: parsed.data.finance_order_id ?? null,
    salesperson_id: salespersonId,
    salesperson_name_snapshot: salespersonName,
    reference_no: parsed.data.reference_no || null,
    description: parsed.data.description || null,
    created_by: profile.id,
  })
  if (error) return { ok: false, error: error.message }

  revalidateFinance()
  return { ok: true }
}

export async function createFinanceCost(formData: FormData): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = financeCostSchema.safeParse({
    order_reference: formData.get('order_reference'),
    cost_type: formData.get('cost_type'),
    incurred_date: formData.get('incurred_date'),
    amount_original: formData.get('amount_original'),
    currency: formData.get('currency'),
    exchange_rate_to_cny: formData.get('exchange_rate_to_cny'),
    description: formData.get('description') || '',
  })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const [source, orderId] = parsed.data.order_reference.split(':') as [
    'finance' | 'business',
    string,
  ]
  const supabase = await createClient()

  if (source === 'finance') {
    const { data: order, error: orderError } = await supabase
      .from('finance_orders')
      .select('id')
      .eq('id', orderId)
      .eq('status', 'active')
      .maybeSingle()
    if (orderError || !order) return { ok: false, error: '历史订单不存在或已作废' }
  } else {
    const { data: order, error: orderError } = await supabase
      .from('business_orders')
      .select('id')
      .eq('id', orderId)
      .in('status', ['approved', 'completed'])
      .maybeSingle()
    if (orderError || !order) return { ok: false, error: '业务订单不存在或尚未审核通过' }
  }

  const { error } = await supabase.from('finance_order_costs').insert({
    finance_order_id: source === 'finance' ? orderId : null,
    business_order_id: source === 'business' ? orderId : null,
    cost_type: parsed.data.cost_type,
    incurred_date: parsed.data.incurred_date,
    amount_original: parsed.data.amount_original,
    currency: parsed.data.currency,
    exchange_rate_to_cny: normalizedRate(
      parsed.data.currency,
      parsed.data.exchange_rate_to_cny,
    ),
    description: parsed.data.description || null,
    created_by: profile.id,
  })
  if (error) return { ok: false, error: error.message }

  revalidateFinance()
  return { ok: true }
}

export async function updateDailyOrderCostOverride(input: {
  daily_order_id: string
  cost: number | null
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = dailyOrderCostOverrideSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  if (parsed.data.cost === null) {
    const { error } = await supabase
      .from('finance_daily_order_cost_overrides')
      .delete()
      .eq('daily_order_id', parsed.data.daily_order_id)
    if (error) return { ok: false, error: error.message }
    revalidatePath('/finance/costs')
    return { ok: true }
  }

  const { data: order, error: orderError } = await supabase
    .from('finance_daily_orders')
    .select('id')
    .eq('id', parsed.data.daily_order_id)
    .eq('status', 'active')
    .lte('shipping_date', chinaToday())
    .maybeSingle()
  if (orderError) return { ok: false, error: orderError.message }
  if (!order) return { ok: false, error: '订单行不存在、已作废或尚未发货' }

  const { error } = await supabase
    .from('finance_daily_order_cost_overrides')
    .upsert(
      {
        daily_order_id: parsed.data.daily_order_id,
        cost: parsed.data.cost,
        updated_by: profile.id,
      },
      { onConflict: 'daily_order_id' },
    )
  if (error) return { ok: false, error: error.message }

  revalidatePath('/finance/costs')
  return { ok: true }
}

export async function updateBusinessOrderItemCostOverride(input: {
  business_order_item_ids: string[]
  cost: number | null
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = businessOrderItemCostOverrideSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const itemIds = parsed.data.business_order_item_ids

  const { data: items, error: itemError } = await supabase
    .from('business_order_items')
    .select('id, order_id')
    .in('id', itemIds)
  if (itemError) return { ok: false, error: itemError.message }

  const orderIds = new Set((items ?? []).map((item) => item.order_id))
  const resolvedOrderId = items && items.length > 0 && orderIds.size === 1 ? items[0].order_id : null

  if (parsed.data.cost === null) {
    const { error } = await supabase
      .from('finance_business_order_item_cost_overrides')
      .delete()
      .in('business_order_item_id', itemIds)
    if (error) {
      if (approvalRequiredKey(error.message)) {
        if (!resolvedOrderId) return { ok: false, error: '订单明细行不存在，无法提交审批' }
        return submitCostOverrideApproval(supabase, resolvedOrderId, itemIds, null)
      }
      return { ok: false, error: error.message }
    }
    revalidatePath('/finance/costs')
    return { ok: true }
  }

  if (!items || items.length !== itemIds.length) {
    return { ok: false, error: '部分订单明细行不存在' }
  }
  if (orderIds.size !== 1) {
    return { ok: false, error: '合并行的明细必须属于同一订单' }
  }
  const orderId = items[0].order_id

  const { data: order, error: orderError } = await supabase
    .from('business_orders')
    .select(
      'id, status, voided_at, business_order_items(*), business_order_shipments(*, business_order_shipment_items(*)), business_order_returns(*, business_order_return_items(*)), business_order_payment_allocations(order_item_id, allocation_target, amount, voided_at, transfer:business_customer_transfers(voided_at))',
    )
    .eq('id', orderId)
    .maybeSingle()
  if (orderError) return { ok: false, error: orderError.message }
  if (!order) return { ok: false, error: '订单不存在' }
  if (order.voided_at || !['approved', 'completed'].includes(order.status)) {
    return { ok: false, error: '只有已审核且未作废的订单才能修改成本' }
  }

  const selectedIds = new Set(itemIds)
  const mergedItem = mergeBusinessDailyItems(order as unknown as BusinessDailyLedgerOrder).find(
    (item) =>
      item.item_ids.length === selectedIds.size &&
      item.item_ids.every((id) => selectedIds.has(id)),
  )
  if (!mergedItem) return { ok: false, error: '所选明细不是完整的产品行' }
  if (!isMergedBusinessDailyItemPaidAndShipped(mergedItem)) {
    if (!isMergedBusinessDailyItemFullyPaid(mergedItem)) {
      return { ok: false, error: '产品行尚未收齐，不能修改成本' }
    }
    return { ok: false, error: '产品行尚未全部发货，不能修改成本' }
  }

  const rows = itemIds.map((id) => ({
    business_order_item_id: id,
    cost: parsed.data.cost,
    updated_by: profile.id,
  }))
  const { error } = await supabase
    .from('finance_business_order_item_cost_overrides')
    .upsert(rows, { onConflict: 'business_order_item_id' })
  if (error) {
    if (approvalRequiredKey(error.message)) {
      return submitCostOverrideApproval(supabase, orderId, itemIds, parsed.data.cost)
    }
    return { ok: false, error: error.message }
  }

  revalidatePath('/finance/costs')
  return { ok: true }
}

async function submitCostOverrideApproval(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orderId: string,
  itemIds: string[],
  cost: number | null,
): Promise<ActionResult> {
  const { data } = await supabase
    .from('business_orders')
    .select('order_number')
    .eq('id', orderId)
    .maybeSingle()
  const orderNumber = (data as { order_number?: string } | null)?.order_number
  const approval = await requestApprovalForAction(supabase, {
    actionKey: 'cost_override',
    entityId: orderId,
    payload: { order_id: orderId, item_ids: itemIds, cost },
    summary: `成本覆盖 ${orderNumber ?? orderId.slice(0, 8)}（${itemIds.length} 行）`,
    amount: cost,
  })
  if (!approval.ok) return { ok: false, error: approval.error }
  return { ok: true, pendingApproval: approval.pendingApproval }
}

function revalidateSettlement() {
  revalidatePath('/finance/costs')
  revalidatePath('/finance/settled-orders')
  revalidatePath('/finance/daily-orders')
}

export async function settleBusinessOrderItems(input: {
  business_order_item_ids: string[]
  period: string
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = businessOrderItemSettlementSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const itemIds = parsed.data.business_order_item_ids
  const period = `${parsed.data.period}-01`

  const { data: items, error: itemError } = await supabase
    .from('business_order_items')
    .select('id, order_id, quantity, product_id, daily_shipping_category')
    .in('id', itemIds)
  if (itemError) return { ok: false, error: itemError.message }
  if (!items || items.length !== itemIds.length) {
    return { ok: false, error: '部分订单明细行不存在' }
  }

  const orderIds = [...new Set(items.map((item) => item.order_id))]

  const { data: orders, error: orderError } = await supabase
    .from('business_orders')
    .select(
      'id, status, voided_at, business_order_items(*), business_order_shipments(*, business_order_shipment_items(*)), business_order_returns(*, business_order_return_items(*)), business_order_payment_allocations(order_item_id, allocation_target, amount, voided_at, transfer:business_customer_transfers(voided_at))',
    )
    .in('id', orderIds)
  if (orderError) return { ok: false, error: orderError.message }
  const orderMap = new Map((orders ?? []).map((order) => [order.id, order]))

  for (const orderId of orderIds) {
    const order = orderMap.get(orderId)
    if (!order) return { ok: false, error: '订单不存在' }
    if (order.voided_at || !['approved', 'completed'].includes(order.status)) {
      return { ok: false, error: '只有已审核且未作废的订单才能结算' }
    }
  }

  const selectedIds = new Set(itemIds)
  let matchedItemCount = 0
  for (const orderId of orderIds) {
    const order = orderMap.get(orderId) as unknown as BusinessDailyLedgerOrder
    for (const mergedItem of mergeBusinessDailyItems(order)) {
      const selectedItemCount = mergedItem.item_ids.filter((id) => selectedIds.has(id)).length
      if (selectedItemCount === 0) continue
      if (selectedItemCount !== mergedItem.item_ids.length) {
        return { ok: false, error: '结算必须包含完整的产品行' }
      }
      matchedItemCount += selectedItemCount
      if (!isMergedBusinessDailyItemPaidAndShipped(mergedItem)) {
        if (!isMergedBusinessDailyItemFullyPaid(mergedItem)) {
          return { ok: false, error: '存在未收齐的产品行，不能结算' }
        }
        return { ok: false, error: '存在未全部发货的产品行，不能结算' }
      }
    }
  }
  if (matchedItemCount !== itemIds.length) {
    return { ok: false, error: '部分订单明细未匹配到产品行' }
  }

  const { data: overrideRows, error: overrideError } = await supabase
    .from('finance_business_order_item_cost_overrides')
    .select('business_order_item_id, cost')
    .in('business_order_item_id', itemIds)
  if (overrideError) return { ok: false, error: overrideError.message }
  const overrides = new Map(
    (overrideRows ?? []).map((row) => [row.business_order_item_id, Number(row.cost)]),
  )

  const productIds = [...new Set(items.map((item) => item.product_id).filter(Boolean))] as string[]
  const catalog = new Map<string, number | null>()
  if (productIds.length > 0) {
    const { data: financialRows, error: financialError } = await supabase
      .from('product_financials')
      .select('product_id, cost')
      .in('product_id', productIds)
    if (financialError) return { ok: false, error: financialError.message }
    for (const row of financialRows ?? []) {
      catalog.set(row.product_id, row.cost == null ? null : Number(row.cost))
    }
  }

  const rows = items.map((item) => {
    const isCustom = item.daily_shipping_category === 'custom'
    const catalogCost = !isCustom && item.product_id ? catalog.get(item.product_id) ?? null : null
    const overrideCost = overrides.get(item.id)
    return {
      business_order_item_id: item.id,
      period,
      unit_cost: overrideCost ?? catalogCost,
      quantity: Number(item.quantity),
      settled_by: profile.id,
    }
  })

  if (rows.some((row) => row.unit_cost == null)) {
    return { ok: false, error: '存在未填写成本的产品行，不能结算' }
  }

  const { error } = await supabase
    .from('finance_business_order_item_settlements')
    .upsert(rows, { onConflict: 'business_order_item_id' })
  if (error) return { ok: false, error: error.message }

  revalidateSettlement()
  return { ok: true }
}

export async function unsettleBusinessOrderItems(input: {
  business_order_item_ids: string[]
}): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = businessOrderItemUnsettleSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { error } = await supabase
    .from('finance_business_order_item_settlements')
    .delete()
    .in('business_order_item_id', parsed.data.business_order_item_ids)
  if (error) return { ok: false, error: error.message }

  revalidateSettlement()
  return { ok: true }
}

function settledCostAdjustmentError(message: string): string {
  if (message.startsWith('Approved account required')) return '账号未审批，不能调整结算成本'
  if (message.startsWith('Finance or admin permission required')) {
    return '只有财务或管理员可以调整结算成本'
  }
  if (message.startsWith('finance.page.settled_orders permission required')) {
    return '当前账号没有已结算订单页面权限'
  }
  if (message.startsWith('At least one settled product line')) return '请选择已结算的产品行'
  if (message.startsWith('At most 100 settled product lines')) {
    return '一次最多调整 100 条已结算产品行'
  }
  if (message.startsWith('Unit cost is invalid')) return '成本金额无效'
  if (message.startsWith('Unit cost supports at most 4 decimals')) {
    return '成本最多保留 4 位小数'
  }
  if (message.startsWith('Adjustment reason is required')) {
    return '请填写调整原因，且不超过 500 个字符'
  }
  if (message.startsWith('Product line ') && message.includes(' is not settled')) {
    return '所选产品行尚未结算，不能调整'
  }
  if (message.startsWith('Order for product line ') && message.includes(' is voided')) {
    return '订单已作废，不能调整结算成本'
  }
  if (message.startsWith('Settled cost for product line ') && message.includes(' is empty')) {
    return '结算成本为空，不能调整'
  }
  if (message.startsWith('New cost equals current cost')) {
    return '新成本与原成本相同，无需调整'
  }
  return message
}

/** 已结算成本调整：只改结算归档单位成本并追加审计，不撤销结算、不改结清月份。 */
export async function adjustSettledOrderItemCost(input: {
  business_order_item_ids: string[]
  unit_cost: number
  reason: string
}): Promise<ActionResult> {
  await requireFinancePage('settledOrders')
  const parsed = settledOrderCostAdjustmentSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { error } = await supabase.rpc('adjust_settled_order_item_cost', {
    p_item_ids: parsed.data.business_order_item_ids,
    p_new_unit_cost: parsed.data.unit_cost,
    p_reason: parsed.data.reason,
  })
  if (error) return { ok: false, error: settledCostAdjustmentError(error.message) }

  revalidatePath('/finance/settled-orders')
  revalidatePath('/finance/profit')
  revalidatePath('/finance/performance')
  return { ok: true }
}

export interface SettledCostAdjustmentResult extends ActionResult {
  rows?: SettledCostAdjustment[]
}

/** 读取已结算产品行的成本调整审计，按时间倒序。 */
export async function getSettledOrderCostAdjustments(input: {
  business_order_item_ids: string[]
}): Promise<SettledCostAdjustmentResult> {
  await requireFinancePage('settledOrders')
  const parsed = settledOrderCostAdjustmentQuerySchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('finance_business_order_item_cost_adjustments')
    .select(
      'id, business_order_item_id, old_unit_cost, new_unit_cost, quantity, period, reason, adjusted_at, profile:profiles!adjusted_by(chinese_name, full_name, email)',
    )
    .in('business_order_item_id', parsed.data.business_order_item_ids)
    .order('adjusted_at', { ascending: false })
    .limit(200)
  if (error) return { ok: false, error: `读取成本调整记录失败：${error.message}` }

  const rows = (data ?? []).map((record) => {
    const raw = record as unknown as {
      id: string
      business_order_item_id: string
      old_unit_cost: number | string
      new_unit_cost: number | string
      quantity: number | string
      period: string
      reason: string
      adjusted_at: string
      profile:
        | { chinese_name: string | null; full_name: string | null; email: string | null }
        | { chinese_name: string | null; full_name: string | null; email: string | null }[]
        | null
    }
    const profile = Array.isArray(raw.profile) ? raw.profile[0] ?? null : raw.profile
    return {
      id: raw.id,
      business_order_item_id: raw.business_order_item_id,
      old_unit_cost: Number(raw.old_unit_cost),
      new_unit_cost: Number(raw.new_unit_cost),
      quantity: Number(raw.quantity),
      period: raw.period,
      reason: raw.reason,
      adjusted_at: raw.adjusted_at,
      adjusted_by_name:
        profile?.chinese_name?.trim() || profile?.full_name?.trim() || profile?.email?.trim() || null,
    }
  })

  return { ok: true, rows }
}

const EXCHANGE_RATE_ID_CHUNK = 100

const settledExchangeRateSchema = z.object({
  business_order_ids: z
    .array(z.string().uuid('订单 ID 无效'))
    .min(1, '至少选择一笔美元订单')
    .max(2000, '一次最多维护 2000 笔订单'),
  exchange_rate_to_cny: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? null : Number(value)),
    z
      .number({ invalid_type_error: '汇率必须是数字' })
      .positive('汇率必须大于 0')
      .max(1000000, '汇率超出允许范围'),
  ),
})

export interface SettledExchangeRateResult extends ActionResult {
  appliedCount?: number
  unchangedCount?: number
  skippedCount?: number
  skipped?: { cny: number; closed: number; voided: number; notFound: number }
}

/**
 * 已结算订单汇总页：把订单汇率应用到当前筛选内的美元订单。
 * 已完成归档的订单走财务专用 RPC（普通订单编辑会拒绝 completed/closed），
 * 只改汇率并写审计；人民币订单、特别关闭和已作废订单跳过。
 */
export async function saveSettledOrderExchangeRate(input: {
  business_order_ids: string[]
  exchange_rate_to_cny: number
}): Promise<SettledExchangeRateResult> {
  await requireFinanceAccess()
  if (!(await hasCurrentPermission('finance.exchange_rate'))) {
    return { ok: false, error: '当前账号没有维护订单汇率权限' }
  }
  const parsed = settledExchangeRateSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const orderIds = [...new Set(parsed.data.business_order_ids)]
  const supabase = await createClient()
  const skipped = { cny: 0, closed: 0, voided: 0, notFound: 0 }
  let appliedCount = 0
  let unchangedCount = 0

  for (let index = 0; index < orderIds.length; index += EXCHANGE_RATE_ID_CHUNK) {
    const chunk = orderIds.slice(index, index + EXCHANGE_RATE_ID_CHUNK)
    const { data, error } = await supabase.rpc('finance_set_business_order_exchange_rate', {
      p_order_ids: chunk,
      p_exchange_rate_to_cny: parsed.data.exchange_rate_to_cny,
    })
    if (error) return { ok: false, error: `保存汇率失败：${error.message}` }
    for (const row of (data ?? []) as Array<{ out_order_id: string; out_outcome: string }>) {
      switch (row.out_outcome) {
        case 'applied':
          appliedCount += 1
          break
        case 'unchanged':
          unchangedCount += 1
          break
        case 'cny':
          skipped.cny += 1
          break
        case 'closed':
          skipped.closed += 1
          break
        case 'voided':
          skipped.voided += 1
          break
        default:
          skipped.notFound += 1
          break
      }
    }
  }

  revalidateSettlement()
  revalidatePath('/finance')
  revalidatePath('/finance/performance')
  return {
    ok: true,
    appliedCount,
    unchangedCount,
    skippedCount: skipped.cny + skipped.closed + skipped.voided + skipped.notFound,
    skipped,
  }
}

export async function deleteFinanceTransaction(id: string): Promise<ActionResult> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('finance_transactions')
    .delete()
    .eq('id', id)
    .select('id')
    .maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: '收支记录不存在或无权删除' }
  revalidateFinance()
  return { ok: true }
}

export async function deleteFinanceCost(id: string): Promise<ActionResult> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('finance_order_costs')
    .delete()
    .eq('id', id)
    .select('id')
    .maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: '订单成本不存在或无权删除' }
  revalidateFinance()
  return { ok: true }
}

// ---------------------------------------------------------------------------
// 财务日记账
// ---------------------------------------------------------------------------

function isForeignKeyViolation(error: { code?: string } | null) {
  return error?.code === '23503'
}

export async function saveJournalAccount(formData: FormData): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = financeJournalAccountSchema.safeParse({
    account_id: formData.get('account_id'),
    name: formData.get('name'),
    currency: formData.get('currency'),
    initial_balance: formData.get('initial_balance'),
    is_active: formData.get('is_active') ?? 'true',
  })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const payload = {
    name: parsed.data.name,
    currency: parsed.data.currency,
    initial_balance: parsed.data.initial_balance,
    is_active: parsed.data.is_active,
  }
  if (parsed.data.account_id) {
    const { error } = await supabase
      .from('finance_journal_accounts')
      .update(payload)
      .eq('id', parsed.data.account_id)
    if (error) {
      return { ok: false, error: error.code === '23505' ? '账户名称已存在' : error.message }
    }
  } else {
    const { error } = await supabase
      .from('finance_journal_accounts')
      .insert({ ...payload, created_by: profile.id })
    if (error) {
      return { ok: false, error: error.code === '23505' ? '账户名称已存在' : error.message }
    }
  }
  revalidateFinance()
  return { ok: true }
}

export async function deleteJournalAccount(accountId: string): Promise<ActionResult> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('finance_journal_accounts')
    .delete()
    .eq('id', accountId)
    .select('id')
    .maybeSingle()
  if (error) {
    if (isForeignKeyViolation(error)) {
      return { ok: false, error: '该账户已有日记账分录，不能删除，可改为停用' }
    }
    return { ok: false, error: error.message }
  }
  if (!data) return { ok: false, error: '账户不存在或无权删除' }
  revalidateFinance()
  return { ok: true }
}

export async function saveJournalEntry(
  formData: FormData,
): Promise<ActionResult & { saved?: number }> {
  const profile = await requireFinanceAccess()
  const entryId = formData.get('entry_id')
  const editingId =
    typeof entryId === 'string' && /^[0-9a-f-]{36}$/i.test(entryId) ? entryId : null
  // 拆分模式下表单含多组同名 category_id / amount_original / line_summary；单笔记一笔时各只有 1 个。
  const lineCategories = formData.getAll('category_id')
  const lineAmounts = formData.getAll('amount_original')
  const lineSummaries = formData.getAll('line_summary')
  if (lineCategories.length === 0 || lineCategories.length !== lineAmounts.length) {
    return { ok: false, error: '分录明细数据不完整，请重新填写' }
  }
  if (lineCategories.length > 50) {
    return { ok: false, error: '单笔最多拆分 50 条分录' }
  }
  // 是否拆分以「表单带了行级 line_summary」为准：拆分 UI 哪怕只剩 1 行也不渲染共享摘要字段
  const isSplit = lineSummaries.length > 0
  if (isSplit && lineSummaries.length !== lineCategories.length) {
    return { ok: false, error: '拆分明细的摘要数据不完整，请重新填写' }
  }
  const lineInputs = lineCategories.map((category_id, index) => ({
    category_id,
    amount_original: lineAmounts[index],
    summary: isSplit ? lineSummaries[index] : formData.get('summary'),
  }))
  const parsedLines = z.array(financeJournalEntryLineSchema).safeParse(lineInputs)
  if (!parsedLines.success) {
    const first = parsedLines.error.issues[0]
    const lineIndex = typeof first?.path[0] === 'number' ? first.path[0] : 0
    return {
      ok: false,
      error: `第 ${lineIndex + 1} 笔：${first?.message ?? '明细填写有误'}`,
    }
  }

  const parsed = financeJournalEntrySchema.safeParse({
    account_id: formData.get('account_id'),
    category_id: lineInputs[0].category_id,
    entry_date: formData.get('entry_date'),
    kind: formData.get('kind'),
    amount_original: lineInputs[0].amount_original,
    currency: formData.get('currency'),
    exchange_rate_to_cny: formData.get('exchange_rate_to_cny'),
    summary: lineInputs[0].summary ?? '',
    counterparty: formData.get('counterparty') || '',
    reference_no: formData.get('reference_no') || '',
    reimbursee: formData.get('reimbursee') || '',
    shop: formData.get('shop') || '',
    remark: formData.get('remark') || '',
  })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const lineCategoryIds = [...new Set(parsedLines.data.map((line) => line.category_id))]
  const { data: lineCategoriesRows, error: categoryError } = await supabase
    .from('finance_journal_categories')
    .select('id, name')
    .in('id', lineCategoryIds)
  if (categoryError) return { ok: false, error: categoryError.message }
  const categoryNameById = new Map((lineCategoriesRows ?? []).map((row) => [row.id, row.name]))
  if (categoryNameById.size !== lineCategoryIds.length) {
    return { ok: false, error: '存在无效的支出分类，请重新选择' }
  }
  if (!parsed.data.reimbursee) {
    const hasReimbursementLine = parsedLines.data.some(
      (line) => categoryNameById.get(line.category_id) === REIMBURSEMENT_CATEGORY_NAME,
    )
    if (hasReimbursementLine) {
      return { ok: false, fieldErrors: { reimbursee: ['拆分中含有「报销」分类时，报销人必填'] } }
    }
  }
  const payload = {
    account_id: parsed.data.account_id,
    entry_date: parsed.data.entry_date,
    kind: parsed.data.kind,
    currency: parsed.data.currency,
    exchange_rate_to_cny: normalizedRate(parsed.data.currency, parsed.data.exchange_rate_to_cny),
    counterparty: parsed.data.counterparty || null,
    reference_no: parsed.data.reference_no || null,
    reimbursee: parsed.data.reimbursee || null,
    shop: parsed.data.shop || null,
    remark: parsed.data.remark || null,
  }
  const rows = parsedLines.data.map((line) => ({
    ...payload,
    category_id: line.category_id,
    amount_original: line.amount_original,
    summary: line.summary,
  }))

  if (editingId) {
    const { data: existing, error: loadError } = await supabase
      .from('finance_journal_entries')
      .select(
        'id, account_id, category_id, entry_date, kind, amount_original, currency, exchange_rate_to_cny, summary, counterparty, reference_no, reimbursee, shop, remark, created_by, created_at, split_group_id',
      )
      .eq('id', editingId)
      .is('voided_at', null)
      .maybeSingle()
    if (loadError) return { ok: false, error: loadError.message }
    if (!existing) return { ok: false, error: '分录不存在或已作废，不能编辑' }

    const { data: siblings, error: siblingError } = existing.split_group_id
      ? await supabase
          .from('finance_journal_entries')
          .select('id, created_by, created_at')
          .eq('split_group_id', existing.split_group_id)
          .neq('id', editingId)
          .is('voided_at', null)
          .order('created_at')
          .order('id')
      : { data: [], error: null }
    if (siblingError) return { ok: false, error: siblingError.message }
    const siblingRows = siblings ?? []
    const batchSize = 1 + siblingRows.length
    if (rows.length > 1 && rows.length < batchSize) {
      return {
        ok: false,
        error: `该笔已拆分为 ${batchSize} 条明细，不能减少条数；如需减少请先作废对应分录`,
      }
    }
    const splitGroupId =
      rows.length > 1 ? existing.split_group_id ?? randomUUID() : existing.split_group_id

    const { error } = await supabase
      .from('finance_journal_entries')
      .update({ ...rows[0], split_group_id: splitGroupId })
      .eq('id', editingId)
    if (error) return { ok: false, error: error.message }

    for (let index = 1; index < Math.min(rows.length, batchSize); index += 1) {
      const { error: updateError } = await supabase
        .from('finance_journal_entries')
        .update({ ...rows[index], split_group_id: splitGroupId })
        .eq('id', siblingRows[index - 1].id)
      if (updateError) {
        return {
          ok: false,
          error: `拆分批次更新失败，请刷新后核对：${updateError.message}`,
        }
      }
    }

    const splitRows = rows.slice(batchSize).map((row) => ({
      ...row,
      split_group_id: splitGroupId,
      created_by: existing.created_by ?? profile.id,
      created_at: existing.created_at,
    }))
    if (splitRows.length > 0) {
      const { error: splitError } = await supabase
        .from('finance_journal_entries')
        .insert(splitRows)
      if (splitError) {
        await supabase
          .from('finance_journal_entries')
          .update({
            account_id: existing.account_id,
            category_id: existing.category_id,
            entry_date: existing.entry_date,
            kind: existing.kind,
            amount_original: existing.amount_original,
            currency: existing.currency,
            exchange_rate_to_cny: existing.exchange_rate_to_cny,
            summary: existing.summary,
            counterparty: existing.counterparty,
            reference_no: existing.reference_no,
            reimbursee: existing.reimbursee,
            shop: existing.shop,
            remark: existing.remark,
            split_group_id: existing.split_group_id,
          })
          .eq('id', editingId)
        return { ok: false, error: `拆分保存失败，请刷新后核对：${splitError.message}` }
      }
    }
    revalidateFinance()
    return { ok: true, saved: rows.length }
  }
  const splitGroupId = rows.length > 1 ? randomUUID() : null
  const { error } = await supabase
    .from('finance_journal_entries')
    .insert(rows.map((row) => ({ ...row, split_group_id: splitGroupId, created_by: profile.id })))
  if (error) return { ok: false, error: error.message }
  revalidateFinance()
  return { ok: true, saved: rows.length }
}

export async function voidJournalEntry(input: {
  entry_id: string
  void_reason: string
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = financeJournalEntryVoidSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('finance_journal_entries')
    .update({
      voided_at: new Date().toISOString(),
      voided_by: profile.id,
      void_reason: parsed.data.void_reason,
    })
    .eq('id', parsed.data.entry_id)
    .is('voided_at', null)
    .select('id')
    .maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: '分录不存在或已作废' }
  revalidateFinance()
  return { ok: true }
}

export async function bulkVoidJournalEntries(input: unknown): Promise<
  ActionResult & { voided?: number }
> {
  const profile = await requireFinanceAccess()
  const parsed = financeJournalEntriesBulkVoidSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const ids = [...new Set(parsed.data.entry_ids)]
  const voidedAt = new Date().toISOString()
  let voided = 0
  // 单次导入最多 2000 条，UUID 拼进 .in() 会超网关 URL 上限，按 100 分批。
  for (let index = 0; index < ids.length; index += 100) {
    const { data, error } = await supabase
      .from('finance_journal_entries')
      .update({
        voided_at: voidedAt,
        voided_by: profile.id,
        void_reason: parsed.data.void_reason,
      })
      .in('id', ids.slice(index, index + 100))
      .is('voided_at', null)
      .select('id')
    if (error) {
      revalidateFinance()
      return {
        ok: false,
        error: voided > 0 ? `已作废 ${voided} 条，其余失败：${error.message}` : error.message,
      }
    }
    voided += data?.length ?? 0
  }
  if (voided === 0) return { ok: false, error: '所选分录不存在或已作废' }
  revalidateFinance()
  return { ok: true, voided }
}

export async function saveJournalCategory(formData: FormData): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = financeJournalCategorySchema.safeParse({
    category_id: formData.get('category_id'),
    name: formData.get('name'),
    kind: formData.get('kind'),
    sort_order: formData.get('sort_order'),
    is_active: formData.get('is_active') ?? 'true',
  })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const payload = {
    name: parsed.data.name,
    kind: parsed.data.kind,
    sort_order: parsed.data.sort_order,
    is_active: parsed.data.is_active,
  }
  if (parsed.data.category_id) {
    const { error } = await supabase
      .from('finance_journal_categories')
      .update(payload)
      .eq('id', parsed.data.category_id)
    if (error) {
      return { ok: false, error: error.code === '23505' ? '分类名称已存在' : error.message }
    }
  } else {
    const { error } = await supabase.from('finance_journal_categories').insert(payload)
    if (error) {
      return { ok: false, error: error.code === '23505' ? '分类名称已存在' : error.message }
    }
  }
  revalidateFinance()
  return { ok: true }
}

export async function deleteJournalCategory(categoryId: string): Promise<ActionResult> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('finance_journal_categories')
    .delete()
    .eq('id', categoryId)
    .select('id')
    .maybeSingle()
  if (error) {
    if (isForeignKeyViolation(error)) {
      return { ok: false, error: '该分类已被日记账分录使用，不能删除，可改为停用' }
    }
    return { ok: false, error: error.message }
  }
  if (!data) return { ok: false, error: '分类不存在或无权删除' }
  revalidateFinance()
  return { ok: true }
}

// ---------------------------------------------------------------------------
// 日记账银行流水导入：客户端解析（招行 CSV / 中行对账单粘贴文本），
// 服务端关键词规则建议分类 + 疑似重复检测，确认后批量入账。
// ---------------------------------------------------------------------------

export async function saveJournalImportRule(formData: FormData): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = financeJournalImportRuleSchema.safeParse({
    rule_id: formData.get('rule_id'),
    keyword: formData.get('keyword'),
    category_id: formData.get('category_id'),
    shop: formData.get('shop'),
  })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const payload = {
    keyword: parsed.data.keyword,
    category_id: parsed.data.category_id || null,
    shop: parsed.data.shop || null,
  }
  if (parsed.data.rule_id) {
    const { error } = await supabase
      .from('finance_journal_import_rules')
      .update(payload)
      .eq('id', parsed.data.rule_id)
    if (error) {
      return { ok: false, error: error.code === '23505' ? '关键词已存在' : error.message }
    }
  } else {
    const { error } = await supabase.from('finance_journal_import_rules').insert(payload)
    if (error) {
      return { ok: false, error: error.code === '23505' ? '关键词已存在' : error.message }
    }
  }
  return { ok: true }
}

export async function deleteJournalImportRule(ruleId: string): Promise<ActionResult> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('finance_journal_import_rules')
    .delete()
    .eq('id', ruleId)
    .select('id')
    .maybeSingle()
  if (error) return { ok: false, error: error.message }
  if (!data) return { ok: false, error: '规则不存在或无权删除' }
  return { ok: true }
}

export interface JournalImportPreviewRow extends FinanceJournalImportRowInput {
  category_id: string | null
  shop: string | null
  reimbursee: string | null
  duplicate: boolean
}

export async function previewJournalImport(input: unknown): Promise<
  ActionResult & { rows?: JournalImportPreviewRow[] }
> {
  await requireFinanceAccess()
  const parsed = financeJournalImportPreviewSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: Object.values(parsed.error.flatten().fieldErrors)[0]?.[0] ?? '导入数据无效' }
  }
  const { account_id, rows } = parsed.data

  const supabase = await createClient()
  const [{ data: rules }, { data: existing }, { data: profiles }] = await Promise.all([
    supabase
      .from('finance_journal_import_rules')
      .select('keyword, category_id, shop, category:finance_journal_categories(kind)'),
    supabase
      .from('finance_journal_entries')
      .select('entry_date, kind, amount_original, summary')
      .eq('account_id', account_id)
      .is('voided_at', null)
      .gte('entry_date', rows.reduce((min, r) => (r.entry_date < min ? r.entry_date : min), rows[0].entry_date))
      .lte('entry_date', rows.reduce((max, r) => (r.entry_date > max ? r.entry_date : max), rows[0].entry_date)),
    supabase.from('profiles').select('chinese_name, full_name, email'),
  ])
  if (!rules || !existing || !profiles) return { ok: false, error: '加载匹配规则失败' }

  const ruleRows = rules as unknown as Array<{
    keyword: string
    category_id: string | null
    shop: string | null
    category: { kind: string } | null
  }>
  const norm = (rule: { keyword: string }) => rule.keyword.toLowerCase()
  const categoryRules = ruleRows
    .filter((rule) => rule.category && rule.category_id)
    .map((rule) => ({
      keyword: norm(rule),
      category_id: rule.category_id as string,
      kind: rule.category!.kind as 'income' | 'expense',
    }))
  const shopRules = ruleRows
    .filter((rule) => rule.shop)
    .map((rule) => ({ keyword: norm(rule), shop: rule.shop as string }))

  // 姓名别名来自中文名、英文名和邮箱前缀，比较前统一去掉空格/全角字符。
  const nameAliases = (profiles as Array<{
    chinese_name: string | null
    full_name: string | null
    email: string | null
  }>)
    .flatMap((profile) => {
      const display =
        profile.chinese_name?.trim() || profile.full_name?.trim() || profile.email?.split('@')[0]?.trim()
      if (!display) return []
      return [profile.chinese_name, profile.full_name, profile.email?.split('@')[0]]
        .map((alias) => (alias ? normalizeMatchText(alias) : ''))
        .filter(isUsableNameAlias)
        .map((alias) => ({ alias, name: display }))
    })
    .sort((a, b) => b.alias.length - a.alias.length)

  const existingKeys = new Set(
    (existing as Array<{ entry_date: string; kind: string; amount_original: number; summary: string }>).map(
      (entry) =>
        `${entry.entry_date}|${entry.kind}|${Number(entry.amount_original).toFixed(4)}|${entry.summary.trim()}`,
    ),
  )

  return {
    ok: true,
    rows: rows.map((row) => {
      const summary = row.summary.toLowerCase()
      const categoryHit = categoryRules
        .filter((rule) => rule.kind === row.kind && summary.includes(rule.keyword))
        .sort((a, b) => b.keyword.length - a.keyword.length)[0]
      const shopHit = shopRules
        .filter((rule) => summary.includes(rule.keyword))
        .sort((a, b) => b.keyword.length - a.keyword.length)[0]
      const matchText = normalizeMatchText(`${row.summary} ${row.counterparty ?? ''}`)
      const reimburseeHit =
        row.kind === 'expense'
          ? nameAliases.find((candidate) => matchText.includes(candidate.alias))?.name ??
            extractReimburseeFromSummary(row.summary) ??
            null
          : null
      return {
        ...row,
        category_id: categoryHit?.category_id ?? null,
        shop: shopHit?.shop ?? null,
        reimbursee: reimburseeHit,
        duplicate: existingKeys.has(
          `${row.entry_date}|${row.kind}|${row.amount_original.toFixed(4)}|${row.summary.trim()}`,
        ),
      }
    }),
  }
}

export async function importJournalEntries(input: unknown): Promise<
  ActionResult & { inserted?: number; inserted_ids?: string[] }
> {
  const profile = await requireFinanceAccess()
  const parsed = financeJournalImportConfirmSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: Object.values(parsed.error.flatten().fieldErrors)[0]?.[0] ?? '导入数据无效' }
  }
  const { account_id, rows } = parsed.data

  const supabase = await createClient()
  const { data: account, error: accountError } = await supabase
    .from('finance_journal_accounts')
    .select('id, currency')
    .eq('id', account_id)
    .maybeSingle()
  if (accountError) return { ok: false, error: accountError.message }
  if (!account) return { ok: false, error: '银行账户不存在' }

  const { data: usedCategories, error: categoryError } = await supabase
    .from('finance_journal_categories')
    .select('id, name')
    .in('id', [...new Set(rows.map((row) => row.category_id))])
  if (categoryError) return { ok: false, error: categoryError.message }
  const reimbursementIds = new Set(
    (usedCategories ?? [])
      .filter((category) => category.name === REIMBURSEMENT_CATEGORY_NAME)
      .map((category) => category.id),
  )
  const missingReimbursee = rows.findIndex(
    (row) => reimbursementIds.has(row.category_id) && !row.reimbursee?.trim(),
  )
  if (missingReimbursee >= 0) {
    return { ok: false, error: `第 ${missingReimbursee + 1} 行分类为「报销」，请填写报销人后再导入` }
  }

  const currency = (account as { currency: CurrencyCode }).currency
  const payload = rows.map((row) => ({
    account_id,
    category_id: row.category_id,
    entry_date: row.entry_date,
    kind: row.kind,
    amount_original: row.amount_original,
    currency,
    exchange_rate_to_cny: normalizedRate(currency, parsed.data.exchange_rate_to_cny),
    summary: row.summary,
    counterparty: row.counterparty || null,
    reference_no: row.reference_no || null,
    reimbursee: row.reimbursee || null,
    shop: row.shop || null,
    created_by: profile.id,
  }))
  const { data: insertedRows, error } = await supabase
    .from('finance_journal_entries')
    .insert(payload)
    .select('id')
  if (error) return { ok: false, error: error.message }
  revalidateFinance()
  return {
    ok: true,
    inserted: insertedRows?.length ?? payload.length,
    inserted_ids: (insertedRows ?? []).map((row) => row.id as string),
  }
}
