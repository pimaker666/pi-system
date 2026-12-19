import type { SupabaseClient } from '@supabase/supabase-js'
import {
  resolveProductDisplay,
  type ProductFinancialLabel,
} from '@/lib/business-order-financials'
import { fetchProductFinancialLabelsCached } from '@/lib/business-order-financials-server'
import { customerNameFromSnapshot } from '@/lib/customer-snapshot'
import {
  SETTLED_MULTI_DIMENSIONS,
  summarizeSettledOrders,
  sumActiveItemAllocations,
  settledItemStaticReceived,
  type SettledMultiDimension,
  type SettledMultiDimensions,
  type SettledOrderSummary,
} from '@/lib/settled-order-summary'
import { displayProfileName } from '@/lib/utils'
import type {
  BusinessOrderItemSourceType,
  CurrencyCode,
  DailyOrderShippingCategory,
  SettledOrderRow,
} from '@/types'

const PAGE_SIZE = 1000
/** Kong 网关 URL 有硬上限，按 id 批量查询每批最多 100 个 UUID。 */
const ID_BATCH_SIZE = 100

const SHIPPING_CATEGORIES: DailyOrderShippingCategory[] = [
  'stock',
  'sample',
  'custom_sample',
  'custom',
  'purchase',
]

interface ProfileSnapshot {
  id: string
  chinese_name: string | null
  full_name: string | null
  email: string | null
}

interface SettlementQueryRow {
  business_order_item_id: string
  period: string
  unit_cost: number | string | null
  quantity: number | string
  settled_at: string
  settled_by_profile: ProfileSnapshot | null
  item: {
    id: string
    name_snapshot: string | null
    sku_snapshot: string | null
    product_id: string | null
    custom_product_id: string | null
    source_type: BusinessOrderItemSourceType
    daily_shipping_category: DailyOrderShippingCategory | null
    product_received_amount: number | string | null
    line_amount: number | string | null
    order: {
      id: string
      order_number: string
      external_order_number: string | null
      daily_shipping_number: string | null
      order_date: string
      currency: CurrencyCode
      exchange_rate_to_cny: number | string | null
      status: string
      closed_at: string | null
      voided_at: string | null
      shop_name_snapshot: string | null
      shop_group_name_snapshot: string | null
      customer_snapshot: unknown
      customer: { country: string | null } | null
      salesperson_name_snapshot: string | null
      salesperson_display_name_snapshot: string | null
      salesperson: ProfileSnapshot | null
      business_order_payment_allocations: {
        order_item_id: string | null
        allocation_target: string
        amount: number | string
        voided_at: string | null
        transfer: { voided_at: string | null } | null
      }[]
    } | null
  } | null
}

const SELECT = `
  business_order_item_id,
  period,
  unit_cost,
  quantity,
  settled_at,
  settled_by_profile:profiles!settled_by(id, chinese_name, full_name, email),
  item:business_order_items!inner(
    id, name_snapshot, sku_snapshot, product_id, custom_product_id, source_type, daily_shipping_category,
    product_received_amount,
    line_amount,
    order:business_orders!inner(
      id, order_number, external_order_number, daily_shipping_number, order_date, currency, exchange_rate_to_cny,
      status, closed_at, voided_at,
      shop_name_snapshot, shop_group_name_snapshot, customer_snapshot,
      customer:customers!customer_id(country),
      salesperson_name_snapshot, salesperson_display_name_snapshot,
      salesperson:profiles!salesperson_id(id, chinese_name, full_name, email),
      business_order_payment_allocations(
        order_item_id, allocation_target, amount, voided_at,
        transfer:business_customer_transfers(voided_at)
      )
    )
  )
`

export interface SettledOrderFilters {
  /** 兼容旧链接：单个结算年月。 */
  period: string | null
  periodFrom: string | null
  periodTo: string | null
  /** 多选；空数组表示全部。 */
  shop: string[]
  salesperson: string[]
  category: DailyOrderShippingCategory[]
  q: string
}

function parsePeriod(value: string | string[] | undefined): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}$/.test(value) ? value : null
}

/** 兼容单值旧链接与重复参数（?shop=A&shop=B），去空、去重。 */
function parseStringList(value: string | string[] | undefined): string[] {
  const values = Array.isArray(value) ? value : value == null ? [] : [value]
  return [...new Set(values.map((item) => item.trim()).filter(Boolean))]
}

