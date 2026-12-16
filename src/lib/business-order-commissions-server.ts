import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  BusinessCommissionMode,
  BusinessOrderCommissionClearanceDetail,
  BusinessOrderCommissionRateSource,
  BusinessOrderCommissionRow,
  CommissionCategoryRate,
  CommissionRule,
  CommissionRuleLegacySource,
  CustomerCommissionTag,
  CustomerCustomOrderCommissionRate,
  DailyOrderShippingCategory,
  SalespersonCommissionMode,
  ShopGroupCommissionMode,
  SupervisorCommissionMode,
  SupervisorCommissionShareRow,
} from '@/types'
import { matchCommissionRule, type CommissionRuleContext } from '@/lib/commission-rules'
import {
  fetchCommissionOrderContext,
  fetchCommissionRules,
  type CommissionOrderContext,
} from '@/lib/commission-rules-server'
import type { BusinessOrderCommissionFilters } from '@/lib/business-order-commission'
import { displayProfileName } from '@/lib/utils'
import { customerNameFromSnapshot, customerTagColorFromOrder } from '@/lib/customer-snapshot'
import {
  COMMISSION_PAGE_SIZE,
  matchesClearancePeriodRange,
  parseBusinessOrderCommissionFilters,
  summarizeCommissionByPeriod,
  type CommissionSummaryTotal,
} from '@/lib/business-order-commission'
import {
  businessOrderAllocationBreakdown,
  collectBusinessOrderShippingDates,
  filterBusinessOrdersByShippingDateRange,
  filterMergedItemsByCategoryCompletion,
  type BusinessDailyLedgerOrder,
} from '@/lib/business-daily-orders'

const COMMISSION_ORDER_PAGE_SIZE = 1000
// 提成页汇总与分页都基于全量订单，超过该上限说明筛选范围过大，宁可报错也不静默截断。
const COMMISSION_ORDER_MAX = 20000

// 提成只需发货/退货的净发货量，按白名单取字段，避免把截图路径等大字段整行拉回。
// 导出给提交结清等动作复用，保证页面与提交读取同一套订单字段（如表头运费实收
// total_shipping_received_amount），避免手写字段漏选导致两端算出的运费提成不一致。
export const COMMISSION_ORDER_SELECT = `*, business_order_items(*), salesperson:profiles!salesperson_id(id, chinese_name, full_name, email), customer:customers!customer_id(tag_color), business_order_shipments(id, voided_at, shipped_at, business_order_shipment_items(order_item_id, quantity)), business_order_returns(id, voided_at, business_order_return_items(order_item_id, quantity)), business_order_payment_allocations(order_item_id, allocation_target, amount, voided_at, transfer:business_customer_transfers(voided_at))`

interface ItemCommissionRow {
  business_order_item_id: string
  commission_rate: number
  commission_amount: number | null
  commission_batch_id: string | null
}

interface OrderCommissionRow {
  business_order_id: string
  freight_cost: number
  freight_cost_source: 'manual' | 'shipment'
  freight_commission_rate: number
  settlement_exchange_rate_to_cny: number | null
}

function normalizeKeyword(raw: string) {
  return raw.replace(/[,()%*]/g, ' ').trim()
}

