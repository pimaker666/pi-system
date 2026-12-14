'use client'

import { useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import type { CommissionSummaryTotal } from '@/lib/business-order-commission'
import {
  findLatestActivePeriod,
  groupTotalsByYearMonth,
  groupYearTotalsBySalesperson,
} from '@/lib/commission-summary-group'

interface SummaryAmounts {
  productAmount: number
  freightAmount: number
  supervisorAmount: number
  missingRateCount: number
}

interface SummaryTableRow {
  id: string
  name: string
  amounts: SummaryAmounts
}

const amountFormat = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function formatAmount(value: number) {
  const amount = Number(value)
  return Number.isFinite(amount) ? amountFormat.format(amount) : '—'
}

function displayAmount(value: number) {
  return Number(value) === 0 ? '—' : formatAmount(value)
}

function sumRows(rows: CommissionSummaryTotal[]): SummaryAmounts {
  return rows.reduce<SummaryAmounts>(
    (amounts, row) => ({
      productAmount: amounts.productAmount + row.productAmount,
      freightAmount: amounts.freightAmount + row.freightAmount,
      supervisorAmount: amounts.supervisorAmount + row.supervisorAmount,
      missingRateCount: amounts.missingRateCount + row.missingRateCount,
    }),
    { productAmount: 0, freightAmount: 0, supervisorAmount: 0, missingRateCount: 0 },
  )
}

function rowTotal(row: CommissionSummaryTotal, includeSupervisor: boolean) {
  return row.productAmount + row.freightAmount + (includeSupervisor ? row.supervisorAmount : 0)
}

function amountsTotal(amounts: SummaryAmounts, includeSupervisor: boolean) {
  return amounts.productAmount + amounts.freightAmount + (includeSupervisor ? amounts.supervisorAmount : 0)
}

function toggleKey(setter: (next: Set<string>) => void, current: Set<string>, key: string) {
  const next = new Set(current)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  setter(next)
}

function ZeroEmpty({
  message,
  onShowZero,
}: {
  message: string
  onShowZero: () => void
}) {
  return (
    <div className="rounded-lg border border-dashed bg-muted/10 px-4 py-6 text-center text-sm text-muted-foreground">
      {message}
      <button
        type="button"
        className="ml-1 font-medium text-primary underline-offset-4 hover:underline"
        onClick={onShowZero}
      >
        显示零提成人员
      </button>
    </div>
  )
}

function SummaryTable({
  rows,
  includeSupervisor,
}: {
  rows: SummaryTableRow[]
  includeSupervisor: boolean
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th className="px-4 py-2.5 text-left font-medium">收益人</th>
            <th className="px-4 py-2.5 text-right font-medium">产品提成</th>
            <th className="px-4 py-2.5 text-right font-medium">运费提成</th>
            {includeSupervisor && (
              <th className="px-4 py-2.5 text-right font-medium">主管分成</th>
            )}
            <th className="px-4 py-2.5 text-right font-medium">合计</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((row) => {
            const total = amountsTotal(row.amounts, includeSupervisor)
            const zero = total === 0
            return (
              <tr key={row.id} className="transition-colors hover:bg-muted/30">
                <td className="px-4 py-3">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className={zero ? 'text-muted-foreground' : 'font-medium'}>
                      {row.name}
                    </span>
                    {zero && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        无提成
                      </span>
                    )}
                    {row.amounts.missingRateCount > 0 && (
                      <span className="text-xs text-amber-600">
                        {row.amounts.missingRateCount} 行未计入
                      </span>
                    )}
                  </span>
                </td>
                <td
                  className={`px-4 py-3 text-right tabular-nums ${
                    row.amounts.productAmount === 0 ? 'text-muted-foreground/60' : ''
                  }`}
                >
                  {displayAmount(row.amounts.productAmount)}
                </td>
                <td
                  className={`px-4 py-3 text-right tabular-nums ${
                    row.amounts.freightAmount === 0 ? 'text-muted-foreground/60' : ''
                  }`}
                >
                  {displayAmount(row.amounts.freightAmount)}
                </td>
                {includeSupervisor && (
                  <td
                    className={`px-4 py-3 text-right tabular-nums ${
                      row.amounts.supervisorAmount === 0 ? 'text-muted-foreground/60' : ''
                    }`}
                  >
                    {displayAmount(row.amounts.supervisorAmount)}
                  </td>
                )}
                <td
                  className={`px-4 py-3 text-right tabular-nums ${
                    zero ? 'text-muted-foreground/60' : 'font-semibold'
                  }`}
                >
                  {displayAmount(total)}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function CommissionSummary({
  totals,
  showSalesperson = true,
  showSupervisorShares = false,
}: {
  /** 服务端按「收益人 + 结清归属月」预先汇总好的行，组件只负责分组渲染。 */
  totals: CommissionSummaryTotal[]
  showSalesperson?: boolean
  /** 是否单列主管分成收益人行（财务已结清总览用；「我的提成」有独立分成区块）。 */
  showSupervisorShares?: boolean
}) {
  const groups = useMemo(() => groupTotalsByYearMonth(totals), [totals])
  const includeSupervisor =
    showSupervisorShares && totals.some((total) => total.supervisorAmount !== 0)
  const [selectedYear, setSelectedYear] = useState<string | null>(null)
  const activeGroup = useMemo(
    () => groups.find((group) => group.year === selectedYear) ?? groups[0] ?? null,
    [groups, selectedYear],
  )
  const latestPeriod = activeGroup?.months[0]?.period ?? null
  const defaultPeriod = useMemo(
    () =>
      activeGroup
        ? findLatestActivePeriod(
            activeGroup.months.flatMap((month) => month.rows),
            (row) => rowTotal(row, includeSupervisor),
          )
        : null,
    [activeGroup, includeSupervisor],
  )
  const [expandedPeriods, setExpandedPeriods] = useState<Set<string>>(
    () => new Set(defaultPeriod ? [defaultPeriod] : []),
  )
  const [showZero, setShowZero] = useState(false)
  const activePeriods = activeGroup?.months.map((month) => month.period) ?? []

  const keepRow = (row: CommissionSummaryTotal) =>
    showZero || rowTotal(row, includeSupervisor) !== 0 || row.missingRateCount > 0

  const keepAmounts = (amounts: SummaryAmounts) =>
    showZero || amountsTotal(amounts, includeSupervisor) !== 0 || amounts.missingRateCount > 0

  const hiddenPersonCount = activeGroup
    ? groupYearTotalsBySalesperson(activeGroup.months).filter(
        (person) => !keepAmounts(sumRows(person.rows)),
      ).length
    : 0

  const selectYear = (year: string) => {
    setSelectedYear(year)
    const group = groups.find((item) => item.year === year)
    const period = group
      ? findLatestActivePeriod(
          group.months.flatMap((month) => month.rows),
          (row) => rowTotal(row, includeSupervisor),
        )
      : null
    if (period) {
      setExpandedPeriods((current) => new Set(current).add(period))
    }
  }

  const description = showSalesperson
    ? `切换年份查看对应年度，展开月份查看明细。产品提成（业务员实得）、运费提成${
        includeSupervisor ? '与主管分成' : ''
      }分列展示；金额单位 CNY，零提成人员默认收起。`
    : '切换年份查看对应年度，并按结清归属月汇总产品提成（业务员实得）与运费提成；金额单位 CNY。'

  return (
    <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b bg-muted/20 px-4 py-4 sm:px-5">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold tracking-tight">已结清提成总览</h2>
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">{description}</p>
        </div>
        {showSalesperson && totals.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setExpandedPeriods(new Set(activePeriods))}
            >
              全部展开
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setExpandedPeriods(new Set())}
            >
              收起全部
            </Button>
            {(hiddenPersonCount > 0 || showZero) && (
              <Button
                type="button"
                variant={showZero ? 'secondary' : 'outline'}
                size="sm"
                aria-pressed={showZero}
                onClick={() => setShowZero((current) => !current)}
              >
                {showZero ? '隐藏零提成' : `显示 ${hiddenPersonCount} 位零提成`}
              </Button>
            )}
          </div>
        )}
      </div>

      {groups.length > 1 && (
        <div className="flex items-center gap-3 overflow-x-auto border-b bg-background px-4 py-2.5 sm:px-5">
          <span className="shrink-0 text-xs font-medium text-muted-foreground">年份</span>
          <div className="flex shrink-0 items-center gap-1.5">
            {groups.map((group) => {
              const active = group.year === activeGroup?.year
              return (
                <button
                  key={group.year}
                  type="button"
                  aria-pressed={active}
                  onClick={() => selectYear(group.year)}
                  className={`shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium transition-colors ${
                    active
                      ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                      : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {group.year} 年
                </button>
              )
            })}
          </div>
          <span className="ml-auto hidden shrink-0 text-xs text-muted-foreground sm:block">
            仅显示所选年度
          </span>
        </div>
      )}

      <div className="p-4 sm:p-5">
        {totals.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-10 text-center text-sm text-muted-foreground">
            暂无已结清提成
          </p>
        ) : (
          <div className="space-y-4">
            {groups
              .filter((group) => group.year === activeGroup?.year)
              .map((group) => {
                const yearAmounts = sumRows(group.months.flatMap((month) => month.rows))
                const yearTotal = amountsTotal(yearAmounts, includeSupervisor)
                const yearPeople = groupYearTotalsBySalesperson(group.months).map((person) => ({
                  salespersonName: person.salespersonName,
                  amounts: sumRows(person.rows),
                }))
                const visiblePeople = yearPeople.filter((person) => keepAmounts(person.amounts))
                const hiddenPeople = yearPeople.length - visiblePeople.length
                const zeroPeople = yearPeople.filter(
                  (person) => amountsTotal(person.amounts, includeSupervisor) === 0,
                ).length
                const yearContext = showSalesperson
                  ? showZero
                    ? `${group.months.length} 个结清月 · ${yearPeople.length} 位收益人（含 ${zeroPeople} 位零提成）`
                    : hiddenPeople > 0
                      ? `${group.months.length} 个结清月 · ${visiblePeople.length} 位收益人 · ${hiddenPeople} 位零提成已隐藏`
                      : `${group.months.length} 个结清月 · ${yearPeople.length} 位收益人`
                  : `${group.months.length} 个结清月 · 按月查看`

                return (
                  <div key={group.year} className="overflow-hidden rounded-xl border bg-background">
                    <header className="flex flex-wrap items-start justify-between gap-4 border-b bg-muted/20 px-4 py-4 sm:px-5">
                      <div className="min-w-0 space-y-1">
                        <h3 className="text-xl font-semibold tracking-tight">{group.year} 年</h3>
                        <p className="text-xs text-muted-foreground">{yearContext}</p>
                      </div>
                      <div className="flex flex-col items-start gap-1 sm:items-end">
                        <span className="text-xs font-medium text-muted-foreground">
                          年度总提成（CNY）
                        </span>
                        <strong className="text-3xl font-semibold leading-none tracking-tight tabular-nums">
                          {formatAmount(yearTotal)}
                        </strong>
                      </div>
                    </header>

                    <div className="space-y-5 px-4 py-4 sm:px-5 sm:py-5">
                      <div
                        className={`grid grid-cols-2 overflow-hidden rounded-lg border ${
                          includeSupervisor ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                        }`}
                      >
                        <div className="bg-muted/20 px-4 py-3">
                          <span className="block text-xs text-muted-foreground">产品提成</span>
                          <strong className="mt-1 block whitespace-nowrap text-lg font-semibold tabular-nums">
                            {formatAmount(yearAmounts.productAmount)}
                          </strong>
                        </div>
                        <div className="border-l bg-muted/20 px-4 py-3">
                          <span className="block text-xs text-muted-foreground">运费提成</span>
                          <strong className="mt-1 block whitespace-nowrap text-lg font-semibold tabular-nums">
                            {formatAmount(yearAmounts.freightAmount)}
                          </strong>
                        </div>
                        {includeSupervisor && (
                          <div className="col-span-2 border-t bg-muted/20 px-4 py-3 sm:col-span-1 sm:border-l sm:border-t-0">
                            <span className="block text-xs text-muted-foreground">主管分成</span>
                            <strong className="mt-1 block whitespace-nowrap text-lg font-semibold tabular-nums">
                              {formatAmount(yearAmounts.supervisorAmount)}
                            </strong>
                          </div>
                        )}
                      </div>

                      {showSalesperson ? (
                        <>
                          <div className="space-y-2.5">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                                <span className="h-3.5 w-0.5 rounded-full bg-primary/70" />
                                年度人员汇总
                              </h4>
                              <span className="text-xs text-muted-foreground">
                                {yearAmounts.missingRateCount > 0 ? (
                                  <span className="text-amber-600">
                                    {yearAmounts.missingRateCount} 行美元订单未计入
                                  </span>
                                ) : (
                                  `按收益人合并 ${group.months.length} 个结清月`
                                )}
                              </span>
                            </div>
                            {visiblePeople.length > 0 ? (
                              <div className="overflow-hidden rounded-lg border">
                                <SummaryTable
                                  rows={visiblePeople.map((person) => ({
                                    id: person.salespersonName,
                                    name: person.salespersonName,
                                    amounts: person.amounts,
                                  }))}
                                  includeSupervisor={includeSupervisor}
                                />
                              </div>
                            ) : (
                              <ZeroEmpty
                                message="本年度暂无有提成的收益人"
                                onShowZero={() => setShowZero(true)}
                              />
                            )}
                          </div>

                          <div className="space-y-2.5 border-t pt-5">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                                <span className="h-3.5 w-0.5 rounded-full bg-primary/70" />
                                月度明细
                              </h4>
                              <span className="text-xs text-muted-foreground">
                                最近有提成的月份已默认展开
                              </span>
                            </div>
                            <div className="overflow-hidden rounded-lg border">
                              {group.months.map((month, monthIndex) => {
                                const monthAmounts = sumRows(month.rows)
                                const visibleRows = month.rows.filter(keepRow)
                                const monthExpanded = expandedPeriods.has(month.period)
                                const hiddenCount = month.rows.length - visibleRows.length
                                const monthTotal = amountsTotal(monthAmounts, includeSupervisor)
                                const isZero = monthTotal === 0
                                const isLatest = month.period === latestPeriod
                                const monthMeta =
                                  hiddenCount > 0
                                    ? visibleRows.length === 0
                                      ? `${hiddenCount} 位零提成`
                                      : `${visibleRows.length} 人 · ${hiddenCount} 位零提成已隐藏`
                                    : `${month.rows.length} 人`

                                return (
                                  <div
                                    key={month.period}
                                    className={monthIndex > 0 ? 'border-t' : undefined}
                                  >
                                    <button
                                      type="button"
                                      className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-4 py-3 text-left transition-colors hover:bg-muted/40"
                                      aria-expanded={monthExpanded}
                                      onClick={() =>
                                        toggleKey(
                                          setExpandedPeriods,
                                          expandedPeriods,
                                          month.period,
                                        )
                                      }
                                    >
                                      {monthExpanded ? (
                                        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                                      ) : (
                                        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                                      )}
                                      <span className="text-sm font-semibold tabular-nums">
                                        {month.period}
                                      </span>
                                      {isLatest && (
                                        <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary ring-1 ring-inset ring-primary/20">
                                          最新
                                        </span>
                                      )}
                                      {isZero && (
                                        <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                          无提成
                                        </span>
                                      )}
                                      <span className="text-xs text-muted-foreground">
                                        {monthMeta}
                                      </span>
                                      {monthAmounts.missingRateCount > 0 && (
                                        <span className="text-xs text-amber-600">
                                          {monthAmounts.missingRateCount} 行未计入
                                        </span>
                                      )}
                                      <span className="ml-auto flex items-baseline gap-1.5">
                                        {isZero ? (
                                          <span className="text-sm text-muted-foreground">—</span>
                                        ) : (
                                          <>
                                            <span className="text-xs text-muted-foreground">
                                              合计
                                            </span>
                                            <strong className="whitespace-nowrap text-sm font-semibold tabular-nums">
                                              {formatAmount(monthTotal)}
                                            </strong>
                                          </>
                                        )}
                                      </span>
                                    </button>

                                    {monthExpanded && (
                                      <div className="border-t bg-muted/10 px-2 py-2 sm:px-3">
                                        {visibleRows.length > 0 ? (
                                          <div className="overflow-hidden rounded-md border bg-background">
                                            <SummaryTable
                                              rows={visibleRows.map((row) => ({
                                                id: `${row.salespersonName}-${row.period}`,
                                                name: row.salespersonName,
                                                amounts: row,
                                              }))}
                                              includeSupervisor={includeSupervisor}
                                            />
                                          </div>
                                        ) : (
                                          <ZeroEmpty
                                            message="本月收益人均为 0 提成"
                                            onShowZero={() => setShowZero(true)}
                                          />
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        </>
                      ) : (
                        <div className="overflow-x-auto rounded-lg border">
                          <table className="w-full min-w-[560px] text-sm">
                            <thead className="bg-muted/50 text-xs text-muted-foreground">
                              <tr>
                                <th className="px-4 py-2.5 text-left font-medium">结清归属月</th>
                                <th className="px-4 py-2.5 text-right font-medium">产品提成</th>
                                <th className="px-4 py-2.5 text-right font-medium">运费提成</th>
                                {includeSupervisor && (
                                  <th className="px-4 py-2.5 text-right font-medium">主管分成</th>
                                )}
                                <th className="px-4 py-2.5 text-right font-medium">总提成</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y">
                              {group.months.map((month) => {
                                const monthAmounts = sumRows(month.rows)
                                const total = amountsTotal(monthAmounts, includeSupervisor)
                                const zero = total === 0
                                return (
                                  <tr key={month.period} className="transition-colors hover:bg-muted/30">
                                    <td className="px-4 py-3">
                                      <span className="flex flex-wrap items-center gap-1.5">
                                        <span
                                          className={zero ? 'text-muted-foreground' : 'font-medium'}
                                        >
                                          {month.period}
                                        </span>
                                        {zero && (
                                          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                            无提成
                                          </span>
                                        )}
                                        {monthAmounts.missingRateCount > 0 && (
                                          <span className="text-xs text-amber-600">
                                            {monthAmounts.missingRateCount} 行未计入
                                          </span>
                                        )}
                                      </span>
                                    </td>
                                    <td
                                      className={`px-4 py-3 text-right tabular-nums ${
                                        monthAmounts.productAmount === 0
                                          ? 'text-muted-foreground/60'
                                          : ''
                                      }`}
                                    >
                                      {displayAmount(monthAmounts.productAmount)}
                                    </td>
                                    <td
                                      className={`px-4 py-3 text-right tabular-nums ${
                                        monthAmounts.freightAmount === 0
                                          ? 'text-muted-foreground/60'
                                          : ''
                                      }`}
                                    >
                                      {displayAmount(monthAmounts.freightAmount)}
                                    </td>
                                    {includeSupervisor && (
                                      <td
                                        className={`px-4 py-3 text-right tabular-nums ${
                                          monthAmounts.supervisorAmount === 0
                                            ? 'text-muted-foreground/60'
                                            : ''
                                        }`}
                                      >
                                        {displayAmount(monthAmounts.supervisorAmount)}
                                      </td>
                                    )}
                                    <td
                                      className={`px-4 py-3 text-right tabular-nums ${
                                        zero ? 'text-muted-foreground/60' : 'font-semibold'
                                      }`}
                                    >
                                      {displayAmount(total)}
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
          </div>
        )}
      </div>
    </section>
  )
}
