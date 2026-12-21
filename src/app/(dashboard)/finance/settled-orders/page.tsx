import { SettledExchangeRateBar } from '@/components/finance/settled-exchange-rate-bar'
import { SettledOrderFiltersForm } from '@/components/finance/settled-order-filters'
import { SettledOrderMultiView } from '@/components/finance/settled-order-multi-view'
import { SettledOrderSummaryView } from '@/components/finance/settled-order-summary-view'
import { SettledOrderTable } from '@/components/finance/settled-order-table'
import {
  SettledOrderViewTabs,
  type SettledOrderView,
} from '@/components/finance/settled-order-view-tabs'
import { hasCurrentPermission, requireFinancePage } from '@/lib/auth'
import {
  fetchSettledOrders,
  parseSettledMultiDimensions,
  parseSettledOrderFilters,
} from '@/lib/business-order-settlements-server'
import { formatSettledPeriodLabel } from '@/lib/settled-order-summary'
import { createClient } from '@/lib/supabase/server'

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
  const view: SettledOrderView =
    search.view === 'summary' ? 'summary' : search.view === 'multi' ? 'multi' : 'detail'
  const multiDimensions = parseSettledMultiDimensions(search)
  const supabase = await createClient()

  const { periods, rows, options, summary } = await fetchSettledOrders(supabase, filters)

  return (
    // 页头、筛选和汇率条压成紧凑布局：上方区块原本占掉大半屏，把明细表顶到视口最底边。
    // 收紧后默认视图里表格完整落在屏幕上半区，下方留有明显空白，多行时再向下滚动。
    // 底部仍留滚动余量，滚到最底时最后一行不会贴着屏幕底边。
    <div className="space-y-4 pb-16 md:pb-20">
      <section className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-semibold tracking-tight">成本已结算</h1>
            <span className="inline-flex rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700">
              只算产品毛利率
            </span>
            <SettledOrderViewTabs view={view} />
          </div>
          <div className="text-right text-xs leading-5 text-muted-foreground">
            <div>
              账号：{profile.chinese_name || profile.full_name || profile.email}
            </div>
            <div>口径：产品毛利 = 产品实收 − 结算成本</div>
          </div>
        </div>
        <p className="mt-2 text-xs leading-5 text-muted-foreground">
          在“订单成本”页结算的产品行归档到此处。明细列表可取消结算，也可带原因调整已结算成本——调整直接修正归档、不撤销结算，并追加只读审计记录；汇总分析按结算年月、店铺、业务员与发货分类统计产品实收、结算成本与产品毛利率，多维总览可把任意三个维度组合成行列交叉表，只算产品本身，不扣运费、提成和手续费。
        </p>
      </section>

      <SettledOrderFiltersForm
        filters={filters}
        periods={periods}
        options={options}
        view={view}
        multiDimensions={multiDimensions}
      />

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
      ) : view === 'multi' ? (
        <SettledOrderMultiView
          rows={rows}
          dimensions={multiDimensions}
          periodLabel={formatSettledPeriodLabel(filters.periodFrom, filters.periodTo)}
        />
      ) : (
        <SettledOrderTable rows={rows} />
      )}
    </div>
  )
}
