'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { requireFinanceAccess } from '@/lib/auth'
import {
  fetchCommissionBatches,
  fetchCommissionRowsForItemIds,
  fetchEligibleCommissionRows,
} from '@/lib/business-order-commissions-server'
import {
  businessOrderCommissionFilterQuery,
  parseBusinessOrderCommissionFilters,
  type BusinessOrderCommissionFilters,
} from '@/lib/business-order-commission'
import { allocateProportional, roundCommission } from '@/lib/commission-allocation'
import type { BusinessOrderCommissionRow } from '@/types'
import type { ActionResult } from './products'

type AllocationBase = 'order_total' | 'product_received'
type ScopeInput =
  | { mode: 'filters'; filterQuery: string }
  | { mode: 'selection'; itemIds: string[] }

const scopeSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('filters'), filterQuery: z.string().max(8000) }),
  z.object({
    mode: z.literal('selection'),
    itemIds: z.array(z.string().uuid('订单明细行 ID 无效')).min(1, '至少选择一个产品行').max(2000),
  }),
])

const money = z
  .number({ invalid_type_error: '提成总额必须是数字' })
  .positive('提成总额必须大于 0')
  .max(999999999999, '提成总额超出允许范围')
  .refine((value) => value === roundCommission(value), '提成总额最多保留 4 位小数')

const previewSchema = z.object({
  scope: scopeSchema,
  base: z.enum(['order_total', 'product_received']).default('order_total'),
  totalAmount: money,
})

const createSchema = previewSchema.extend({
  note: z.string().trim().max(200).optional(),
})

export interface CommissionBatchPreviewOrder {
  orderId: string
  orderNumber: string
  customerName: string
  salespersonName: string
  orderDate: string
  weight: number
  allocated: number
  itemCount: number
}

export interface CommissionBatchExcluded {
  notCalculable: number
  nonCny: number
  settled: number
  alreadyBatched: number
  notBatchMode: number
}

export interface CommissionBatchPreviewResult extends ActionResult {
  orders?: CommissionBatchPreviewOrder[]
  orderCount?: number
  /** 分摊到的合并产品行数（界面展示行）。 */
  rowCount?: number
  /** 分摊到的底层订单明细行数；同一合并产品行可能包含多条明细。 */
  itemCount?: number
  totalWeight?: number
  totalAmount?: number
  excluded?: CommissionBatchExcluded
  truncated?: boolean
}

export interface CommissionBatchListRow {
  id: string
  currency: string
  base: AllocationBase
  total_amount: number
  order_count: number
  item_count: number
  note: string | null
  status: 'active' | 'revoked'
  created_at: string
  creator_name: string
}

interface CandidateRow {
  row: BusinessOrderCommissionRow
  itemIds: string[]
  /** 与 itemIds 对齐的明细金额权重。 */
  itemWeights: number[]
}

interface CandidateOrder {
  orderId: string
  orderNumber: string
  customerName: string
  salespersonName: string
  orderDate: string
  weight: number
  rows: CandidateRow[]
}

interface AllocationPlan {
  orders: CandidateOrder[]
  orderAmounts: number[]
  rowAmounts: Map<BusinessOrderCommissionRow, number>
  itemAmounts: Array<{ itemId: string; orderId: string; orderWeight: number; itemWeight: number; amount: number }>
  rowCount: number
  itemCount: number
  totalWeight: number
  excluded: CommissionBatchExcluded
}

function recordFromQuery(query: string): Record<string, string | string[]> {
  const params = new URLSearchParams(query)
  const record: Record<string, string | string[]> = {}
  for (const [key, value] of params.entries()) {
    const existing = record[key]
    if (existing === undefined) record[key] = value
    else if (Array.isArray(existing)) existing.push(value)
    else record[key] = [existing, value]
  }
  return record
}

function filtersFromScope(scope: ScopeInput): BusinessOrderCommissionFilters {
  if (scope.mode !== 'filters') return parseBusinessOrderCommissionFilters({})
  return { ...parseBusinessOrderCommissionFilters(recordFromQuery(scope.filterQuery)), page: 1 }
}

async function loadScopedRows(
  supabase: Awaited<ReturnType<typeof createClient>>,
  scope: ScopeInput,
): Promise<BusinessOrderCommissionRow[]> {
  if (scope.mode === 'selection') {
    return fetchCommissionRowsForItemIds(supabase, scope.itemIds)
  }
  return fetchEligibleCommissionRows(supabase, filtersFromScope(scope))
}

