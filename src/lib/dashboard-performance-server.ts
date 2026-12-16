import type { SupabaseClient } from '@supabase/supabase-js'
import { aggregateBusinessTargetRows, calculateTargetCompletion, fetchBusinessPerformanceTargetRows } from '@/lib/business-performance-targets'
import { classifyShipmentTrack, shipmentStaleDays } from '@/lib/logistics/status'
import type {
  BusinessPerformanceMonthlyOverviewRow,
  BusinessPerformanceShopGroup,
  BusinessPerformanceTargetRow,
  BusinessTargetPeriodType,
  ShipmentTrack,
} from '@/types'

export interface DashboardPerformanceSummary {
  orderCount: number
  orderCountCny: number
  orderCountUsd: number
  orderTotalCny: number
  orderTotalUsd: number
  receivedCny: number
  receivedUsd: number
  outstandingCny: number
  outstandingUsd: number
  overdueCount: number
}

export const EMPTY_DASHBOARD_PERFORMANCE_SUMMARY: DashboardPerformanceSummary = {
  orderCount: 0,
  orderCountCny: 0,
  orderCountUsd: 0,
  orderTotalCny: 0,
  orderTotalUsd: 0,
  receivedCny: 0,
  receivedUsd: 0,
  outstandingCny: 0,
  outstandingUsd: 0,
  overdueCount: 0,
}

function firstRpcRow(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) {
    return (data[0] as Record<string, unknown> | undefined) ?? null
  }
  if (data && typeof data === 'object') return data as Record<string, unknown>
  return null
}

