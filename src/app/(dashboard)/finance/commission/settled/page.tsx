import Link from 'next/link'
import { CommissionManager } from '@/components/finance/commission-manager'
import { CommissionSummary } from '@/components/finance/commission-summary'
import { OperatorCommissionManager } from '@/components/finance/operator-commission-manager'
import { requireFinancePage } from '@/lib/auth'
import { fetchBusinessOrderCommissions } from '@/lib/business-order-commissions-server'
import { parseBusinessOrderCommissionFilters } from '@/lib/business-order-commission'
import { fetchDailyOrderOptions } from '@/lib/daily-orders-server'
import {
  fetchOperatorCandidates,
  fetchOperatorCommission,
  fetchShopOperatorRules,
} from '@/lib/operator-commission-server'
import { createClient } from '@/lib/supabase/server'
import { cn, displayProfileName } from '@/lib/utils'

function scalar(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw
}

export default async function SettledCommissionPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const profile = await requireFinancePage('commissionSettled')
  const search = await searchParams
  const view = scalar(search.view) === 'operator' ? 'operator' : 'business'
  const filters = parseBusinessOrderCommissionFilters(search)
  const supabase = await createClient()

  const tab = (
    <div className="mt-3 inline-flex rounded-full border bg-card p-1 text-sm shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
      <Link
        href="/finance/commission/settled"
        className={cn(
          'rounded-full px-4 py-1.5 transition',
          view === 'business' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
        )}
      >
        业务提成
      </Link>
      <Link
        href="/finance/commission/settled?view=operator"
        className={cn(
          'rounded-full px-4 py-1.5 transition',
          view === 'operator' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
        )}
      >
        运营提成
      </Link>
    </div>
  )

  if (view === 'operator') {
    const [options, operators, shopRules, result] = await Promise.all([
      fetchDailyOrderOptions(supabase),
      fetchOperatorCandidates(supabase),
      fetchShopOperatorRules(supabase),
      fetchOperatorCommission(supabase, filters, { scope: 'settled', includeSummary: true }),
    ])

    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold">已结清订单</h1>
          <p className="text-sm text-muted-foreground">
            运营提成确认结清后归档于此；上方按运营人 + 结清月份汇总提成合计，美元按结清时锁定的汇率折算。
          </p>
          {tab}
        </div>
        <OperatorCommissionManager
          rows={result.rows}
          totalCount={result.totalCount}
          filters={filters}
          summary={result.summary}
          shopRules={shopRules}
          operators={operators}
          shops={options.shops.map((shop) => ({ id: shop.id, name: shop.name }))}
          salespeople={options.salespeople.map((person) => ({
            id: person.id,
            name: displayProfileName(person),
          }))}
          shopGroups={options.groups.map((group) => ({ id: group.id, name: group.name }))}
          actorRole={profile.role}
          actorId={profile.id}
          canManageRules={false}
          canManageClearance={false}
          canCancelClearances
          readOnly
          showSummary
          exportScope="settled"
        />
      </div>
    )
  }

  const [options, commissions] = await Promise.all([
    fetchDailyOrderOptions(supabase),
    fetchBusinessOrderCommissions(supabase, filters, filters.page, undefined, 'settled', true, true),
  ])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">已结清订单</h1>
        <p className="text-sm text-muted-foreground">已确认结清的提成产品行归档于此；部分结清的订单只显示已结清行，未结清行仍保留在提成计算。点击订单号可进入详情，财务和管理员仍可作废。</p>
        {tab}
      </div>
      <CommissionSummary totals={commissions.summary ?? []} showSupervisorShares />
      <CommissionManager
        rows={commissions.rows}
        totalCount={commissions.totalCount}
        filters={filters}
        categoryRates={commissions.categoryRates}
        customerTags={commissions.customerTags}
        customOrderRates={commissions.customOrderRates}
        commissionRules={commissions.commissionRules}
        defaultFreightCommissionRate={commissions.defaultFreightCommissionRate}
        canManageCategoryRates={false}
        canManageExchangeRate={false}
        isAdmin={false}
        actor={profile}
        readOnly
        canCancelClearances
        exportScope="settled"
        options={options}
      />
    </div>
  )
}
