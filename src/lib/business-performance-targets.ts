import type { SupabaseClient } from '@supabase/supabase-js'
import type { BusinessPerformanceTargetRow, BusinessTargetPeriodType } from '@/types'

const BUSINESS_TIME_ZONE = 'Asia/Shanghai'

export const BUSINESS_TARGET_PERIOD_TYPES: BusinessTargetPeriodType[] = [
  'month',
  'quarter',
  'year',
]

export function isBusinessTargetPeriodType(value: unknown): value is BusinessTargetPeriodType {
  return value === 'month' || value === 'quarter' || value === 'year'
}

function toBusinessDateKey(reference: Date | string = new Date()) {
  if (typeof reference === 'string') return reference.slice(0, 10)
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(reference)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function pad2(value: number) {
  return String(value).padStart(2, '0')
}

function lastDayOfMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

interface ParsedPeriodKey {
  year: number
  month?: number
  quarter?: number
}

export function parseBusinessTargetPeriodKey(
  periodType: BusinessTargetPeriodType,
  periodKey: string,
): ParsedPeriodKey | null {
  if (periodType === 'month') {
    const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(periodKey)
    if (!match) return null
    const year = Number(match[1])
    const month = Number(match[2])
    if (year < 1970 || year > 2999) return null
    return { year, month }
  }
  if (periodType === 'quarter') {
    const match = /^(\d{4})-Q([1-4])$/.exec(periodKey)
    if (!match) return null
    const year = Number(match[1])
    if (year < 1970 || year > 2999) return null
    return { year, quarter: Number(match[2]) }
  }
  const match = /^(\d{4})$/.exec(periodKey)
  if (!match) return null
  const year = Number(match[1])
  if (year < 1970 || year > 2999) return null
  return { year }
}

export function isValidBusinessTargetPeriodKey(
  periodType: BusinessTargetPeriodType,
  periodKey: string,
) {
  return parseBusinessTargetPeriodKey(periodType, periodKey) !== null
}

/** 当前业务日期（Asia/Shanghai）对应的周期键。 */
export function getBusinessTargetPeriodKey(
  periodType: BusinessTargetPeriodType,
  reference: Date | string = new Date(),
) {
  const dateKey = toBusinessDateKey(reference)
  const year = dateKey.slice(0, 4)
  const month = Number(dateKey.slice(5, 7))
  if (periodType === 'month') return `${year}-${pad2(month)}`
  if (periodType === 'quarter') return `${year}-Q${Math.ceil(month / 3)}`
  return year
}

export function getBusinessTargetPeriodBounds(
  periodType: BusinessTargetPeriodType,
  periodKey: string,
) {
  const parsed = parseBusinessTargetPeriodKey(periodType, periodKey)
  if (!parsed) throw new Error('目标周期格式无效')
  if (periodType === 'month') {
    const month = parsed.month as number
    const from = `${parsed.year}-${pad2(month)}-01`
    const to = `${parsed.year}-${pad2(month)}-${pad2(lastDayOfMonth(parsed.year, month))}`
    return { from, to }
  }
  if (periodType === 'quarter') {
    const quarter = parsed.quarter as number
    const startMonth = (quarter - 1) * 3 + 1
    const endMonth = startMonth + 2
    const from = `${parsed.year}-${pad2(startMonth)}-01`
    const to = `${parsed.year}-${pad2(endMonth)}-${pad2(lastDayOfMonth(parsed.year, endMonth))}`
    return { from, to }
  }
  return { from: `${parsed.year}-01-01`, to: `${parsed.year}-12-31` }
}

/** 按周期粒度平移：月度前后 N 个月、季度前后 N 个季度、年度前后 N 年。 */
export function shiftBusinessTargetPeriodKey(
  periodType: BusinessTargetPeriodType,
  periodKey: string,
  delta: number,
) {
  const parsed = parseBusinessTargetPeriodKey(periodType, periodKey)
  if (!parsed) throw new Error('目标周期格式无效')
  if (periodType === 'year') {
    return String(parsed.year + delta)
  }
  if (periodType === 'month') {
    const totalMonths = parsed.year * 12 + ((parsed.month as number) - 1) + delta
    const year = Math.floor(totalMonths / 12)
    const month = (totalMonths % 12) + 1
    return `${year}-${pad2(month)}`
  }
  const totalQuarters = parsed.year * 4 + ((parsed.quarter as number) - 1) + delta
  const year = Math.floor(totalQuarters / 4)
  const quarter = (totalQuarters % 4) + 1
  return `${year}-Q${quarter}`
}

export function getQuarterMonthKeys(quarterKey: string) {
  const parsed = parseBusinessTargetPeriodKey('quarter', quarterKey)
  if (!parsed) throw new Error('目标季度格式无效')
  const startMonth = ((parsed.quarter as number) - 1) * 3 + 1
  return [0, 1, 2].map((offset) => `${parsed.year}-${pad2(startMonth + offset)}`)
}

export function getYearMonthKeys(yearKey: string) {
  const parsed = parseBusinessTargetPeriodKey('year', yearKey)
  if (!parsed) throw new Error('目标年份格式无效')
  return Array.from({ length: 12 }, (_, index) => `${parsed.year}-${pad2(index + 1)}`)
}

export function formatBusinessTargetPeriodLabel(
  periodType: BusinessTargetPeriodType,
  periodKey: string,
) {
  const parsed = parseBusinessTargetPeriodKey(periodType, periodKey)
  if (!parsed) return periodKey
  if (periodType === 'month') return `${parsed.year} 年 ${parsed.month} 月`
  if (periodType === 'quarter') return `${parsed.year} 年 第 ${parsed.quarter} 季度`
  return `${parsed.year} 年`
}

export interface TargetCompletion {
  hasTarget: boolean
  /** 原始完成率（可超过 100）；未设置目标时为 null。 */
  percent: number | null
  achieved: boolean
  gap: number
  /** 进度条宽度比例，限制在 0-100。 */
  barPercent: number
}

export function calculateTargetCompletion(actual: number, target: number): TargetCompletion {
  const safeActual = Number.isFinite(actual) ? actual : 0
  const safeTarget = Number.isFinite(target) ? target : 0
  if (safeTarget <= 0) {
    return { hasTarget: false, percent: null, achieved: false, gap: 0, barPercent: 0 }
  }
  const percent = (safeActual / safeTarget) * 100
  return {
    hasTarget: true,
    percent,
    achieved: safeActual >= safeTarget,
    gap: Math.max(0, safeTarget - safeActual),
    barPercent: Math.min(100, Math.max(0, percent)),
  }
}

/** 四舍五入到一位小数展示（86.45 → 86.5%）。 */
export function formatTargetPercent(percent: number | null) {
  if (percent === null || !Number.isFinite(percent)) return '—'
  const rounded = Math.round(percent * 10) / 10
  return `${rounded.toFixed(1)}%`
}

export interface TargetRowsAggregate {
  target: number
  actual: number
  configuredCount: number
  achievedCount: number
}

export function aggregateBusinessTargetRows(rows: BusinessPerformanceTargetRow[]): TargetRowsAggregate {
  return rows.reduce<TargetRowsAggregate>(
    (totals, row) => {
      const target = Number(row.target_amount_cny) || 0
      const actual = Number(row.actual_amount_cny) || 0
      totals.target += target
      totals.actual += actual
      if (target > 0) {
        totals.configuredCount += 1
        if (actual >= target) totals.achievedCount += 1
      }
      return totals
    },
    { target: 0, actual: 0, configuredCount: 0, achievedCount: 0 },
  )
}

export async function fetchBusinessPerformanceTargetRows(
  supabase: SupabaseClient,
  periodType: BusinessTargetPeriodType,
  periodKey: string,
): Promise<BusinessPerformanceTargetRow[]> {
  if (!isValidBusinessTargetPeriodKey(periodType, periodKey)) {
    throw new Error('目标周期格式无效')
  }
  const { data, error } = await supabase.rpc('get_business_performance_target_breakdown', {
    p_period_type: periodType,
    p_period_key: periodKey,
  })
  if (error) throw new Error(error.message)
  return ((data ?? []) as BusinessPerformanceTargetRow[]).map((row) => ({
    salesperson_id: String(row.salesperson_id),
    salesperson_name: String(row.salesperson_name ?? ''),
    salesperson_role: String(row.salesperson_role ?? 'sales'),
    target_amount_cny: Number(row.target_amount_cny ?? 0),
    actual_amount_cny: Number(row.actual_amount_cny ?? 0),
    actual_amount_cny_native: Number(row.actual_amount_cny_native ?? 0),
    actual_amount_usd: Number(row.actual_amount_usd ?? 0),
    order_count: Number(row.order_count ?? 0),
    order_count_cny: Number(row.order_count_cny ?? 0),
    order_count_usd: Number(row.order_count_usd ?? 0),
  }))
}
