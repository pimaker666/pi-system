import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  formatSettledPeriodLabel,
  previousPeriod,
  settledDimensionValue,
  settledItemStaticReceived,
  settledLineMoney,
  settledLineRevenueCny,
  sumActiveItemAllocations,
  summarizeSettledOrders,
} from '../src/lib/settled-order-summary.ts'
import type { SettledOrderRow } from '../src/types/index.ts'

function row(overrides: Partial<SettledOrderRow> & { order_id: string; period: string }): SettledOrderRow {
  return {
    business_order_item_id: `${overrides.order_id}-${overrides.product_name ?? 'p'}-${overrides.period}`,
    order_number: overrides.order_id,
    external_order_number: null,
    shipping_number: null,
    order_date: '2026-09-10',
    shop_name: '佛山京妍',
    shop_group_name: null,
    salesperson_name: '陈泽彬',
    customer_name: null,
    currency: 'USD',
    product_name: '湿敷棉',
    product_sku: 'MC-01',
    product_name_snapshot: 'Facial cotton',
    product_group_id: null,
    product_group_name: null,
    shipping_category: 'stock',
    country: null,
    quantity: 10,
    unit_cost: 20,
    total_cost: 200,
    product_received_amount: 100,
    exchange_rate_to_cny: 7,
    order_status: 'completed',
    order_closed_at: null,
    settled_by_name: null,
    settled_at: '2026-10-01T00:00:00Z',
    ...overrides,
  }
}

test('美元订单实收按订单汇率折算人民币，人民币订单固定为 1', () => {
  assert.equal(
    settledLineRevenueCny(row({ order_id: 'o1', period: '2026-09', product_received_amount: 100, exchange_rate_to_cny: 7.1 })),
    710,
  )
  assert.equal(
    settledLineRevenueCny(row({ order_id: 'o2', period: '2026-09', currency: 'CNY', exchange_rate_to_cny: null, product_received_amount: 300 })),
    300,
  )
  assert.equal(
    settledLineRevenueCny(row({ order_id: 'o3', period: '2026-09', exchange_rate_to_cny: null })),
    null,
  )
})

test('汇总按产品实收减结算成本计算毛利，缺汇率行只计条数与数量', () => {
  const rows: SettledOrderRow[] = [
    row({ order_id: 'o1', period: '2026-09', product_received_amount: 100, exchange_rate_to_cny: 7.1, total_cost: 500 }),
    row({ order_id: 'o1', period: '2026-09', currency: 'CNY', exchange_rate_to_cny: null, product_received_amount: 300, total_cost: 250, quantity: 5 }),
    row({ order_id: 'o2', period: '2026-10', exchange_rate_to_cny: null, total_cost: 300, quantity: 3 }),
  ]
  const summary = summarizeSettledOrders(rows)

  assert.equal(summary.totals.revenue, 1010)
  assert.equal(summary.totals.cost, 750)
  assert.equal(summary.totals.profit, 260)
  assert.equal(summary.totals.margin, 260 / 1010)
  // 条数与数量包含缺汇率行
  assert.equal(summary.totals.lineCount, 3)
  assert.equal(summary.totals.quantity, 18)
  assert.equal(summary.totals.orderCount, 2)

  assert.equal(summary.skipped.missingRateLineCount, 1)
  assert.equal(summary.skipped.missingRateOrderCount, 1)
  assert.deepEqual(summary.ratePlan.missingRateOrderIds, ['o2'])

  const october = summary.monthly.find((item) => item.period === '2026-10')
  assert.ok(october)
  assert.equal(october.revenue, 0)
  assert.equal(october.lineCount, 1)
  assert.equal(october.margin, null)
})

test('未填成本仍计实收；已归档的零成本行参与毛利及毛利率', () => {
  const rows = [
    row({ order_id: 'o1', period: '2026-09', unit_cost: 0, total_cost: 0 }),
    row({ order_id: 'o2', period: '2026-09', unit_cost: 10, total_cost: 100 }),
    row({ order_id: 'o3', period: '2026-09', unit_cost: null, total_cost: null }),
  ]
  const summary = summarizeSettledOrders(rows)
  for (const group of [
    summary.totals, summary.monthly[0], summary.shops[0], summary.salespeople[0],
    summary.products[0], summary.productGroups[0], summary.shippingCategories[0], summary.countries[0],
  ]) {
    assert.ok(group)
    assert.equal(group.revenue, 2100)
    assert.equal(group.cost, 100)
    assert.equal(group.profit, 1300)
    assert.equal(group.profitRevenue, 1400)
    assert.equal(group.margin, 1300 / 1400)
    assert.equal(group.lineCount, 3)
    assert.equal(group.quantity, 30)
  }
  assert.equal(summary.skipped.revenueOnlyLineCount, 1)
  assert.equal(summary.skipped.missingRateLineCount, 0)
})

