import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  BusinessOrderCommissionRow,
  BusinessOrderOperatorAssignment,
  BusinessOrderOperatorCommissionClearance,
  BusinessOrderOperatorCommissionItemRate,
  BusinessOrderOperatorCommissionOverride,
  OperatorCommissionProductLine,
  OperatorCommissionRow,
  OperatorCommissionClearanceDetail,
  OperatorCommissionSummaryTotal,
  ShopOperatorRule,
} from '@/types'
import {
  matchesClearancePeriodRange,
  type BusinessOrderCommissionFilters,
} from '@/lib/business-order-commission'
import {
  COMMISSION_ORDER_SELECT,
  buildCommissionRowsForOrders,
  fetchEligibleCommissionRows,
} from '@/lib/business-order-commissions-server'
import {
  collectBusinessOrderShippingDates,
  type BusinessDailyLedgerOrder,
} from '@/lib/business-daily-orders'
import { fetchCurrentCustomerCountries } from '@/lib/business-daily-orders-server'
import { matchCommissionRule, type CommissionRuleContext } from '@/lib/commission-rules'
import { fetchCommissionOrderContext, fetchCommissionRules } from '@/lib/commission-rules-server'
import {
  OPERATOR_COMMISSION_PAGE_SIZE,
  allocateOperatorCommissionAmount,
  calculateOperatorCommission,
  resolveOrderOperators,
  resolveProductLineRate,
  summarizeOperatorCommission,
  type OperatorRuleInput,
} from '@/lib/operator-commission'
import { displayProfileName } from '@/lib/utils'

const CHUNK_SIZE = 100

function chunkIds(ids: string[]): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += CHUNK_SIZE) {
    chunks.push(ids.slice(index, index + CHUNK_SIZE))
  }
  return chunks
}

function round4(value: number) {
  return Math.round(value * 10000) / 10000
}

export interface OperatorCandidate {
  id: string
  name: string
  role: string
}

export interface ShopOperatorRuleWithName extends ShopOperatorRule {
  operator_name: string
}

export interface OrderOperatorAssignmentWithName extends BusinessOrderOperatorAssignment {
  operator_name: string
}

interface OperatorProfileRow {
  id: string
  role: string
  chinese_name: string | null
  full_name: string | null
  email: string | null
}

async function fetchProfilesByIds(
  supabase: SupabaseClient,
  ids: string[],
): Promise<Map<string, OperatorProfileRow>> {
  const profiles: OperatorProfileRow[] = []
  for (const chunk of chunkIds([...new Set(ids)])) {
    const { data, error } = await supabase
      .from('profiles')
      .select('id, role, chinese_name, full_name, email')
      .in('id', chunk)
    if (error) throw new Error(`运营人员读取失败：${error.message}`)
    profiles.push(...((data ?? []) as OperatorProfileRow[]))
  }
  return new Map(profiles.map((profile) => [profile.id, profile]))
}

/** 可作为运营提成归属人的账号：运营角色 + 管理员（管理员也可参与运营提成）。 */
export async function fetchOperatorCandidates(
  supabase: SupabaseClient,
): Promise<OperatorCandidate[]> {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, role, chinese_name, full_name, email')
    .in('role', ['operations', 'admin'])
    .eq('status', 'approved')
    .order('full_name')
  if (error) throw new Error(`运营人员读取失败：${error.message}`)
  return ((data ?? []) as OperatorProfileRow[]).map((profile) => ({
    id: profile.id,
    name: displayProfileName(profile),
    role: profile.role,
  }))
}

interface OrderMeta {
  shop_id: string | null
  shop_name: string | null
  shop_group_name: string | null
  shipping_dates: string[]
  shipping_number: string | null
}

