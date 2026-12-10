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
