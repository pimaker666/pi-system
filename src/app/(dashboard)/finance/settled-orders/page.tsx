import Link from 'next/link'
import { SettledExchangeRateBar } from '@/components/finance/settled-exchange-rate-bar'
import { SettledOrderFiltersForm } from '@/components/finance/settled-order-filters'
import { SettledOrderSummaryView } from '@/components/finance/settled-order-summary-view'
import { SettledOrderTable } from '@/components/finance/settled-order-table'
import { hasCurrentPermission, requireFinancePage } from '@/lib/auth'
import {
  fetchSettledOrders,
  parseSettledOrderFilters,
} from '@/lib/business-order-settlements-server'
import { formatSettledPeriodLabel } from '@/lib/settled-order-summary'
import { createClient } from '@/lib/supabase/server'
import { cn } from '@/lib/utils'

export default async function FinanceSettledOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const [profile, canManageRate, search] = await Promise.all([
    requireFinancePage('settledOrders'),
    hasCurrentPermission('finance.exchange_rate'),
    searchParams,
  ])
  const filters = parseSettledOrderFilters(search)
  const view = search.view === 'summary' ? 'summary' : 'detail'
  const supabase = await createClient()

  const { periods, rows, options, summary } = await fetchSettledOrders(supabase, filters)

  function viewHref(target: 'detail' | 'summary') {
    const params = new URLSearchParams()
    if (filters.periodFrom) params.set('periodFrom', filters.periodFrom)
    if (filters.periodTo) params.set('periodTo', filters.periodTo)
    for (const value of filters.shop) params.append('shop', value)
    for (const value of filters.salesperson) params.append('salesperson', value)
    for (const value of filters.category) params.append('category', value)
    if (filters.q) params.set('q', filters.q)
    if (target === 'summary') params.set('view', 'summary')
    const query = params.toString()
    return query ? `/finance/settled-orders?${query}` : '/finance/settled-orders'
  }

  return (
    <div className="space-y-6">
      <section className="flex flex-wrap items-start justify-between gap-4 rounded-xl border bg-card p-5 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="min-w-0 space-y-3">
          <div className="inline-flex rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
            只算产品毛利率
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">已结算订单</h1>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
              在“订单成本”页结算的产品行归档到此处。明细列表可取消结算；汇总分析按结算年月、店铺、业务员与发货分类统计产品实收、结算成本与产品毛利率，只算产品本身，不扣运费、提成和手续费。
            </p>
          </div>
          <div className="inline-flex rounded-full border bg-card p-1 text-sm shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
            <Link
              href={viewHref('detail')}
              className={cn(
                'rounded-full px-4 py-1.5 transition',
                view === 'detail'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              明细列表
            </Link>
            <Link
              href={viewHref('summary')}
              className={cn(
                'rounded-full px-4 py-1.5 transition',
                view === 'summary'
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              汇总分析
            </Link>
          </div>
        </div>
        <div className="text-right text-xs text-muted-foreground">
          <div>
            账号：{profile.chinese_name || profile.full_name || profile.email}
          </div>
          <div>口径：产品毛利 = 产品实收 − 结算成本</div>
        </div>
      </section>

      <SettledOrderFiltersForm filters={filters} periods={periods} options={options} view={view} />

      <SettledExchangeRateBar plan={summary.ratePlan} canManage={canManageRate} />

      {rows.length === 0 ? (
        <div className="rounded-xl border bg-card py-14 text-center text-sm text-muted-foreground">
          当前筛选没有已结算的产品行
        </div>
      ) : view === 'summary' ? (
        <SettledOrderSummaryView
          summary={summary}
          filters={{
            shop: filters.shop,
            salesperson: filters.salesperson,
            category: filters.category,
            q: filters.q,
          }}
          periodLabel={formatSettledPeriodLabel(filters.periodFrom, filters.periodTo)}
        />
      ) : (
        <SettledOrderTable rows={rows} />
      )}
    </div>
  )
}