/**
 * 整批分摊只作用于「整批分摊」模式（店铺或业务员单独设置）的分组、人民币订单、
 * 未结清且未参与其它批次的产品行。整批分摊不依赖提点规则，未关联客户也可分摊（结清时才要求绑定客户）。
 * 排除原因单独计数，预览时给财务看清楚，不静默吞掉。
 */
function partitionCandidates(
  rows: BusinessOrderCommissionRow[],
  scope: ScopeInput,
): { candidates: CandidateRow[]; excluded: CommissionBatchExcluded } {
  const selected =
    scope.mode === 'selection' ? new Set(scope.itemIds) : null
  const excluded: CommissionBatchExcluded = {
    notCalculable: 0,
    nonCny: 0,
    settled: 0,
    alreadyBatched: 0,
    notBatchMode: 0,
  }
  const candidates: CandidateRow[] = []
  for (const row of rows) {
    if (row.clearance_status === 'confirmed' || row.clearance_status === 'pending') {
      excluded.settled += 1
      continue
    }
    if (row.commission_mode !== 'batch') {
      // 非整批行依赖提点规则，未关联客户时无法计算，单独计数。
      if (!row.commission_calculable) {
        excluded.notCalculable += 1
        continue
      }
      excluded.notBatchMode += 1
      continue
    }
    if (row.currency !== 'CNY') {
      excluded.nonCny += 1
      continue
    }
    if (row.commission_batch_id) {
      excluded.alreadyBatched += 1
      continue
    }
    const weightById = new Map(
      row.item_ids.map((id, index) => [id, row.item_amounts[index] ?? 0]),
    )
    const itemIds = selected
      ? row.item_ids.filter((id) => selected.has(id))
      : row.item_ids
    if (itemIds.length === 0) continue
    candidates.push({
      row,
      itemIds,
      itemWeights: itemIds.map((id) => weightById.get(id) ?? 0),
    })
  }
  return { candidates, excluded }
}

function buildPlan(
  candidates: CandidateRow[],
  excluded: CommissionBatchExcluded,
  totalAmount: number,
  base: AllocationBase,
): AllocationPlan {
  const ordersById = new Map<string, CandidateOrder>()
  for (const candidate of candidates) {
    const { row } = candidate
    const order = ordersById.get(row.order_id) ?? {
      orderId: row.order_id,
      orderNumber: row.order_number,
      customerName: row.customer_name ?? '—',
      salespersonName: row.salesperson_name,
      orderDate: row.order_date,
      weight: 0,
      rows: [],
    }
    order.weight = base === 'order_total' ? row.order_total_amount : order.weight + row.product_received_amount
    order.rows.push(candidate)
    ordersById.set(row.order_id, order)
  }

  const orders = [...ordersById.values()]
  const orderAmounts = allocateProportional(
    totalAmount,
    orders.map((order) => order.weight),
  )
  const rowAmounts = new Map<BusinessOrderCommissionRow, number>()
  const itemAmounts: AllocationPlan['itemAmounts'] = []
  let itemCount = 0

  orders.forEach((order, index) => {
    const rowAllocations = allocateProportional(
      orderAmounts[index],
      order.rows.map((candidate) => candidate.row.product_received_amount),
    )
    order.rows.forEach((candidate, rowIndex) => {
      const amount = rowAllocations[rowIndex]
      rowAmounts.set(candidate.row, amount)
      const perItem = allocateProportional(amount, candidate.itemWeights)
      candidate.itemIds.forEach((itemId, itemIndex) => {
        itemAmounts.push({
          itemId,
          orderId: order.orderId,
          orderWeight: order.weight,
          itemWeight: candidate.itemWeights[itemIndex] ?? 0,
          amount: perItem[itemIndex],
        })
        itemCount += 1
      })
    })
  })

  return {
    orders,
    orderAmounts,
    rowAmounts,
    itemAmounts,
    rowCount: orders.reduce((sum, order) => sum + order.rows.length, 0),
    itemCount,
    totalWeight: roundCommission(orders.reduce((sum, order) => sum + order.weight, 0)),
    excluded,
  }
}

async function resolvePlan(raw: unknown): Promise<
  | { ok: false; result: CommissionBatchPreviewResult }
  | { ok: true; plan: AllocationPlan; totalAmount: number; base: AllocationBase; scope: ScopeInput }
