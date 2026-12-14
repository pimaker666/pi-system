import type { BusinessOrderCommissionRow } from '@/types'

export interface BusinessOrderCommissionFilters {
  q: string
  dateFrom?: string
  dateTo?: string
  shippingDateFrom?: string
  shippingDateTo?: string
  /** 结清日期：已结清订单按最后一次确认结清的时间（Asia/Shanghai）筛选。 */
  clearanceDateFrom?: string
  clearanceDateTo?: string
  month?: string
  shops: string[]
  salespeople: string[]
  shopGroups: string[]
  /** 只看有运费提成且尚未结清的订单。 */
  freightOnly?: boolean
  page: number
}

export const BUSINESS_ORDER_COMMISSION_COLUMNS = [
  '客户', '发货分类', '产品图片', '产品名称', '产品实收金额', '产品提点', '产品提成',
  '运费实收金额', '运费成本', '运费利润', '运费提成', '提成结清状态',
] as const

export const COMMISSION_PAGE_SIZE = 50

function scalar(raw: Record<string, string | string[] | undefined>, key: string) {
  const value = raw[key]
  return Array.isArray(value) ? value[0] : value
}

function array(raw: Record<string, string | string[] | undefined>, key: string): string[] {
  const value = raw[key]
  if (value == null) return []
  return Array.isArray(value) ? value : value.split(',').filter(Boolean)
}

export function parseBusinessOrderCommissionFilters(
  raw: Record<string, string | string[] | undefined>,
): BusinessOrderCommissionFilters {
  return {
    q: scalar(raw, 'q') ?? '',
    dateFrom: scalar(raw, 'dateFrom') || undefined,
    dateTo: scalar(raw, 'dateTo') || undefined,
    shippingDateFrom: scalar(raw, 'shippingDateFrom') || undefined,
    shippingDateTo: scalar(raw, 'shippingDateTo') || undefined,
    clearanceDateFrom: scalar(raw, 'clearanceDateFrom') || undefined,
    clearanceDateTo: scalar(raw, 'clearanceDateTo') || undefined,
    month: scalar(raw, 'month') || undefined,
    shops: array(raw, 'shops'),
    salespeople: array(raw, 'salespeople'),
    shopGroups: array(raw, 'shopGroups'),
    freightOnly: scalar(raw, 'freightOnly') === '1',
    page: Math.max(1, Number(scalar(raw, 'page') || 1) || 1),
  }
}

export function businessOrderCommissionFilterQuery(filters: BusinessOrderCommissionFilters) {
  const params = new URLSearchParams()
  if (filters.q) params.set('q', filters.q)
  if (filters.dateFrom) params.set('dateFrom', filters.dateFrom)
  if (filters.dateTo) params.set('dateTo', filters.dateTo)
  if (filters.shippingDateFrom) params.set('shippingDateFrom', filters.shippingDateFrom)
  if (filters.shippingDateTo) params.set('shippingDateTo', filters.shippingDateTo)
  if (filters.clearanceDateFrom) params.set('clearanceDateFrom', filters.clearanceDateFrom)
  if (filters.clearanceDateTo) params.set('clearanceDateTo', filters.clearanceDateTo)
  if (filters.month) params.set('month', filters.month)
  filters.shops.forEach((id) => params.append('shops', id))
  filters.salespeople.forEach((id) => params.append('salespeople', id))
  filters.shopGroups.forEach((id) => params.append('shopGroups', id))
  if (filters.freightOnly) params.set('freightOnly', '1')
  if (filters.page && filters.page > 1) params.set('page', String(filters.page))
  return params.toString()
}

export function formatCommissionRate(value: number | null) {
  if (value === null || !Number.isFinite(value)) return '—'
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 }).format(value)
}

/**
 * 结清日期筛选：按结清归属月（YYYY-MM）匹配，from/to 为日期选择器传来的
 * YYYY-MM-DD，只取月份比较。选择 10-01～10-31 即包含结清归属月为 2026-10
 * 的全部订单；没有结清归属月的订单在筛选时排除。
 */
export function matchesClearancePeriodRange(
  periods: Array<string | null | undefined>,
  from?: string,
  to?: string,
): boolean {
  if (!from && !to) return true
  const fromMonth = from?.slice(0, 7) || ''
  const toMonth = to?.slice(0, 7) || ''
  for (const period of periods) {
    const month = period?.slice(0, 7) || ''
    if (!month) continue
    if (fromMonth && month < fromMonth) continue
    if (toMonth && month > toMonth) continue
    return true
  }
  return false
}

