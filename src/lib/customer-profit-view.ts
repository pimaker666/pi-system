import type {
  CustomerProfitAnalysis,
  CustomerQuadrantPoint,
} from './customer-profit-analysis.ts'
import type {
  CustomerCountryAnalysis,
  CustomerCountryQuadrant,
  CustomerCountryQuadrantPoint,
} from './customer-country-analysis.ts'
import { buildCustomerCountryQuadrant } from './customer-country-analysis.ts'

/** 业务线视图键：all=全部，cn=1688，intl=国际站。 */
export type BusinessLineViewKey = 'all' | 'cn' | 'intl'

/** 四象限散点前端只需要这几个字段，不再把整份客户明细传到浏览器。 */
export type CustomerQuadrantPointView = Pick<
  CustomerQuadrantPoint,
  'key' | 'customerId' | 'name' | 'received' | 'profit' | 'marginValue' | 'xValue'
>

export type CustomerProfitQuadrantView = Omit<
  CustomerProfitAnalysis['quadrant'],
  'points'
> & {
  points: CustomerQuadrantPointView[]
}

/**
 * 客户利润分析的客户端视图：去掉完整的 customers 明细（前端只用 TOP10），
 * 四象限散点也只保留渲染所需字段。聚合在服务端完成，切换业务线不再重算。
 */
export type CustomerProfitAnalysisView = Omit<
  CustomerProfitAnalysis,
  'customers' | 'quadrant'
> & {
  quadrant: CustomerProfitQuadrantView
}

/** 国家四象限散点同样只保留渲染字段。 */
export type CustomerCountryQuadrantPointView = Pick<
  CustomerCountryQuadrantPoint,
  'key' | 'name' | 'country' | 'received' | 'profit' | 'marginValue' | 'xValue'
>

export type CustomerCountryQuadrantView = Omit<CustomerCountryQuadrant, 'points'> & {
  points: CustomerCountryQuadrantPointView[]
}

/** 国家/地区分析的客户端视图：countries 与 namedCountries 重复，只保留后者。 */
export type CustomerCountryAnalysisView = Omit<CustomerCountryAnalysis, 'countries'> & {
  quadrant: CustomerCountryQuadrantView
}

export function toCustomerProfitAnalysisView(
  analysis: CustomerProfitAnalysis,
): CustomerProfitAnalysisView {
  const { quadrant } = analysis
  return {
    totals: analysis.totals,
    topCustomers: analysis.topCustomers,
    concentration: analysis.concentration,
    orderTiers: analysis.orderTiers,
    businessLines: analysis.businessLines,
    topCustomerSay: analysis.topCustomerSay,
    quadrant: {
      amountSplit: quadrant.amountSplit,
      marginSplit: quadrant.marginSplit,
      counts: quadrant.counts,
      excludedCount: quadrant.excludedCount,
      points: quadrant.points.map((point) => ({
        key: point.key,
        customerId: point.customerId,
        name: point.name,
        received: point.received,
        profit: point.profit,
        marginValue: point.marginValue,
        xValue: point.xValue,
      })),
    },
  }
}

export function toCustomerCountryAnalysisView(
  analysis: CustomerCountryAnalysis,
): CustomerCountryAnalysisView {
  const quadrant = buildCustomerCountryQuadrant(analysis.namedCountries)
  return {
    namedCountries: analysis.namedCountries,
    unknownCountry: analysis.unknownCountry,
    totals: analysis.totals,
    topCountry: analysis.topCountry,
    topThreeReceivedShare: analysis.topThreeReceivedShare,
    bestMarginCountry: analysis.bestMarginCountry,
    weakestMarginCountry: analysis.weakestMarginCountry,
    comparableCountries: analysis.comparableCountries,
    lossCountries: analysis.lossCountries,
    quadrant: {
      amountSplit: quadrant.amountSplit,
      marginSplit: quadrant.marginSplit,
      counts: quadrant.counts,
      excludedCount: quadrant.excludedCount,
      points: quadrant.points.map((point) => ({
        key: point.key,
        name: point.name,
        country: point.country,
        received: point.received,
        profit: point.profit,
        marginValue: point.marginValue,
        xValue: point.xValue,
      })),
    },
  }
}
