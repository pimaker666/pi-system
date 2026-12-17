import { getCustomerProfitRowsForRange } from '@/lib/actions/business-order-profit'
import { CustomerProfitPreview } from '@/components/finance/customer-profit-preview'
import { getBusinessDateKey } from '@/lib/business-orders'
import { requireFinancePage } from '@/lib/auth'
import { parseProfitRange } from '@/lib/profit-range'
import {
  buildCustomerProfitAnalysis,
  filterRowsByBusinessLine,
} from '@/lib/customer-profit-analysis'
import { buildCustomerCountryAnalysis } from '@/lib/customer-country-analysis'
import {
  toCustomerCountryAnalysisView,
  toCustomerProfitAnalysisView,
  type CustomerCountryAnalysisView,
  type CustomerProfitAnalysisView,
} from '@/lib/customer-profit-view'
import type { BusinessOrderProfitRow } from '@/lib/business-order-profit-query'

function currentMonth() {
  return getBusinessDateKey().slice(0, 7)
}

/**
 * 聚合在服务端完成：只把各面板需要的视图对象传给客户端，
 * 避免把整年逐行利润明细（数 MB）序列化到浏览器并在前端重算。
 */
function buildViews(rows: BusinessOrderProfitRow[]): {
  profit: CustomerProfitAnalysisView
  country: CustomerCountryAnalysisView
} {
  return {
    profit: toCustomerProfitAnalysisView(buildCustomerProfitAnalysis(rows)),
    country: toCustomerCountryAnalysisView(buildCustomerCountryAnalysis(rows)),
  }
}

export default async function CustomerProfitPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireFinancePage('profit')
  const raw = await searchParams
  const currentMonthValue = currentMonth()
  const currentYear = currentMonthValue.slice(0, 4)
  const range = parseProfitRange(raw, currentYear)
  // 只取当前筛选范围，月份视图不再先拉全年再过滤。
  const rows = await getCustomerProfitRowsForRange({ periods: range.periods })
  const all = buildViews(rows)
  const cn = buildViews(filterRowsByBusinessLine(rows, 'cn'))
  const intl = buildViews(filterRowsByBusinessLine(rows, 'intl'))

  return (
    <CustomerProfitPreview
      analyses={{ all: all.profit, cn: cn.profit, intl: intl.profit }}
      countryAnalyses={{ all: all.country, cn: cn.country, intl: intl.country }}
      initialYear={range.year}
      initialMonthCodes={range.monthCodes}
      currentYear={currentYear}
    />
  )
}
