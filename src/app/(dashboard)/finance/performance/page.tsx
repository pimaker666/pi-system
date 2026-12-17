import { PerformanceManager } from '@/components/finance/performance-manager'
import { PerformanceTargetSettings } from '@/components/finance/performance-target-settings'
import {
  getBusinessPerformanceByGroup,
  getBusinessPerformanceByProduct,
  getBusinessPerformanceCustomerCohorts,
  getBusinessPerformanceMonthlyOverview,
  getBusinessPerformanceMultiDimension,
  getBusinessPerformanceNewCustomerFirstYear,
  getBusinessPerformanceShopGroups,
  getBusinessPerformanceSummary,
} from '@/lib/actions/business-orders'
import { getBusinessDateKey } from '@/lib/business-orders'
import {
  getBusinessTargetPeriodKey,
  isValidBusinessTargetPeriodKey,
} from '@/lib/business-performance-targets'
import { fetchDailyOrderOptions } from '@/lib/daily-orders-server'
import { displayProfileName } from '@/lib/utils'
import { createClient } from '@/lib/supabase/server'
import { requireApproved } from '@/lib/auth'
import type {
  BusinessPerformanceDimension,
  BusinessPerformanceGroupBy,
  BusinessPerformanceGroupRow,
  BusinessPerformanceProductRow,
  BusinessPerformanceProductSource,
  DailyOrderShippingCategory,
  ProductGroup,
  Profile,
} from '@/types'

const GROUP_BY_KEYS = [
  'salesperson',
  'shop',
  'date',
  'month',
  'product_group',
  'shipping_category',
  'country',
] as const satisfies readonly BusinessPerformanceGroupBy[]

function getCurrentMonthRange() {
  const today = getBusinessDateKey()
  const [year, month] = today.split('-').map(Number)
  const start = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
  const endDate = new Date(year, month, 0)
  const end = `${String(endDate.getFullYear()).padStart(4, '0')}-${String(
    endDate.getMonth() + 1,
  ).padStart(2, '0')}-${String(endDate.getDate()).padStart(2, '0')}`
  return { start, end }
}

function parseListParam(
  raw: Record<string, string | string[] | undefined>,
  key: string,
): string[] | undefined {
  const value = raw[key]
  if (!value) return undefined
  const list = Array.isArray(value) ? value : value.split(',')
  const trimmed = list.map((item) => item.trim()).filter(Boolean)
  return trimmed.length > 0 ? trimmed : undefined
}

function parseSearchParams(raw: Record<string, string | string[] | undefined>) {
  const scalar = (key: string) => {
    const value = raw[key]
    return Array.isArray(value) ? value[0] : value
  }

  const { start, end } = getCurrentMonthRange()
  const rawDateFrom = scalar('dateFrom')
  const rawDateTo = scalar('dateTo')
  const rawReceivedFrom = scalar('receivedFrom')
  const rawReceivedTo = scalar('receivedTo')
  const rawShopGroup = scalar('shopGroup')?.trim() || undefined
  // 两个日期筛选互相独立：只有显式传了日期才限制；全都没传时只给收款日期默认本月，下单日期不限。
  const useDefaultMonth =
    scalar('allDates') !== '1' &&
    !rawDateFrom &&
    !rawDateTo &&
    !rawReceivedFrom &&
    !rawReceivedTo
  const dateFrom = rawDateFrom || undefined
  const dateTo = rawDateTo || undefined
  const receivedFrom = rawReceivedFrom || (useDefaultMonth ? start : undefined)
  const receivedTo = rawReceivedTo || (useDefaultMonth ? end : undefined)

  const validGroups: BusinessPerformanceGroupBy[] = [
    'salesperson',
    'shop',
    'date',
    'month',
    'product_group',
    'shipping_category',
    'country',
    'catalog_product',
    'custom_product',
  ]
  const rawGroup = scalar('groupBy')
  const groupBy: BusinessPerformanceGroupBy =
    rawGroup && validGroups.includes(rawGroup as BusinessPerformanceGroupBy)
      ? (rawGroup as BusinessPerformanceGroupBy)
      : 'salesperson'

  const validDimensions: BusinessPerformanceDimension[] = [
    'salesperson',
    'shop',
    'country',
    'product',
    'product_group',
    'shipping_category',
    'date',
    'month',
  ]
  const parseDimension = (key: string): BusinessPerformanceDimension | null => {
    const value = scalar(key)
    return value && validDimensions.includes(value as BusinessPerformanceDimension)
      ? (value as BusinessPerformanceDimension)
      : null
  }
  const dimension1 = parseDimension('dimension1') ?? 'salesperson'
  const dimension2 = parseDimension('dimension2')
  const dimension3 = parseDimension('dimension3')
  const multiDimensions: [BusinessPerformanceDimension, BusinessPerformanceDimension | null, BusinessPerformanceDimension | null] = [
    dimension1,
    dimension2 === dimension1 ? null : dimension2,
    dimension3 === dimension1 || dimension3 === dimension2 ? null : dimension3,
  ]

  return {
    dateFrom,
    dateTo,
    receivedFrom,
    receivedTo,
    dateRangeExplicit: Boolean(rawDateFrom || rawDateTo),
    receivedRangeExplicit: Boolean(rawReceivedFrom || rawReceivedTo),
    salespersonIds: parseListParam(raw, 'salesperson'),
    shopIds: parseListParam(raw, 'shop'),
    shopGroupId: rawShopGroup,
    productGroupIds: parseListParam(raw, 'productGroup'),
    shippingCategories: parseListParam(raw, 'shipping') as
      | DailyOrderShippingCategory[]
      | undefined,
    groupBy,
    multiDimensions,
  }
}

