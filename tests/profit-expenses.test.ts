import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  allocateByWeights,
  expenseByShop,
  round2,
  shopStatsFromRows,
  totalsFromExpenseEntries,
  weightsForBasis,
  type ProfitExpenseEntry,
  type ShopStat,
} from '../src/lib/profit-expenses.ts'

function sum(values: number[]) {
  return round2(values.reduce((total, value) => total + value, 0))
}

test('同一订单多个双结清商品行按订单去重统计订单数', () => {
  const rows = [
    {
      order_id: 'o1',
      item_id: 'i1',
      profit_period: '2026-10',
      order_date: '2026-10-01',
      order_number: 'SO-1',
      external_order_number: null,
      shop_id: 's1',
      shop_name: '店铺 A',
      salesperson_name: '业务',
      currency: 'CNY' as const,
      received_amount: 600,
      product_received_amount: 600,
      product_cost: 300,
      freight_cost: 0,
      commission_amount: 0,
      product_commission_amount: 0,
      salesperson_commission_amount: 0,
      supervisor_commission_name: null,
      supervisor_commission_amount: 0,
      freight_commission_amount: 0,
      fee_amount: 12,
      profit_amount: 288,
    },
    {
      order_id: 'o1',
      item_id: 'i2',
      profit_period: '2026-12',
      order_date: '2026-10-01',
      order_number: 'SO-1',
      external_order_number: null,
      shop_id: 's1',
      shop_name: '店铺 A',
      salesperson_name: '业务',
      currency: 'CNY' as const,
      received_amount: 200,
      product_received_amount: 200,
      product_cost: 100,
      freight_cost: 0,
      commission_amount: 0,
      product_commission_amount: 0,
      salesperson_commission_amount: 0,
      supervisor_commission_name: null,
      supervisor_commission_amount: 0,
      freight_commission_amount: 0,
      fee_amount: 4,
      profit_amount: 96,
    },
  ]
  const stats = shopStatsFromRows(rows)
  assert.equal(stats.length, 1)
  assert.equal(stats[0].orderCount, 1)
  assert.equal(stats[0].revenue, 800)
  assert.equal(stats[0].profit, 384)
})

function stats(): ShopStat[] {
  return [
    { shop_id: 'a', shop_name: '店铺 A', revenue: 6000, profit: 0, orderCount: 6 },
    { shop_id: 'b', shop_name: '店铺 B', revenue: 3000, profit: 0, orderCount: 3 },
    { shop_id: 'c', shop_name: '店铺 C', revenue: 1000, profit: 0, orderCount: 1 },
    { shop_id: 'd', shop_name: '无订单店铺', revenue: 0, profit: 0, orderCount: 0 },
  ]
}

function entry(
  amount: number,
  allocations: Array<{ shop_id: string | null; amount_cny: number; ratio?: number }>,
): ProfitExpenseEntry {
  return {
    id: 'entry',
    period: '2026-12',
    category: 'other',
    category_name: '其他费用',
    title: '测试费用',
    amount_cny: amount,
    scope: 'shared',
    direct_shop_id: null,
    allocation_basis: 'manual',
    note: null,
    voided_at: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    allocations: allocations.map((allocation) => ({
      shop_id: allocation.shop_id,
      shop_name: allocation.shop_id ? `店铺 ${allocation.shop_id}` : '未分摊',
      ratio: allocation.ratio ?? 0,
      amount_cny: allocation.amount_cny,
    })),
  }
}

test('按权重分摊后合计必须等于费用金额', () => {
  const allocations = allocateByWeights(
    1000,
    stats().map((stat) => ({ shop_id: stat.shop_id, shop_name: stat.shop_name, weight: stat.revenue })),
  )
  assert.equal(sum(allocations.map((allocation) => allocation.amount_cny)), 1000)
  assert.equal(sum(allocations.map((allocation) => allocation.ratio)), 1)
})