test('仅筛选到未填成本的行时显示已折算实收，不显示毛利或毛利率', () => {
  const zeroCost = row({ order_id: 'zero', period: '2026-10', unit_cost: 0, total_cost: 0, exchange_rate_to_cny: 6.65 })
  const missingCost = row({ order_id: 'missing', period: '2026-11', unit_cost: null, total_cost: null, exchange_rate_to_cny: 6.65 })
  const { totals } = summarizeSettledOrders([missingCost])
  assert.equal(totals.revenue, 665)
  assert.equal(totals.profit, null)
  assert.equal(totals.margin, null)

  const { monthly: [zero, missing] } = summarizeSettledOrders([zeroCost, missingCost])
  assert.equal(zero.revenue, 665)
  assert.equal(zero.profit, 665)
  assert.equal(zero.margin, 1)
  assert.equal(missing.revenue, 665)
  assert.equal(missing.profit, null)
  assert.equal(missing.margin, null)
  assert.equal(missing.profitChange, null)
})

test('毛利环比按上一个自然月计算，缺上期则为空', () => {
  const rows = [
    row({ order_id: 'o1', period: '2026-09', product_received_amount: 100, exchange_rate_to_cny: 7, total_cost: 500 }),
    row({ order_id: 'o2', period: '2026-10', product_received_amount: 100, exchange_rate_to_cny: 7, total_cost: 400 }),
  ]
  const summary = summarizeSettledOrders(rows)
  const september = summary.monthly.find((item) => item.period === '2026-09')!
  const october = summary.monthly.find((item) => item.period === '2026-10')!
  assert.equal(september.profitChange, null)
  assert.equal(october.profitChange, (300 - 200) / 200)
})

test('汇率条计划区分美元/人民币、冻结订单与默认汇率', () => {
  const rows = [
    row({ order_id: 'o1', period: '2026-09', exchange_rate_to_cny: 7.1, settled_at: '2026-10-01T00:00:00Z' }),
    row({ order_id: 'o2', period: '2026-09', exchange_rate_to_cny: null, settled_at: '2026-10-02T00:00:00Z' }),
    row({ order_id: 'o3', period: '2026-09', currency: 'CNY', exchange_rate_to_cny: null }),
    row({ order_id: 'o4', period: '2026-09', exchange_rate_to_cny: 7.2, settled_at: '2026-10-06T00:00:00Z', order_closed_at: '2026-10-05T00:00:00Z' }),
  ]
  const summary = summarizeSettledOrders(rows)
  assert.equal(summary.ratePlan.totalOrders, 4)
  assert.equal(summary.ratePlan.usdOrders, 3)
  assert.equal(summary.ratePlan.cnyOrders, 1)
  assert.deepEqual(summary.ratePlan.missingRateOrderIds, ['o2'])
  assert.deepEqual(summary.ratePlan.lockedUsdOrderIds, ['o4'])
  assert.deepEqual(summary.ratePlan.editableUsdOrderIds, ['o1', 'o2'])
  assert.deepEqual(summary.ratePlan.editableMissingRateOrderIds, ['o2'])
  assert.equal(summary.ratePlan.editableRatedUsdOrderCount, 1)
  assert.equal(summary.ratePlan.lockedMissingRateOrderCount, 0)
  assert.equal(summary.ratePlan.suggestedRate, 7.2)
})

test('年月辅助函数', () => {
  assert.equal(previousPeriod('2026-01'), '2025-12')
  assert.equal(previousPeriod('2026-09'), '2026-08')
  assert.equal(formatSettledPeriodLabel('2026-09', '2026-11'), '2026-09至2026-11')
  assert.equal(formatSettledPeriodLabel(null, null), '全部年月')
})

test('产品行收款分摊只取生效的产品行分摊', () => {
  const byItem = sumActiveItemAllocations([
    { order_item_id: 'i1', allocation_target: 'item', amount: 26784, voided_at: null },
    { order_item_id: 'i1', allocation_target: 'item', amount: 500, voided_at: null },
    { order_item_id: 'i1', allocation_target: 'item', amount: 100, voided_at: '2026-10-01T00:00:00Z' },
    { order_item_id: 'i1', allocation_target: 'item', amount: 200, voided_at: null, transfer: { voided_at: '2026-10-02T00:00:00Z' } },
    { order_item_id: 'i1', allocation_target: 'shipping', amount: 999, voided_at: null },
    { order_item_id: null, allocation_target: 'order', amount: 888, voided_at: null },
    { order_item_id: 'i2', allocation_target: 'item', amount: 0, voided_at: null },
  ])
  assert.equal(byItem.get('i1'), 27284)
  assert.equal(byItem.has('i2'), false)
  assert.equal(byItem.size, 1)
})

test('静态产品实收为空时按行金额兜底', () => {
  assert.equal(settledItemStaticReceived(27000, 53784), 27000)
  assert.equal(settledItemStaticReceived(null, 53784), 53784)
  assert.equal(settledItemStaticReceived(null, null), null)
})

