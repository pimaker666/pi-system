import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import {
  settledOrderCostAdjustmentQuerySchema,
  settledOrderCostAdjustmentSchema,
} from '../src/schemas/finance.ts'

function sample(overrides: Record<string, unknown> = {}) {
  return {
    business_order_item_ids: [randomUUID()],
    unit_cost: 12.3456,
    reason: '  供应商调价  ',
    ...overrides,
  }
}

test('已结算成本调整：通过校验并去掉原因首尾空格', () => {
  const parsed = settledOrderCostAdjustmentSchema.safeParse(sample())
  assert.equal(parsed.success, true)
  if (!parsed.success) return
  assert.equal(parsed.data.reason, '供应商调价')
  assert.equal(parsed.data.unit_cost, 12.3456)
})

test('已结算成本调整：允许 0 成本与字符串金额', () => {
  const parsed = settledOrderCostAdjustmentSchema.safeParse(
    sample({ unit_cost: '0', reason: '赠品成本归零' }),
  )
  assert.equal(parsed.success, true)
})

test('已结算成本调整：拒绝负数、超过 4 位小数与空成本', () => {
  assert.equal(settledOrderCostAdjustmentSchema.safeParse(sample({ unit_cost: -1 })).success, false)
  assert.equal(
    settledOrderCostAdjustmentSchema.safeParse(sample({ unit_cost: 1.23456 })).success,
    false,
  )
  assert.equal(settledOrderCostAdjustmentSchema.safeParse(sample({ unit_cost: '' })).success, false)
})

test('已结算成本调整：必须填写原因且不超过 500 字', () => {
  assert.equal(settledOrderCostAdjustmentSchema.safeParse(sample({ reason: '   ' })).success, false)
  assert.equal(
    settledOrderCostAdjustmentSchema.safeParse(sample({ reason: 'x'.repeat(501) })).success,
    false,
  )
  assert.equal(
    settledOrderCostAdjustmentSchema.safeParse(sample({ reason: 'x'.repeat(500) })).success,
    true,
  )
})

test('已结算成本调整：至少一条、最多 100 条产品行', () => {
  assert.equal(
    settledOrderCostAdjustmentSchema.safeParse(sample({ business_order_item_ids: [] })).success,
    false,
  )
  const tooMany = Array.from({ length: 101 }, () => randomUUID())
  assert.equal(
    settledOrderCostAdjustmentSchema.safeParse(sample({ business_order_item_ids: tooMany })).success,
    false,
  )
  const max = Array.from({ length: 100 }, () => randomUUID())
  assert.equal(
    settledOrderCostAdjustmentSchema.safeParse(sample({ business_order_item_ids: max })).success,
    true,
  )
})

test('已结算成本调整：拒绝非 UUID 产品行 ID', () => {
  assert.equal(
    settledOrderCostAdjustmentSchema.safeParse(sample({ business_order_item_ids: ['abc'] })).success,
    false,
  )
})

test('成本调整审计查询：校验产品行 ID 列表', () => {
  assert.equal(
    settledOrderCostAdjustmentQuerySchema.safeParse({ business_order_item_ids: [randomUUID()] })
      .success,
    true,
  )
  assert.equal(
    settledOrderCostAdjustmentQuerySchema.safeParse({ business_order_item_ids: [] }).success,
    false,
  )
})