export default async function FinancePerformancePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const profile = await requireApproved()
  const supabase = await createClient()
  const resolvedSearchParams = await searchParams
  const rawTargetMonth = Array.isArray(resolvedSearchParams.targetMonth)
    ? resolvedSearchParams.targetMonth[0]
    : resolvedSearchParams.targetMonth
  const initialTargetMonthKey =
    rawTargetMonth && isValidBusinessTargetPeriodKey('month', rawTargetMonth)
      ? rawTargetMonth
      : undefined
  const currentTargetMonthKey = getBusinessTargetPeriodKey('month')
  const {
    dateFrom,
    dateTo,
    receivedFrom,
    receivedTo,
    dateRangeExplicit,
    receivedRangeExplicit,
    salespersonIds,
    shopIds,
    shopGroupId: rawShopGroupId,
    productGroupIds,
    shippingCategories,
    groupBy,
    multiDimensions,
  } = parseSearchParams(resolvedSearchParams)

  const canViewProfit = profile.role === 'admin' || profile.role === 'finance'
  const effectiveGroupBy: BusinessPerformanceGroupBy =
    !canViewProfit && (groupBy === 'catalog_product' || groupBy === 'custom_product')
      ? 'salesperson'
      : groupBy
  const [options, productGroupsResult, performanceSalespeopleResult, shopGroupsResult] = await Promise.all([
    fetchDailyOrderOptions(supabase),
    supabase.from('product_groups').select('id, name, sort_order').order('sort_order'),
    supabase.rpc('get_business_performance_salespeople'),
    getBusinessPerformanceShopGroups(),
  ])

  if (productGroupsResult.error) {
    throw new Error(`产品品类读取失败：${productGroupsResult.error.message}`)
  }
  if (performanceSalespeopleResult.error) {
    throw new Error(`业务员范围读取失败：${performanceSalespeopleResult.error.message}`)
  }
  if (!shopGroupsResult.ok || !shopGroupsResult.data) {
    throw new Error(shopGroupsResult.error || '店铺分组读取失败')
  }
  const shopGroups = shopGroupsResult.data
  const selectedShopGroupId = rawShopGroupId && shopGroups.some((group) => group.shop_group_id === rawShopGroupId)
    ? rawShopGroupId
    : undefined

  const performanceSalespeople = (performanceSalespeopleResult.data ?? []) as Pick<
    Profile,
    'id' | 'full_name' | 'email' | 'chinese_name'
  >[]
  const allowedSalespersonIds = new Set(performanceSalespeople.map((item) => item.id))
  const restrictedSalespersonIds = salespersonIds?.filter((id) => allowedSalespersonIds.has(id))
  const filters = {
    dateFrom,
    dateTo,
    receivedFrom,
    receivedTo,
    salespersonIds: canViewProfit
      ? salespersonIds
      : restrictedSalespersonIds?.length
        ? restrictedSalespersonIds
        : performanceSalespeople.map((item) => item.id),
    shopIds,
    shopGroupIds: selectedShopGroupId ? [selectedShopGroupId] : undefined,
    productGroupIds,
    shippingCategories,
  }
  const todayKey = getBusinessDateKey()
  const yearKey = todayKey.slice(0, 4)
  const yearRange = { from: `${yearKey}-01-01`, to: `${yearKey}-12-31` }
  // 新客首单区间：显式选了下单日期就按所选，否则默认今年年初至今。
  const newCustomerWindow = {
    from: dateFrom ?? `${todayKey.slice(0, 4)}-01-01`,
    to: dateTo ?? todayKey,
  }
  const newCustomerWindowExplicit = Boolean(dateFrom || dateTo)
  // 维度切换只改展示口径，筛选条件不变，因此一次取回全部维度，前端切换不再回服务端。
  const [
    summaryResult,
    groupResults,
    productResults,
    multiDimensionResult,
    cohortResult,
    newCustomerResult,
    monthlyOverviewResult,
  ] = await Promise.all([
    getBusinessPerformanceSummary(filters),
    Promise.all(GROUP_BY_KEYS.map((key) => getBusinessPerformanceByGroup(key, filters))),
    canViewProfit
      ? Promise.all([
          getBusinessPerformanceByProduct('catalog', filters),
          getBusinessPerformanceByProduct('custom', filters),
        ])
      : Promise.resolve([]),
    getBusinessPerformanceMultiDimension(multiDimensions, filters),
    getBusinessPerformanceCustomerCohorts(filters),
    getBusinessPerformanceNewCustomerFirstYear(filters, newCustomerWindow),
    getBusinessPerformanceMonthlyOverview(filters, yearRange),
  ])

  if (!summaryResult.ok || !summaryResult.data) {
    throw new Error(summaryResult.error || '业绩汇总读取失败')
  }
  if (!multiDimensionResult.ok || !multiDimensionResult.data) {
    throw new Error(multiDimensionResult.error || '多维销售总览读取失败')
  }
  if (!cohortResult.ok || !cohortResult.data) {
    throw new Error(cohortResult.error || '新老客户成交读取失败')
  }
  if (!newCustomerResult.ok || !newCustomerResult.data) {
    throw new Error(newCustomerResult.error || '新客户首年成交读取失败')
  }
  if (!monthlyOverviewResult.ok || !monthlyOverviewResult.data) {
    throw new Error(monthlyOverviewResult.error || '年度每月业绩读取失败')
  }

  const groupRowsByGroupBy: Partial<
    Record<BusinessPerformanceGroupBy, BusinessPerformanceGroupRow[]>
  > = {}
  GROUP_BY_KEYS.forEach((key, index) => {
    const result = groupResults[index]
    if (!result.ok || !result.data) {
      throw new Error(result.error || '业绩分组读取失败')
    }
    groupRowsByGroupBy[key] = result.data
  })
  const productRowsBySource: Partial<
    Record<BusinessPerformanceProductSource, BusinessPerformanceProductRow[]>
  > = {}
  if (canViewProfit) {
    const sources: BusinessPerformanceProductSource[] = ['catalog', 'custom']
    sources.forEach((source, index) => {
      const result = productResults[index]
      if (!result.ok || !result.data) {
        throw new Error(result.error || '产品业绩读取失败')
      }
      productRowsBySource[source] = result.data
    })
  }

  const salespeople = performanceSalespeople.map((salesperson) => ({
    value: salesperson.id,
    label: displayProfileName(salesperson, null),
  }))
  const shops = options.shops.map((shop) => ({
    value: shop.id,
    label: shop.name,
  }))
  const productGroups = (productGroupsResult.data ?? [] as ProductGroup[]).map((group) => ({
    value: group.id,
    label: group.name,
  }))

  return (
    <div className="space-y-6">
      <section className="rounded-xl border bg-card p-5 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-2">
            <div className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
              业绩分析
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">业务业绩</h1>
              <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
                按业务、渠道、时间、发货分类等维度汇总业务订单业绩；数据在服务端聚合，与订单级权限一致。
              </p>
            </div>
          </div>
          <PerformanceTargetSettings
            canEdit={canViewProfit}
            defaultPeriodKey={currentTargetMonthKey}
            initialMonthKey={initialTargetMonthKey}
            autoOpen={Boolean(initialTargetMonthKey)}
          />
        </div>
      </section>
      <PerformanceManager
        summary={summaryResult.data}
        groupRowsByGroupBy={groupRowsByGroupBy}
        productRowsBySource={productRowsBySource}
        multiDimensionRows={multiDimensionResult.data}
        customerCohortRows={cohortResult.data}
        newCustomerFirstYearRows={newCustomerResult.data}
        newCustomerWindow={newCustomerWindow}
        newCustomerWindowExplicit={newCustomerWindowExplicit}
        multiDimensions={multiDimensions}
        groupBy={effectiveGroupBy}
        filters={filters}
        dateRangeExplicit={dateRangeExplicit}
        receivedRangeExplicit={receivedRangeExplicit}
        salespeople={salespeople}
        shops={shops}
        productGroups={productGroups}
        shopGroups={shopGroups}
        selectedShopGroupId={selectedShopGroupId}
        monthlyOverviewRows={monthlyOverviewResult.data}
        yearKey={yearKey}
        canViewProfit={canViewProfit}
      />
    </div>
  )
}