export function parseSettledOrderFilters(
  searchParams: Record<string, string | string[] | undefined>,
): SettledOrderFilters {
  const period = parsePeriod(searchParams.period)
  let periodFrom = parsePeriod(searchParams.periodFrom)
  let periodTo = parsePeriod(searchParams.periodTo)
  if (period) {
    periodFrom = period
    periodTo = period
  }
  if (periodFrom && periodTo && periodFrom > periodTo) {
    ;[periodFrom, periodTo] = [periodTo, periodFrom]
  }
  const rawQ = searchParams.q
  const q = (typeof rawQ === 'string' ? rawQ : '').trim()
  const shop = parseStringList(searchParams.shop)
  const salesperson = parseStringList(searchParams.salesperson)
  const category = parseStringList(searchParams.category).filter(
    (value): value is DailyOrderShippingCategory =>
      (SHIPPING_CATEGORIES as string[]).includes(value),
  )
  return {
    period,
    periodFrom,
    periodTo,
    shop,
    salesperson,
    category,
    q,
  }
}

const MULTI_DIMENSION_KEYS = SETTLED_MULTI_DIMENSIONS.map((item) => item.key)

function parseDimensionValue(value: string | string[] | undefined): SettledMultiDimension | null {
  const scalar = Array.isArray(value) ? value[0] : value
  return scalar && (MULTI_DIMENSION_KEYS as string[]).includes(scalar)
    ? (scalar as SettledMultiDimension)
    : null
}

/** 多维总览维度：第一层默认店铺；第二、三层可选，重复维度自动清空。 */
export function parseSettledMultiDimensions(
  searchParams: Record<string, string | string[] | undefined>,
): SettledMultiDimensions {
  const first = parseDimensionValue(searchParams.dimension1) ?? 'shop'
  const secondCandidate = parseDimensionValue(searchParams.dimension2)
  const thirdCandidate = parseDimensionValue(searchParams.dimension3)
  const second = secondCandidate && secondCandidate !== first ? secondCandidate : null
  const third =
    second && thirdCandidate && thirdCandidate !== first && thirdCandidate !== second
      ? thirdCandidate
      : null
  return [first, second, third]
}

export interface SettledOrderFilterOptions {
  shops: string[]
  salespeople: string[]
}

export interface SettledOrdersResult {
  periods: string[]
  rows: SettledOrderRow[]
  options: SettledOrderFilterOptions
  summary: SettledOrderSummary
}

/**
 * 已结算订单归档：年月区间在数据库过滤，店铺/业务员/发货分类/关键字仍在内存执行。
 * 汇总口径见 settled-order-summary：金额只统计可折算人民币且成本大于 0 的产品行。
 * 产品名称/编码按每日订单口径解析财务标签：财务维护了产品名称时优先展示，
 * 同时保留英文快照名 product_name_snapshot 供页面二次展示。
 */