async function fetchOrderMeta(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<Map<string, OrderMeta>> {
  const meta = new Map<string, OrderMeta>()
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('business_orders')
      .select(
        'id, shop_id, shop_name_snapshot, shop_group_name_snapshot, daily_shipping_date, daily_shipping_number, business_order_shipments(shipped_at, voided_at)',
      )
      .in('id', chunk)
    if (error) throw new Error(`运营提成订单读取失败：${error.message}`)
    for (const row of (data ?? []) as Array<{
      id: string
      shop_id: string | null
      shop_name_snapshot: string | null
      shop_group_name_snapshot: string | null
      daily_shipping_date: string | null
      daily_shipping_number: string | null
      business_order_shipments: Array<{ shipped_at: string; voided_at: string | null }> | null
    }>) {
      meta.set(row.id, {
        shop_id: row.shop_id,
        shop_name: row.shop_name_snapshot,
        shop_group_name: row.shop_group_name_snapshot,
        shipping_dates: collectBusinessOrderShippingDates({
          business_order_shipments: row.business_order_shipments,
          daily_shipping_date: row.daily_shipping_date,
        }),
        shipping_number: row.daily_shipping_number?.trim() || null,
      })
    }
  }
  return meta
}

/** 与业务提成共用的订单结清汇率（finance_business_order_commissions）。 */
async function fetchOrderSettlementRates(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<Map<string, number | null>> {
  const rates = new Map<string, number | null>()
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_commissions')
      .select('business_order_id, settlement_exchange_rate_to_cny')
      .in('business_order_id', chunk)
    if (error) throw new Error(`订单结清汇率读取失败：${error.message}`)
    for (const row of (data ?? []) as Array<{
      business_order_id: string
      settlement_exchange_rate_to_cny: number | string | null
    }>) {
      rates.set(
        row.business_order_id,
        row.settlement_exchange_rate_to_cny == null
          ? null
          : Number(row.settlement_exchange_rate_to_cny),
      )
    }
  }
  return rates
}

