import { getBusinessOrderProfitRowsForRange } from '@/lib/actions/business-order-profit'
import { getProfitExpenseYearBoard } from '@/lib/actions/profit-expenses'
import { ProfitDashboard } from '@/components/finance/profit-dashboard'
import { parseProfitRange, profitPeriodsForRange } from '@/lib/profit-range'
import type { ProfitExpenseYearBoard } from '@/lib/profit-expenses'
import { getBusinessDateKey } from '@/lib/business-orders'
import { requireFinancePage } from '@/lib/auth'

function currentMonth() {
  return getBusinessDateKey().slice(0, 7)
}

/** 费用编辑器固定编辑单月；优先保留 URL 中属于当前年度的月份。 */
function resolveExpensePeriod(
  rawValue: string | string[] | undefined,
  range: ReturnType<typeof parseProfitRange>,
  current: string,
) {
  const value = Array.isArray(rawValue) ? rawValue[0] : rawValue
  if (value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && value.startsWith(`${range.year}-`)) {
    return value
  }
  if (range.periods.includes(current)) return current
  return range.periods[range.periods.length - 1] ?? `${range.year}-01`
}

export default async function FinanceProfitPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const profile = await requireFinancePage('profit')
  const raw = await searchParams
  const currentMonthValue = currentMonth()
  const currentYear = currentMonthValue.slice(0, 4)
  const range = parseProfitRange(raw, currentYear)
  const expensePeriod = resolveExpensePeriod(raw.expensePeriod, range, currentMonthValue)
  const canManageExpenses = profile.role === 'admin' || profile.role === 'finance'
  const yearPeriods = profitPeriodsForRange(range.year, [])

  const [allRows, expenseBoard] = await Promise.all([
    getBusinessOrderProfitRowsForRange({ periods: yearPeriods }),
    canManageExpenses
      ? getProfitExpenseYearBoard(yearPeriods)
      : Promise.resolve<ProfitExpenseYearBoard | null>(null),
  ])

  return (
    <ProfitDashboard
      initialYear={range.year}
      initialMonthCodes={range.monthCodes}
      initialExpensePeriod={expensePeriod}
      initialRows={allRows}
      expenseBoard={expenseBoard}
      canManageExpenses={canManageExpenses}
      currentMonthValue={currentMonthValue}
      currentYear={currentYear}
    />
  )
}