> {
  const parsed = previewSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      result: { ok: false, fieldErrors: parsed.error.flatten().fieldErrors },
    }
  }
  const supabase = await createClient()
  const rows = await loadScopedRows(supabase, parsed.data.scope)
  const { candidates, excluded } = partitionCandidates(rows, parsed.data.scope)
  const plan = buildPlan(candidates, excluded, parsed.data.totalAmount, parsed.data.base)
  return {
    ok: true,
    plan,
    totalAmount: parsed.data.totalAmount,
    base: parsed.data.base,
    scope: parsed.data.scope,
  }
}

export async function previewCommissionBatch(raw: unknown): Promise<CommissionBatchPreviewResult> {
  await requireFinanceAccess()
  const resolved = await resolvePlan(raw)
  if (!resolved.ok) return resolved.result
  const { plan } = resolved

  if (plan.orders.length === 0) {
    return {
      ok: false,
      error:
        plan.excluded.notBatchMode > 0
          ? '所选范围内没有「整批分摊」提成方式的订单，请先在店铺管理或「业务员提成方式」里设为整批分摊'
          : '所选范围内没有可分摊的产品行（需整批分摊店铺/业务员、人民币、未结清；未关联客户不影响分摊）',
      excluded: plan.excluded,
    }
  }

  return {
    ok: true,
    orders: plan.orders.map((order, index) => ({
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      customerName: order.customerName,
      salespersonName: order.salespersonName,
      orderDate: order.orderDate,
      weight: order.weight,
      allocated: plan.orderAmounts[index],
      itemCount: order.rows.reduce((sum, candidate) => sum + candidate.itemIds.length, 0),
    })),
    orderCount: plan.orders.length,
    rowCount: plan.rowCount,
    itemCount: plan.itemCount,
    totalWeight: plan.totalWeight,
    totalAmount: resolved.totalAmount,
    excluded: plan.excluded,
    truncated: plan.orders.length > 200,
  }
}

export async function createCommissionBatch(raw: unknown): Promise<CommissionBatchPreviewResult> {
  const profile = await requireFinanceAccess()
  const parsed = createSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const resolved = await resolvePlan(parsed.data)
  if (!resolved.ok) return resolved.result
  const { plan, totalAmount, base, scope } = resolved
  if (plan.orders.length === 0 || plan.itemAmounts.length === 0) {
    return {
      ok: false,
      error:
        plan.excluded.notBatchMode > 0
          ? '所选范围内没有「整批分摊」提成方式的订单，请先在店铺管理或「业务员提成方式」里设为整批分摊'
          : '所选范围内没有可分摊的产品行（需整批分摊店铺/业务员、人民币、未结清；未关联客户不影响分摊）',
      excluded: plan.excluded,
    }
  }

  const supabase = await createClient()
  const { data: batch, error: batchError } = await supabase
    .from('finance_commission_batches')
    .insert({
      currency: 'CNY',
      base,
      total_amount: totalAmount,
      order_count: plan.orders.length,
      item_count: plan.itemCount,
      filters:
        scope.mode === 'filters'
          ? {
              scope: 'filters',
              filterQuery: businessOrderCommissionFilterQuery(filtersFromScope(scope)),
            }
          : { scope: 'selection', selectedItemCount: scope.itemIds.length },
      note: parsed.data.note?.trim() || null,
      status: 'active',
      created_by: profile.id,
    })
    .select('id')
    .single()
  if (batchError || !batch) {
    return { ok: false, error: `整批分摊批次创建失败：${batchError?.message ?? '未知错误'}` }
  }
  const batchId = (batch as { id: string }).id

  const rollback = async () => {
    await supabase
      .from('finance_business_order_item_commissions')
      .update({ commission_amount: null, commission_batch_id: null, updated_by: profile.id })
      .eq('commission_batch_id', batchId)
    await supabase.from('finance_commission_batches').delete().eq('id', batchId)
  }

  const batchItems = plan.itemAmounts.map((item) => ({
    batch_id: batchId,
    business_order_id: item.orderId,
    business_order_item_id: item.itemId,
    order_weight: item.orderWeight,
    item_weight: item.itemWeight,
    allocated_amount: item.amount,
  }))
  for (let index = 0; index < batchItems.length; index += 200) {
    const chunk = batchItems.slice(index, index + 200)
    const { error } = await supabase.from('finance_commission_batch_items').insert(chunk)
    if (error) {
      await rollback()
      return { ok: false, error: `整批分摊明细写入失败：${error.message}` }
    }
  }

  // 保留下单行原有提点，只写入整批分摊金额；新行以 0 提点占位。
  const itemIds = plan.itemAmounts.map((item) => item.itemId)
  const existingRates = new Map<string, number>()
  for (let index = 0; index < itemIds.length; index += 100) {
    const chunk = itemIds.slice(index, index + 100)
    const { data, error } = await supabase
      .from('finance_business_order_item_commissions')
      .select('business_order_item_id, commission_rate')
      .in('business_order_item_id', chunk)
    if (error) {
      await rollback()
      return { ok: false, error: `产品提成读取失败：${error.message}` }
    }
    for (const row of (data ?? []) as Array<{
      business_order_item_id: string
      commission_rate: number | string
    }>) {
      existingRates.set(row.business_order_item_id, Number(row.commission_rate))
    }
  }

  const upserts = plan.itemAmounts.map((item) => ({
    business_order_item_id: item.itemId,
    commission_rate: existingRates.get(item.itemId) ?? 0,
    commission_amount: item.amount,
    commission_batch_id: batchId,
    updated_by: profile.id,
  }))
  for (let index = 0; index < upserts.length; index += 200) {
    const chunk = upserts.slice(index, index + 200)
    const { error } = await supabase
      .from('finance_business_order_item_commissions')
      .upsert(chunk, { onConflict: 'business_order_item_id' })
    if (error) {
      await rollback()
      return { ok: false, error: `整批分摊金额写入失败：${error.message}` }
    }
  }

  revalidateCommissionBatches()
  return {
    ok: true,
    orderCount: plan.orders.length,
    rowCount: plan.rowCount,
    itemCount: plan.itemCount,
    totalAmount,
    totalWeight: plan.totalWeight,
    excluded: plan.excluded,
  }
}