async function fetchAssignmentsForOrders(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<BusinessOrderOperatorAssignment[]> {
  const rows: BusinessOrderOperatorAssignment[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_assignments')
      .select('*')
      .in('business_order_id', chunk)
    if (error) throw new Error(`订单运营指定读取失败：${error.message}`)
    rows.push(...((data ?? []) as BusinessOrderOperatorAssignment[]))
  }
  return rows
}

async function fetchShopRulesForShops(
  supabase: SupabaseClient,
  shopIds: string[],
): Promise<ShopOperatorRule[]> {
  const rows: ShopOperatorRule[] = []
  for (const chunk of chunkIds([...new Set(shopIds)])) {
    const { data, error } = await supabase
      .from('finance_shop_operator_rules')
      .select('*')
      .in('shop_id', chunk)
    if (error) throw new Error(`店铺运营规则读取失败：${error.message}`)
    rows.push(...((data ?? []) as ShopOperatorRule[]))
  }
  return rows
}

async function fetchOperatorClearances(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<BusinessOrderOperatorCommissionClearance[]> {
  const rows: BusinessOrderOperatorCommissionClearance[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_clearances')
      .select('*')
      .in('business_order_id', chunk)
    if (error) throw new Error(`运营提成结清记录读取失败：${error.message}`)
    rows.push(...((data ?? []) as BusinessOrderOperatorCommissionClearance[]))
  }
  return rows
}

async function fetchOperatorCommissionOverrides(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<BusinessOrderOperatorCommissionOverride[]> {
  const rows: BusinessOrderOperatorCommissionOverride[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_overrides')
      .select('*')
      .in('business_order_id', chunk)
    if (error) throw new Error(`运营提成手动调整读取失败：${error.message}`)
    rows.push(...((data ?? []) as BusinessOrderOperatorCommissionOverride[]))
  }
  return rows
}

async function fetchOperatorItemRates(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<BusinessOrderOperatorCommissionItemRate[]> {
  const rows: BusinessOrderOperatorCommissionItemRate[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_item_rates')
      .select('*')
      .in('business_order_id', chunk)
    if (error) throw new Error(`运营提成产品行提点读取失败：${error.message}`)
    rows.push(...((data ?? []) as BusinessOrderOperatorCommissionItemRate[]))
  }
  return rows
}

function toRuleInput(row: {
  operator_id: string
  share_percent: number
  product_commission_rate: number
  rate_mode?: string | null
}): OperatorRuleInput {
  return {
    operator_id: row.operator_id,
    share_percent: Number(row.share_percent),
    product_commission_rate: Number(row.product_commission_rate),
    rate_mode: row.rate_mode === 'rules' ? 'rules' : 'fixed',
  }
}

async function buildOperatorCommissionRows(
  supabase: SupabaseClient,
  commissionRows: BusinessOrderCommissionRow[],
): Promise<OperatorCommissionRow[]> {
  const orderIds = [...new Set(commissionRows.map((row) => row.order_id))]
  const [orderMeta, settlementRates, operatorRules, orderContext] = await Promise.all([
    fetchOrderMeta(supabase, orderIds),
    fetchOrderSettlementRates(supabase, orderIds),
    fetchCommissionRules(supabase, 'operator'),
    fetchCommissionOrderContext(supabase, orderIds),
  ])
  const shopIds = [...orderMeta.values()]
    .map((meta) => meta.shop_id)
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
  const [assignments, shopRules, clearances, overrides, itemRates] = await Promise.all([
    fetchAssignmentsForOrders(supabase, orderIds),
    fetchShopRulesForShops(supabase, shopIds),
    fetchOperatorClearances(supabase, orderIds),
    fetchOperatorCommissionOverrides(supabase, orderIds),
    fetchOperatorItemRates(supabase, orderIds),
  ])

  const profileIds = [
    ...assignments.map((row) => row.operator_id),
    ...shopRules.map((row) => row.operator_id),
    ...clearances.map((row) => row.operator_id),
  ]
  const profiles = await fetchProfilesByIds(supabase, profileIds)
  const nameOf = (id: string) => displayProfileName(profiles.get(id) ?? null)

  const assignmentMap = new Map<string, OperatorRuleInput[]>()
  for (const row of assignments) {
    const list = assignmentMap.get(row.business_order_id) ?? []
    list.push(toRuleInput(row))
    assignmentMap.set(row.business_order_id, list)
  }
  const shopRuleMap = new Map<string, OperatorRuleInput[]>()
  for (const row of shopRules) {
    const list = shopRuleMap.get(row.shop_id) ?? []
    list.push(toRuleInput(row))
    shopRuleMap.set(row.shop_id, list)
  }
  const clearanceMap = new Map<string, BusinessOrderOperatorCommissionClearance>()
  for (const row of clearances) {
    clearanceMap.set(`${row.business_order_id}\u0000${row.operator_id}`, row)
  }
  const overrideMap = new Map<string, BusinessOrderOperatorCommissionOverride>()
  for (const row of overrides) {
    overrideMap.set(`${row.business_order_id}\u0000${row.operator_id}`, row)
  }
  const itemRateMap = new Map<string, number>()
  for (const row of itemRates) {
    itemRateMap.set(
      `${row.business_order_id}\u0000${row.operator_id}\u0000${row.business_order_item_id}`,
      Number(row.product_commission_rate),
    )
  }

  interface OrderAggregate {
    order_number: string
    order_date: string
    shop_name: string | null
    customer_name: string | null
    salesperson_name: string
    currency: BusinessOrderCommissionRow['currency']
    product_received_amount: number
  }
  const orderAggregate = new Map<string, OrderAggregate>()
  const orderTagColor = new Map<string, string | null>()
  const orderCategories = new Map<string, Set<string>>()
  const orderProducts = new Map<
    string,
    Pick<
      OperatorCommissionProductLine,
      'item_id' | 'item_ids' | 'product_name' | 'product_sku' | 'quantity' | 'unit_price' | 'product_received_amount'
    >[]
  >()
  for (const row of commissionRows) {
    const aggregate = orderAggregate.get(row.order_id) ?? {
      order_number: row.order_number,
      order_date: row.order_date,
      shop_name: orderMeta.get(row.order_id)?.shop_name ?? row.shop_name,
      customer_name: row.customer_name,
      salesperson_name: row.salesperson_name,
      currency: row.currency,
      product_received_amount: 0,
    }
    aggregate.product_received_amount = round4(
      aggregate.product_received_amount + Number(row.product_received_amount),
    )
    orderAggregate.set(row.order_id, aggregate)
    const products = orderProducts.get(row.order_id) ?? []
    products.push({
      item_id: row.item_id,
      item_ids: row.item_ids.length > 0 ? row.item_ids : [row.item_id],
      product_name: row.product_name,
      product_sku: row.product_sku,
      quantity: Number(row.quantity),
      unit_price: Number(row.unit_price),
      product_received_amount: round4(Number(row.product_received_amount)),
    })
    orderProducts.set(row.order_id, products)
    orderTagColor.set(row.order_id, row.customer_tag_color)
    if (row.shipping_category) {
      const categories = orderCategories.get(row.order_id) ?? new Set<string>()
      categories.add(row.shipping_category)
      orderCategories.set(row.order_id, categories)
    }
  }

  const built: OperatorCommissionRow[] = []
  for (const [orderId, aggregate] of orderAggregate) {
    const meta = orderMeta.get(orderId)
    const shopId = meta?.shop_id ?? null
    const resolved = resolveOrderOperators(
      shopId,
      assignmentMap.get(orderId) ?? [],
      shopId ? shopRuleMap.get(shopId) ?? [] : [],
    )
    for (const operator of resolved) {
      const clearance = clearanceMap.get(`${orderId}\u0000${operator.operator_id}`)
      const window = orderContext.get(orderId)
      const tagColor = orderTagColor.get(orderId) ?? null
      const categories = orderCategories.get(orderId)
      const ruleContext: CommissionRuleContext = {
        tagColor: tagColor ? tagColor.toLowerCase() : null,
        shippingCategory: categories && categories.size > 0 ? [...categories] : null,
        customOrderCount: null,
        orderIndex: window?.orderIndex ?? null,
        tenureMonths: window?.tenureMonths ?? null,
      }
      const matchedRule = operator.rate_mode === 'rules'
        ? matchCommissionRule(operatorRules, ruleContext)
        : null
      const baseRate = operator.rate_mode === 'rules'
        ? matchedRule?.rate ?? 0
        : operator.product_commission_rate
      const override = overrideMap.get(`${orderId}\u0000${operator.operator_id}`)
      const overrideRate = override?.product_commission_rate == null
        ? null
        : Number(override.product_commission_rate)
      const overrideShare = override?.share_percent == null
        ? null
        : Number(override.share_percent)
      const overrideAmount = override?.commission_amount == null
        ? null
        : Number(override.commission_amount)
      const effectiveRate = overrideRate ?? baseRate
      const effectiveShare = overrideShare ?? operator.share_percent
      const products = orderProducts.get(orderId) ?? []
      // 产品行手动提点：仅当该合并行下所有明细的提点一致时生效，
      // 与业务提成对合并行的覆盖判定保持一致。
      const productRates = products.map((product) => {
        const { overrideRate, rate } = resolveProductLineRate(
          product.item_ids.map((itemId) =>
            itemRateMap.get(`${orderId}\u0000${operator.operator_id}\u0000${itemId}`),
          ),
          effectiveRate,
        )
        return {
          override_commission_rate: overrideRate,
          commission_rate: rate,
        }
      })
      const productAutoAmounts = products.map((product, index) =>
        calculateOperatorCommission(
          product.product_received_amount,
          productRates[index].commission_rate,
          effectiveShare,
        ),
      )
      const autoCommissionAmount = round4(
        productAutoAmounts.reduce((sum, amount) => sum + amount, 0),
      )
      const finalCommissionAmount = overrideAmount ?? autoCommissionAmount
      const hasItemOverride = productRates.some((line) => line.override_commission_rate != null)
      // 手动覆盖金额时按公式比例拆分到产品行；公式全为 0 时退回按产品实收拆分。
      const productAmounts = overrideAmount == null
        ? productAutoAmounts
        : allocateOperatorCommissionAmount(
            finalCommissionAmount,
            productAutoAmounts.some((amount) => amount > 0)
              ? productAutoAmounts
              : products.map((product) => product.product_received_amount),
          )
      built.push({
        order_id: orderId,
        order_number: aggregate.order_number,
        order_date: aggregate.order_date,
        shop_id: shopId,
        shop_name: aggregate.shop_name,
        customer_name: aggregate.customer_name,
        salesperson_name: aggregate.salesperson_name,
        operator_id: operator.operator_id,
        operator_name: nameOf(operator.operator_id),
        share_percent: effectiveShare,
        base_share_percent: operator.share_percent,
        product_commission_rate: effectiveRate,
        base_product_commission_rate: baseRate,
        rate_mode: operator.rate_mode,
        commission_rule_name: matchedRule ? matchedRule.rule.name : null,
        product_received_amount: aggregate.product_received_amount,
        commission_amount: finalCommissionAmount,
        auto_commission_amount: autoCommissionAmount,
        has_manual_override: override != null || hasItemOverride,
        override_product_commission_rate: overrideRate,
        override_share_percent: overrideShare,
        override_commission_amount: overrideAmount,
        override_note: override?.note ?? null,
        currency: aggregate.currency,
        settlement_exchange_rate_to_cny:
          clearance?.settlement_exchange_rate_to_cny ?? settlementRates.get(orderId) ?? null,
        clearance_status: clearance?.status ?? null,
        clearance_period: clearance ? String(clearance.period).slice(0, 7) : null,
        has_assignment: operator.has_assignment,
        shipping_dates: meta?.shipping_dates ?? [],
        shipping_number: meta?.shipping_number ?? null,
        shop_group_name: meta?.shop_group_name ?? null,
        products: products.map((product, index) => ({
          ...product,
          commission_rate: productRates[index].commission_rate,
          base_commission_rate: baseRate,
          override_commission_rate: productRates[index].override_commission_rate,
          commission_amount: productAmounts[index] ?? 0,
        })),
      })
    }
  }

  return built
}

export interface OperatorCommissionResult {
  rows: OperatorCommissionRow[]
  totalCount: number
  summary?: OperatorCommissionSummaryTotal[]
}

/**
 * 运营提成一行 = 订单 × 运营人。
 * 产品实收沿用业务提成的产品行口径（已收齐且已发货的产品行合计）；
 * 归属先看订单级指定（指定即替代），否则用订单所属店铺的运营规则。
 */
export async function fetchOperatorCommission(
  supabase: SupabaseClient,
  filters: BusinessOrderCommissionFilters,
  options: {
    operatorId?: string | null
    scope?: 'pending' | 'settled'
    /** 仅返回待本人确认的记录（运营「我的提成」待确认区）。 */
    pendingOnly?: boolean
    includeSummary?: boolean
    /** 导出用：不分页，返回筛选范围内全部订单×运营行。 */
    all?: boolean
  } = {},
): Promise<OperatorCommissionResult> {
  const scope = options.scope ?? 'pending'
  // 已结清页只认结清日期，避免旧链接残留的发货日期造成看不见的筛选。
  const effectiveFilters =
    scope === 'settled'
      ? { ...filters, shippingDateFrom: undefined, shippingDateTo: undefined }
      : filters
  const commissionRows = await fetchEligibleCommissionRows(supabase, effectiveFilters)
  if (commissionRows.length === 0) {
    return { rows: [], totalCount: 0, summary: options.includeSummary ? [] : undefined }
  }

  const built = await buildOperatorCommissionRows(supabase, commissionRows)

  const scoped = built.filter((row) => {
    if (scope === 'settled') {
      if (row.clearance_status !== 'confirmed') return false
      if (filters.clearanceDateFrom || filters.clearanceDateTo) {
        return matchesClearancePeriodRange(
          [row.clearance_period],
          filters.clearanceDateFrom,
          filters.clearanceDateTo,
        )
      }
      return true
    }
    return options.pendingOnly
      ? row.clearance_status === 'pending'
      : row.clearance_status !== 'confirmed'
  })
  const filtered = options.operatorId
    ? scoped.filter((row) => row.operator_id === options.operatorId)
    : scoped

  const summary = options.includeSummary ? summarizeOperatorCommission(filtered) : undefined
  if (options.all) {
    return { rows: filtered, totalCount: filtered.length, summary }
  }
  const page = Math.max(1, filters.page)
  const offset = (page - 1) * OPERATOR_COMMISSION_PAGE_SIZE
  return {
    rows: filtered.slice(offset, offset + OPERATOR_COMMISSION_PAGE_SIZE),
    totalCount: filtered.length,
    summary,
  }
}

/** 店铺运营规则（含运营姓名），供规则设置弹窗展示。 */
export async function fetchShopOperatorRules(
  supabase: SupabaseClient,
): Promise<ShopOperatorRuleWithName[]> {
  const { data, error } = await supabase
    .from('finance_shop_operator_rules')
    .select('*')
    .order('created_at')
  if (error) throw new Error(`店铺运营规则读取失败：${error.message}`)
  const rules = (data ?? []) as ShopOperatorRule[]
  const profiles = await fetchProfilesByIds(supabase, rules.map((rule) => rule.operator_id))
  return rules.map((rule) => ({
    ...rule,
    operator_name: displayProfileName(profiles.get(rule.operator_id) ?? null),
  }))
}

/** 某订单当前的运营指定（含运营姓名），供订单指定弹窗回填。 */
export async function fetchOrderOperatorAssignments(
  supabase: SupabaseClient,
  orderId: string,
): Promise<OrderOperatorAssignmentWithName[]> {
  const { data, error } = await supabase
    .from('finance_business_order_operator_assignments')
    .select('*')
    .eq('business_order_id', orderId)
  if (error) throw new Error(`订单运营指定读取失败：${error.message}`)
  const assignments = (data ?? []) as BusinessOrderOperatorAssignment[]
  const profiles = await fetchProfilesByIds(supabase, assignments.map((row) => row.operator_id))
  return assignments.map((row) => ({
    ...row,
    operator_name: displayProfileName(profiles.get(row.operator_id) ?? null),
  }))
}

/** 运营侧待确认角标：本人处于待确认状态的结清记录数。 */
export async function fetchOperatorCommissionAttentionCount(
  supabase: SupabaseClient,
  operatorId: string,
): Promise<number> {
  const { count, error } = await supabase
    .from('finance_business_order_operator_commission_clearances')
    .select('business_order_id', { count: 'exact', head: true })
    .eq('operator_id', operatorId)
    .eq('status', 'pending')
  if (error) throw new Error(`运营提成待确认读取失败：${error.message}`)
  return count ?? 0
}

/** 运营提成结清确认明细（近期记录），供财务核对推送、确认与驳回结果。 */
export async function fetchOperatorCommissionClearanceDetails(
  supabase: SupabaseClient,
): Promise<OperatorCommissionClearanceDetail[]> {
  type ClearanceRow = {
    business_order_id: string
    operator_id: string
    period: string
    status: OperatorCommissionClearanceDetail['status']
    settlement_exchange_rate_to_cny: number | string | null
    submitted_at: string
    confirmed_at: string | null
    rejected_reason: string | null
    operator: Pick<OperatorProfileRow, 'chinese_name' | 'full_name' | 'email'> | null
    submitter: Pick<OperatorProfileRow, 'chinese_name' | 'full_name' | 'email'> | null
    confirmer: Pick<OperatorProfileRow, 'chinese_name' | 'full_name' | 'email'> | null
  }

  // PostgREST 单次返回行数可能有上限（网关 max-rows），一次取固定条数会在
  // 批量提交后悄悄截断；这里按实际返回行数翻页，直到取完或达到上限。
  const PAGE_SIZE = 500
  const MAX_ROWS = 2000
  const clearances: ClearanceRow[] = []
  let offset = 0
  while (true) {
    const { data, error } = await supabase
      .from('finance_business_order_operator_commission_clearances')
      .select(
        'business_order_id, operator_id, period, status, settlement_exchange_rate_to_cny, submitted_at, confirmed_at, rejected_reason, operator:profiles!operator_id(chinese_name, full_name, email), submitter:profiles!submitted_by(chinese_name, full_name, email), confirmer:profiles!confirmed_by(chinese_name, full_name, email)',
      )
      .order('submitted_at', { ascending: false })
      // 同一批提交的 submitted_at 相同，补主键排序保证翻页稳定不重不漏。
      .order('business_order_id', { ascending: true })
      .order('operator_id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1)
    if (error) throw new Error(`运营提成结清明细读取失败：${error.message}`)
    const page = (data ?? []) as unknown as ClearanceRow[]
    clearances.push(...page)
    if (page.length === 0) break
    offset += page.length
    if (clearances.length >= MAX_ROWS) break
  }
  if (clearances.length === 0) return []

  const orderIds = [...new Set(clearances.map((row) => row.business_order_id))]
  const orderMap = new Map<string, BusinessDailyLedgerOrder>()
  for (const chunk of chunkIds(orderIds)) {
    const { data: orders, error: orderError } = await supabase
      .from('business_orders')
      .select(COMMISSION_ORDER_SELECT)
      .in('id', chunk)
    if (orderError) throw new Error(`运营提成结清订单读取失败：${orderError.message}`)
    for (const order of (orders ?? []) as unknown as BusinessDailyLedgerOrder[]) {
      orderMap.set(order.id, order)
    }
  }

  // 运营提成明细：按订单当前口径重算产品实收与运营提成，金额按结清行锁定汇率折算人民币。
  const [countries, operatorRows] = await Promise.all([
    fetchCurrentCustomerCountries(supabase, orderIds),
    buildCommissionRowsForOrders(supabase, [...orderMap.values()]).then((rows) =>
      buildOperatorCommissionRows(supabase, rows),
    ),
  ])
  const operatorRowMap = new Map<string, OperatorCommissionRow>()
  for (const row of operatorRows) {
    operatorRowMap.set(`${row.order_id}\u0000${row.operator_id}`, row)
  }

  return clearances.map((row) => {
    const order = orderMap.get(row.business_order_id)
    const operatorRow = operatorRowMap.get(
      `${row.business_order_id}\u0000${row.operator_id}`,
    )
    const lockedRate =
      row.settlement_exchange_rate_to_cny == null
        ? null
        : Number(row.settlement_exchange_rate_to_cny)
    const currency = order?.currency ?? operatorRow?.currency ?? 'CNY'
    const rawRate =
      currency === 'USD'
        ? lockedRate ?? operatorRow?.settlement_exchange_rate_to_cny ?? null
        : 1
    const rate = rawRate != null && rawRate > 0 ? rawRate : null
    const toCny = (value: number | null | undefined) => {
      if (value == null || !Number.isFinite(value) || rate == null) return null
      return value * rate
    }
    return {
      business_order_id: row.business_order_id,
      operator_id: row.operator_id,
      order_number: order?.order_number ?? row.business_order_id,
      external_order_number: order?.external_order_number ?? null,
      country:
        countries.get(row.business_order_id) ??
        order?.customer_snapshot?.country ??
        null,
      shop_name: order?.shop_name_snapshot ?? null,
      salesperson_name: order
        ? displayProfileName(
            order.salesperson,
            order.salesperson_display_name_snapshot ?? order.salesperson_name_snapshot,
          )
        : '—',
      operator_name: displayProfileName(row.operator),
      period: row.period.slice(0, 7),
      product_received_amount_cny: toCny(operatorRow?.product_received_amount),
      commission_amount_cny: toCny(operatorRow?.commission_amount),
      status: row.status,
      submitted_by_name: row.submitter ? displayProfileName(row.submitter) : null,
      submitted_at: row.submitted_at,
      confirmed_by_name: row.confirmer ? displayProfileName(row.confirmer) : null,
      confirmed_at: row.confirmed_at,
      rejected_reason: row.rejected_reason,
    }
  })
}