function monthToDateRange(month: string): { dateFrom: string; dateTo: string } {
  const [year, monthNum] = month.split('-').map(Number)
  const dateFrom = `${month}`
  const lastDay = new Date(Date.UTC(year, monthNum, 0)).getUTCDate()
  const dateTo = `${year}-${String(monthNum).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  return { dateFrom, dateTo }
}

function buildOrdersQuery(
  supabase: SupabaseClient,
  filters: BusinessOrderCommissionFilters,
  productSearch: boolean,
  offset: number,
) {
  const keyword = normalizeKeyword(filters.q)
  const itemsEmbed = productSearch ? 'business_order_items!inner(*)' : 'business_order_items(*)'

  let query = supabase
    .from('business_orders')
    .select(`*, ${itemsEmbed}, ${COMMISSION_ORDER_SELECT.slice(COMMISSION_ORDER_SELECT.indexOf('salesperson:'))}`)
    .is('voided_at', null)
    .order('order_date', { ascending: false })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .order('sort_order', { referencedTable: 'business_order_items', ascending: true })
    .range(offset, offset + COMMISSION_ORDER_PAGE_SIZE - 1)

  let dateFrom = filters.dateFrom
  let dateTo = filters.dateTo
  if (filters.month) {
    const range = monthToDateRange(filters.month)
    dateFrom = dateFrom && dateFrom > range.dateFrom ? dateFrom : range.dateFrom
    dateTo = dateTo && dateTo < range.dateTo ? dateTo : range.dateTo
  }

  if (dateFrom) query = query.gte('order_date', dateFrom)
  if (dateTo) query = query.lte('order_date', dateTo)
  if (filters.shops.length > 0) query = query.in('shop_id', filters.shops)
  if (filters.salespeople.length > 0) query = query.in('salesperson_id', filters.salespeople)
  if (filters.shopGroups.length > 0) query = query.in('shop_group_id', filters.shopGroups)

  if (keyword) {
    if (productSearch) {
      query = query.or(`name_snapshot.ilike.%${keyword}%,sku_snapshot.ilike.%${keyword}%`, {
        referencedTable: 'business_order_items',
      })
    } else {
      query = query.or(
        [
          `order_number.ilike.%${keyword}%`,
          `external_order_number.ilike.%${keyword}%`,
          `daily_shipping_number.ilike.%${keyword}%`,
          `payment_account.ilike.%${keyword}%`,
        ].join(','),
      )
    }
  }

  return query
}

function compareOrders(left: BusinessDailyLedgerOrder, right: BusinessDailyLedgerOrder) {
  if (left.order_date !== right.order_date) return left.order_date < right.order_date ? 1 : -1
  if (left.created_at !== right.created_at) return left.created_at < right.created_at ? 1 : -1
  return left.id < right.id ? 1 : -1
}

async function fetchAllOrdersForQuery(
  supabase: SupabaseClient,
  filters: BusinessOrderCommissionFilters,
  productSearch: boolean,
): Promise<BusinessDailyLedgerOrder[]> {
  const orders: BusinessDailyLedgerOrder[] = []
  let offset = 0
  while (true) {
    const { data, error } = await buildOrdersQuery(supabase, filters, productSearch, offset)
    if (error) throw new Error(`业务提成订单读取失败：${error.message}`)
    const page = (data ?? []) as unknown as BusinessDailyLedgerOrder[]
    orders.push(...page)
    if (page.length < COMMISSION_ORDER_PAGE_SIZE) return orders
    offset += COMMISSION_ORDER_PAGE_SIZE
    if (orders.length >= COMMISSION_ORDER_MAX) {
      throw new Error(`提成订单达到 ${COMMISSION_ORDER_MAX} 单上限，请缩小日期范围后再试`)
    }
  }
}

async function fetchMatchingOrders(
  supabase: SupabaseClient,
  filters: BusinessOrderCommissionFilters,
): Promise<BusinessDailyLedgerOrder[]> {
  const keyword = normalizeKeyword(filters.q)

  if (!keyword) {
    const orders = await fetchAllOrdersForQuery(supabase, filters, false)
    return filterBusinessOrdersByShippingDateRange(
      orders,
      filters.shippingDateFrom,
      filters.shippingDateTo,
    ).sort(compareOrders)
  }

  const [headOrders, itemOrders] = await Promise.all([
    fetchAllOrdersForQuery(supabase, filters, false),
    fetchAllOrdersForQuery(supabase, filters, true),
  ])

  const merged = new Map<string, BusinessDailyLedgerOrder>()
  for (const order of headOrders) merged.set(order.id, order)
  for (const order of itemOrders) {
    if (!merged.has(order.id)) merged.set(order.id, order)
  }

  return filterBusinessOrdersByShippingDateRange(
    [...merged.values()],
    filters.shippingDateFrom,
    filters.shippingDateTo,
  ).sort(compareOrders)
}

async function fetchDefaultFreightCommissionRate(supabase: SupabaseClient) {
  const { data, error } = await supabase
    .from('finance_freight_commission_settings')
    .select('freight_commission_rate')
    .eq('id', 1)
    .single()
  if (error) throw new Error(`默认运费提点读取失败：${error.message}`)
  return Number(data.freight_commission_rate)
}

async function fetchAllCategoryRates(supabase: SupabaseClient): Promise<CommissionCategoryRate[]> {
  const { data, error } = await supabase
    .from('finance_commission_category_rates')
    .select('category, product_commission_rate')
  if (error) throw new Error(`发货分类提点读取失败：${error.message}`)
  return ((data ?? []) as Array<{ category: DailyOrderShippingCategory; product_commission_rate: number | string }>).map(
    (row) => ({ category: row.category, product_commission_rate: Number(row.product_commission_rate) }),
  )
}

async function fetchAllCustomerCommissionTags(
  supabase: SupabaseClient,
): Promise<CustomerCommissionTag[]> {
  const { data, error } = await supabase
    .from('finance_customer_commission_tags')
    .select('tag_color, label, product_commission_rate, sort_order')
    .order('sort_order', { ascending: true })
    .order('label', { ascending: true })
  if (error) throw new Error(`客户标记提点读取失败：${error.message}`)
  return ((data ?? []) as Array<{
    tag_color: string
    label: string
    product_commission_rate: number | string
    sort_order: number | string
  }>).map((row) => ({
    tag_color: row.tag_color,
    label: row.label,
    product_commission_rate: Number(row.product_commission_rate),
    sort_order: Number(row.sort_order),
  }))
}

async function fetchAllCustomerCustomOrderCommissionRates(
  supabase: SupabaseClient,
): Promise<CustomerCustomOrderCommissionRate[]> {
  const { data, error } = await supabase
    .from('finance_customer_custom_order_commission_rates')
    .select('maximum_custom_order_count, product_commission_rate')
    .order('maximum_custom_order_count', { ascending: true })
  if (error) throw new Error(`定制订单数提点读取失败：${error.message}`)
  return ((data ?? []) as Array<{
    maximum_custom_order_count: number | string
    product_commission_rate: number | string
  }>).map((row) => ({
    maximum_custom_order_count: Number(row.maximum_custom_order_count),
    product_commission_rate: Number(row.product_commission_rate),
  }))
}

async function fetchCustomerTagColors(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<Map<string, string | null>> {
  const colors = new Map<string, string | null>()
  if (orderIds.length === 0) return colors
  const { data, error } = await supabase.rpc('get_business_order_customer_tag_colors', {
    p_order_ids: orderIds,
  })
  if (error) throw new Error(`客户标记读取失败：${error.message}`)
  for (const row of (data ?? []) as Array<{ order_id: string; tag_color: string | null }>) {
    colors.set(row.order_id, row.tag_color)
  }
  return colors
}

async function fetchCustomOrderCounts(
  supabase: SupabaseClient,
  customerIds: string[],
): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  if (customerIds.length === 0) return counts
  const { data, error } = await supabase.rpc('get_customer_order_stats', {
    p_customer_ids: customerIds,
  })
  if (error) throw new Error(`客户定制订单数读取失败：${error.message}`)
  for (const row of (data ?? []) as Array<{ customer_id: string; custom_order_count: number | null }>) {
    counts.set(row.customer_id, Number(row.custom_order_count ?? 0))
  }
  return counts
}

// Kong 网关 URI 上限约 8k，in() 一批按 100 个 UUID 切分。
const ID_CHUNK = 100

function chunkIds(ids: string[]): string[][] {
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    chunks.push(ids.slice(i, i + ID_CHUNK))
  }
  return chunks
}

/** 只取当前筛选命中的明细行提点覆盖；历史全表不再整表翻页进内存。 */
async function fetchItemCommissionsFor(supabase: SupabaseClient, itemIds: string[]) {
  const rows: ItemCommissionRow[] = []
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commissions')
      .select('business_order_item_id, commission_rate, commission_amount, commission_batch_id')
      .in('business_order_item_id', chunk)
    if (error) throw new Error(`产品提点覆盖读取失败：${error.message}`)
    for (const row of (data ?? []) as Array<{
      business_order_item_id: string
      commission_rate: number | string
      commission_amount: number | string | null
      commission_batch_id: string | null
    }>) {
      rows.push({
        business_order_item_id: row.business_order_item_id,
        commission_rate: Number(row.commission_rate),
        commission_amount: row.commission_amount == null ? null : Number(row.commission_amount),
        commission_batch_id: row.commission_batch_id,
      })
    }
  }
  return rows
}

/** 只取当前筛选命中的订单运费提成；历史全表不再整表翻页进内存。 */
async function fetchOrderCommissionsFor(supabase: SupabaseClient, orderIds: string[]) {
  const rows: OrderCommissionRow[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_commissions')
      .select(
        'business_order_id, freight_cost, freight_cost_source, freight_commission_rate, settlement_exchange_rate_to_cny',
      )
      .in('business_order_id', chunk)
    if (error) throw new Error(`订单运费提成读取失败：${error.message}`)
    for (const row of (data ?? []) as Array<{
      business_order_id: string
      freight_cost: number | string
      freight_cost_source: 'manual' | 'shipment'
      freight_commission_rate: number | string
      settlement_exchange_rate_to_cny: number | string | null
    }>) {
      rows.push({
        business_order_id: row.business_order_id,
        freight_cost: Number(row.freight_cost),
        freight_cost_source: row.freight_cost_source === 'shipment' ? 'shipment' : 'manual',
        freight_commission_rate: Number(row.freight_commission_rate),
        settlement_exchange_rate_to_cny: row.settlement_exchange_rate_to_cny == null
          ? null
          : Number(row.settlement_exchange_rate_to_cny),
      })
    }
  }
  return rows
}

interface FreightClearanceRow {
  business_order_id: string
  status: import('@/types').CommissionClearanceStatus
  period: string
  freight_received_amount: number
  freight_cost: number
  freight_commission_rate: number
  freight_commission_amount: number
  settlement_exchange_rate_to_cny: number | null
}

/** 只取当前筛选命中订单的运费结清记录。 */
async function fetchFreightClearancesFor(
  supabase: SupabaseClient,
  orderIds: string[],
): Promise<FreightClearanceRow[]> {
  const rows: FreightClearanceRow[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .select(
        'business_order_id, status, period, freight_received_amount, freight_cost, freight_commission_rate, freight_commission_amount, settlement_exchange_rate_to_cny',
      )
      .in('business_order_id', chunk)
    if (error) throw new Error(`运费提成结清记录读取失败：${error.message}`)
    for (const row of (data ?? []) as Array<{
      business_order_id: string
      status: import('@/types').CommissionClearanceStatus
      period: string
      freight_received_amount: number | string
      freight_cost: number | string
      freight_commission_rate: number | string
      freight_commission_amount: number | string
      settlement_exchange_rate_to_cny: number | string | null
    }>) {
      rows.push({
        business_order_id: row.business_order_id,
        status: row.status,
        period: row.period.slice(0, 7),
        freight_received_amount: Number(row.freight_received_amount),
        freight_cost: Number(row.freight_cost),
        freight_commission_rate: Number(row.freight_commission_rate),
        freight_commission_amount: Number(row.freight_commission_amount),
        settlement_exchange_rate_to_cny:
          row.settlement_exchange_rate_to_cny == null
            ? null
            : Number(row.settlement_exchange_rate_to_cny),
      })
    }
  }
  return rows
}

interface ClearanceRow {
  business_order_item_id: string
  status: import('@/types').CommissionClearanceStatus
  period: string
  commission_amount_snapshot: number | null
  freight_commission_rate_snapshot: number | null
  supervisor_id: string | null
  supervisor_mode: import('@/types').SupervisorCommissionMode | null
  supervisor_rate: number | null
  supervisor_amount: number | null
  salesperson_amount: number | null
}

/** 只取当前筛选命中明细行的结清记录；历史全表不再整表翻页进内存。 */
async function fetchCommissionClearancesFor(
  supabase: SupabaseClient,
  itemIds: string[],
): Promise<ClearanceRow[]> {
  const rows: ClearanceRow[] = []
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .select(
        'business_order_item_id, status, period, commission_amount_snapshot, freight_commission_rate_snapshot, supervisor_id, supervisor_mode, supervisor_rate, supervisor_amount, salesperson_amount',
      )
      .in('business_order_item_id', chunk)
    if (error) throw new Error(`提成结清记录读取失败：${error.message}`)
    for (const row of (data ?? []) as Array<{
      business_order_item_id: string
      status: import('@/types').CommissionClearanceStatus
      period: string
      commission_amount_snapshot: number | string | null
      freight_commission_rate_snapshot: number | string | null
      supervisor_id: string | null
      supervisor_mode: import('@/types').SupervisorCommissionMode | null
      supervisor_rate: number | string | null
      supervisor_amount: number | string | null
      salesperson_amount: number | string | null
    }>) {
      rows.push({
        business_order_item_id: row.business_order_item_id,
        status: row.status,
        period: row.period.slice(0, 7),
        commission_amount_snapshot:
          row.commission_amount_snapshot == null ? null : Number(row.commission_amount_snapshot),
        freight_commission_rate_snapshot:
          row.freight_commission_rate_snapshot == null
            ? null
            : Number(row.freight_commission_rate_snapshot),
        supervisor_id: row.supervisor_id,
        supervisor_mode: row.supervisor_mode,
        supervisor_rate: row.supervisor_rate == null ? null : Number(row.supervisor_rate),
        supervisor_amount: row.supervisor_amount == null ? null : Number(row.supervisor_amount),
        salesperson_amount: row.salesperson_amount == null ? null : Number(row.salesperson_amount),
      })
    }
  }
  return rows
}

interface ProductFinancialLabelRow {
  product_id: string
  financial_number: string | null
  product_name: string | null
}

/** 产品名称与财务编号，只取当前筛选命中产品；视图对所有角色开放，成本不在此读取。 */
async function fetchProductFinancialLabelsFor(
  supabase: SupabaseClient,
  productIds: string[],
): Promise<ProductFinancialLabelRow[]> {
  const rows: ProductFinancialLabelRow[] = []
  for (const chunk of chunkIds(productIds)) {
    const { data, error } = await supabase
      .from('product_financial_labels')
      .select('product_id, financial_number, product_name')
      .in('product_id', chunk)
    if (error) throw new Error(`产品财务资料读取失败：${error.message}`)
    rows.push(...((data ?? []) as ProductFinancialLabelRow[]))
  }
  return rows
}

export async function fetchBusinessOrderCommissionClearanceDetails(
  supabase: SupabaseClient,
): Promise<BusinessOrderCommissionClearanceDetail[]> {
  const { data, error } = await supabase
    .from('finance_business_order_item_commission_clearances')
    .select(
      'business_order_item_id, period, status, submitted_at, confirmed_at, rejected_reason, rejected_read_at, item:business_order_items!inner(order_id, name_snapshot, sku_snapshot, quantity, order:business_orders!inner(order_number, external_order_number, salesperson:profiles!salesperson_id(chinese_name, full_name, email))), submitted:profiles!submitted_by(chinese_name, full_name, email), confirmer:profiles!confirmed_by(chinese_name, full_name, email)',
    )
    .order('submitted_at', { ascending: false })
    // 明细抽屉只做近期追溯，加宽裕上限避免历史记录无限增长后拖慢整页。
    .limit(500)
  if (error) throw new Error(`提成结清明细读取失败：${error.message}`)

  return (data ?? []).map((row) => {
    const clearance = row as unknown as {
      business_order_item_id: string
      period: string
      status: import('@/types').CommissionClearanceStatus
      submitted_at: string
      confirmed_at: string | null
      rejected_reason: string | null
      rejected_read_at: string | null
      item: {
        order_id: string
        name_snapshot: string
        sku_snapshot: string
        quantity: number | string
        order: {
          order_number: string
          external_order_number: string | null
          salesperson: Pick<import('@/types').Profile, 'chinese_name' | 'full_name' | 'email'> | null
        }
      }
      submitted: Pick<import('@/types').Profile, 'chinese_name' | 'full_name' | 'email'> | null
      confirmer: Pick<import('@/types').Profile, 'chinese_name' | 'full_name' | 'email'> | null
    }
    return {
      business_order_item_id: clearance.business_order_item_id,
      order_id: clearance.item.order_id,
      order_number: clearance.item.order.order_number,
      external_order_number: clearance.item.order.external_order_number,
      salesperson_name: displayProfileName(clearance.item.order.salesperson),
      product_name: clearance.item.name_snapshot,
      product_sku: clearance.item.sku_snapshot,
      quantity: Number(clearance.item.quantity),
      period: clearance.period.slice(0, 7),
      status: clearance.status,
      submitted_by_name: clearance.submitted ? displayProfileName(clearance.submitted) : null,
      submitted_at: clearance.submitted_at,
      confirmed_by_name: clearance.confirmer ? displayProfileName(clearance.confirmer) : null,
      confirmed_at: clearance.confirmed_at,
      rejected_reason: clearance.rejected_reason,
      rejected_read_at: clearance.rejected_read_at,
    }
  })
}

function round4(value: number) {
  return Math.round(value * 10000) / 10000
}

const LEGACY_RULE_SOURCES: Record<CommissionRuleLegacySource, BusinessOrderCommissionRateSource> = {
  tag: 'customer_tag',
  custom_tier: 'custom_order_count',
  category: 'shipping_category',
}

/** 旧设置入口播种的规则沿用原有来源标签，新建规则统一显示为 rule。 */
function legacyRuleSource(
  source: CommissionRuleLegacySource | null,
): BusinessOrderCommissionRateSource {
  return source ? LEGACY_RULE_SOURCES[source] : 'rule'
}

interface SupervisorCommissionConfig {
  supervisor_id: string
  salesperson_id: string
  supervisor_name: string
  mode: import('@/types').SupervisorCommissionMode
  rate: number
}

interface SalespersonCommissionSetting {
  mode: SalespersonCommissionMode
  fixed_rate: number | null
}

interface CommissionBuildContext {
  /** 业务线提成规则，已按 priority 升序；旧设置入口通过 legacy_source 同步。 */
  businessRules: CommissionRule[]
  orderContext: Map<string, CommissionOrderContext>
  categoryRates: CommissionCategoryRate[]
  customerTags: CustomerCommissionTag[]
  customOrderRates: CustomerCustomOrderCommissionRate[]
  defaultFreightCommissionRate: number
  itemRateMap: Map<string, number>
  /** 整批分摊写入的产品行金额（人民币）；有值时优先于提点。 */
  itemAmountMap: Map<string, number>
  itemBatchMap: Map<string, string>
  orderFreightMap: Map<string, OrderCommissionRow>
  freightClearanceMap: Map<string, FreightClearanceRow>
  tagMap: Map<string, CustomerCommissionTag>
  clearanceMap: Map<string, ClearanceRow>
  financialLabelMap: Map<string, ProductFinancialLabelRow>
  customOrderCounts: Map<string, number>
  customerTagColors: Map<string, string | null>
  /** 业务员 → 主管分成配置（一个业务员至多一个主管）。 */
  supervisorBySalesperson: Map<string, SupervisorCommissionConfig>
  /** 店铺分组 → 提成模式（分组默认值）；未配置时按 rule 处理。 */
  shopGroupModes: Map<string, import('@/types').ShopGroupCommissionMode>
  /** 店铺 → 店铺级提成模式覆盖；null/未配置时跟随分组。 */
  shopModes: Map<string, import('@/types').ShopGroupCommissionMode>
  /** 业务员 → 提成模式覆盖；未配置时跟随店铺/分组。 */
  salespersonSettings: Map<string, SalespersonCommissionSetting>
}

type MergedCommissionItems = ReturnType<typeof filterMergedItemsByCategoryCompletion>

/**
 * 拉取构建提成行所需的全部配置与按 id 分批的关联数据。
 * 佣金/结清/财务标签只按命中订单与明细行的 id 分批取数，不整表翻页进内存。
 */
async function loadCommissionContext(
  supabase: SupabaseClient,
  orders: BusinessDailyLedgerOrder[],
): Promise<CommissionBuildContext> {
  const orderIds = orders.map((order) => order.id)
  const itemIds = orders.flatMap((order) =>
    (order.business_order_items ?? []).map((item) => item.id),
  )
  const productIds = [
    ...new Set(
      orders
        .flatMap((order) => order.business_order_items ?? [])
        .map((item) => item.product_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  const customerIds = [
    ...new Set(
      orders
        .map((order) => order.customer_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]
  const shopGroupIds = [
    ...new Set(
      orders
        .map((order) => order.shop_group_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]
  const shopIds = [
    ...new Set(
      orders
        .map((order) => order.shop_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]
  const salespersonIds = [
    ...new Set(
      orders
        .map((order) => order.salesperson_id)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ]

  const [businessRules, orderContext, categoryRates, customerTags, customOrderRates, defaultFreightCommissionRate, itemCommissions, orderCommissions, clearances, freightClearances, financialLabels, customOrderCounts, customerTagColors, supervisorRates, shopGroupModes, shopModes, salespersonSettings] =
    await Promise.all([
      fetchCommissionRules(supabase, 'business'),
      fetchCommissionOrderContext(supabase, orderIds),
      fetchAllCategoryRates(supabase),
      fetchAllCustomerCommissionTags(supabase),
      fetchAllCustomerCustomOrderCommissionRates(supabase),
      fetchDefaultFreightCommissionRate(supabase),
      fetchItemCommissionsFor(supabase, itemIds),
      fetchOrderCommissionsFor(supabase, orderIds),
      fetchCommissionClearancesFor(supabase, itemIds),
      fetchFreightClearancesFor(supabase, orderIds),
      fetchProductFinancialLabelsFor(supabase, productIds),
      fetchCustomOrderCounts(supabase, customerIds),
      fetchCustomerTagColors(supabase, orderIds),
      fetchSupervisorCommissionConfigs(supabase),
      fetchShopGroupCommissionModes(supabase, shopGroupIds),
      fetchShopCommissionModes(supabase, shopIds),
      fetchSalespersonCommissionSettings(supabase, salespersonIds),
    ])

  return {
    businessRules,
    orderContext,
    categoryRates,
    customerTags,
    customOrderRates,
    defaultFreightCommissionRate,
    itemRateMap: new Map(itemCommissions.map((row) => [row.business_order_item_id, row.commission_rate])),
    itemAmountMap: new Map(
      itemCommissions
        .filter((row) => row.commission_amount != null)
        .map((row) => [row.business_order_item_id, row.commission_amount as number]),
    ),
    itemBatchMap: new Map(
      itemCommissions
        .filter((row) => row.commission_batch_id != null)
        .map((row) => [row.business_order_item_id, row.commission_batch_id as string]),
    ),
    orderFreightMap: new Map(orderCommissions.map((row) => [row.business_order_id, row])),
    freightClearanceMap: new Map(freightClearances.map((row) => [row.business_order_id, row])),
    tagMap: new Map(customerTags.map((tag) => [tag.tag_color.toLowerCase(), tag])),
    clearanceMap: new Map(clearances.map((row) => [row.business_order_item_id, row])),
    financialLabelMap: new Map(financialLabels.map((row) => [row.product_id, row])),
    customOrderCounts,
    customerTagColors,
    supervisorBySalesperson: new Map(supervisorRates.map((row) => [row.salesperson_id, row])),
    shopGroupModes,
    shopModes,
    salespersonSettings,
  }
}

/** 主管分成配置：只取启用中的师徒对；一个业务员只保留一条（按更新时间取最新）。 */
async function fetchSupervisorCommissionConfigs(
  supabase: SupabaseClient,
): Promise<SupervisorCommissionConfig[]> {
  const { data, error } = await supabase
    .from('finance_supervisor_commission_rates')
    .select(
      'supervisor_id, salesperson_id, mode, rate, supervisor:profiles!supervisor_id(chinese_name, full_name, email)',
    )
    .eq('enabled', true)
    .order('updated_at', { ascending: false })
  if (error) throw new Error(`主管分成配置读取失败：${error.message}`)

  const configs = new Map<string, SupervisorCommissionConfig>()
  for (const row of (data ?? []) as unknown as Array<{
    supervisor_id: string
    salesperson_id: string
    mode: SupervisorCommissionMode
    rate: number | string
    supervisor: Pick<import('@/types').Profile, 'chinese_name' | 'full_name' | 'email'> | null
  }>) {
    if (configs.has(row.salesperson_id)) continue
    configs.set(row.salesperson_id, {
      supervisor_id: row.supervisor_id,
      salesperson_id: row.salesperson_id,
      supervisor_name: displayProfileName(row.supervisor),
      mode: row.mode,
      rate: Number(row.rate),
    })
  }
  return [...configs.values()]
}

/** 店铺分组提成模式；未配置或未分组时按 rule。 */
async function fetchShopGroupCommissionModes(
  supabase: SupabaseClient,
  groupIds: string[],
): Promise<Map<string, ShopGroupCommissionMode>> {
  const modes = new Map<string, ShopGroupCommissionMode>()
  if (groupIds.length === 0) return modes
  const { data, error } = await supabase
    .from('finance_daily_order_shop_groups')
    .select('id, commission_mode')
    .in('id', groupIds)
  if (error) throw new Error(`店铺分组提成模式读取失败：${error.message}`)
  for (const row of (data ?? []) as Array<{ id: string; commission_mode: ShopGroupCommissionMode | null }>) {
    modes.set(row.id, row.commission_mode === 'batch' ? 'batch' : 'rule')
  }
  return modes
}

/** 店铺级提成模式覆盖；未设置时由调用方回退到所属分组。 */
async function fetchShopCommissionModes(
  supabase: SupabaseClient,
  shopIds: string[],
): Promise<Map<string, ShopGroupCommissionMode>> {
  const modes = new Map<string, ShopGroupCommissionMode>()
  if (shopIds.length === 0) return modes
  const { data, error } = await supabase
    .from('finance_daily_order_shops')
    .select('id, commission_mode')
    .in('id', shopIds)
  if (error) throw new Error(`店铺提成模式读取失败：${error.message}`)
  for (const row of (data ?? []) as Array<{ id: string; commission_mode: ShopGroupCommissionMode | null }>) {
    if (row.commission_mode === 'rule' || row.commission_mode === 'batch') {
      modes.set(row.id, row.commission_mode)
    }
  }
  return modes
}

/** 业务员级提成模式；未配置时由调用方回退到店铺/分组。 */
async function fetchSalespersonCommissionSettings(
  supabase: SupabaseClient,
  salespersonIds: string[],
): Promise<Map<string, SalespersonCommissionSetting>> {
  const settings = new Map<string, SalespersonCommissionSetting>()
  if (salespersonIds.length === 0) return settings
  const { data, error } = await supabase
    .from('finance_salesperson_commission_settings')
    .select('salesperson_id, mode, fixed_rate')
    .in('salesperson_id', salespersonIds)
  if (error) throw new Error(`业务员提成方式读取失败：${error.message}`)
  for (const row of (data ?? []) as Array<{
    salesperson_id: string
    mode: SalespersonCommissionMode
    fixed_rate: number | string | null
  }>) {
    settings.set(row.salesperson_id, {
      mode: row.mode,
      fixed_rate: row.fixed_rate == null ? null : Number(row.fixed_rate),
    })
  }
  return settings
}

/** 订单 → 提成明细行；行内金额口径与提成页/汇总页展示完全一致。 */
function buildCommissionRows(
  buildOrders: { order: BusinessDailyLedgerOrder; items: MergedCommissionItems }[],
  ctx: CommissionBuildContext,
): BusinessOrderCommissionRow[] {
  const {
    businessRules,
    orderContext,
    defaultFreightCommissionRate,
    itemRateMap,
    itemAmountMap,
    itemBatchMap,
    orderFreightMap,
    freightClearanceMap,
    tagMap,
    clearanceMap,
    financialLabelMap,
    customOrderCounts,
    customerTagColors,
    supervisorBySalesperson,
    shopGroupModes,
    shopModes,
    salespersonSettings,
  } = ctx
  const builtRows: BusinessOrderCommissionRow[] = []

  for (const { order, items: mergedItems } of buildOrders) {
    const shippingDates = collectBusinessOrderShippingDates(order)
    const salespersonName = displayProfileName(
      order.salesperson,
      order.salesperson_display_name_snapshot ?? order.salesperson_name_snapshot,
    )
    const freight = orderFreightMap.get(order.id)
    const freightClearance = freightClearanceMap.get(order.id)
    const freightClearanceActive =
      freightClearance != null &&
      (freightClearance.status === 'pending' || freightClearance.status === 'confirmed')
    const { shippingTotal, itemById: itemAllocatedById } = businessOrderAllocationBreakdown(order)
    // 合并行内各明细行的金额权重：静态产品实收（缺省按行金额）+ 生效收款分摊，
    // 与台账/利润明细的“实收”同口径，用于合并行提成按明细金额占比再分摊。
    const rawItemById = new Map((order.business_order_items ?? []).map((raw) => [raw.id, raw]))
    const mergedItemWeights = new Map(
      mergedItems.map((merged) => [
        merged.id,
        merged.item_ids.map((id) => {
          const raw = rawItemById.get(id)
          if (!raw) return 0
          const base =
            raw.product_received_amount === null || raw.product_received_amount === undefined
              ? Number(raw.line_amount ?? 0)
              : Number(raw.product_received_amount)
          return round4(base + (itemAllocatedById.get(id) ?? 0))
        }),
      ]),
    )
    const declaredFreightReceived = order.total_shipping_received_amount == null
      ? 0
      : Number(order.total_shipping_received_amount)
    const liveFreightReceived = round4(declaredFreightReceived + shippingTotal)
    const liveFreightCost = freight ? freight.freight_cost : 0

    const commissionCalculable = order.customer_id !== null
    const tagColor = commissionCalculable
      ? customerTagColors.has(order.id)
        ? customerTagColors.get(order.id) ?? null
        : customerTagColorFromOrder(order)
      : null
    const tag = tagColor ? tagMap.get(tagColor.toLowerCase()) ?? null : null
    const customOrderCount = order.customer_id ? customOrderCounts.get(order.customer_id) ?? 0 : 0
    const orderWindow = orderContext.get(order.id)
    const orderRowSpan = mergedItems.length
    // 提成模式优先级：业务员单独设置 > 店铺单独设置 > 店铺分组；整批分摊未分摊时提成为 0。
    // 已提交/已结清但缺少快照的历史行（0173 之前）忽略业务员设置，恢复上线前的店铺/分组口径，
    // 避免新增「不提成 / 固定提点」后倒改历史提成。新结清行有产品与运费快照，不受影响。
    const salespersonId = order.salesperson_id ?? null
    const salespersonSetting = salespersonId ? salespersonSettings.get(salespersonId) ?? null : null
    const groupCommissionMode =
      (order.shop_group_id ? shopGroupModes.get(order.shop_group_id) : null) ?? 'rule'
    const shopCommissionMode = order.shop_id ? shopModes.get(order.shop_id) ?? null : null
    const supervisorConfig = salespersonId ? supervisorBySalesperson.get(salespersonId) ?? null : null
    const supervisorName = supervisorConfig?.supervisor_name ?? null

    mergedItems.forEach((item, index) => {
      const category = item.daily_shipping_category
      // 与台账/成本页展示口径一致：财务维护了产品名称才整套换成财务名+财务编号。
      const displayFinancial =
        category !== 'custom' && item.product_id
          ? financialLabelMap.get(item.product_id)
          : undefined
      // 合并行中任一明细行有结清记录即视为该合并行已结清；多行状态冲突时取 confirmed > pending > rejected。
      const itemClearances = item.item_ids
        .map((id) => clearanceMap.get(id))
        .filter((value): value is ClearanceRow => value !== undefined)
      const clearance = itemClearances.reduce<ClearanceRow | undefined>((acc, current) => {
        if (!acc) return current
        const priority: Record<import('@/types').CommissionClearanceStatus, number> = {
          confirmed: 3,
          pending: 2,
          rejected: 1,
        }
        return priority[current.status] > priority[acc.status] ? current : acc
      }, undefined)
      const activeClearance =
        clearance && (clearance.status === 'pending' || clearance.status === 'confirmed')
          ? clearance
          : null
      const activeClearanceRows = activeClearance
        ? item.item_ids
            .map((id) => clearanceMap.get(id))
            .filter(
              (entry): entry is ClearanceRow =>
                entry != null && (entry.status === 'pending' || entry.status === 'confirmed'),
            )
        : []
      const itemLegacyLocked =
        itemClearances.length === item.item_ids.length &&
        itemClearances.length > 0 &&
        itemClearances.every(
          (entry) =>
            (entry.status === 'pending' || entry.status === 'confirmed') &&
            entry.commission_amount_snapshot == null,
        )
      const itemSalespersonSetting = itemLegacyLocked ? null : salespersonSetting
      const itemCommissionMode: BusinessCommissionMode =
        itemSalespersonSetting?.mode ?? shopCommissionMode ?? groupCommissionMode
      const itemBatchMode = itemCommissionMode === 'batch'
      const itemNoCommissionMode = itemCommissionMode === 'none'
      const itemFixedMode = itemCommissionMode === 'fixed'
      const itemFixedRate = itemFixedMode ? itemSalespersonSetting?.fixed_rate ?? 0 : null
      // 运费结清按订单独立归档；产品结清不再顺带锁定运费。
      // 历史兼容：旧产品结清会为首行写运费提点快照（无成本时写 0）。只有正数快照
      // 才代表运费确实随产品一起结清；快照为 0 视为未结清，避免旧待确认行锁住运费。
      const legacyFreightSnapshot = activeClearanceRows.find(
        (entry) => (entry.freight_commission_rate_snapshot ?? 0) > 0,
      )
      const freightStatus = freightClearanceActive
        ? freightClearance!.status
        : index === 0 && legacyFreightSnapshot
          ? activeClearance?.status ?? null
          : null
      const freightPeriod = freightClearanceActive
        ? freightClearance!.period
        : index === 0 && legacyFreightSnapshot
          ? activeClearance?.period ?? null
          : null
      const freightRateToCny =
        order.currency === 'USD'
          ? freightClearanceActive
            ? freightClearance!.settlement_exchange_rate_to_cny
            : freight?.settlement_exchange_rate_to_cny ?? null
          : 1
      let freightReceived = liveFreightReceived
      let freightCost = liveFreightCost
      let freightRate = liveFreightCost > 0 && !itemNoCommissionMode
        ? freight?.freight_commission_rate ?? defaultFreightCommissionRate
        : 0
      let freightCommission = 0
      if (freightClearanceActive) {
        // 已提交/已结清：展示锁定快照，后续成本或实收变化不改写金额。
        freightReceived = freightClearance!.freight_received_amount
        freightCost = freightClearance!.freight_cost
        freightRate = freightClearance!.freight_commission_rate
        freightCommission = freightClearance!.freight_commission_amount
      } else {
        if (legacyFreightSnapshot) {
          freightRate = legacyFreightSnapshot.freight_commission_rate_snapshot ?? 0
        }
        if (itemNoCommissionMode) freightRate = 0
        const profitCny = freightRateToCny == null
          ? null
          : round4(freightReceived * freightRateToCny - freightCost)
        freightCommission = profitCny == null
          ? 0
          : Math.max(0, round4((profitCny * freightRate) / 100))
      }
      const freightProfit = freightRateToCny == null
        ? round4(freightReceived - freightCost)
        : round4(freightReceived * freightRateToCny - freightCost)
      const overrideRates = item.item_ids
        .map((id) => itemRateMap.get(id))
        .filter((value): value is number => value !== undefined)
      const uniqueOverrides = new Set(overrideRates)
      const overriddenRate =
        overrideRates.length > 0 && uniqueOverrides.size === 1 ? overrideRates[0] : undefined
      const ruleContext: CommissionRuleContext = {
        tagColor: tagColor ? tagColor.toLowerCase() : null,
        shippingCategory: category ?? null,
        customOrderCount: order.customer_id ? customOrderCount : null,
        orderIndex: orderWindow?.orderIndex ?? null,
        tenureMonths: orderWindow?.tenureMonths ?? null,
      }
      const matchedRule =
        commissionCalculable && !itemBatchMode && !itemNoCommissionMode && !itemFixedMode
          ? matchCommissionRule(businessRules, ruleContext)
          : null
      const itemAmounts = item.item_ids.map((id) => itemAmountMap.get(id))
      const batchId =
        item.item_ids.map((id) => itemBatchMap.get(id)).find((id): id is string => Boolean(id)) ?? null
      const hasBatchAmount = itemAmounts.some((amount) => amount != null)
      const productCommissionRateSource: BusinessOrderCommissionRateSource = hasBatchAmount
        ? 'batch_allocation'
        : itemNoCommissionMode
          ? 'salesperson_none'
          : overriddenRate !== undefined && !itemBatchMode
            ? 'override'
            : itemFixedMode
              ? 'salesperson_fixed'
              : matchedRule
                ? legacyRuleSource(matchedRule.rule.legacy_source)
                : 'none'
      const effectiveRate = itemBatchMode || itemNoCommissionMode
        ? 0
        : !commissionCalculable
          ? 0
          : itemFixedMode
            ? overriddenRate ?? itemFixedRate ?? 0
            : overriddenRate ?? matchedRule?.rate ?? 0
      const productReceived = Number(item.product_received_amount)
      const itemAllocationWeights = mergedItemWeights.get(item.id) ?? item.item_ids.map(() => 0)

      // 结清记录里的金额快照优先，保证已提交/已结清的历史不被后续规则或分摊调整改写；
      // 已驳回记录重新提交时按当前设置重算，不再沿用旧快照。
      const snapshotAmounts = activeClearanceRows
        .map((entry) => entry.commission_amount_snapshot)
        .filter((amount): amount is number => amount != null)
      const productCommission =
        snapshotAmounts.length === item.item_ids.length && snapshotAmounts.length > 0
          ? round4(snapshotAmounts.reduce((sum, amount) => sum + amount, 0))
          : hasBatchAmount
            ? round4(itemAmounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0))
            : itemNoCommissionMode
              ? 0
              : round4((productReceived * effectiveRate) / 100)

      // 主管分成：结清快照优先；已提交/已结清但没有主管快照的记录保持无主管，
      // 避免事后新增师徒对把旧订单追认为主管分成。未结清时才按当前配置预览。
      const supervisorSnapshot = activeClearanceRows.find((entry) => entry.supervisor_id !== null)
      const configSupervisor = activeClearance ? null : supervisorConfig
      const supervisorId = supervisorSnapshot?.supervisor_id ?? configSupervisor?.supervisor_id ?? null
      const supervisorMode = supervisorSnapshot?.supervisor_mode ?? configSupervisor?.mode ?? null
      const supervisorRate = supervisorSnapshot?.supervisor_rate ?? configSupervisor?.rate ?? 0
      const snapshotSupervisorAmounts = activeClearanceRows
        .map((entry) => entry.supervisor_amount)
        .filter((amount): amount is number => amount != null)
      const supervisorAmount = supervisorMode
        ? snapshotSupervisorAmounts.length === item.item_ids.length
          ? round4(snapshotSupervisorAmounts.reduce((sum, amount) => sum + amount, 0))
          : round4((productCommission * supervisorRate) / 100)
        : 0
      const salespersonCommissionAmount =
        supervisorMode === 'split'
          ? round4(productCommission - supervisorAmount)
          : productCommission
      const representativeItemId = item.item_ids[0] ?? order.id

      builtRows.push({
        order_id: order.id,
        item_id: representativeItemId,
        item_ids: item.item_ids,
        item_amounts: itemAllocationWeights,
        order_date: order.order_date,
        shipping_dates: shippingDates,
        shop_name: order.shop_name_snapshot,
        shop_group_name: order.shop_group_name_snapshot,
        salesperson_id: salespersonId,
        salesperson_name: salespersonName,
        commission_mode: itemCommissionMode,
        order_number: order.order_number,
        external_order_number: order.external_order_number,
        customer_name: commissionCalculable ? customerNameFromSnapshot(order.customer_snapshot) : null,
        commission_calculable: commissionCalculable,
        customer_tag_color: tagColor,
        customer_tag_label: tag ? tag.label : null,
        custom_order_count: customOrderCount,
        shipping_category: category,
        product_name: displayFinancial?.product_name ?? item.name_snapshot ?? '—',
        product_sku: displayFinancial?.product_name
          ? displayFinancial.financial_number || item.sku_snapshot || ''
          : item.sku_snapshot ?? '',
        image_url: item.image_url_snapshot,
        quantity: Number(item.quantity),
        unit_price: Number(item.unit_price),
        product_received_amount: productReceived,
        currency: order.currency,
        order_total_amount: Number(order.total_amount),
        product_commission_rate: effectiveRate,
        product_commission_rate_source: productCommissionRateSource,
        product_commission_rate_overridden: overriddenRate !== undefined,
        product_commission_rule_name: matchedRule ? matchedRule.rule.name : null,
        category_default_rate:
          matchedRule?.rule.legacy_source === 'category' ? matchedRule.rate : null,
        custom_order_count_rate:
          matchedRule?.rule.legacy_source === 'custom_tier' ? matchedRule.rate : null,
        product_commission_amount: productCommission,
        product_commission_amount_source: hasBatchAmount ? 'batch' : 'rate',
        commission_batch_id: batchId,
        supervisor_id: supervisorId,
        supervisor_name: supervisorId
          ? supervisorConfig?.supervisor_id === supervisorId
            ? supervisorName
            : '主管'
          : null,
        supervisor_mode: supervisorMode,
        supervisor_rate: supervisorRate,
        supervisor_amount: supervisorAmount,
        salesperson_commission_amount: salespersonCommissionAmount,
        freight_received_amount: freightReceived,
        freight_cost: freightCost,
        freight_cost_source: freight?.freight_cost_source ?? 'manual',
        freight_profit: freightProfit,
        freight_commission_rate: freightRate,
        freight_commission_amount: freightCommission,
        settlement_exchange_rate_to_cny:
          order.currency === 'USD'
            ? freightRateToCny ?? freight?.settlement_exchange_rate_to_cny ?? null
            : freight?.settlement_exchange_rate_to_cny ?? null,
        is_order_lead_row: index === 0,
        order_row_span: orderRowSpan,
        clearance_status: clearance?.status ?? null,
        clearance_period: clearance?.period ?? null,
        freight_clearance_status: freightStatus,
        freight_clearance_period: freightPeriod,
      })
    })
  }

  return builtRows
}

/**
 * 按给定订单构建提成行（提成规则、整批分摊、主管分成同一口径）。
 * 用于提交结清时快照产品提成与主管分成，避免页面与服务器各算一套。
 */
export async function buildCommissionRowsForOrders(
  supabase: SupabaseClient,
  orders: BusinessDailyLedgerOrder[],
): Promise<BusinessOrderCommissionRow[]> {
  const eligibleOrders = orders
    .map((order) => ({ order, items: filterMergedItemsByCategoryCompletion(order) }))
    .filter((entry) => !entry.order.voided_at && entry.items.length > 0)
  if (eligibleOrders.length === 0) return []
  const ctx = await loadCommissionContext(
    supabase,
    eligibleOrders.map(({ order }) => order),
  )
  return buildCommissionRows(eligibleOrders, ctx)
}

/** 按指定产品明细行反查提成行；整批分摊只作用于已勾选的显式行。 */
export async function fetchCommissionRowsForItemIds(
  supabase: SupabaseClient,
  itemIds: string[],
): Promise<BusinessOrderCommissionRow[]> {
  if (itemIds.length === 0) return []
  const wantedItems = new Set(itemIds)
  const orderIds = new Set<string>()
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, order_id')
      .in('id', chunk)
    if (error) throw new Error(`订单明细行读取失败：${error.message}`)
    for (const row of (data ?? []) as Array<{ id: string; order_id: string }>) {
      if (wantedItems.has(row.id)) orderIds.add(row.order_id)
    }
  }
  if (orderIds.size === 0) return []

  const orders: BusinessDailyLedgerOrder[] = []
  for (const chunk of chunkIds([...orderIds])) {
    const { data, error } = await supabase
      .from('business_orders')
      .select(COMMISSION_ORDER_SELECT)
      .in('id', chunk)
      .is('voided_at', null)
    if (error) throw new Error(`提成订单读取失败：${error.message}`)
    orders.push(...((data ?? []) as unknown as BusinessDailyLedgerOrder[]))
  }

  const rows = await buildCommissionRowsForOrders(supabase, orders)
  return rows.filter((row) => row.item_ids.some((id) => wantedItems.has(id)))
}

/** 提成整批分摊批次列表（财务设置/撤销入口）。 */
export async function fetchCommissionBatches(
  supabase: SupabaseClient,
  limit = 20,
): Promise<Array<{
  id: string
  currency: string
  base: 'product_received' | 'order_total'
  total_amount: number
  order_count: number
  item_count: number
  note: string | null
  status: 'active' | 'revoked'
  created_at: string
  creator_name: string
}>> {
  const { data, error } = await supabase
    .from('finance_commission_batches')
    .select(
      'id, currency, base, total_amount, order_count, item_count, note, status, created_at, creator:profiles!created_by(chinese_name, full_name, email)',
    )
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`整批分摊记录读取失败：${error.message}`)
  return ((data ?? []) as unknown as Array<{
    id: string
    currency: string
    base: 'product_received' | 'order_total'
    total_amount: number | string
    order_count: number | string
    item_count: number | string
    note: string | null
    status: 'active' | 'revoked'
    created_at: string
    creator: Pick<import('@/types').Profile, 'chinese_name' | 'full_name' | 'email'> | null
  }>).map((row) => ({
    id: row.id,
    currency: row.currency,
    base: row.base,
    total_amount: Number(row.total_amount),
    order_count: Number(row.order_count),
    item_count: Number(row.item_count),
    note: row.note,
    status: row.status,
    created_at: row.created_at,
    creator_name: displayProfileName(row.creator),
  }))
}

export async function fetchBusinessOrderCommissions(
  supabase: SupabaseClient,
  filters: BusinessOrderCommissionFilters,
  page = 1,
  pageSize = COMMISSION_PAGE_SIZE,
  scope: 'pending' | 'settled' = 'pending',
  includeSummary = false,
  /** 是否把主管分成按主管单独归集为收益人行（财务已结清总览用）。 */
  includeSupervisorShares = false,
): Promise<{
  rows: BusinessOrderCommissionRow[]
  /** 仅在 includeSummary 时返回：全量已结清行的服务端汇总，不再把明细行整体下发给浏览器。 */
  summary?: CommissionSummaryTotal[]
  totalCount: number
  /** 当前筛选范围内仍有运费提成待结清的订单数（不受 freightOnly 影响）。 */
  freightPendingCount: number
  /** 业务线提成规则（按 priority 升序），供规则设置界面回填。 */
  commissionRules: CommissionRule[]
  categoryRates: CommissionCategoryRate[]
  customerTags: CustomerCommissionTag[]
  customOrderRates: CustomerCustomOrderCommissionRate[]
  defaultFreightCommissionRate: number
}> {
  // 已结清页的日期筛选是结清日期，旧链接里残留的发货日期不能再暗中生效。
  const effectiveFilters =
    scope === 'settled'
      ? { ...filters, shippingDateFrom: undefined, shippingDateTo: undefined }
      : filters
  // 第一波：订单主查询先行；结清记录覆盖全部命中订单用于待结/已结范围判定。
  const allOrders = await fetchMatchingOrders(supabase, effectiveFilters)
  const allItemIds = allOrders.flatMap((order) =>
    (order.business_order_items ?? []).map((item) => item.id),
  )
  const allOrderIds = allOrders.map((order) => order.id)
  const [allClearances, allFreightClearances, allOrderCommissions, defaultFreightRate] =
    await Promise.all([
      fetchCommissionClearancesFor(supabase, allItemIds),
      fetchFreightClearancesFor(supabase, allOrderIds),
      fetchOrderCommissionsFor(supabase, allOrderIds),
      fetchDefaultFreightCommissionRate(supabase),
    ])
  const clearanceMap = new Map(allClearances.map((row) => [row.business_order_item_id, row]))
  const freightClearanceMapAll = new Map(
    allFreightClearances.map((row) => [row.business_order_id, row]),
  )
  const orderCommissionMapAll = new Map(
    allOrderCommissions.map((row) => [row.business_order_id, row]),
  )
  // 先按提成展示口径筛出可推送的订单（存在收齐且已发货的产品行），
  // 运费待结清订单数只统计这些订单，避免把列表里不会出现的订单算进徽标。
  const eligibleOrders = allOrders
    .map((order) => ({
      order,
      items: filterMergedItemsByCategoryCompletion(order),
    }))
    .filter((entry) => !entry.order.voided_at && entry.items.length > 0)
  const countSalespersonSettings = await fetchSalespersonCommissionSettings(
    supabase,
    [
      ...new Set(
        eligibleOrders
          .map(({ order }) => order.salesperson_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ],
  )
  const hasFreightCommission = new Set<string>()
  for (const { order } of eligibleOrders) {
    // 无客户或已作废订单不进入提成口径，也不该出现在「运费待结清」筛选里。
    if (order.voided_at || !order.customer_id) continue
    // 业务员设为不提成时与行内计算一致：运费提点按 0 处理，不计入待结清数量。
    if (
      order.salesperson_id &&
      countSalespersonSettings.get(order.salesperson_id)?.mode === 'none'
    ) {
      continue
    }
    const freight = orderCommissionMapAll.get(order.id)
    const cost = freight?.freight_cost ?? 0
    if (cost <= 0) continue
    const rate = freight?.freight_commission_rate ?? defaultFreightRate
    const { shippingTotal } = businessOrderAllocationBreakdown(order)
    const received = round4(
      Number(order.total_shipping_received_amount ?? 0) + shippingTotal,
    )
    const exchangeRate = order.currency === 'USD'
      ? freight?.settlement_exchange_rate_to_cny ?? null
      : 1
    if (exchangeRate == null) continue
    const profit = round4(received * exchangeRate - cost)
    if (profit > 0 && round4((profit * rate) / 100) > 0) {
      hasFreightCommission.add(order.id)
    }
  }
  const freightPendingOrderIds = new Set(
    [...hasFreightCommission].filter(
      (orderId) => freightClearanceMapAll.get(orderId)?.status !== 'confirmed',
    ),
  )
  const freightPendingCount = freightPendingOrderIds.size

  const freightFilteredOrders =
    scope === 'pending' && filters.freightOnly
      ? eligibleOrders.filter(({ order }) => freightPendingOrderIds.has(order.id))
      : eligibleOrders
  // 结清日期按结清归属月过滤；产品与运费各自归属月，任一命中即保留。
  const clearanceScopedOrders =
    scope === 'settled' && (filters.clearanceDateFrom || filters.clearanceDateTo)
      ? freightFilteredOrders.filter(({ order, items }) =>
          matchesClearancePeriodRange(
            [
              ...items.flatMap((item) =>
                item.item_ids.map((id) => clearanceMap.get(id)?.period),
              ),
              freightClearanceMapAll.get(order.id)?.period,
            ],
            filters.clearanceDateFrom,
            filters.clearanceDateTo,
          ),
        )
      : freightFilteredOrders
  // 已结清页按产品行或运费任一结清归档；部分结清的订单仍只展示已结清部分。
  const scopedOrders = clearanceScopedOrders.filter(({ order, items }) => {
    const settledRows = items.filter(
      (item) =>
        item.item_ids.length > 0 &&
        item.item_ids.every((id) => clearanceMap.get(id)?.status === 'confirmed'),
    )
    const freightConfirmed = freightClearanceMapAll.get(order.id)?.status === 'confirmed'
    return scope === 'settled'
      ? settledRows.length > 0 || freightConfirmed
      : settledRows.length < items.length || freightPendingOrderIds.has(order.id)
  })
  const offset = (page - 1) * pageSize
  const pagedOrders = scopedOrders.slice(offset, offset + pageSize)
  const buildOrders = includeSummary ? scopedOrders : pagedOrders

  const ctx = await loadCommissionContext(
    supabase,
    buildOrders.map(({ order }) => order),
  )
  const builtRows = buildCommissionRows(buildOrders, ctx)
  // 已结清范围只下发已确认结清的行，未结清行不会出现在归档明细与导出中。
  const visibleRows =
    scope === 'settled'
      ? builtRows.filter(
          (row) =>
            row.clearance_status === 'confirmed' ||
            (row.is_order_lead_row && row.freight_clearance_status === 'confirmed'),
        )
      : builtRows
  // 汇总需要全量已结清行；明细则按订单分页，避免把同一订单拆到两页导致页内运费合计遗漏。
  const pageOrderIds = includeSummary
    ? new Set(pagedOrders.map(({ order }) => order.id))
    : null
  const pageRows = pageOrderIds
    ? visibleRows.filter((row) => pageOrderIds.has(row.order_id))
    : visibleRows

  return {
    rows: pageRows,
    summary: includeSummary
      ? summarizeCommissionByPeriod(visibleRows, { includeSupervisorShares })
      : undefined,
    totalCount: scopedOrders.length,
    freightPendingCount,
    commissionRules: ctx.businessRules,
    categoryRates: ctx.categoryRates,
    customerTags: ctx.customerTags,
    customOrderRates: ctx.customOrderRates,
    defaultFreightCommissionRate: ctx.defaultFreightCommissionRate,
  }
}

/**
 * 拉取筛选范围内全部合格订单的提成产品行（不分页、不按结清状态过滤）。
 * 运营提成按「订单 × 运营人」聚合产品实收，需要一次性拿到同一批筛选口径下的全部行。
 */
export async function fetchEligibleCommissionRows(
  supabase: SupabaseClient,
  filters: BusinessOrderCommissionFilters,
): Promise<BusinessOrderCommissionRow[]> {
  const allOrders = await fetchMatchingOrders(supabase, filters)
  const eligibleOrders = allOrders
    .map((order) => ({ order, items: filterMergedItemsByCategoryCompletion(order) }))
    .filter((entry) => !entry.order.voided_at && entry.items.length > 0)
  if (eligibleOrders.length === 0) return []
  const ctx = await loadCommissionContext(
    supabase,
    eligibleOrders.map(({ order }) => order),
  )
  return buildCommissionRows(eligibleOrders, ctx)
}

/**
 * 按业务员汇总某月「已确认结清」的提成总额（CNY），供工资表自动匹配提成。
 * 金额口径与已结清提成总览一致：产品提成按结清行折算，运费提成只计订单首行；
 * 美元订单缺结清汇率时跳过（与汇总页「未计入」提示同口径）。
 */
export async function fetchConfirmedCommissionBySalesperson(
  supabase: SupabaseClient,
  month: string,
): Promise<Map<string, number>> {
  const period = `${month}-01`
  const [itemClearanceResult, freightClearanceResult] = await Promise.all([
    supabase
      .from('finance_business_order_item_commission_clearances')
      .select('business_order_item_id, supervisor_id, supervisor_mode, supervisor_amount')
      .eq('status', 'confirmed')
      .eq('period', period),
    supabase
      .from('finance_business_order_commission_freight_clearances')
      .select('business_order_id')
      .eq('status', 'confirmed')
      .eq('period', period),
  ])
  if (itemClearanceResult.error) {
    throw new Error(`提成结清记录读取失败：${itemClearanceResult.error.message}`)
  }
  if (freightClearanceResult.error) {
    throw new Error(`运费提成结清记录读取失败：${freightClearanceResult.error.message}`)
  }
  const itemIds = [
    ...new Set(
      (itemClearanceResult.data ?? []).map((row) => row.business_order_item_id as string),
    ),
  ]
  const freightOrderIds = new Set(
    (freightClearanceResult.data ?? []).map((row) => row.business_order_id as string),
  )
  if (itemIds.length === 0 && freightOrderIds.size === 0) return new Map()

  const orderIds = new Set<string>(freightOrderIds)
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, order_id')
      .in('id', chunk)
    if (error) throw new Error(`提成订单明细读取失败：${error.message}`)
    for (const row of (data ?? []) as Array<{ id: string; order_id: string }>) {
      orderIds.add(row.order_id)
    }
  }
  if (orderIds.size === 0) return new Map()

  const orders: BusinessDailyLedgerOrder[] = []
  for (const chunk of chunkIds([...orderIds])) {
    const { data, error } = await supabase
      .from('business_orders')
      .select(COMMISSION_ORDER_SELECT)
      .in('id', chunk)
      .is('voided_at', null)
    if (error) throw new Error(`提成订单读取失败：${error.message}`)
    orders.push(...((data ?? []) as unknown as BusinessDailyLedgerOrder[]))
  }

  const ctx = await loadCommissionContext(supabase, orders)
  const eligibleOrders = orders
    .map((order) => ({ order, items: filterMergedItemsByCategoryCompletion(order) }))
    .filter((entry) => entry.items.length > 0)
  const rows = buildCommissionRows(eligibleOrders, ctx)

  const salespersonByOrderId = new Map(
    orders.map((order) => [order.id, order.salesperson_id ?? order.salesperson?.id ?? null]),
  )
  const totals = new Map<string, number>()
  for (const row of rows) {
    const rate = row.currency === 'USD' ? row.settlement_exchange_rate_to_cny : 1
    const productSettled =
      row.clearance_status === 'confirmed' && row.clearance_period === month
    const freightSettled =
      row.is_order_lead_row &&
      row.freight_clearance_status === 'confirmed' &&
      row.freight_clearance_period === month
    if (!productSettled && !freightSettled) continue
    const salespersonId = salespersonByOrderId.get(row.order_id)
    if (salespersonId) {
      if (productSettled && rate != null) {
        // split 用业务员实得快照扣掉主管分成；extra 业务员保持全额提成。
        const baseAmount =
          row.supervisor_mode === 'split'
            ? row.salesperson_commission_amount
            : row.product_commission_amount
        totals.set(salespersonId, (totals.get(salespersonId) ?? 0) + baseAmount * rate)
      }
      if (freightSettled) {
        // 运费结清快照本身就是人民币金额，不再乘汇率。
        totals.set(
          salespersonId,
          (totals.get(salespersonId) ?? 0) + row.freight_commission_amount,
        )
      }
    }
    // 主管分成跟随产品结清归属月；运费提成不参与主管分成。
    if (productSettled && rate != null && row.supervisor_id && row.supervisor_amount > 0) {
      totals.set(
        row.supervisor_id,
        (totals.get(row.supervisor_id) ?? 0) + row.supervisor_amount * rate,
      )
    }
  }
  // 与结清提成总览同口径：明细先裸加总，最后按人一次四舍五入，避免逐行累加漂移
  return new Map([...totals].map(([id, total]) => [id, round4(total)]))
}

/**
 * 主管在「我的提成」查看下属订单分成：直接读结清快照，待确认的记录也展示以便预告。
 * 走 security definer RPC，以 supervisor_id 快照鉴权，不依赖组织架构与订单 RLS，
 * 删除师徒配置后历史分成仍可见。
 */
export async function fetchSupervisorCommissionShares(
  supabase: SupabaseClient,
): Promise<SupervisorCommissionShareRow[]> {
  const { data, error } = await supabase.rpc('list_my_supervisor_commission_shares')
  if (error) throw new Error(`主管分成读取失败：${error.message}`)

  return ((data ?? []) as Array<{
    business_order_item_id: string
    period: string
    status: import('@/types').CommissionClearanceStatus
    supervisor_mode: SupervisorCommissionMode
    supervisor_rate: number | string
    supervisor_amount: number | string
    commission_amount_snapshot: number | string | null
    product_name: string
    order_id: string
    order_number: string
    order_date: string
    currency: string | null
    salesperson_name: string
  }>).map((row) => ({
    item_id: row.business_order_item_id,
    order_id: row.order_id,
    order_number: row.order_number,
    order_date: row.order_date,
    salesperson_name: row.salesperson_name,
    product_name: row.product_name,
    period: row.period.slice(0, 7),
    currency: row.currency,
    commission_amount: Number(row.commission_amount_snapshot ?? 0),
    supervisor_mode: row.supervisor_mode,
    supervisor_rate: Number(row.supervisor_rate),
    supervisor_amount: Number(row.supervisor_amount),
    status: row.status,
  }))
}

/** 主管分成配置（财务设置页）。 */
export async function fetchSupervisorCommissionRates(
  supabase: SupabaseClient,
): Promise<Array<{
  id: string
  supervisor_id: string
  salesperson_id: string
  mode: SupervisorCommissionMode
  rate: number
  enabled: boolean
  note: string | null
  supervisor_name: string
  salesperson_name: string
}>> {
  const { data, error } = await supabase
    .from('finance_supervisor_commission_rates')
    .select(
      'id, supervisor_id, salesperson_id, mode, rate, enabled, note, supervisor:profiles!supervisor_id(chinese_name, full_name, email), salesperson:profiles!salesperson_id(chinese_name, full_name, email)',
    )
    .order('created_at', { ascending: true })
  if (error) throw new Error(`主管分成配置读取失败：${error.message}`)

  return ((data ?? []) as unknown as Array<{
    id: string
    supervisor_id: string
    salesperson_id: string
    mode: SupervisorCommissionMode
    rate: number | string
    enabled: boolean
    note: string | null
    supervisor: Pick<import('@/types').Profile, 'chinese_name' | 'full_name' | 'email'> | null
    salesperson: Pick<import('@/types').Profile, 'chinese_name' | 'full_name' | 'email'> | null
  }>).map((row) => ({
    id: row.id,
    supervisor_id: row.supervisor_id,
    salesperson_id: row.salesperson_id,
    mode: row.mode,
    rate: Number(row.rate),
    enabled: row.enabled,
    note: row.note,
    supervisor_name: displayProfileName(row.supervisor),
    salesperson_name: displayProfileName(row.salesperson),
  }))
}

const ATTENTION_TTL_MS = 30_000
const attentionCache = new Map<string, { count: number; expiresAt: number }>()

/**
 * 财务侧边栏角标：按人缓存 30 秒，避免每次页内导航都为角标重算上千单提成。
 * 角标短暂滞后不影响操作，进入提成页读取的仍是实时数据。
 */
export async function fetchCommissionAttentionCount(
  supabase: SupabaseClient,
  profileId: string,
): Promise<number> {
  const cached = attentionCache.get(profileId)
  if (cached && cached.expiresAt > Date.now()) return cached.count

  const { rows } = await fetchBusinessOrderCommissions(
    supabase,
    { ...parseBusinessOrderCommissionFilters({}), salespeople: [profileId] },
    1,
    1000,
  )
  const productPending = rows.filter((row) => row.clearance_status === 'pending').length
  const freightPending = new Set(
    rows
      .filter(
        (row) =>
          row.is_order_lead_row &&
          row.freight_clearance_status === 'pending',
      )
      .map((row) => row.order_id),
  ).size
  const count = productPending + freightPending
  attentionCache.set(profileId, { count, expiresAt: Date.now() + ATTENTION_TTL_MS })
  return count
}
