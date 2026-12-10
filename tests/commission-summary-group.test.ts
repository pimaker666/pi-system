import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  findLatestActivePeriod,
  groupTotalsByYearMonth,
  groupYearTotalsBySalesperson,
} from '../src/lib/commission-summary-group.ts'

test('总览按年度和结清归属月分组，年月均倒序', () => {
  const groups = groupTotalsByYearMonth([
    { period: '2026-10', name: '甲' },
    { period: '2026-11', name: '乙' },
    { period: '2025-12', name: '丙' },
    { period: '2026-10', name: '丁' },
  ])

  assert.deepEqual(
    groups.map((group) => [group.year, group.months.map((month) => month.period)]),
    [
      ['2026', ['2026-11', '2026-10']],
      ['2025', ['2025-12']],
    ],
  )
})

test('同月收益人保持原有顺序，供展开明细直接渲染', () => {
  const groups = groupTotalsByYearMonth([
    { period: '2026-10', name: '陈宇恒' },
    { period: '2026-10', name: '陈泽彬' },
  ])

  assert.deepEqual(
    groups[0].months[0].rows.map((row) => row.name),
    ['陈宇恒', '陈泽彬'],
  )
})

test('忽略没有结清归属月的汇总行', () => {
  const groups = groupTotalsByYearMonth([
    { period: '', name: '无月份' },
    { period: '2026-10', name: '有效' },
  ])

  assert.equal(groups.length, 1)
  assert.equal(groups[0].months[0].rows.length, 1)
})

test('年度人员汇总跨月合并同一收益人，并保留首次出现顺序', () => {
  const groups = groupTotalsByYearMonth([
    { period: '2026-11', salespersonName: '陈泽彬', amount: 10 },
    { period: '2026-11', salespersonName: '王佳佳', amount: 20 },
    { period: '2026-10', salespersonName: '王佳佳', amount: 30 },
    { period: '2026-10', salespersonName: '朱可欣', amount: 40 },
  ])

  const people = groupYearTotalsBySalesperson(groups[0].months)
  assert.deepEqual(
    people.map((person) => person.salespersonName),
    ['陈泽彬', '王佳佳', '朱可欣'],
  )
  assert.equal(people[0].rows[0].amount, 10)
  assert.deepEqual(
    people[1].rows.map((row) => row.amount),
    [20, 30],
  )
  assert.equal(people[2].rows[0].amount, 40)
})

test('默认展开最近一个有提成的月份，跳过零提成月份', () => {
  const period = findLatestActivePeriod(
    [
      { period: '2026-11', amount: 0 },
      { period: '2026-10', amount: 120 },
      { period: '2026-09', amount: 30 },
    ],
    (row) => row.amount,
  )

  assert.equal(period, '2026-10')
})

test('默认展开月份忽略空期间并规范为 YYYY-MM', () => {
  const period = findLatestActivePeriod(
    [
      { period: '', amount: 100 },
      { period: '2026-08-15', amount: 50 },
    ],
    (row) => row.amount,
  )

  assert.equal(period, '2026-08')
})

test('全部月份为零提成时不默认展开', () => {
  const period = findLatestActivePeriod(
    [
      { period: '2026-11', amount: 0 },
      { period: '2026-10', amount: 0 },
    ],
    (row) => row.amount,
  )

  assert.equal(period, null)
})
