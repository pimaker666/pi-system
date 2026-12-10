import type { SupervisorCommissionMode } from '@/types'

/** 提成金额统一保留 4 位小数，和数据库 numeric(14,4) 对齐。 */
export function roundCommission(value: number) {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 10000) / 10000
}

/**
 * 按权重把一笔总额分摊到若干行，保证分摊结果之和严格等于 total。
 * 权重全为 0 时按行数均分；四舍五入产生的尾差补到权重最大的一行。
 */
export function allocateProportional(total: number, weights: number[]): number[] {
  if (weights.length === 0) return []
  const safeTotal = roundCommission(total)
  const positive = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0))
  const sum = positive.reduce((acc, weight) => acc + weight, 0)
  const effective = sum > 0 ? positive : weights.map(() => 1)
  const effectiveSum = sum > 0 ? sum : weights.length

  const values = effective.map((weight) => roundCommission((safeTotal * weight) / effectiveSum))
  const allocated = roundCommission(values.reduce((acc, value) => acc + value, 0))
  const diff = roundCommission(safeTotal - allocated)
  if (diff !== 0) {
    let target = 0
    for (let index = 1; index < effective.length; index += 1) {
      if (effective[index] > effective[target]) target = index
    }
    values[target] = roundCommission(values[target] + diff)
  }
  return values
}

/** 主管分成：split 从业务员提成里划出，extra 由公司额外承担。 */
export function computeSupervisorShare(
  commissionAmount: number,
  rate: number,
  mode: SupervisorCommissionMode,
): { supervisorAmount: number; salespersonAmount: number } {
  const amount = roundCommission(commissionAmount)
  const safeRate = Number.isFinite(rate) ? Math.min(100, Math.max(0, rate)) : 0
  const supervisorAmount = roundCommission((amount * safeRate) / 100)
  const salespersonAmount =
    mode === 'split' ? roundCommission(amount - supervisorAmount) : amount
  return { supervisorAmount, salespersonAmount }
}
