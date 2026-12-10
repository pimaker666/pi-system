export interface PeriodSummaryGroup<T> {
  /** 结清归属月（YYYY-MM）。 */
  period: string
  rows: T[]
}

export interface YearSummaryGroup<T> {
  /** 结清归属年（YYYY）。 */
  year: string
  months: PeriodSummaryGroup<T>[]
}

export interface SalespersonSummaryGroup<T> {
  salespersonName: string
  /** 该收益人本年度各月汇总行，用于累加年度金额。 */
  rows: T[]
}

/**
 * 把某年度各月的汇总行按收益人合并，得到年度人员汇总。
 * 收益人顺序沿用月度行首次出现的顺序，不改变服务端原有排序。
 */
export function groupYearTotalsBySalesperson<T extends { salespersonName: string }>(
  months: PeriodSummaryGroup<T>[],
): SalespersonSummaryGroup<T>[] {
  const people = new Map<string, T[]>()
  for (const month of months) {
    for (const row of month.rows) {
      const rows = people.get(row.salespersonName) ?? []
      rows.push(row)
      people.set(row.salespersonName, rows)
    }
  }
  return [...people.entries()].map(([salespersonName, rows]) => ({ salespersonName, rows }))
}

/**
 * 找出最近一个有提成的结清归属月（YYYY-MM），供总览默认展开。
 * 跳过没有归属月、金额为 0 或负数的汇总行；全部为 0 时不展开任何月份。
 */
export function findLatestActivePeriod<T extends { period: string }>(
  totals: T[],
  getAmount: (row: T) => number,
): string | null {
  const activePeriods = new Set<string>()
  for (const total of totals) {
    const period = total.period?.slice(0, 7) || ''
    if (!period) continue
    if (getAmount(total) > 0) activePeriods.add(period)
  }
  return [...activePeriods].sort((left, right) => right.localeCompare(left))[0] ?? null
}

/**
 * 把「收益人 + 结清归属月」的汇总行整理成 年度 → 月份 → 明细行 的层级。
 * 行内顺序沿用服务端已排好的收益人顺序，年、月均按倒序，最新结清月份排在最前。
 */
export function groupTotalsByYearMonth<T extends { period: string }>(
  totals: T[],
): YearSummaryGroup<T>[] {
  const years = new Map<string, Map<string, T[]>>()
  for (const total of totals) {
    const period = total.period?.slice(0, 7) || ''
    if (!period) continue
    const year = period.slice(0, 4)
    const months = years.get(year) ?? new Map<string, T[]>()
    const rows = months.get(period) ?? []
    rows.push(total)
    months.set(period, rows)
    years.set(year, months)
  }
  return [...years.entries()]
    .sort(([left], [right]) => right.localeCompare(left))
    .map(([year, months]) => ({
      year,
      months: [...months.entries()]
        .sort(([left], [right]) => right.localeCompare(left))
        .map(([period, rows]) => ({ period, rows })),
    }))
}
