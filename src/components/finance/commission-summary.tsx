'use client'

import { Fragment, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  formatCommissionAmount,
  type CommissionSummaryTotal,
} from '@/lib/business-order-commission'
import { groupTotalsByYearMonth, groupYearTotalsBySalesperson } from '@/lib/commission-summary-group'

interface SummaryAmounts {
  productAmount: number
  freightAmount: number
  supervisorAmount: number
  missingRateCount: number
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

function toggleKey(setter: (next: Set<string>) => void, current: Set<string>, key: string) {
  const next = new Set(current)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  setter(next)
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
  // 年度默认展开；月份明细默认只展开最新一个结清月份，其余收起。
  const latestPeriod = groups[0]?.months[0]?.period ?? null
  const [collapsedYears, setCollapsedYears] = useState<Set<string>>(() => new Set())
  const [expandedPeriods, setExpandedPeriods] = useState<Set<string>>(
    () => new Set(latestPeriod ? [latestPeriod] : []),
  )
  const allPeriods = groups.flatMap((group) => group.months.map((month) => month.period))

  const amountTotal = (amounts: SummaryAmounts) =>
    amounts.productAmount + amounts.freightAmount + (showSupervisorShares ? amounts.supervisorAmount : 0)

  const missingRateNote = (amounts: SummaryAmounts) =>
    amounts.missingRateCount > 0 ? (
      <span className="ml-2 text-xs font-normal text-amber-600">
        {amounts.missingRateCount} 行美元订单未计入
      </span>
    ) : null

  return (
    <section className="space-y-3 rounded-md border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">已结清提成总览</h2>
          <p className="text-sm text-muted-foreground">
            {showSupervisorShares
              ? '按年度 → 结清归属月汇总产品提成（业务员实得）、运费提成与主管分成；年度下先列各收益人年度汇总，月份明细默认展开最新一个月。'
              : '按年度 → 结清归属月汇总产品提成（业务员实得）与运费提成。'}
          </p>
        </div>
        {showSalesperson && totals.length > 0 && (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setCollapsedYears(new Set())
                setExpandedPeriods(new Set(allPeriods))
              }}
            >
              展开全部明细
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setCollapsedYears(new Set(groups.map((group) => group.year)))
                setExpandedPeriods(new Set())
              }}
            >
              收起全部
            </Button>
          </div>
        )}
      </div>
      {totals.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">暂无已结清提成</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="border-b text-left text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">年度 / 月份 / 收益人</th>
                <th className="px-3 py-2 text-right font-medium">产品提成（实得）</th>
                <th className="px-3 py-2 text-right font-medium">运费提成</th>
                {showSupervisorShares && <th className="px-3 py-2 text-right font-medium">主管分成</th>}
                <th className="px-3 py-2 text-right font-medium">总提成</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => {
                const yearAmounts = sumRows(group.months.flatMap((month) => month.rows))
                const yearPeople = groupYearTotalsBySalesperson(group.months).map((person) => ({
                  salespersonName: person.salespersonName,
                  amounts: sumRows(person.rows),
                }))
                const yearCollapsed = collapsedYears.has(group.year)
                return (
                  <Fragment key={group.year}>
                    <tr className="border-b bg-muted/50 font-medium">
                      <td className="px-3 py-2">
                        <button
                          type="button"
                          className="inline-flex items-center gap-1.5 text-left"
                          aria-expanded={!yearCollapsed}
                          onClick={() => toggleKey(setCollapsedYears, collapsedYears, group.year)}
                        >
                          {yearCollapsed ? (
                            <ChevronRight className="h-4 w-4" />
                          ) : (
                            <ChevronDown className="h-4 w-4" />
                          )}
                          <span>{group.year} 年</span>
                          <span className="text-xs font-normal text-muted-foreground">
                            {group.months.length} 个月
                          </span>
                        </button>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {formatCommissionAmount(yearAmounts.productAmount)}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">
                        {formatCommissionAmount(yearAmounts.freightAmount)}
                      </td>
                      {showSupervisorShares && (
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatCommissionAmount(yearAmounts.supervisorAmount)}
                        </td>
                      )}
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">
                        {formatCommissionAmount(amountTotal(yearAmounts))}
                        {missingRateNote(yearAmounts)}
                      </td>
                    </tr>
                    {!yearCollapsed && (
                      <>
                        {showSalesperson &&
                          yearPeople.map((person) => (
                            <tr
                              key={`year-${group.year}-${person.salespersonName}`}
                              className="border-b last:border-0"
                            >
                              <td className="px-3 py-2 pl-7">
                                <span className="mr-2 inline-flex rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground">
                                  年度汇总
                                </span>
                                {person.salespersonName}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {formatCommissionAmount(person.amounts.productAmount)}
                              </td>
                              <td className="px-3 py-2 text-right tabular-nums">
                                {formatCommissionAmount(person.amounts.freightAmount)}
                              </td>
                              {showSupervisorShares && (
                                <td className="px-3 py-2 text-right tabular-nums">
                                  {formatCommissionAmount(person.amounts.supervisorAmount)}
                                </td>
                              )}
                              <td className="px-3 py-2 text-right font-medium tabular-nums">
                                {formatCommissionAmount(amountTotal(person.amounts))}
                                {missingRateNote(person.amounts)}
                              </td>
                            </tr>
                          ))}
                        {group.months.map((month) => {
                          const monthAmounts = sumRows(month.rows)
                          const monthExpanded =
                            showSalesperson && expandedPeriods.has(month.period)
                          return (
                            <Fragment key={month.period}>
                              <tr className="border-b bg-muted/20 font-medium">
                                <td className="px-3 py-2 pl-7">
                                  {showSalesperson ? (
                                    <button
                                      type="button"
                                      className="inline-flex items-center gap-1.5 text-left"
                                      aria-expanded={monthExpanded}
                                      onClick={() =>
                                        toggleKey(setExpandedPeriods, expandedPeriods, month.period)
                                      }
                                    >
                                      {monthExpanded ? (
                                        <ChevronDown className="h-4 w-4" />
                                      ) : (
                                        <ChevronRight className="h-4 w-4" />
                                      )}
                                      <span className="tabular-nums">{month.period}</span>
                                      <span className="text-xs font-normal text-muted-foreground">
                                        {month.rows.length} 人
                                      </span>
                                    </button>
                                  ) : (
                                    <span className="tabular-nums">{month.period}</span>
                                  )}
                                </td>
                                <td className="px-3 py-2 text-right tabular-nums">
                                  {formatCommissionAmount(monthAmounts.productAmount)}
                                </td>
                                <td className="px-3 py-2 text-right tabular-nums">
                                  {formatCommissionAmount(monthAmounts.freightAmount)}
                                </td>
                                {showSupervisorShares && (
                                  <td className="px-3 py-2 text-right tabular-nums">
                                    {formatCommissionAmount(monthAmounts.supervisorAmount)}
                                  </td>
                                )}
                                <td className="px-3 py-2 text-right font-medium tabular-nums">
                                  {formatCommissionAmount(amountTotal(monthAmounts))}
                                  {missingRateNote(monthAmounts)}
                                </td>
                              </tr>
                              {monthExpanded &&
                                month.rows.map((total) => (
                                  <tr
                                    key={`${total.salespersonName}-${total.period}`}
                                    className="border-b last:border-0"
                                  >
                                    <td className="px-3 py-2 pl-12">{total.salespersonName}</td>
                                    <td className="px-3 py-2 text-right tabular-nums">
                                      {formatCommissionAmount(total.productAmount)}
                                    </td>
                                    <td className="px-3 py-2 text-right tabular-nums">
                                      {formatCommissionAmount(total.freightAmount)}
                                    </td>
                                    {showSupervisorShares && (
                                      <td className="px-3 py-2 text-right tabular-nums">
                                        {formatCommissionAmount(total.supervisorAmount)}
                                      </td>
                                    )}
                                    <td className="px-3 py-2 text-right font-medium tabular-nums">
                                      {formatCommissionAmount(amountTotal(total))}
                                      {missingRateNote(total)}
                                    </td>
                                  </tr>
                                ))}
                            </Fragment>
                          )
                        })}
                      </>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