const commissionAmountFormat = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

// 提成板块（明细表、月度总览）金额统一保留 2 位小数，四舍五入。
export function formatCommissionAmount(value: number | null | undefined) {
  const amount = Number(value)
  if (value == null || !Number.isFinite(amount)) return '—'
  return `CNY ${commissionAmountFormat.format(amount)}`
}

export interface CommissionSummaryTotal {
  /** 收益人：业务员本人，或单独领取主管分成的主管。 */
  salespersonName: string
  period: string
  /** 业务员实得的产品提成（split 已扣除主管分成，extra 保持全额）。 */
  productAmount: number
  freightAmount: number
  /** 主管分成（split 从业务员提成划出，extra 公司额外计提）。 */
  supervisorAmount: number
  /** 已结清产品的产品实收金额（折算人民币）。 */
  productReceivedAmount: number
  /** 已结清运费对应的运费实收金额（折算人民币）。 */
  freightReceivedAmount: number
  missingRateCount: number
}

/**
 * 按「收益人 + 结清归属月」汇总已结清提成。
 *
 * 服务端对全量已结清行调用一次，只把汇总结果下发给浏览器——已结清行动辄上千条，
 * 把整批明细塞进 RSC 载荷只为了前端再算一遍总览，外网打开会明显变慢。
 * 产品提成按业务员实得快照列示；includeSupervisorShares 时再按主管单独归集分成，
 * 主管不参与运费提成。美元行按结清时锁定的汇率折算，缺汇率的行只计入 missingRateCount；
 * 运费提成只取订单首行，且按运费结清自己的归属月归档，不再跟随产品结清月份。
 */
export function summarizeCommissionByPeriod(
  rows: BusinessOrderCommissionRow[],
  options?: { includeSupervisorShares?: boolean },
): CommissionSummaryTotal[] {
  const totals = new Map<string, CommissionSummaryTotal>()
  const ensureTotal = (name: string, period: string) => {
    const key = `${name}\u0000${period}`
    const total = totals.get(key) ?? {
      salespersonName: name,
      period,
      productAmount: 0,
      freightAmount: 0,
      supervisorAmount: 0,
      productReceivedAmount: 0,
      freightReceivedAmount: 0,
      missingRateCount: 0,
    }
    totals.set(key, total)
    return total
  }

  for (const row of rows) {
    const productPeriod = row.clearance_status === 'confirmed' ? row.clearance_period : null
    const freightPeriod =
      row.is_order_lead_row && row.freight_clearance_status === 'confirmed'
        ? row.freight_clearance_period
        : null
    if (!productPeriod && !freightPeriod) continue

    const rate = row.currency === 'USD' ? row.settlement_exchange_rate_to_cny : 1
    if (productPeriod) {
      if (rate == null) {
        ensureTotal(row.salesperson_name, productPeriod).missingRateCount += 1
      } else {
        const salespersonTotal = ensureTotal(row.salesperson_name, productPeriod)
        salespersonTotal.productAmount += row.salesperson_commission_amount * rate
        salespersonTotal.productReceivedAmount += row.product_received_amount * rate
        if (options?.includeSupervisorShares && row.supervisor_id && row.supervisor_amount > 0) {
          const supervisorName = row.supervisor_name?.trim() || '主管'
          ensureTotal(supervisorName, productPeriod).supervisorAmount +=
            row.supervisor_amount * rate
        }
      }
    }

    if (freightPeriod) {
      // 运费结清快照已经是人民币金额；历史行没有快照时按当前实收/成本/提点重算。
      const snapshot = row.freight_commission_amount
      const legacyFreight = row.freight_received_amount * (rate ?? 0) - row.freight_cost
      const freightCommission =
        snapshot > 0 || (row.freight_cost === 0 && row.freight_received_amount === 0)
          ? snapshot
          : Math.round(((legacyFreight * row.freight_commission_rate) / 100) * 10000) / 10000
      const freightTotal = ensureTotal(row.salesperson_name, freightPeriod)
      freightTotal.freightAmount += freightCommission
      if (rate != null) {
        freightTotal.freightReceivedAmount += row.freight_received_amount * rate
      } else if (!productPeriod) {
        freightTotal.missingRateCount += 1
      }
    }
  }
  return [...totals.values()].sort(
    (left, right) =>
      right.period.localeCompare(left.period) ||
      left.salespersonName.localeCompare(right.salespersonName, 'zh-CN'),
  )
}
