import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  aggregateBusinessTargetRows,
  calculateTargetCompletion,
  formatBusinessTargetPeriodLabel,
  formatTargetPercent,
  getBusinessTargetPeriodBounds,
  getBusinessTargetPeriodKey,
  getQuarterMonthKeys,
  getYearMonthKeys,
  isValidBusinessTargetPeriodKey,
  parseBusinessTargetPeriodKey,
  shiftBusinessTargetPeriodKey,
} from '../src/lib/business-performance-targets.ts'
import type { BusinessPerformanceTargetRow } from '../src/types/index.ts'

test('周期键解析与校验按类型严格匹配', () => {
  assert.deepEqual(parseBusinessTargetPeriodKey('month', '2026-12'), {
    year: 2026,
    month: 12,
  })
  assert.deepEqual(parseBusinessTargetPeriodKey('quarter', '2026-Q4'), {
    year: 2026,
    quarter: 4,
  })
  assert.deepEqual(parseBusinessTargetPeriodKey('year', '2026'), { year: 2026 })

  assert.equal(isValidBusinessTargetPeriodKey('month', '2026-13'), false)
  assert.equal(isValidBusinessTargetPeriodKey('month', '2026-1'), false)
  assert.equal(isValidBusinessTargetPeriodKey('quarter', '2026-Q5'), false)
  assert.equal(isValidBusinessTargetPeriodKey('quarter', '2026-04'), false)
  assert.equal(isValidBusinessTargetPeriodKey('year', '2026-01'), false)
  assert.equal(isValidBusinessTargetPeriodKey('year', '1969'), false)
})

test('当前周期键按 Asia/Shanghai 业务日期计算', () => {
  assert.equal(getBusinessTargetPeriodKey('month', '2026-12-14'), '2026-12')
  assert.equal(getBusinessTargetPeriodKey('quarter', '2026-12-14'), '2026-Q4')
  assert.equal(getBusinessTargetPeriodKey('year', '2026-12-14'), '2026')
  // UTC 3 月 31 日 16:30 已是上海 4 月 1 日
  const boundary = new Date('2026-03-31T16:30:00Z')
  assert.equal(getBusinessTargetPeriodKey('month', boundary), '2026-04')
  assert.equal(getBusinessTargetPeriodKey('quarter', boundary), '2026-Q2')
  assert.equal(getBusinessTargetPeriodKey('year', boundary), '2026')
})

test('周期起止日期按自然月 / 自然季度 / 自然年计算', () => {
  assert.deepEqual(getBusinessTargetPeriodBounds('month', '2024-02'), {
    from: '2024-02-01',
    to: '2024-02-29',
  })
  assert.deepEqual(getBusinessTargetPeriodBounds('month', '2026-12'), {
    from: '2026-12-01',
    to: '2026-12-31',
  })
  assert.deepEqual(getBusinessTargetPeriodBounds('quarter', '2026-Q4'), {
    from: '2026-10-01',
    to: '2026-12-31',
  })
  assert.deepEqual(getBusinessTargetPeriodBounds('year', '2026'), {
    from: '2026-01-01',
    to: '2026-12-31',
  })
})

test('周期平移支持跨年与子周期键展开', () => {
  assert.equal(shiftBusinessTargetPeriodKey('month', '2026-01', -1), '2025-12')
  assert.equal(shiftBusinessTargetPeriodKey('month', '2026-12', 1), '2027-01')
  assert.equal(shiftBusinessTargetPeriodKey('quarter', '2026-Q1', -1), '2025-Q4')
  assert.equal(shiftBusinessTargetPeriodKey('quarter', '2026-Q4', 1), '2027-Q1')
  assert.equal(shiftBusinessTargetPeriodKey('year', '2026', -1), '2025')

  assert.deepEqual(getQuarterMonthKeys('2026-Q2'), ['2026-04', '2026-05', '2026-06'])
  const yearMonths = getYearMonthKeys('2026')
  assert.equal(yearMonths.length, 12)
  assert.equal(yearMonths[0], '2026-01')
  assert.equal(yearMonths[11], '2026-12')
})

test('周期展示文案', () => {
  assert.equal(formatBusinessTargetPeriodLabel('month', '2026-12'), '2026 年 12 月')
  assert.equal(formatBusinessTargetPeriodLabel('quarter', '2026-Q4'), '2026 年 第 4 季度')
  assert.equal(formatBusinessTargetPeriodLabel('year', '2026'), '2026 年')
})

test('完成率按实际订单额 / 目标金额计算并限制进度条宽度', () => {
  const done = calculateTargetCompletion(62500, 60000)
  assert.equal(done.hasTarget, true)
  assert.equal(done.achieved, true)
  assert.equal(done.gap, 0)
  assert.equal(done.barPercent, 100)
  assert.ok(Math.abs((done.percent ?? 0) - 104.1666667) < 0.001)

  const doing = calculateTargetCompletion(142600, 240000)
  assert.equal(doing.achieved, false)
  assert.equal(doing.gap, 97400)
  assert.ok(Math.abs((doing.percent ?? 0) - 59.4166667) < 0.001)
  assert.ok(Math.abs(doing.barPercent - 59.4166667) < 0.001)

  const unset = calculateTargetCompletion(50000, 0)
  assert.deepEqual(unset, {
    hasTarget: false,
    percent: null,
    achieved: false,
    gap: 0,
    barPercent: 0,
  })
})

test('完成率百分比保留一位小数且四舍五入', () => {
  assert.equal(formatTargetPercent(86.45), '86.5%')
  assert.equal(formatTargetPercent(104.1666667), '104.2%')
  assert.equal(formatTargetPercent(59.4166667), '59.4%')
  assert.equal(formatTargetPercent(null), '—')
  assert.equal(formatTargetPercent(Number.NaN), '—')
})

test('团队目标合计统计已设置人数与达标人数', () => {
  const rows: BusinessPerformanceTargetRow[] = [
    {
      salesperson_id: 'a',
      salesperson_name: '吴丽婉',
      salesperson_role: 'sales',
      target_amount_cny: 240000,
      actual_amount_cny: 142600,
      actual_amount_cny_native: 142600,
      actual_amount_usd: 0,
      order_count: 3,
      order_count_cny: 3,
      order_count_usd: 0,
    },
    {
      salesperson_id: 'b',
      salesperson_name: '黄嘉怡',
      salesperson_role: 'sales',
      target_amount_cny: 60000,
      actual_amount_cny: 62500,
      actual_amount_cny_native: 62500,
      actual_amount_usd: 0,
      order_count: 2,
      order_count_cny: 2,
      order_count_usd: 0,
    },
    {
      salesperson_id: 'c',
      salesperson_name: '未设置',
      salesperson_role: 'supervisor',
      target_amount_cny: 0,
      actual_amount_cny: 10000,
      actual_amount_cny_native: 0,
      actual_amount_usd: 1500,
      order_count: 1,
      order_count_cny: 0,
      order_count_usd: 1,
    },
  ]
  assert.deepEqual(aggregateBusinessTargetRows(rows), {
    target: 300000,
    actual: 215100,
    configuredCount: 2,
    achievedCount: 1,
  })
})
