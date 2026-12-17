import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCustomerProfitAnalysis,
  filterRowsByBusinessLine,
  summarizeCustomerBusinessLines,
} from '../src/lib/customer-profit-analysis.ts'
import type { BusinessOrderProfitRow } from '../src/lib/business-order-profit-query.ts'

const baseRow: BusinessOrderProfitRow = {
  order_id: 'order',
  profit_period: '2026-01',
  order_date: '2026-01-05',
  order_number: 'BO-1',
  external_order_number: null,
  shop_name: null,
  salesperson_name: null,
  currency: 'CNY',
  received_amount: 0,
  product_received_amount: 0,
  product_cost: 0,
  freight_cost: 0,
  commission_amount: 0,
  product_commission_amount: 0,
  salesperson_commission_amount: 0,
  supervisor_commission_name: null,
  supervisor_commission_amount: 0,
  freight_commission_amount: 0,
  fee_amount: 0,
  profit_amount: 0,
}

function row(overrides: Partial<BusinessOrderProfitRow>): BusinessOrderProfitRow {
  return { ...baseRow, ...overrides }
}

const rows: BusinessOrderProfitRow[] = [
  row({
    order_id: 'order-a',
    customer_id: 'customer-1',
    customer_name: '客户甲',
    received_amount: 1000,
    profit_amount: 200,
  }),
  row({
    order_id: 'order-a',
    customer_id: 'customer-1',
    customer_name: '客户甲',
    received_amount: 500,
    profit_amount: 100,
  }),
  row({
    order_id: 'order-b',
    customer_id: 'customer-2',
    customer_name: '客户乙',
    received_amount: 2000,
    profit_amount: 100,
  }),
  row({
    order_id: 'order-c',
    customer_id: null,
    customer_name: null,
    received_amount: 300,
    profit_amount: -50,
  }),
]

test('客户利润按客户归集实收、利润与去重订单数', () => {
  const analysis = buildCustomerProfitAnalysis(rows)
  assert.equal(analysis.totals.customerCount, 3)
  assert.equal(analysis.totals.orderCount, 3)
  assert.equal(analysis.totals.lineCount, 4)
  assert.equal(analysis.totals.received, 3800)
  assert.equal(analysis.totals.profit, 350)
  assert.equal(analysis.totals.margin, 9.2105)

  assert.deepEqual(
    analysis.customers.map((customer) => [customer.name, customer.orderCount, customer.margin]),
    [
      ['客户乙', 1, 5],
      ['客户甲', 1, 20],
      ['未绑定客户', 1, -16.6667],
    ],
  )
  assert.equal(analysis.topCustomers[0].name, '客户乙')
})

test('客户集中度按排名分段展示，各段互不叠加并保留全部客户行', () => {
  const analysis = buildCustomerProfitAnalysis(rows)
  const segments = analysis.concentration.filter((item) => item.label !== '全部客户')
  assert.deepEqual(
    segments.map((item) => [item.label, item.count]),
    [
      ['TOP1', 1],
      ['TOP2–5', 2],
    ],
  )
  assert.equal(segments[0].received, 2000)
  assert.ok(Math.abs(segments[0].receivedShare - 52.6316) < 0.0001)
  assert.equal(segments[1].received, 1800)
  assert.ok(Math.abs(segments[1].receivedShare - 47.3684) < 0.0001)
  assert.equal(
    segments.reduce((sum, item) => sum + item.count, 0),
    analysis.totals.customerCount,
  )
  assert.ok(Math.abs(segments.reduce((sum, item) => sum + item.receivedShare, 0) - 100) < 0.0001)
  assert.equal(analysis.concentration.at(-1)?.label, '全部客户')
  assert.equal(analysis.concentration.at(-1)?.receivedShare, 100)
})

test('单据金额分层覆盖全部订单且订单数合计一致', () => {
  const analysis = buildCustomerProfitAnalysis(rows)
  const totalOrders = analysis.orderTiers.reduce((sum, tier) => sum + tier.orderCount, 0)
  assert.equal(totalOrders, analysis.totals.orderCount)
  assert.equal(
    analysis.orderTiers.reduce((sum, tier) => sum + tier.received, 0),
    analysis.totals.received,
  )
})

test('四象限以实收中位数和整体加权利润率分界', () => {
  const analysis = buildCustomerProfitAnalysis(rows)
  assert.equal(analysis.quadrant.amountSplit, 1500)
  assert.equal(analysis.quadrant.marginSplit, 9.2105)
  assert.deepEqual(analysis.quadrant.counts, {
    core: 1,
    scale: 1,
    potential: 0,
    longTail: 1,
  })
})

test('按订单原始币种拆分 1688 与国际站业务线', () => {
  const mixed: BusinessOrderProfitRow[] = [
    row({
      order_id: 'order-cn',
      customer_id: 'customer-1',
      customer_name: '客户甲',
      order_currency: 'CNY',
      received_amount: 1000,
      profit_amount: 200,
    }),
    row({
      order_id: 'order-intl',
      customer_id: 'customer-2',
      customer_name: '客户乙',
      order_currency: 'USD',
      received_amount: 800,
      profit_amount: 400,
    }),
    row({
      order_id: 'order-legacy',
      customer_id: 'customer-1',
      customer_name: '客户甲',
      order_currency: null,
      received_amount: 200,
      profit_amount: 50,
    }),
  ]

  const summaries = summarizeCustomerBusinessLines(mixed)
  assert.deepEqual(
    summaries.map((item) => [item.label, item.orderCount, item.received, item.profit]),
    [
      ['1688', 2, 1200, 250],
      ['国际站', 1, 800, 400],
    ],
  )
  assert.equal(summaries[0].customerCount, 1)
  assert.equal(summaries[1].margin, 50)

  const intlRows = filterRowsByBusinessLine(mixed, 'intl')
  assert.deepEqual(intlRows.map((item) => item.order_id), ['order-intl'])
  assert.equal(filterRowsByBusinessLine(mixed, 'all').length, 3)

  const analysis = buildCustomerProfitAnalysis(intlRows)
  assert.equal(analysis.totals.orderCount, 1)
  assert.equal(analysis.totals.received, 800)
})