test('产品品类维度按品类聚合，未分类单列', () => {
  const rows = [
    row({
      order_id: 'o1',
      period: '2026-09',
      currency: 'CNY',
      exchange_rate_to_cny: null,
      product_group_id: 'g1',
      product_group_name: '湿敷棉类',
      product_received_amount: 300,
      total_cost: 200,
    }),
    row({
      order_id: 'o2',
      period: '2026-09',
      currency: 'CNY',
      exchange_rate_to_cny: null,
      product_group_id: 'g1',
      product_group_name: '湿敷棉类',
      product_received_amount: 100,
      total_cost: 50,
    }),
    row({
      order_id: 'o3',
      period: '2026-09',
      currency: 'CNY',
      exchange_rate_to_cny: null,
      product_group_id: null,
      product_group_name: null,
      product_received_amount: 80,
      total_cost: 60,
    }),
  ]
  const summary = summarizeSettledOrders(rows)
  assert.equal(summary.productGroups.length, 2)
  const grouped = summary.productGroups.find((item) => item.key === 'g1')
  assert.ok(grouped)
  assert.equal(grouped.label, '湿敷棉类')
  assert.equal(grouped.revenue, 400)
  assert.equal(grouped.cost, 250)
  assert.equal(grouped.orderCount, 2)
  const ungrouped = summary.productGroups.find((item) => item.key === 'ungrouped')
  assert.ok(ungrouped)
  assert.equal(ungrouped.label, '(未分类)')
  assert.equal(ungrouped.profit, 20)
})

test('发货分类与客户国家维度带兜底标签，未知维度不丢数据', () => {
  const rows = [
    row({
      order_id: 'o1',
      period: '2026-09',
      currency: 'CNY',
      exchange_rate_to_cny: null,
      shipping_category: 'custom',
      country: '美国',
      product_received_amount: 300,
      total_cost: 200,
    }),
    row({
      order_id: 'o2',
      period: '2026-09',
      currency: 'CNY',
      exchange_rate_to_cny: null,
      shipping_category: null,
      country: '  ',
      product_received_amount: 100,
      total_cost: 100,
    }),
  ]
  const summary = summarizeSettledOrders(rows)
  const custom = summary.shippingCategories.find((item) => item.key === 'custom')
  assert.ok(custom)
  assert.equal(custom.label, '定制')
  assert.equal(custom.revenue, 300)
  const uncategorized = summary.shippingCategories.find((item) => item.key === 'uncategorized')
  assert.ok(uncategorized)
  assert.equal(uncategorized.label, '(未分类)')
  const usa = summary.countries.find((item) => item.key === '美国')
  assert.ok(usa)
  assert.equal(usa.profit, 100)
  const unfilled = summary.countries.find((item) => item.key === '')
  assert.ok(unfilled)
  assert.equal(unfilled.label, '(未填写)')
  assert.equal(unfilled.revenue, 100)
})

test('多维维度值与单维汇总使用同一套兜底标签', () => {
  const blank = row({
    order_id: 'o1',
    period: '2026-09',
    shop_name: '  ',
    salesperson_name: ' ',
    product_name: ' ',
    product_group_id: null,
    product_group_name: null,
    shipping_category: null,
    country: '  ',
  })
  assert.deepEqual(settledDimensionValue(blank, 'shop'), {
    key: '未指定店铺',
    label: '未指定店铺',
  })
  assert.deepEqual(settledDimensionValue(blank, 'salesperson'), {
    key: '未指定业务员',
    label: '未指定业务员',
  })
  assert.deepEqual(settledDimensionValue(blank, 'product'), {
    key: '未命名产品',
    label: '未命名产品',
  })
  assert.deepEqual(settledDimensionValue(blank, 'productGroup'), {
    key: 'ungrouped',
    label: '(未分类)',
  })
  assert.deepEqual(settledDimensionValue(blank, 'shippingCategory'), {
    key: 'uncategorized',
    label: '(未分类)',
  })
  assert.deepEqual(settledDimensionValue(blank, 'country'), {
    key: '',
    label: '(未填写)',
  })
})

test('计入毛利的金额必须同时有可折算实收与非负结算成本', () => {
  assert.deepEqual(
    settledLineMoney(
      row({
        order_id: 'o1',
        period: '2026-09',
        product_received_amount: 100,
        exchange_rate_to_cny: 7.1,
        total_cost: 500,
      }),
    ),
    { revenue: 710, cost: 500 },
  )
  assert.deepEqual(
    settledLineMoney(row({ order_id: 'o2', period: '2026-09', exchange_rate_to_cny: null })),
    { revenue: null, cost: null },
  )
  assert.deepEqual(
    settledLineMoney(row({ order_id: 'o3', period: '2026-09', unit_cost: 0, total_cost: 0 })),
    { revenue: 700, cost: 0 },
  )
  assert.deepEqual(
    settledLineMoney(row({ order_id: 'o4', period: '2026-09', unit_cost: null, total_cost: null })),
    { revenue: 700, cost: null },
  )
  assert.deepEqual(
    settledLineMoney(row({ order_id: 'o5', period: '2026-09', product_received_amount: null })),
    { revenue: null, cost: null },
  )
})