export async function fetchSettledOrders(
  supabase: SupabaseClient,
  filters: SettledOrderFilters,
): Promise<SettledOrdersResult> {
  const keyword = filters.q.toLocaleLowerCase()

  const periodsPromise = (async () => {
    const periods = new Set<string>()
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from('finance_business_order_item_settlements')
        .select('period')
        .order('period', { ascending: false })
        .range(from, from + PAGE_SIZE - 1)
      if (error) throw new Error(`已结算年月读取失败：${error.message}`)
      const page = (data ?? []) as { period: string }[]
      for (const record of page) periods.add(String(record.period).slice(0, 7))
      if (page.length < PAGE_SIZE) break
    }
    return [...periods].sort((a, b) => (a < b ? 1 : -1))
  })()
  // 行列表先报错时函数会提前退出，这里兜住年月查询的 rejection，避免未处理异常。
  periodsPromise.catch(() => {})

  type SettlementItem = NonNullable<SettlementQueryRow['item']>
  type SettlementOrder = NonNullable<SettlementItem['order']>
  const pending: Array<{
    record: SettlementQueryRow
    item: SettlementItem
    order: SettlementOrder
  }> = []

  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase
      .from('finance_business_order_item_settlements')
      .select(SELECT)
      .order('period', { ascending: false })
      .order('settled_at', { ascending: false })
    if (filters.periodFrom) query = query.gte('period', `${filters.periodFrom}-01`)
    if (filters.periodTo) query = query.lte('period', `${filters.periodTo}-01`)
    const { data, error } = await query.range(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(`已结算订单读取失败：${error.message}`)
    const page = (data ?? []) as unknown as SettlementQueryRow[]

    for (const record of page) {
      const item = record.item
      const order = item?.order
      if (!item || !order || order.voided_at) continue
      pending.push({ record, item, order })
    }

    if (page.length < PAGE_SIZE) break
  }

  const hasLinkedProducts = pending.some(
    ({ item }) => item.source_type !== 'custom' && item.product_id,
  )
  const labelsPromise: Promise<Map<string, ProductFinancialLabel>> = hasLinkedProducts
    ? fetchProductFinancialLabelsCached(supabase)
    : Promise.resolve(new Map<string, ProductFinancialLabel>())

  // 产品品类与业绩页口径一致：普通产品取 products.group_id，
  // 定制产品取该定制产品最新版本（version_no 最大）的 product_group_id。
  const productGroupByProduct = new Map<string, string | null>()
  const latestGroupByCustomProduct = new Map<string, string | null>()
  const groupNameById = new Map<string, string>()
  const productIds = [
    ...new Set(
      pending
        .map(({ item }) => item.product_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const customProductIds = [
    ...new Set(
      pending
        .map(({ item }) => item.custom_product_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const groupsPromise = (async () => {
    for (let offset = 0; offset < productIds.length; offset += ID_BATCH_SIZE) {
      const { data, error } = await supabase
        .from('products')
        .select('id, group_id')
        .in('id', productIds.slice(offset, offset + ID_BATCH_SIZE))
      if (error) throw new Error(`产品品类读取失败：${error.message}`)
      for (const product of (data ?? []) as { id: string; group_id: string | null }[]) {
        productGroupByProduct.set(product.id, product.group_id ?? null)
      }
    }
    for (let offset = 0; offset < customProductIds.length; offset += ID_BATCH_SIZE) {
      const batch = customProductIds.slice(offset, offset + ID_BATCH_SIZE)
      const seen = new Set<string>()
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data, error } = await supabase
          .from('business_custom_product_versions')
          .select('custom_product_id, product_group_id, version_no')
          .in('custom_product_id', batch)
          .order('version_no', { ascending: false })
          .range(from, from + PAGE_SIZE - 1)
        if (error) throw new Error(`定制产品品类读取失败：${error.message}`)
        const page = (data ?? []) as {
          custom_product_id: string
          product_group_id: string | null
          version_no: number
        }[]
        for (const version of page) {
          if (seen.has(version.custom_product_id)) continue
          seen.add(version.custom_product_id)
          latestGroupByCustomProduct.set(
            version.custom_product_id,
            version.product_group_id ?? null,
          )
        }
        if (page.length < PAGE_SIZE || seen.size >= batch.length) break
      }
    }
    const groupIds = [
      ...new Set(
        [...productGroupByProduct.values(), ...latestGroupByCustomProduct.values()].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ]
    for (let offset = 0; offset < groupIds.length; offset += ID_BATCH_SIZE) {
      const { data, error } = await supabase
        .from('product_groups')
        .select('id, name')
        .in('id', groupIds.slice(offset, offset + ID_BATCH_SIZE))
      if (error) throw new Error(`产品品类名称读取失败：${error.message}`)
      for (const group of (data ?? []) as { id: string; name: string | null }[]) {
        if (group.name?.trim()) groupNameById.set(group.id, group.name.trim())
      }
    }
  })()
  // 标签与品类互不依赖，并行读取；任一步失败都由 Promise.all 统一抛出。
  const [labels] = await Promise.all([labelsPromise, groupsPromise])

  const allRows: SettledOrderRow[] = []
  // 一笔订单可能有多条结算明细，收款分摊按订单只解析一次。
  const allocationByOrder = new Map<string, Map<string, number>>()
  const itemAllocations = (orderId: string, order: SettlementOrder) => {
    let byItem = allocationByOrder.get(orderId)
    if (!byItem) {
      byItem = sumActiveItemAllocations(order.business_order_payment_allocations ?? [])
      allocationByOrder.set(orderId, byItem)
    }
    return byItem
  }

  for (const { record, item, order } of pending) {
    const period = String(record.period).slice(0, 7)

    const unitCost = record.unit_cost == null ? null : Number(record.unit_cost)
    const quantity = Number(record.quantity)
    const productNameSnapshot = item.name_snapshot ?? ''
    const productSkuSnapshot = item.sku_snapshot ?? ''
    const display = resolveProductDisplay(
      item.source_type,
      item.product_id,
      { sku: productSkuSnapshot },
      labels,
    )
    const productName = display?.name || productNameSnapshot || '—'
    const productSku = display ? display.sku ?? productSkuSnapshot : productSkuSnapshot
    // 与台账一致：静态产品实收（历史行按行金额兜底）+ 未作废的产品行收款分摊。
    const staticReceived = settledItemStaticReceived(
      item.product_received_amount == null ? null : Number(item.product_received_amount),
      item.line_amount == null ? null : Number(item.line_amount),
    )
    const itemAllocated = itemAllocations(order.id, order).get(item.id) ?? 0
    const productReceived =
      staticReceived == null ? null : Math.round((staticReceived + itemAllocated) * 10000) / 10000
    const productGroupId =
      (item.product_id ? productGroupByProduct.get(item.product_id) ?? null : null) ??
      (item.custom_product_id ? latestGroupByCustomProduct.get(item.custom_product_id) ?? null : null)
    const country = order.customer?.country?.trim() || null

    allRows.push({
      business_order_item_id: record.business_order_item_id,
      order_id: order.id,
      order_number: order.order_number,
      external_order_number: order.external_order_number,
      shipping_number: order.daily_shipping_number?.trim() || null,
      order_date: order.order_date,
      shop_name: order.shop_name_snapshot,
      shop_group_name: order.shop_group_name_snapshot,
      salesperson_name: displayProfileName(
        order.salesperson,
        order.salesperson_display_name_snapshot ?? order.salesperson_name_snapshot,
      ),
      customer_name: customerNameFromSnapshot(order.customer_snapshot),
      currency: order.currency,
      product_name: productName,
      product_sku: productSku,
      product_name_snapshot: productNameSnapshot,
      product_group_id: productGroupId,
      product_group_name: productGroupId ? groupNameById.get(productGroupId) ?? null : null,
      shipping_category: item.daily_shipping_category,
      country,
      quantity,
      unit_cost: unitCost,
      total_cost: unitCost == null ? null : Math.round(unitCost * quantity * 10000) / 10000,
      product_received_amount: productReceived,
      exchange_rate_to_cny:
        order.exchange_rate_to_cny == null ? null : Number(order.exchange_rate_to_cny),
      order_status: order.status,
      order_closed_at: order.closed_at,
      period,
      settled_by_name: record.settled_by_profile
        ? displayProfileName(record.settled_by_profile)
        : null,
      settled_at: record.settled_at,
    })
  }

  const shops = [
    ...new Set(
      allRows
        .map((row) => row.shop_name?.trim())
        .filter((name): name is string => Boolean(name)),
    ),
  ].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const salespeople = [
    ...new Set(allRows.map((row) => row.salesperson_name.trim()).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b, 'zh-CN'))

  const rows = allRows.filter((row) => {
    if (filters.shop.length > 0 && !filters.shop.includes((row.shop_name ?? '').trim())) {
      return false
    }
    if (
      filters.salesperson.length > 0 &&
      !filters.salesperson.includes(row.salesperson_name.trim())
    ) {
      return false
    }
    if (
      filters.category.length > 0 &&
      (!row.shipping_category || !filters.category.includes(row.shipping_category))
    ) {
      return false
    }
    if (keyword) {
      const haystack = [
        row.order_number,
        row.external_order_number ?? '',
        row.shipping_number ?? '',
        row.product_name_snapshot,
        row.product_sku,
        row.product_name,
      ]
        .join(' ')
        .toLocaleLowerCase()
      if (!haystack.includes(keyword)) return false
    }
    return true
  })

  return {
    periods: await periodsPromise,
    rows,
    options: { shops, salespeople },
    summary: summarizeSettledOrders(rows),
  }
}
