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
    <div className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
      {message}
      <button
        type="button"
        className="ml-1 text-primary underline-offset-4 hover:underline"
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
      <table className="w-full min-w-[540px] text-sm">
        <thead className="bg-muted/40 text-[11px] text-muted-foreground">
          <tr>
            <th className="px-3 py-2 text-left font-medium">收益人</th>
            <th className="px-3 py-2 text-right font-medium">产品提成</th>
            <th className="px-3 py-2 text-right font-medium">运费提成</th>
            {includeSupervisor && (
              <th className="px-3 py-2 text-right font-medium">主管分成</th>
            )}
            <th className="px-3 py-2 text-right font-medium">合计</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const total = amountsTotal(row.amounts, includeSupervisor)
            const zero = total === 0
            return (
              <tr key={row.id} className="border-t">
                <td className="px-3 py-2">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className={zero ? 'text-muted-foreground' : ''}>{row.name}</span>
                    {zero && (
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        无提成
                      </span>
                    )}
                    {row.amounts.missingRateCount > 0 && (
                      <span className="text-[11px] text-amber-600">
                        {row.amounts.missingRateCount} 行未计入
                      </span>
                    )}
                  </span>
                </td>
                <td
                  className={`px-3 py-2 text-right tabular-nums ${
                    row.amounts.productAmount === 0 ? 'text-muted-foreground/60' : ''
                  }`}
                >
                  {displayAmount(row.amounts.productAmount)}
                </td>
                <td
                  className={`px-3 py-2 text-right tabular-nums ${
                    row.amounts.freightAmount === 0 ? 'text-muted-foreground/60' : ''
                  }`}
                >
                  {displayAmount(row.amounts.freightAmount)}
                </td>
                {includeSupervisor && (
                  <td
                    className={`px-3 py-2 text-right tabular-nums ${
                      row.amounts.supervisorAmount === 0 ? 'text-muted-foreground/60' : ''
                    }`}
                  >
                    {displayAmount(row.amounts.supervisorAmount)}
                  </td>
                )}
                <td
                  className={`px-3 py-2 text-right tabular-nums ${
                    zero ? 'text-muted-foreground/60' : 'font-medium'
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
  const latestPeriod = groups[0]?.months[0]?.period ?? null
  const defaultPeriod = useMemo(
    () => findLatestActivePeriod(totals, (row) => rowTotal(row, includeSupervisor)),
    [totals, includeSupervisor],
  )
  const [expandedPeriods, setExpandedPeriods] = useState<Set<string>>(
    () => new Set(defaultPeriod ? [defaultPeriod] : []),
  )
  const [showZero, setShowZero] = useState(false)
  const allPeriods = groups.flatMap((group) => group.months.map((month) => month.period))

  const keepRow = (row: CommissionSummaryTotal) =>
    showZero || rowTotal(row, includeSupervisor) !== 0 || row.missingRateCount > 0

  const keepAmounts = (amounts: SummaryAmounts) =>
    showZero || amountsTotal(amounts, includeSupervisor) !== 0 || amounts.missingRateCount > 0

  const hiddenPersonCount = groups.reduce((count, group) => {
    const people = groupYearTotalsBySalesperson(group.months)
    return (
      count +
      people.filter((person) => !keepAmounts(sumRows(person.rows))).length
    )
  }, 0)

  const description = showSalesperson
    ? `按年度汇总各收益人提成，再展开月份查看明细；产品提成（业务员实得）、运费提成${
        includeSupervisor ? '与主管分成' : ''
      }分列展示。金额单位 CNY，「—」表示 0.00，零提成人员默认收起。`
    : '按年度 → 结清归属月汇总产品提成（业务员实得）与运费提成；金额单位 CNY，「—」表示 0.00。'

  return (
    <section className="space-y-3 rounded-md border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">已结清提成总览</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {showSalesperson && totals.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setExpandedPeriods(new Set(allPeriods))}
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

      {totals.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">暂无已结清提成</p>
      ) : (
        <div className="space-y-3">
          {groups.map((group) => {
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
              <div key={group.year} className="overflow-hidden rounded-md border bg-background">
                <header className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-4">
                  <div className="min-w-0">
                    <h3 className="text-base font-semibold">{group.year} 年</h3>
                    <p className="mt-0.5 text-[11.5px] text-muted-foreground">{yearContext}</p>
                  </div>
                  <div className="flex items-baseline gap-1.5 whitespace-nowrap sm:ml-auto">
                    <span className="text-[10.5px] text-muted-foreground">年度总提成</span>
                    <strong className="text-2xl font-semibold leading-none tabular-nums">
                      {formatAmount(yearTotal)}
                    </strong>
                    <span className="text-[10px] text-muted-foreground">CNY</span>
                  </div>
                </header>

                <div className="space-y-4 px-4 pb-4">
                  <div
                    className={`grid divide-x overflow-hidden rounded-md border bg-muted/20 ${
                      includeSupervisor ? 'grid-cols-3' : 'grid-cols-2'
                    }`}
                  >
                    <div className="px-3 py-2.5">
                      <span className="block text-[10.5px] text-muted-foreground">产品提成</span>
                      <strong className="mt-0.5 block whitespace-nowrap text-sm font-semibold tabular-nums">
                        {formatAmount(yearAmounts.productAmount)}
                      </strong>
                    </div>
                    <div className="px-3 py-2.5">
                      <span className="block text-[10.5px] text-muted-foreground">运费提成</span>
                      <strong className="mt-0.5 block whitespace-nowrap text-sm font-semibold tabular-nums">
                        {formatAmount(yearAmounts.freightAmount)}
                      </strong>
                    </div>
                    {includeSupervisor && (
                      <div className="px-3 py-2.5">
                        <span className="block text-[10.5px] text-muted-foreground">主管分成</span>
                        <strong className="mt-0.5 block whitespace-nowrap text-sm font-semibold tabular-nums">
                          {formatAmount(yearAmounts.supervisorAmount)}
                        </strong>
                      </div>
                    )}
                  </div>

                  {showSalesperson ? (
                    <>
                      <div>
                        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                          <h4 className="text-xs font-medium text-muted-foreground">
                            年度人员汇总
                          </h4>
                          <span className="text-[11px] text-muted-foreground">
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
                          <SummaryTable
                            rows={visiblePeople.map((person) => ({
                              id: person.salespersonName,
                              name: person.salespersonName,
                              amounts: person.amounts,
                            }))}
                            includeSupervisor={includeSupervisor}
                          />
                        ) : (
                          <ZeroEmpty
                            message="本年度暂无有提成的收益人"
                            onShowZero={() => setShowZero(true)}
                          />
                        )}
                      </div>

                      <div className="border-t pt-4">
                        <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                          <h4 className="text-xs font-medium text-muted-foreground">月度明细</h4>
                          <span className="text-[11px] text-muted-foreground">
                            最近有提成的月份已默认展开
                          </span>
                        </div>
                        <div className="overflow-hidden rounded-md border">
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
                                  className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2.5 text-left transition-colors hover:bg-muted/40"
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
                                  <span className="text-[13px] font-medium tabular-nums">
                                    {month.period}
                                  </span>
                                  {isLatest && (
                                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary ring-1 ring-inset ring-primary/20">
                                      最新
                                    </span>
                                  )}
                                  {isZero && (
                                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                      无提成
                                    </span>
                                  )}
                                  <span className="text-[11px] text-muted-foreground">
                                    {monthMeta}
                                  </span>
                                  {monthAmounts.missingRateCount > 0 && (
                                    <span className="text-[11px] text-amber-600">
                                      {monthAmounts.missingRateCount} 行未计入
                                    </span>
                                  )}
                                  <span className="ml-auto flex items-baseline gap-1.5">
                                    {isZero ? (
                                      <span className="text-[11px] text-muted-foreground">—</span>
                                    ) : (
                                      <>
                                        <span className="text-[11px] text-muted-foreground">
                                          合计
                                        </span>
                                        <strong className="whitespace-nowrap text-[13px] font-semibold tabular-nums">
                                          {formatAmount(monthTotal)}
                                        </strong>
                                      </>
                                    )}
                                  </span>
                                </button>

                                {monthExpanded && (
                                  <div className="mb-3 ml-4 border-l pl-3 pr-3">
                                    {visibleRows.length > 0 ? (
                                      <SummaryTable
                                        rows={visibleRows.map((row) => ({
                                          id: `${row.salespersonName}-${row.period}`,
                                          name: row.salespersonName,
                                          amounts: row,
                                        }))}
                                        includeSupervisor={includeSupervisor}
                                      />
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
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[540px] text-sm">
                        <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                          <tr>
                            <th className="px-3 py-2 text-left font-medium">结清归属月</th>
                            <th className="px-3 py-2 text-right font-medium">产品提成</th>
                            <th className="px-3 py-2 text-right font-medium">运费提成</th>
                            {includeSupervisor && (
                              <th className="px-3 py-2 text-right font-medium">主管分成</th>
                            )}
                            <th className="px-3 py-2 text-right font-medium">总提成</th>
                          </tr>
                        </thead>
                        <tbody>
                          {group.months.map((month) => {
                            const monthAmounts = sumRows(month.rows)
                            const total = amountsTotal(monthAmounts, includeSupervisor)
                            const zero = total === 0
                            return (
                              <tr key={month.period} className="border-t">
                                <td className="px-3 py-2">
                                  <span className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      className={zero ? 'text-muted-foreground' : ''}
                                    >
                                      {month.period}
                                    </span>
                                    {zero && (
                                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                        无提成
                                      </span>
                                    )}
                                    {monthAmounts.missingRateCount > 0 && (
                                      <span className="text-[11px] text-amber-600">
                                        {monthAmounts.missingRateCount} 行未计入
                                      </span>
                                    )}
                                  </span>
                                </td>
                                <td
                                  className={`px-3 py-2 text-right tabular-nums ${
                                    monthAmounts.productAmount === 0
                                      ? 'text-muted-foreground/60'
                                      : ''
                                  }`}
                                >
                                  {displayAmount(monthAmounts.productAmount)}
                                </td>
                                <td
                                  className={`px-3 py-2 text-right tabular-nums ${
                                    monthAmounts.freightAmount === 0
                                      ? 'text-muted-foreground/60'
                                      : ''
                                  }`}
                                >
                                  {displayAmount(monthAmounts.freightAmount)}
                                </td>
                                {includeSupervisor && (
                                  <td
                                    className={`px-3 py-2 text-right tabular-nums ${
                                      monthAmounts.supervisorAmount === 0
                                        ? 'text-muted-foreground/60'
                                        : ''
                                    }`}
                                  >
                                    {displayAmount(monthAmounts.supervisorAmount)}
                                  </td>
                                )}
                                <td
                                  className={`px-3 py-2 text-right tabular-nums ${
                                    zero ? 'text-muted-foreground/60' : 'font-medium'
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
    </section>
  )
}
