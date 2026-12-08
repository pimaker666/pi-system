import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  allocateOperatorCommissionAmount,
  calculateOperatorCommission,
  resolveProductLineRate,
} from '../src/lib/operator-commission.ts'

test('运营提成按实收 × 提点 × 份额计算并保留 4 位小数', () => {
  assert.equal(calculateOperatorCommission(1234.5678, 1.5, 50), 9.2593)
  assert.equal(calculateOperatorCommission(100, 0, 100), 0)
})

test('手动金额按产品权重拆分后合计精确等于总额', () => {
  const allocated = allocateOperatorCommissionAmount(100, [1, 1, 1])
  assert.equal(allocated.length, 3)
  assert.equal(
    allocated.reduce((sum, value) => sum + value, 0),
    100,
  )
  assert.equal(allocated[0], 33.3333)
  assert.equal(allocated[2], 33.3334)
})

test('手动金额优先按产品提成权重分摊', () => {
  assert.deepEqual(allocateOperatorCommissionAmount(50, [30, 10, 10]), [30, 10, 10])
  assert.deepEqual(allocateOperatorCommissionAmount(60, [30, 10, 10]), [36, 12, 12])
})

test('权重全为 0 时首行承接全部金额', () => {
  assert.deepEqual(allocateOperatorCommissionAmount(12.3456, [0, 0, 0]), [12.3456, 0, 0])
  assert.deepEqual(allocateOperatorCommissionAmount(0, [0, 0]), [0, 0])
})

test('没有产品行或金额为负时安全返回', () => {
  assert.deepEqual(allocateOperatorCommissionAmount(10, []), [])
  assert.deepEqual(allocateOperatorCommissionAmount(-10, [1, 1]), [0, 0])
})

test('产品行提点：全部明细一致时覆盖，否则回落订单统一提点', () => {
  assert.deepEqual(resolveProductLineRate([], 3), { overrideRate: null, rate: 3 })
  assert.deepEqual(resolveProductLineRate([null, undefined], 3), { overrideRate: null, rate: 3 })
  assert.deepEqual(resolveProductLineRate([2.5, 2.5], 3), { overrideRate: 2.5, rate: 2.5 })
  assert.deepEqual(resolveProductLineRate([2.5], 3), { overrideRate: 2.5, rate: 2.5 })
  assert.deepEqual(resolveProductLineRate([2.5, null], 3), { overrideRate: 2.5, rate: 2.5 })
  assert.deepEqual(resolveProductLineRate([2.5, 4], 3), { overrideRate: null, rate: 3 })
})