test('一分钱也能完整分完，不产生负数或超额', () => {
  const allocations = allocateByWeights(0.01, [
    { shop_id: 'a', shop_name: '店铺 A', weight: 1 },
    { shop_id: 'b', shop_name: '店铺 B', weight: 1 },
    { shop_id: 'c', shop_name: '店铺 C', weight: 1 },
  ])
  assert.equal(allocations.length, 3)
  assert.equal(sum(allocations.map((allocation) => allocation.amount_cny)), 0.01)
  assert.ok(allocations.every((allocation) => allocation.amount_cny >= 0))
})

test('大额费用按分取整后仍与总额一致', () => {
  const allocations = allocateByWeights(
    12345.67,
    Array.from({ length: 7 }, (_, index) => ({
      shop_id: `shop-${index}`,
      shop_name: `店铺 ${index}`,
      weight: index + 1,
    })),
  )
  assert.equal(sum(allocations.map((allocation) => allocation.amount_cny)), 12345.67)
  assert.equal(sum(allocations.map((allocation) => allocation.ratio)), 1)
})

test('没有任何有效权重时保留未分摊余额', () => {
  const allocations = allocateByWeights(800, [])
  assert.equal(allocations.length, 1)
  assert.equal(allocations[0].shop_id, null)
  assert.equal(allocations[0].amount_cny, 800)
})

test('订单净利全为 0 时按实收回退权重', () => {
  const weights = weightsForBasis(stats(), 'profit', [])
  assert.deepEqual(
    weights.map((item) => item.shop_id),
    ['a', 'b', 'c'],
  )
  assert.deepEqual(
    weights.map((item) => item.weight),
    [6000, 3000, 1000],
  )
})

test('勾选店铺时只在这些店铺之间分摊', () => {
  const weights = weightsForBasis(stats(), 'revenue', ['b', 'c'])
  assert.deepEqual(
    weights.map((item) => item.shop_id),
    ['b', 'c'],
  )
})

test('自定义科目按科目 code 分别汇总', () => {
  const entries: ProfitExpenseEntry[] = [
    entry(600, [{ shop_id: 'a', amount_cny: 600, ratio: 1 }]),
    {
      ...entry(300, [{ shop_id: 'b', amount_cny: 300, ratio: 1 }]),
      category: 'custom_platform',
      category_name: '平台服务费',
    },
  ]
  const totals = totalsFromExpenseEntries(entries)
  assert.equal(totals.total, 900)
  assert.deepEqual(totals.byCategory, { other: 600, custom_platform: 300 })
})

test('汇总费用时区分已分摊与未分摊', () => {
  const entries = [
    entry(600, [
      { shop_id: 'a', amount_cny: 400, ratio: 0.5 },
      { shop_id: null, amount_cny: 200, ratio: 0.5 },
    ]),
    entry(300, [{ shop_id: 'b', amount_cny: 300, ratio: 1 }]),
  ]
  const totals = totalsFromExpenseEntries(entries)
  assert.equal(totals.total, 900)
  assert.equal(totals.unallocated, 200)
  assert.equal(totals.byCategory.other, 900)
  assert.deepEqual(Object.fromEntries(expenseByShop(entries)), { a: 400, b: 300 })
})

test('公司费用计入总额与科目，但不算未分摊、也不落到店铺', () => {
  const entries = [
    entry(400, [{ shop_id: 'a', amount_cny: 400, ratio: 1 }]),
    {
      ...entry(500, [{ shop_id: null, amount_cny: 500, ratio: 1 }]),
      scope: 'company' as const,
      allocation_basis: null,
    },
  ]
  const totals = totalsFromExpenseEntries(entries)
  assert.equal(totals.total, 900)
  assert.equal(totals.company, 500)
  assert.equal(totals.unallocated, 0)
  assert.equal(totals.byCategory.other, 900)
  assert.deepEqual(Object.fromEntries(expenseByShop(entries)), { a: 400 })
})
