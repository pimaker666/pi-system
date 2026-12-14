'use client'

import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'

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

const TOOL_CLASS =
  'rounded-[7px] px-2.5 py-[5px] text-[12.5px] font-medium text-[#334155] transition-colors hover:bg-[#e9edf3]'
const TOOL_OUTLINE_CLASS =
  'rounded-[7px] border border-[#e2e8f0] bg-white px-2.5 py-[5px] text-[12.5px] font-medium text-[#334155] transition-colors hover:bg-[#f8fafc]'

function ZeroEmpty({
  message,
  onShowZero,
}: {
  message: string
  onShowZero: () => void
}) {
  return (
    <div className="rounded-[10px] border border-dashed border-[#e2e8f0] bg-[#f8fafc] px-4 py-6 text-center text-sm text-[#64748b]">
      {message}
      <button
        type="button"
        className="ml-1 font-medium text-[#2563eb] underline-offset-4 hover:underline"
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
  nested = false,
}: {
  rows: SummaryTableRow[]
  includeSupervisor: boolean
  nested?: boolean
}) {
  const numericWidth = nested ? 118 : 124
  const totalWidth = nested ? 132 : 140
  const thBase = nested
    ? 'border-b border-[#dbe3ee] bg-[#e9eff7] px-3 pb-[5px] pt-[7px] text-[11.5px] font-semibold text-[#1e293b]'
    : 'bg-[#eef2f7] px-[14px] py-2 text-xs font-semibold text-[#1e293b]'
  const thClass = (first = false, total = false) => {
    const parts = ['whitespace-nowrap', thBase]
    if (first) parts.push(nested ? 'rounded-l-[6px] pl-2.5 text-left' : 'pl-4 text-left')
    else parts.push('text-right')
    if (total) parts.push(nested ? 'rounded-r-[6px]' : 'bg-[#e8eef6]')
    return parts.join(' ')
  }
  const tdBase = nested
    ? 'whitespace-nowrap border-t border-[#eef2f6] px-3 py-2 text-right text-[13.5px] group-hover:bg-white/70'
    : 'whitespace-nowrap border-t border-[#eef2f6] px-[14px] py-[9px] text-right text-sm group-hover:bg-[#fafbfd]'
  const cellClass = (kind: 'name' | 'num' | 'total', zero: boolean) => {
    const parts = [tdBase]
    if (kind === 'name') {
      parts.push(nested ? 'pl-2.5 text-left' : 'pl-4 text-left')
      if (zero) parts.push(nested ? 'font-medium text-[#64748b]' : 'font-semibold text-[#64748b]')
      else parts.push(nested ? 'font-medium text-[#0f172a]' : 'font-semibold text-[#0f172a]')
    } else if (kind === 'num') {
      parts.push(zero ? 'text-[#94a3b8]' : 'text-[#334155]')
    } else {
      if (!nested) parts.push('border-l border-l-[#eef2f6] bg-[#fbfcfe]')
      if (zero) parts.push('font-medium text-[#94a3b8]')
      else parts.push('font-bold text-[#0f172a]')
    }
    return parts.join(' ')
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] table-fixed border-collapse text-sm">
        <colgroup>
          <col />
          <col style={{ width: numericWidth }} />
          <col style={{ width: numericWidth }} />
          {includeSupervisor && <col style={{ width: numericWidth }} />}
          <col style={{ width: totalWidth }} />
        </colgroup>
        <thead>
          <tr>
            <th className={thClass(true)}>收益人</th>
            <th className={thClass()}>产品提成</th>
            <th className={thClass()}>运费提成</th>
            {includeSupervisor && <th className={thClass()}>主管分成</th>}
            <th className={thClass(false, true)}>合计</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const total = amountsTotal(row.amounts, includeSupervisor)
            const zero = total === 0
            return (
              <tr key={row.id} className="group">
                <td className={cellClass('name', zero)}>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span>{row.name}</span>
                    {zero && (
                      <span className="inline-flex h-[18px] items-center whitespace-nowrap rounded px-1.5 text-[11px] font-medium bg-[#f1f5f9] text-[#64748b]">
                        无提成
                      </span>
                    )}
                    {row.amounts.missingRateCount > 0 && (
                      <span className="text-xs font-normal text-amber-600">
                        {row.amounts.missingRateCount} 行未计入
                      </span>
                    )}
                  </span>
                </td>
                <td className={cellClass('num', row.amounts.productAmount === 0)}>
                  {displayAmount(row.amounts.productAmount)}
                </td>
                <td className={cellClass('num', row.amounts.freightAmount === 0)}>
                  {displayAmount(row.amounts.freightAmount)}
                </td>
                {includeSupervisor && (
                  <td className={cellClass('num', row.amounts.supervisorAmount === 0)}>
                    {displayAmount(row.amounts.supervisorAmount)}
                  </td>
                )}
                <td className={cellClass('total', zero)}>{displayAmount(total)}</td>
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
    <section>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold leading-tight tracking-[-0.01em] text-[#0f172a]">
            已结清提成总览
          </h2>
          <p className="mt-1 max-w-3xl text-[12.5px] leading-[1.45] text-[#64748b]">{description}</p>
        </div>
        {showSalesperson && totals.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              className={TOOL_CLASS}
              onClick={() => setExpandedPeriods(new Set(activePeriods))}
            >
              全部展开
            </button>
            <button
              type="button"
              className={TOOL_CLASS}
              onClick={() => setExpandedPeriods(new Set())}
            >
              收起全部
            </button>
            {(hiddenPersonCount > 0 || showZero) && (
              <button
                type="button"
                aria-pressed={showZero}
                className={
                  showZero
                    ? 'rounded-[7px] border border-[#e2e8f0] bg-[#f1f5f9] px-2.5 py-[5px] text-[12.5px] font-medium text-[#334155] transition-colors hover:bg-[#e9edf3]'
                    : TOOL_OUTLINE_CLASS
                }
                onClick={() => setShowZero((current) => !current)}
              >
                {showZero ? '隐藏零提成' : `显示 ${hiddenPersonCount} 位零提成`}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="overflow-hidden rounded-[14px] border border-[#e2e8f0] bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04),0_6px_18px_rgba(15,23,42,0.03)]">
        {groups.length > 1 && (
          <div className="flex items-center gap-3 overflow-x-auto border-b border-[#e2e8f0] px-6 py-2.5">
            <span className="shrink-0 text-[12.5px] font-medium text-[#64748b]">年份</span>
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
                        ? 'border-[#2563eb] bg-[#2563eb] text-white shadow-sm'
                        : 'border-transparent text-[#64748b] hover:bg-[#f1f5f9] hover:text-[#0f172a]'
                    }`}
                  >
                    {group.year} 年
                  </button>
                )
              })}
            </div>
            <span className="ml-auto hidden shrink-0 text-xs text-[#64748b] sm:block">
              仅显示所选年度
            </span>
          </div>
        )}

        {totals.length === 0 || !activeGroup ? (
          <div className="p-6">
            <p className="rounded-[10px] border border-dashed border-[#e2e8f0] bg-[#f8fafc] px-4 py-10 text-center text-sm text-[#64748b]">
              暂无已结清提成
            </p>
          </div>
        ) : (
          groups
            .filter((group) => group.year === activeGroup.year)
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
                <div key={group.year}>
                  <header className="flex flex-wrap items-end justify-between gap-4 px-6 pb-4 pt-5">
                    <div className="min-w-0">
                      <h3 className="text-[22px] font-bold leading-none tracking-[-0.02em] text-[#0f172a]">
                        {group.year} 年
                      </h3>
                      <p className="mt-2 text-[12.5px] text-[#64748b]">
                        {yearContext}
                        {showSalesperson && !showZero && hiddenPeople > 0 && (
                          <button
                            type="button"
                            className="pl-1.5 text-[12.5px] font-medium text-[#2563eb] hover:underline hover:underline-offset-[3px]"
                            onClick={() => setShowZero(true)}
                          >
                            显示
                          </button>
                        )}
                      </p>
                    </div>
                    <div className="text-left sm:text-right">
                      <span className="block text-xs font-medium text-[#64748b]">
                        年度总提成（CNY）
                      </span>
                      <strong className="mt-0.5 block whitespace-nowrap text-[32px] font-bold leading-[1.05] tracking-[-0.02em] tabular-nums text-[#0f172a]">
                        {formatAmount(yearTotal)}
                      </strong>
                    </div>
                  </header>

                  <div
                    className={`mx-6 grid grid-cols-1 overflow-hidden rounded-[10px] border border-[#e2e8f0] bg-[#f8fafc] ${
                      includeSupervisor ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-3 px-4 py-[11px]">
                      <span className="whitespace-nowrap text-[12.5px] font-medium text-[#334155]">
                        产品提成
                      </span>
                      <strong className="whitespace-nowrap text-base tracking-[-0.01em] tabular-nums text-[#0f172a] [font-weight:650]">
                        {formatAmount(yearAmounts.productAmount)}
                      </strong>
                    </div>
                    <div className="flex items-baseline justify-between gap-3 border-t border-[#e2e8f0] px-4 py-[11px] sm:border-l sm:border-t-0">
                      <span className="whitespace-nowrap text-[12.5px] font-medium text-[#334155]">
                        运费提成
                      </span>
                      <strong className="whitespace-nowrap text-base tracking-[-0.01em] tabular-nums text-[#0f172a] [font-weight:650]">
                        {formatAmount(yearAmounts.freightAmount)}
                      </strong>
                    </div>
                    {includeSupervisor && (
                      <div className="flex items-baseline justify-between gap-3 border-t border-[#e2e8f0] px-4 py-[11px] sm:border-l sm:border-t-0">
                        <span className="whitespace-nowrap text-[12.5px] font-medium text-[#334155]">
                          主管分成
                        </span>
                        <strong className="whitespace-nowrap text-base tracking-[-0.01em] tabular-nums text-[#0f172a] [font-weight:650]">
                          {formatAmount(yearAmounts.supervisorAmount)}
                        </strong>
                      </div>
                    )}
                  </div>

                  <div className="px-6 pb-[22px] pt-[18px]">
                    {showSalesperson ? (
                      <>
                        <section>
                          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-3">
                            <h4 className="flex items-center gap-2 text-sm font-semibold text-[#0f172a]">
                              <span className="inline-block h-3.5 w-[3px] rounded-[2px] bg-[#2563eb]" />
                              年度人员汇总
                            </h4>
                            <span className="text-xs text-[#64748b]">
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
                            <div className="overflow-hidden rounded-[10px] border border-[#e2e8f0]">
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
                        </section>

                        <section className="mt-[18px] border-t border-[#eef2f6] pt-4">
                          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-3">
                            <h4 className="flex items-center gap-2 text-sm font-semibold text-[#0f172a]">
                              <span className="inline-block h-3.5 w-[3px] rounded-[2px] bg-[#2563eb]" />
                              月度明细
                            </h4>
                            <span className="text-xs text-[#64748b]">
                              最近有提成的月份已默认展开
                            </span>
                          </div>
                          <div className="overflow-hidden rounded-[10px] border border-[#e2e8f0]">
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
                                  className={monthIndex > 0 ? 'border-t border-[#e2e8f0]' : undefined}
                                >
                                  <button
                                    type="button"
                                    className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 py-[9px] pl-3 pr-3.5 text-left transition-colors hover:bg-[#f8fafc]"
                                    aria-expanded={monthExpanded}
                                    onClick={() =>
                                      toggleKey(
                                        setExpandedPeriods,
                                        expandedPeriods,
                                        month.period,
                                      )
                                    }
                                  >
                                    <ChevronRight
                                      className={`h-[15px] w-[15px] shrink-0 text-[#94a3b8] transition-transform duration-150 ${
                                        monthExpanded ? 'rotate-90' : ''
                                      }`}
                                    />
                                    <span
                                      className={`text-sm font-semibold tracking-[0.01em] tabular-nums ${
                                        isZero ? 'text-[#64748b]' : 'text-[#0f172a]'
                                      }`}
                                    >
                                      {month.period}
                                    </span>
                                    {isLatest && (
                                      <span className="inline-flex h-[19px] items-center whitespace-nowrap rounded-[5px] border border-[#dbe6fe] bg-[#eff6ff] px-[7px] text-[11px] font-semibold text-[#1d4ed8]">
                                        最新
                                      </span>
                                    )}
                                    {isZero && (
                                      <span className="inline-flex h-[18px] items-center whitespace-nowrap rounded px-1.5 text-[11px] font-medium bg-[#f1f5f9] text-[#64748b]">
                                        无提成
                                      </span>
                                    )}
                                    <span className="text-[12.5px] text-[#64748b]">{monthMeta}</span>
                                    {monthAmounts.missingRateCount > 0 && (
                                      <span className="text-xs text-amber-600">
                                        {monthAmounts.missingRateCount} 行未计入
                                      </span>
                                    )}
                                    <span className="ml-auto inline-flex items-baseline gap-1.5">
                                      {isZero ? (
                                        <span className="text-sm text-[#94a3b8]">—</span>
                                      ) : (
                                        <>
                                          <em className="text-xs not-italic text-[#64748b]">
                                            合计
                                          </em>
                                          <strong className="whitespace-nowrap text-sm font-bold tracking-[-0.01em] tabular-nums text-[#0f172a]">
                                            {formatAmount(monthTotal)}
                                          </strong>
                                        </>
                                      )}
                                    </span>
                                  </button>

                                  {monthExpanded && (
                                    <div className="border-t border-[#eef2f6] bg-[#f8fafc] pb-2.5 pl-4 pr-3 pt-0.5 sm:pl-6">
                                      {visibleRows.length > 0 ? (
                                        <SummaryTable
                                          nested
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
                        </section>
                      </>
                    ) : (
                      <div className="overflow-x-auto rounded-[10px] border border-[#e2e8f0]">
                        <table className="w-full min-w-[560px] table-fixed border-collapse text-sm">
                          <colgroup>
                            <col />
                            <col style={{ width: 124 }} />
                            <col style={{ width: 124 }} />
                            {includeSupervisor && <col style={{ width: 124 }} />}
                            <col style={{ width: 140 }} />
                          </colgroup>
                          <thead>
                            <tr>
                              <th className="whitespace-nowrap bg-[#eef2f7] px-[14px] py-2 pl-4 text-left text-xs font-semibold text-[#1e293b]">
                                结清归属月
                              </th>
                              <th className="whitespace-nowrap bg-[#eef2f7] px-[14px] py-2 text-right text-xs font-semibold text-[#1e293b]">
                                产品提成
                              </th>
                              <th className="whitespace-nowrap bg-[#eef2f7] px-[14px] py-2 text-right text-xs font-semibold text-[#1e293b]">
                                运费提成
                              </th>
                              {includeSupervisor && (
                                <th className="whitespace-nowrap bg-[#eef2f7] px-[14px] py-2 text-right text-xs font-semibold text-[#1e293b]">
                                  主管分成
                                </th>
                              )}
                              <th className="whitespace-nowrap bg-[#e8eef6] px-[14px] py-2 text-right text-xs font-semibold text-[#1e293b]">
                                总提成
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {group.months.map((month) => {
                              const monthAmounts = sumRows(month.rows)
                              const total = amountsTotal(monthAmounts, includeSupervisor)
                              const zero = total === 0
                              return (
                                <tr key={month.period} className="group">
                                  <td className="whitespace-nowrap border-t border-[#eef2f6] py-[9px] pl-4 pr-[14px] text-left text-sm text-[#334155] group-hover:bg-[#fafbfd]">
                                    <span className="flex flex-wrap items-center gap-1.5">
                                      <span
                                        className={`tabular-nums ${
                                          zero
                                            ? 'font-semibold text-[#64748b]'
                                            : 'font-semibold text-[#0f172a]'
                                        }`}
                                      >
                                        {month.period}
                                      </span>
                                      {zero && (
                                        <span className="inline-flex h-[18px] items-center whitespace-nowrap rounded px-1.5 text-[11px] font-medium bg-[#f1f5f9] text-[#64748b]">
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
                                    className={`whitespace-nowrap border-t border-[#eef2f6] px-[14px] py-[9px] text-right text-sm tabular-nums group-hover:bg-[#fafbfd] ${
                                      monthAmounts.productAmount === 0
                                        ? 'text-[#94a3b8]'
                                        : 'text-[#334155]'
                                    }`}
                                  >
                                    {displayAmount(monthAmounts.productAmount)}
                                  </td>
                                  <td
                                    className={`whitespace-nowrap border-t border-[#eef2f6] px-[14px] py-[9px] text-right text-sm tabular-nums group-hover:bg-[#fafbfd] ${
                                      monthAmounts.freightAmount === 0
                                        ? 'text-[#94a3b8]'
                                        : 'text-[#334155]'
                                    }`}
                                  >
                                    {displayAmount(monthAmounts.freightAmount)}
                                  </td>
                                  {includeSupervisor && (
                                    <td
                                      className={`whitespace-nowrap border-t border-[#eef2f6] px-[14px] py-[9px] text-right text-sm tabular-nums group-hover:bg-[#fafbfd] ${
                                        monthAmounts.supervisorAmount === 0
                                          ? 'text-[#94a3b8]'
                                          : 'text-[#334155]'
                                      }`}
                                    >
                                      {displayAmount(monthAmounts.supervisorAmount)}
                                    </td>
                                  )}
                                  <td
                                    className={`whitespace-nowrap border-l border-l-[#eef2f6] border-t border-t-[#eef2f6] bg-[#fbfcfe] px-[14px] py-[9px] text-right text-sm tabular-nums group-hover:bg-[#fafbfd] ${
                                      zero
                                        ? 'font-medium text-[#94a3b8]'
                                        : 'font-bold text-[#0f172a]'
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
            })
        )}
      </div>
    </section>
  )
}