function toNumber(value: unknown) {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * 工作台业绩汇总：直接调用业绩汇总 RPC，口径与业务业绩页一致。
 * 按下单日期过滤时统计周期内订单数 / 订单额 / 累计已收 / 未收 / 逾期；
 * 按收款日期过滤时统计区间内实际到账（用于月度已收趋势）。
 */
export async function fetchDashboardPerformanceSummary(
  supabase: SupabaseClient,
  filters: {
    dateFrom?: string
    dateTo?: string
    receivedFrom?: string
    receivedTo?: string
    salespersonIds?: string[]
  },
): Promise<DashboardPerformanceSummary> {
  const { data, error } = await supabase.rpc('get_business_performance_summary', {
    p_date_from: filters.dateFrom ?? null,
    p_date_to: filters.dateTo ?? null,
    p_received_from: filters.receivedFrom ?? null,
    p_received_to: filters.receivedTo ?? null,
    p_salesperson_ids: filters.salespersonIds?.length ? filters.salespersonIds : null,
  })
  if (error) throw new Error(`业绩汇总读取失败：${error.message}`)
  const row = firstRpcRow(data)
  if (!row) return EMPTY_DASHBOARD_PERFORMANCE_SUMMARY
  const orderCount = toNumber(row.order_count)
  const hasCurrencyOrderCounts = row.order_count_cny != null || row.order_count_usd != null
  return {
    orderCount,
    orderCountCny: hasCurrencyOrderCounts ? toNumber(row.order_count_cny) : orderCount,
    orderCountUsd: hasCurrencyOrderCounts ? toNumber(row.order_count_usd) : 0,
    // 工作台按币种等权展示：人民币列取原币口径，美元列取原币口径，不混入折算。
    orderTotalCny: toNumber(row.order_total_cny_native),
    orderTotalUsd: toNumber(row.order_total_usd),
    receivedCny: toNumber(row.received_cny_native),
    receivedUsd: toNumber(row.received_usd),
    outstandingCny: toNumber(row.outstanding_cny_native),
    outstandingUsd: toNumber(row.outstanding_usd),
    overdueCount: toNumber(row.overdue_count),
  }
}

export interface DashboardMonthlyReceivedAmounts {
  receivedCny: number
  receivedUsd: number
}

export const EMPTY_DASHBOARD_MONTHLY_RECEIVED: DashboardMonthlyReceivedAmounts = {
  receivedCny: 0,
  receivedUsd: 0,
}

/**
 * 工作台「本月已收」：按实际到账日归集当前月收款（与业绩页收款日期口径一致）。
 * 建单实收归属下单日，转账分摊归属到账日；含往期订单在本月到账。
 */
export async function fetchDashboardMonthlyReceivedAmounts(
  supabase: SupabaseClient,
  filters: {
    dateFrom: string
    dateTo: string
    salespersonIds?: string[]
  },
): Promise<DashboardMonthlyReceivedAmounts> {
  const { data, error } = await supabase.rpc('get_business_performance_summary', {
    p_date_from: null,
    p_date_to: null,
    p_received_from: filters.dateFrom,
    p_received_to: filters.dateTo,
    p_salesperson_ids: filters.salespersonIds?.length ? filters.salespersonIds : null,
  })
  if (error) throw new Error(`本月已收读取失败：${error.message}`)
  const row = firstRpcRow(data)
  if (!row) return EMPTY_DASHBOARD_MONTHLY_RECEIVED
  return {
    receivedCny: toNumber(row.received_cny_native),
    receivedUsd: toNumber(row.received_usd),
  }
}

export interface DashboardShopGroupScope {
  id: string
  name: string
}

/** 当前账号所属的店铺分组（工作台年度业绩按此过滤；未设置时返回空数组表示不过滤）。 */
export async function fetchMyDashboardShopGroups(
  supabase: SupabaseClient,
): Promise<DashboardShopGroupScope[]> {
  const { data, error } = await supabase.rpc('get_my_profile_shop_groups')
  if (error) throw new Error(`店铺分组读取失败：${error.message}`)
  return ((data ?? []) as Array<Record<string, unknown>>)
    .map((row) => ({
      id: String(row.shop_group_id ?? ''),
      name: String(row.shop_group_name ?? '').trim(),
    }))
    .filter((row) => row.id.length > 0 && row.name.length > 0)
}

/**
 * 工作台年度每月业绩的店铺分组选项（含推断币种），口径与业务业绩页一致。
 */
export async function fetchDashboardPerformanceShopGroups(
  supabase: SupabaseClient,
): Promise<BusinessPerformanceShopGroup[]> {
  const { data, error } = await supabase.rpc('get_business_performance_shop_groups')
  if (error) throw new Error(`店铺分组读取失败：${error.message}`)
  return ((data ?? []) as Array<Record<string, unknown>>)
    .map((row) => ({
      shop_group_id: String(row.shop_group_id ?? ''),
      shop_group_name: String(row.shop_group_name ?? '').trim(),
      currency: String(row.currency ?? 'CNY').toUpperCase(),
    }))
    .filter((row) => row.shop_group_id.length > 0 && row.shop_group_name.length > 0)
}

/**
 * 工作台「今年每月业绩」：按店铺分组/月份/币种返回订单总金额（按下单日期归月）与
 * 收款金额（按收款日期归月），口径与业务业绩页年度柱形图一致。
 * RPC 内按可见范围过滤作废订单，salespersonIds 仅业务员视角传入本人；
 * shopGroupIds 来自账号所属店铺分组，未设置时不限制分组。
 */
export async function fetchDashboardMonthlyShopGroupOverview(
  supabase: SupabaseClient,
  filters: {
    dateFrom: string
    dateTo: string
    salespersonIds?: string[]
    shopGroupIds?: string[]
  },
): Promise<BusinessPerformanceMonthlyOverviewRow[]> {
  const { data, error } = await supabase.rpc('get_business_performance_monthly_overview', {
    p_date_from: filters.dateFrom,
    p_date_to: filters.dateTo,
    p_salesperson_ids: filters.salespersonIds?.length ? filters.salespersonIds : null,
    p_shop_group_ids: filters.shopGroupIds?.length ? filters.shopGroupIds : null,
  })
  if (error) throw new Error(`年度每月业绩读取失败：${error.message}`)
  return ((data ?? []) as Array<Record<string, unknown>>)
    .map((row) => ({
      shop_group_id: row.shop_group_id ? String(row.shop_group_id) : null,
      shop_group_name: String(row.shop_group_name ?? '').trim(),
      month_key: String(row.month_key ?? '').slice(0, 7),
      currency: String(row.currency ?? '').toUpperCase(),
      order_count: toNumber(row.order_count),
      order_total_amount: toNumber(row.order_total_amount),
      received_amount: toNumber(row.received_amount),
    }))
    .filter((row) => /^\d{4}-\d{2}$/.test(row.month_key))
}

/** 近 6 个月已收：按收款日期归行的月度分组，一次 RPC 取回后映射为 月份 → 已收人民币。 */
export async function fetchDashboardMonthlyReceived(
  supabase: SupabaseClient,
  filters: {
    receivedFrom: string
    receivedTo: string
    salespersonIds?: string[]
  },
): Promise<Record<string, number>> {
  const { data, error } = await supabase.rpc('get_business_performance_by_group', {
    p_group_by: 'month',
    p_date_from: null,
    p_date_to: null,
    p_received_from: filters.receivedFrom,
    p_received_to: filters.receivedTo,
    p_created_from: null,
    p_created_to: null,
    p_salesperson_ids: filters.salespersonIds?.length ? filters.salespersonIds : null,
    p_shop_ids: null,
    p_product_group_ids: null,
    p_shipping_categories: null,
  })
  if (error) throw new Error(`月度已收读取失败：${error.message}`)
  const result: Record<string, number> = {}
  for (const row of (data ?? []) as Array<Record<string, unknown>>) {
    const key = String(row.group_key ?? '').slice(0, 7)
    if (!/^\d{4}-\d{2}$/.test(key)) continue
    result[key] = toNumber(row.received_cny)
  }
  return result
}

export interface DashboardTargetSnapshot {
  ok: boolean
  rows: BusinessPerformanceTargetRow[]
}

/** 目标进度数据：迁移未执行或 RPC 异常时降级为空，避免拖垮整个工作台。 */
export async function fetchDashboardTargetSnapshot(
  supabase: SupabaseClient,
  periodType: BusinessTargetPeriodType,
  periodKey: string,
): Promise<DashboardTargetSnapshot> {
  try {
    return {
      ok: true,
      rows: await fetchBusinessPerformanceTargetRows(supabase, periodType, periodKey),
    }
  } catch {
    return { ok: false, rows: [] }
  }
}

export interface DashboardTargetProgress {
  hasTarget: boolean
  percent: number | null
  achieved: boolean
  gap: number
  barPercent: number
  target: number
  actual: number
  configuredCount: number
  achievedCount: number
  orderCount: number
}

/** 汇总目标进度；salespersonId 传入时只统计该业务员（业务员视角），否则统计可见范围（管理/主管）。 */
export function summarizeDashboardTargetRows(
  rows: BusinessPerformanceTargetRow[],
  salespersonId?: string | null,
): DashboardTargetProgress {
  const scoped = salespersonId
    ? rows.filter((row) => row.salesperson_id === salespersonId)
    : rows
  const aggregate = aggregateBusinessTargetRows(scoped)
  const completion = calculateTargetCompletion(aggregate.actual, aggregate.target)
  return {
    ...completion,
    target: aggregate.target,
    actual: aggregate.actual,
    configuredCount: aggregate.configuredCount,
    achievedCount: aggregate.achievedCount,
    orderCount: scoped.reduce((sum, row) => sum + row.order_count, 0),
  }
}

export interface DashboardShipmentStats {
  total: number
  inTransit: number
  delivered: number
  exception: number
  needsAttention: number
}

export const EMPTY_DASHBOARD_SHIPMENT_STATS: DashboardShipmentStats = {
  total: 0,
  inTransit: 0,
  delivered: 0,
  exception: 0,
  needsAttention: 0,
}

/** 物流运单概况：沿用物流看板的状态分类与「超 7 天未更新」判定，RLS 自动限定可见范围。 */
export async function fetchDashboardShipmentStats(
  supabase: SupabaseClient,
): Promise<DashboardShipmentStats> {
  const { data, error } = await supabase
    .from('shipment_tracks')
    .select('id, local_status, latest_status, local_note, latest_event_at')
  if (error) throw new Error(`物流运单读取失败：${error.message}`)

  const stats: DashboardShipmentStats = { ...EMPTY_DASHBOARD_SHIPMENT_STATS }
  for (const row of (data ?? []) as Array<{
    local_status: string | null
    latest_status: string | null
    local_note: string | null
    latest_event_at: string | null
  }>) {
    stats.total += 1
    const status = classifyShipmentTrack({
      local_status: row.local_status as ShipmentTrack['local_status'],
      latest_status: row.latest_status,
      local_note: row.local_note,
      latest_event_at: row.latest_event_at,
    })
    if (status === 'delivered') {
      stats.delivered += 1
      continue
    }
    if (status === 'exception') {
      stats.exception += 1
    } else {
      stats.inTransit += 1
    }
    const staleDays = shipmentStaleDays(row.latest_event_at)
    if (staleDays !== null && staleDays >= 7) stats.needsAttention += 1
  }
  return stats
}
