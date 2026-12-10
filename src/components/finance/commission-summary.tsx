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

const AVATAR_STYLES = [
  { backgroundColor: '#eef2ff', color: '#4338ca' },
  { backgroundColor: '#ecfdf5', color: '#047857' },
  { backgroundColor: '#fff7ed', color: '#c2410c' },
  { backgroundColor: '#f0f9ff', color: '#0369a1' },
  { backgroundColor: '#faf5ff', color: '#7e22ce' },
]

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

function avatarStyle(name: string) {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % AVATAR_STYLES.length
  return AVATAR_STYLES[hash]
}

function initialOf(name: string) {
  return name.trim().slice(0, 1) || '—'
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

function HeaderMetric({
  label,
  value,
  strong = false,
}: {
  label: string
  value: number
  strong?: boolean
}) {
  return (
    <span className="flex flex-col items-end gap-0.5 whitespace-nowrap">
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <span
        className={
          strong
            ? 'text-base font-semibold tabular-nums'
            : 'text-sm font-medium tabular-nums'
        }
      >
        {displayAmount(value)}
      </span>
    </span>
  )
}

function MonthMetric({
  label,
  value,
  strong = false,
}: {
  label: string
  value: number
  strong?: boolean
}) {
  return (
    <span className="whitespace-nowrap text-[11px] text-muted-foreground">
      {label}{' '}
      <strong
        className={
          strong
            ? 'text-[13px] font-semibold tabular-nums text-foreground'
            : 'text-xs font-medium tabular-nums text-foreground/80'
        }
      >
        {displayAmount(value)}
      </strong>
    </span>
  )
}

function ZeroEmpty({ onShowZero }: { onShowZero: () => void }) {
  return (
    <div className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
      当前没有非零提成收益人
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
  const [collapsedYears, setCollapsedYears] = useState<Set<string>>(() => new Set())
  const [expandedPeriods, setExpandedPeriods] = useState<Set<string>>(
    () => new Set(defaultPeriod ? [defaultPeriod] : []),
  )
  const [showZero, setShowZero] = useState(false)
  const allPeriods = groups.flatMap((group) => group.months.map((month) => month.period))

  const keepRow = (row: CommissionSummaryTotal) =>
    showZero || rowTotal(row, includeSupervisor) !== 0 || row.missingRateCount > 0

  const keepAmounts = (amounts: SummaryAmounts) =>
    showZero || amountsTotal(amounts, includeSupervisor) !== 0 || amounts.missingRateCount > 0

  const description = showSalesperson
    ? `按年度汇总各收益人提成，再展开查看结清归属月明细。含产品提成（业务员实得）、运费提成${
        includeSupervisor ? '与主管分成' : ''
      }；金额单位 CNY，「—」表示 0.00，零提成人员默认收起。`
    : '按年度 → 结清归属月汇总产品提成（业务员实得）与运费提成；金额单位 CNY，「—」表示 0.00。'

  return (
    <section className="space-y-3 rounded-md border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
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
              onClick={() => {
                setCollapsedYears(new Set())
                setExpandedPeriods(new Set(allPeriods))
              }}
            >
              全部展开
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
            <Button
              type="button"
              variant={showZero ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={showZero}
              onClick={() => setShowZero((current) => !current)}
            >
              {showZero ? '隐藏零提成' : '显示零提成'}
            </Button>
          </div>
        )}
      </div>

      {totals.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">暂无已结清提成</p>
      ) : (
        <div className="space-y-3">
          {groups.map((group) => {
            const yearCollapsed = collapsedYears.has(group.year)
            const yearAmounts = sumRows(group.months.flatMap((month) => month.rows))
            const yearPeople = groupYearTotalsBySalesperson(group.months).map((person) => ({
              salespersonName: person.salespersonName,
              amounts: sumRows(person.rows),
            }))
            const visiblePeople = yearPeople.filter((person) => keepAmounts(person.amounts))

            return (
              <div key={group.year} className="overflow-hidden rounded-md border bg-background">
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-x-2 gap-y-2 bg-muted/30 px-4 py-3 text-left transition-colors hover:bg-muted/50"
                  aria-expanded={!yearCollapsed}
                  onClick={() => toggleKey(setCollapsedYears, collapsedYears, group.year)}
                >
                  {yearCollapsed ? (
                    <ChevronRight className="h-4 w-4 shrink-0" />
                  ) : (
                    <ChevronDown className="h-4 w-4 shrink-0" />
                  )}
                  <span className="font-semibold">{group.year} 年</span>
                  <span className="rounded bg-background/80 px-1.5 py-0.5 text-[11px] text-muted-foreground ring-1 ring-inset ring-border">
                    {group.months.length} 个月
                  </span>
                  {showSalesperson && (
                    <span
                      className="rounded bg-background/80 px-1.5 py-0.5 text-[11px] text-muted-foreground ring-1 ring-inset ring-border"
                      title={
                        visiblePeople.length < yearPeople.length
                          ? `已隐藏 ${yearPeople.length - visiblePeople.length} 位零提成收益人`
                          : undefined
                      }
                    >
                      {visiblePeople.length < yearPeople.length
                        ? `${visiblePeople.length} / ${yearPeople.length} 位收益人`
                        : `${yearPeople.length} 位收益人`}
                    </span>
                  )}
                  <span className="ml-auto flex flex-wrap items-center justify-end gap-x-5 gap-y-1">
                    <HeaderMetric label="产品提成" value={yearAmounts.productAmount} />
                    <HeaderMetric label="运费提成" value={yearAmounts.freightAmount} />
                    {includeSupervisor && (
                      <HeaderMetric label="主管分成" value={yearAmounts.supervisorAmount} />
                    )}
                    <HeaderMetric
                      label="总提成"
                      value={amountsTotal(yearAmounts, includeSupervisor)}
                      strong
                    />
                  </span>
                </button>

                {!yearCollapsed && (
                  <div className="space-y-4 border-t px-4 py-4">
                    {showSalesperson ? (
                      <>
                        <div>
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium text-muted-foreground">
                              年度人员汇总
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {yearAmounts.missingRateCount > 0 ? (
                                <span className="text-amber-600">
                                  {yearAmounts.missingRateCount} 行美元订单未计入
                                </span>
                              ) : (
                                '跨月合并 · 按收益人查看'
                              )}
                            </span>
                          </div>
                          {visiblePeople.length > 0 ? (
                            <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(190px,1fr))]">
                              {visiblePeople.map((person) => {
                                const total = amountsTotal(person.amounts, includeSupervisor)
                                const positive = total !== 0
                                return (
                                  <div
                                    key={person.salespersonName}
                                    className={`min-w-0 rounded-md border px-3 py-2.5 ${
                                      positive ? 'bg-background' : 'bg-muted/20'
                                    }`}
                                  >
                                    <div className="flex min-w-0 items-center gap-2">
                                      <span
                                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-medium"
                                        style={avatarStyle(person.salespersonName)}
                                      >
                                        {initialOf(person.salespersonName)}
                                      </span>
                                      <span
                                        className={`truncate text-[13px] font-medium ${
                                          positive ? '' : 'text-muted-foreground'
                                        }`}
                                      >
                                        {person.salespersonName}
                                      </span>
                                      <span
                                        className={`ml-auto whitespace-nowrap tabular-nums ${
                                          positive
                                            ? 'text-sm font-semibold'
                                            : 'text-[11px] font-normal text-muted-foreground'
                                        }`}
                                      >
                                        {positive ? formatAmount(total) : '暂无提成'}
                                      </span>
                                    </div>
                                    <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 border-t border-dashed pt-2 text-[11px] text-muted-foreground">
                                      {positive ? (
                                        <>
                                          <span>
                                            产品{' '}
                                            <b className="font-medium tabular-nums text-foreground/80">
                                              {formatAmount(person.amounts.productAmount)}
                                            </b>
                                          </span>
                                          <span>
                                            运费{' '}
                                            <b className="font-medium tabular-nums text-foreground/80">
                                              {formatAmount(person.amounts.freightAmount)}
                                            </b>
                                          </span>
                                          {includeSupervisor && (
                                            <span>
                                              主管{' '}
                                              <b className="font-medium tabular-nums text-foreground/80">
                                                {formatAmount(person.amounts.supervisorAmount)}
                                              </b>
                                            </span>
                                          )}
                                        </>
                                      ) : (
                                        <span>本年度已结清提成为 0</span>
                                      )}
                                      {person.amounts.missingRateCount > 0 && (
                                        <span className="text-amber-600">
                                          {person.amounts.missingRateCount} 行未计入
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          ) : (
                            <ZeroEmpty onShowZero={() => setShowZero(true)} />
                          )}
                        </div>

                        <div>
                          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
                            <span className="text-xs font-medium text-muted-foreground">
                              月度明细
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              默认展开最近有提成的月份
                            </span>
                          </div>
                          <div className="space-y-1">
                            {group.months.map((month) => {
                              const monthAmounts = sumRows(month.rows)
                              const visibleRows = month.rows.filter(keepRow)
                              const monthExpanded = expandedPeriods.has(month.period)
                              const hiddenCount = month.rows.length - visibleRows.length
                              const isZero = amountsTotal(monthAmounts, includeSupervisor) === 0
                              const isLatest = month.period === latestPeriod

                              return (
                                <div key={month.period} className="rounded-md">
                                  <button
                                    type="button"
                                    className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted/40"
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
                                      <ChevronDown className="h-4 w-4 shrink-0" />
                                    ) : (
                                      <ChevronRight className="h-4 w-4 shrink-0" />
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
                                    <span
                                      className="text-[11px] text-muted-foreground"
                                      title={
                                        hiddenCount > 0
                                          ? `已隐藏 ${hiddenCount} 位零提成收益人`
                                          : undefined
                                      }
                                    >
                                      {hiddenCount > 0
                                        ? `${visibleRows.length} / ${month.rows.length} 人`
                                        : `${month.rows.length} 人`}
                                    </span>
                                    <span className="ml-auto flex flex-wrap items-baseline justify-end gap-x-4 gap-y-1">
                                      <MonthMetric
                                        label="产品"
                                        value={monthAmounts.productAmount}
                                      />
                                      <MonthMetric
                                        label="运费"
                                        value={monthAmounts.freightAmount}
                                      />
                                      {includeSupervisor && (
                                        <MonthMetric
                                          label="主管"
                                          value={monthAmounts.supervisorAmount}
                                        />
                                      )}
                                      <MonthMetric
                                        label="合计"
                                        value={amountsTotal(monthAmounts, includeSupervisor)}
                                        strong
                                      />
                                    </span>
                                  </button>

                                  {monthExpanded && (
                                    <div className="mb-2 ml-3 border-l pl-3">
                                      {visibleRows.length > 0 ? (
                                        <div className="overflow-x-auto rounded-md border">
                                          <table className="w-full min-w-[540px] text-sm">
                                            <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                                              <tr>
                                                <th className="px-3 py-2 text-left font-medium">
                                                  收益人
                                                </th>
                                                <th className="px-3 py-2 text-right font-medium">
                                                  产品提成
                                                </th>
                                                <th className="px-3 py-2 text-right font-medium">
                                                  运费提成
                                                </th>
                                                {includeSupervisor && (
                                                  <th className="px-3 py-2 text-right font-medium">
                                                    主管分成
                                                  </th>
                                                )}
                                                <th className="px-3 py-2 text-right font-medium">
                                                  总提成
                                                </th>
                                              </tr>
                                            </thead>
                                            <tbody>
                                              {visibleRows.map((row) => {
                                                const total = rowTotal(row, includeSupervisor)
                                                const zero = total === 0
                                                return (
                                                  <tr
                                                    key={`${row.salespersonName}-${row.period}`}
                                                    className="border-t"
                                                  >
                                                    <td className="px-3 py-2">
                                                      <span className="flex flex-wrap items-center gap-1.5">
                                                        <span
                                                          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-medium"
                                                          style={avatarStyle(
                                                            row.salespersonName,
                                                          )}
                                                        >
                                                          {initialOf(row.salespersonName)}
                                                        </span>
                                                        <span
                                                          className={
                                                            zero ? 'text-muted-foreground' : ''
                                                          }
                                                        >
                                                          {row.salespersonName}
                                                        </span>
                                                        {zero && (
                                                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                                            无提成
                                                          </span>
                                                        )}
                                                        {row.missingRateCount > 0 && (
                                                          <span className="text-[11px] text-amber-600">
                                                            {row.missingRateCount} 行未计入
                                                          </span>
                                                        )}
                                                      </span>
                                                    </td>
                                                    <td
                                                      className={`px-3 py-2 text-right tabular-nums ${
                                                        row.productAmount === 0
                                                          ? 'text-muted-foreground/60'
                                                          : ''
                                                      }`}
                                                    >
                                                      {displayAmount(row.productAmount)}
                                                    </td>
                                                    <td
                                                      className={`px-3 py-2 text-right tabular-nums ${
                                                        row.freightAmount === 0
                                                          ? 'text-muted-foreground/60'
                                                          : ''
                                                      }`}
                                                    >
                                                      {displayAmount(row.freightAmount)}
                                                    </td>
                                                    {includeSupervisor && (
                                                      <td
                                                        className={`px-3 py-2 text-right tabular-nums ${
                                                          row.supervisorAmount === 0
                                                            ? 'text-muted-foreground/60'
                                                            : ''
                                                        }`}
                                                      >
                                                        {displayAmount(row.supervisorAmount)}
                                                      </td>
                                                    )}
                                                    <td
                                                      className={`px-3 py-2 text-right tabular-nums ${
                                                        zero
                                                          ? 'text-muted-foreground/60'
                                                          : 'font-medium'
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
                                      ) : (
                                        <ZeroEmpty onShowZero={() => setShowZero(true)} />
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
                      <div className="overflow-x-auto rounded-md border">
                        <table className="w-full min-w-[540px] text-sm">
                          <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                            <tr>
                              <th className="px-3 py-2 text-left font-medium">结清归属月</th>
                              <th className="px-3 py-2 text-right font-medium">产品提成</th>
                              <th className="px-3 py-2 text-right font-medium">运费提成</th>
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
                                        className={`tabular-nums ${
                                          zero ? 'text-muted-foreground' : ''
                                        }`}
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
                                  <td
                                    className={`px-3 py-2 text-right tabular-nums ${
                                      zero
                                        ? 'text-muted-foreground/60'
                                        : 'font-medium'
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
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