export async function revokeCommissionBatch(batchId: string): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = z.string().uuid().safeParse(batchId)
  if (!parsed.success) return { ok: false, error: '批次 ID 无效' }
  const supabase = await createClient()

  const { data: batch, error: batchError } = await supabase
    .from('finance_commission_batches')
    .select('id, status')
    .eq('id', parsed.data)
    .single()
  if (batchError || !batch) return { ok: false, error: '批次不存在' }
  if ((batch as { status: string }).status === 'revoked') return { ok: true }

  const itemIds: string[] = []
  const { data: items, error: itemsError } = await supabase
    .from('finance_commission_batch_items')
    .select('business_order_item_id')
    .eq('batch_id', parsed.data)
  if (itemsError) return { ok: false, error: `批次明细读取失败：${itemsError.message}` }
  for (const row of (items ?? []) as Array<{ business_order_item_id: string }>) {
    itemIds.push(row.business_order_item_id)
  }

  for (let index = 0; index < itemIds.length; index += 100) {
    const chunk = itemIds.slice(index, index + 100)
    const { data: locked, error: lockError } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .select('business_order_item_id')
      .in('business_order_item_id', chunk)
      .in('status', ['pending', 'confirmed'])
    if (lockError) return { ok: false, error: `结清状态读取失败：${lockError.message}` }
    if ((locked ?? []).length > 0) {
      return { ok: false, error: '批次内有产品行已提交结清或已结清，请先取消结清再撤销整批分摊' }
    }
  }

  for (let index = 0; index < itemIds.length; index += 100) {
    const chunk = itemIds.slice(index, index + 100)
    const { error } = await supabase
      .from('finance_business_order_item_commissions')
      .update({ commission_amount: null, commission_batch_id: null, updated_by: profile.id })
      .in('business_order_item_id', chunk)
      .eq('commission_batch_id', parsed.data)
    if (error) return { ok: false, error: `整批分摊金额清除失败：${error.message}` }
  }

  const { error: revokeError } = await supabase
    .from('finance_commission_batches')
    .update({
      status: 'revoked',
      revoked_by: profile.id,
      revoked_at: new Date().toISOString(),
    })
    .eq('id', parsed.data)
  if (revokeError) return { ok: false, error: `批次撤销失败：${revokeError.message}` }

  revalidateCommissionBatches()
  return { ok: true }
}

export async function listCommissionBatches(): Promise<CommissionBatchListRow[]> {
  await requireFinanceAccess()
  const supabase = await createClient()
  return fetchCommissionBatches(supabase)
}

function revalidateCommissionBatches() {
  revalidatePath('/finance/commission')
  revalidatePath('/finance/commission/settled')
  revalidatePath('/finance/my-commission')
}
