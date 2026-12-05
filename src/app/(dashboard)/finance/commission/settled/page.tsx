import { CommissionManager } from '@/components/finance/commission-manager'
import { CommissionSummary } from '@/components/finance/commission-summary'
import { requireFinancePage } from '@/lib/auth'
import { fetchBusinessOrderCommissions } from '@/lib/business-order-commissions-server'
import { parseBusinessOrderCommissionFilters } from '@/lib/business-order-commission'
import { fetchDailyOrderOptions } from '@/lib/daily-orders-server'
import { createClient } from '@/lib/supabase/server'

export default async function SettledCommissionPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const profile = await requireFinancePage('commissionSettled')
  const filters = parseBusinessOrderCommissionFilters(await searchParams)
  const supabase = await createClient()
  const [options, commissions] = await Promise.all([
    fetchDailyOrderOptions(supabase),
    fetchBusinessOrderCommissions(supabase, filters, filters.page, undefined, 'settled', true),
  ])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">已结清订单</h1>
        <p className="text-sm text-muted-foreground">所有产品行均已确认结清的订单归档于此；点击订单号可进入详情，财务和管理员仍可作废。</p>
      </div>
      <CommissionSummary totals={commissions.summary ?? []} />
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
