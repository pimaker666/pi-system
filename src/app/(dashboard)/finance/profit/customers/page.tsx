import { getCustomerProfitRowsForRange } from '@/lib/actions/business-order-profit'
import { CustomerProfitPreview } from '@/components/finance/customer-profit-preview'
import { getBusinessDateKey } from '@/lib/business-orders'
import { requireFinancePage } from '@/lib/auth'
import {
  filterProfitRowsByPeriods,
  parseProfitRange,
  profitPeriodsForRange,
} from '@/lib/profit-range'

function currentMonth() {
  return getBusinessDateKey().slice(0, 7)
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
  const yearPeriods = profitPeriodsForRange(range.year, [])
  const yearRows = await getCustomerProfitRowsForRange({ periods: yearPeriods })
  const rows = filterProfitRowsByPeriods(yearRows, range.periods)

  return (
    <CustomerProfitPreview
      initialRows={rows}
      initialYear={range.year}
      initialMonthCodes={range.monthCodes}
      currentYear={currentYear}
    />
  )
}
