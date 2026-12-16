import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  allocateProportional,
  computeSupervisorShare,
  roundCommission,
} from '../src/lib/commission-allocation.ts'

function sum(values: number[]) {
  return roundCommission(values.reduce((acc, value) => acc + value, 0))
}

test('按订单金额比例分摊，合计严格等于总额', () => {
  const values = allocateProportional(10000, [60000, 30000, 10000])
  assert.deepEqual(values, [6000, 3000, 1000])
  assert.equal(sum(values), 10000)
})

test('四舍五入尾差补到权重最大的一行', () => {
  const values = allocateProportional(100, [1, 1, 1])
  assert.equal(sum(values), 100)
  assert.deepEqual(values, [33.3334, 33.3333, 33.3333])
})

test('权重全为 0 时按行数均分', () => {
  const values = allocateProportional(10, [0, 0, 0, 0])
  assert.equal(sum(values), 10)
  assert.deepEqual(values, [2.5, 2.5, 2.5, 2.5])
})

test('空行返回空数组', () => {
  assert.deepEqual(allocateProportional(100, []), [])
})

test('1688 示例：订单内再按产品实收拆分', () => {
  const orders = allocateProportional(10000, [60000, 30000, 10000])
  const items = allocateProportional(orders[0], [40000, 20000])
  assert.deepEqual(items, [4000, 2000])
})

test('合并行内按各明细金额占比分摊，小额加单行不再承担一半提成', () => {
  assert.deepEqual(allocateProportional(258.5496, [55000, 484]), [256.2942, 2.2554])
  assert.deepEqual(allocateProportional(385.7484, [82500, 280.5]), [384.4413, 1.3071])
})

test('主管分成 split：业务员实得 = 提成 − 主管分成', () => {
  assert.deepEqual(computeSupervisorShare(1000, 10, 'split'), {
    supervisorAmount: 100,
    salespersonAmount: 900,
  })
  assert.deepEqual(computeSupervisorShare(1000, 100, 'split'), {
    supervisorAmount: 1000,
    salespersonAmount: 0,
  })
})

test('主管分成 extra：业务员提成不变，主管另拿一份', () => {
  assert.deepEqual(computeSupervisorShare(1000, 10, 'extra'), {
    supervisorAmount: 100,
    salespersonAmount: 1000,
  })
})

test('比例越界按 0~100 截断', () => {
  assert.equal(computeSupervisorShare(1000, 150, 'split').supervisorAmount, 1000)
  assert.equal(computeSupervisorShare(1000, -10, 'split').supervisorAmount, 0)
})
