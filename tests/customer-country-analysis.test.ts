import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildCustomerCountryAnalysis,
  buildCustomerCountryQuadrant,
  UNKNOWN_COUNTRY_LABEL,
} from '../src/lib/customer-country-analysis.ts'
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
    order_id: 'order-us-1',
    customer_id: 'customer-1',
    customer_name: '客户甲',
    customer_country: '美国',
    received_amount: 1000,
    profit_amount: 200,
  }),
  row({
    order_id: 'order-us-2',
    customer_id: 'customer-2',
    customer_name: '客户乙',
    customer_country: 'USA',
    received_amount: 500,
    profit_amount: 50,
  }),
  row({
    order_id: 'order-de',
    customer_id: 'customer-3',
    customer_name: '客户丙',
    customer_country: 'Germany',
    received_amount: 300,
    profit_amount: 90,
  }),
  row({
    order_id: 'order-fr',
    customer_id: 'customer-4',
    customer_name: '客户丁',
    customer_country: '法国',
    received_amount: 160,
    profit_amount: 8,
  }),
  row({
    order_id: 'order-unknown-1',
    customer_id: 'customer-5',
    customer_name: '客户戊',
    customer_country: null,
    received_amount: 200,
    profit_amount: 10,
  }),
  row({
    order_id: 'order-unknown-2',
    customer_id: 'customer-5',
    customer_name: '客户戊',
    customer_country: null,
    received_amount: 0,
    profit_amount: 0,
  }),
]

test('国家按 ISO 归并别名，未填写国家单独归集', () => {
  const analysis = buildCustomerCountryAnalysis(rows)
  assert.deepEqual(
    analysis.countries.map((item) => [item.name, item.received, item.customerCount]),
    [
      ['美国', 1500, 2],
      ['德国', 300, 1],
      ['未填写国家', 200, 1],
      ['法国', 160, 1],
    ],
  )
  assert.equal(analysis.totals.countryCount, 3)
  assert.equal(analysis.totals.customerCount, 5)
  assert.equal(analysis.totals.received, 2160)
  assert.equal(analysis.totals.profit, 358)
  assert.equal(analysis.unknownCountry?.name, UNKNOWN_COUNTRY_LABEL)
  assert.equal(analysis.unknownCountry?.country, null)
})

test('国家实收/利润占比与 TOP3 集中度', () => {
  const analysis = buildCustomerCountryAnalysis(rows)
  const usa = analysis.countries.find((item) => item.name === '美国')
  assert.ok(usa)
  assert.equal(usa?.margin, 16.6667)
  assert.ok(Math.abs((usa?.receivedShare ?? 0) - 69.4444) < 0.0001)
  assert.ok(Math.abs((usa?.profitShare ?? 0) - 69.8324) < 0.0001)
  assert.equal(analysis.topCountry?.name, '美国')
  assert.ok(Math.abs(analysis.topThreeReceivedShare - 90.7407) < 0.0001)
})

test('国家四象限以国家实收中位数和加权利润率分界，未填写国家不参与', () => {
  const analysis = buildCustomerCountryAnalysis(rows)
  const quadrant = buildCustomerCountryQuadrant(analysis.namedCountries)
  assert.equal(quadrant.points.length, 3)
  assert.equal(quadrant.amountSplit, 300)
  assert.ok(Math.abs(quadrant.marginSplit - 17.7551) < 0.0001)
  assert.deepEqual(quadrant.counts, { core: 1, scale: 1, potential: 0, longTail: 1 })
  assert.equal(
    quadrant.points.some((point) => point.name === UNKNOWN_COUNTRY_LABEL),
    false,
  )
  assert.equal(quadrant.excludedCount, 0)

  const withZero = buildCustomerCountryAnalysis([
    ...rows,
    row({
      order_id: 'order-zero',
      customer_id: 'customer-6',
      customer_country: '巴西',
      received_amount: 0,
      profit_amount: 0,
    }),
  ])
  const zeroQuadrant = buildCustomerCountryQuadrant(withZero.namedCountries)
  assert.equal(zeroQuadrant.points.length, 3)
  assert.equal(zeroQuadrant.excludedCount, 1)
})

test('实收占比不足 5% 的国家不参与利润率极值比较', () => {
  const analysis = buildCustomerCountryAnalysis(rows)
  assert.equal(analysis.bestMarginCountry?.name, '德国')
  assert.equal(analysis.weakestMarginCountry?.name, '法国')
  const thresholdAnalysis = buildCustomerCountryAnalysis([
    row({
      order_id: 'order-us',
      customer_id: 'customer-1',
      customer_country: '美国',
      received_amount: 1000,
      profit_amount: 200,
    }),
    row({
      order_id: 'order-de',
      customer_id: 'customer-2',
      customer_country: '德国',
      received_amount: 10,
      profit_amount: 9,
    }),
    row({
      order_id: 'order-fr',
      customer_id: 'customer-3',
      customer_country: '法国',
      received_amount: 10,
      profit_amount: 0.5,
    }),
  ])
  assert.equal(thresholdAnalysis.bestMarginCountry, null)
  assert.equal(thresholdAnalysis.weakestMarginCountry, null)
})

test('利润效率可比国家按利润率降序，亏损国家按亏损额从大到小排序', () => {
  const analysis = buildCustomerCountryAnalysis(rows)
  assert.deepEqual(
    analysis.comparableCountries.map((item) => [item.name, item.margin]),
    [
      ['德国', 30],
      ['美国', 16.6667],
      ['法国', 5],
    ],
  )
  assert.deepEqual(analysis.lossCountries, [])

  const withLoss = buildCustomerCountryAnalysis([
    ...rows,
    row({
      order_id: 'order-br',
      customer_id: 'customer-6',
      customer_name: '客户己',
      customer_country: '巴西',
      received_amount: 400,
      profit_amount: -80,
    }),
    row({
      order_id: 'order-in',
      customer_id: 'customer-7',
      customer_name: '客户庚',
      customer_country: '印度',
      received_amount: 100,
      profit_amount: -10,
    }),
  ])
  assert.deepEqual(
    withLoss.lossCountries.map((item) => [item.name, item.profit]),
    [
      ['巴西', -80],
      ['印度', -10],
    ],
  )
})
