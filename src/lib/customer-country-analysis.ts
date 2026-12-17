import { formatCountryName, resolveCountryCode } from './country-flags.ts'
import type { BusinessOrderProfitRow } from '@/lib/business-order-profit-query'

/** 国家板块只做聚合展示，不改动任何利润计算口径。 */
export const UNKNOWN_COUNTRY_LABEL = '未填写国家'

export interface CustomerCountryProfit {
  key: string
  /** 展示用中文国家名；未填写时为「未填写国家」。 */
  name: string
  /** 原始国家值，供国旗解析；未填写时为 null。 */
  country: string | null
  received: number
  profit: number
  margin: number | null
  customerCount: number
  orderCount: number
  lineCount: number
  receivedShare: number
  profitShare: number
}

export interface CustomerCountryTotals {
  /** 已填写国家的国家/地区数（不含未填写）。 */
  countryCount: number
  customerCount: number
  orderCount: number
  lineCount: number
  received: number
  profit: number
  margin: number | null
}

export interface CustomerCountryAnalysis {
  /** 按实收降序；「未填写国家」参与排序，便于暴露数据缺口。 */
  countries: CustomerCountryProfit[]
  namedCountries: CustomerCountryProfit[]
  unknownCountry: CustomerCountryProfit | null
  totals: CustomerCountryTotals
  topCountry: CustomerCountryProfit | null
  /** TOP3 国家实收合计占全部实收的比例。 */
  topThreeReceivedShare: number
  /** 实收占比 ≥ 5% 的国家中利润率最高/最低者；不足两个可比较国家时为 null。 */
  bestMarginCountry: CustomerCountryProfit | null
  weakestMarginCountry: CustomerCountryProfit | null
}

const round4 = (value: number) => Math.round((value + Number.EPSILON) * 10000) / 10000

function safeMargin(profit: number, received: number): number | null {
  if (!Number.isFinite(received) || received <= 0) return null
  return round4((profit / received) * 100)
}

/** 国家归集键：优先 ISO 代码（合并 USA/美国 等写法），无法识别时按原文。 */
function countryKeyOf(raw: string): string {
  const code = resolveCountryCode(raw)
  return code ? `iso:${code}` : `raw:${raw.trim().toLowerCase()}`
}

interface CountryAccumulator {
  name: string
  country: string
  received: number
  profit: number
  customerKeys: Set<string>
  orderIds: Set<string>
  lineCount: number
}

export function buildCustomerCountryAnalysis(
  rows: BusinessOrderProfitRow[],
): CustomerCountryAnalysis {
  const map = new Map<string, CountryAccumulator>()
  const allCustomerKeys = new Set<string>()

  for (const row of rows) {
    const raw = row.customer_country?.trim() || ''
    const key = raw ? countryKeyOf(raw) : 'unknown'
    let entry = map.get(key)
    if (!entry) {
      entry = {
        name: raw ? formatCountryName(raw) : UNKNOWN_COUNTRY_LABEL,
        country: raw,
        received: 0,
        profit: 0,
        customerKeys: new Set<string>(),
        orderIds: new Set<string>(),
        lineCount: 0,
      }
      map.set(key, entry)
    }
    entry.received += Number(row.received_amount) || 0
    entry.profit += Number(row.profit_amount) || 0
    entry.lineCount += 1
    entry.orderIds.add(row.order_id)
    const customerKey = row.customer_id
      ? `id:${row.customer_id}`
      : `name:${row.customer_name?.trim() || '未绑定客户'}`
    entry.customerKeys.add(customerKey)
    allCustomerKeys.add(customerKey)
  }

  const receivedTotal = round4(
    [...map.values()].reduce((sum, entry) => sum + entry.received, 0),
  )
  const profitTotal = round4([...map.values()].reduce((sum, entry) => sum + entry.profit, 0))
  const countries: CustomerCountryProfit[] = [...map.entries()]
    .map(([key, entry]) => {
      const received = round4(entry.received)
      const profit = round4(entry.profit)
      return {
        key,
        name: entry.name,
        country: entry.country || null,
        received,
        profit,
        margin: safeMargin(profit, received),
        customerCount: entry.customerKeys.size,
        orderCount: entry.orderIds.size,
        lineCount: entry.lineCount,
        receivedShare: receivedTotal > 0 ? round4((received / receivedTotal) * 100) : 0,
        profitShare: profitTotal !== 0 ? round4((profit / profitTotal) * 100) : 0,
      }
    })
    .sort((left, right) => right.received - left.received || left.name.localeCompare(right.name))

  const namedCountries = countries.filter((item) => item.country !== null)
  const unknownCountry = countries.find((item) => item.country === null) ?? null
  const comparable = namedCountries.filter(
    (item) => item.margin !== null && item.receivedShare >= 5,
  )
  const sortedByMargin = [...comparable].sort(
    (left, right) => (right.margin as number) - (left.margin as number),
  )
  const hasComparableRange =
    sortedByMargin.length >= 2 && sortedByMargin[0].margin !== sortedByMargin.at(-1)?.margin
  const topThreeReceived = namedCountries
    .slice(0, 3)
    .reduce((sum, item) => sum + item.received, 0)

  return {
    countries,
    namedCountries,
    unknownCountry,
    totals: {
      countryCount: namedCountries.length,
      customerCount: allCustomerKeys.size,
      orderCount: new Set(rows.map((row) => row.order_id)).size,
      lineCount: rows.length,
      received: receivedTotal,
      profit: profitTotal,
      margin: safeMargin(profitTotal, receivedTotal),
    },
    topCountry: namedCountries[0] ?? null,
    topThreeReceivedShare:
      receivedTotal > 0 ? round4((topThreeReceived / receivedTotal) * 100) : 0,
    bestMarginCountry: hasComparableRange ? sortedByMargin[0] : null,
    weakestMarginCountry: hasComparableRange ? sortedByMargin.at(-1) ?? null : null,
  }
}
