import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildCustomerProfitAnalysis } from '../src/lib/customer-profit-analysis.ts'
import { buildCustomerCountryAnalysis } from '../src/lib/customer-country-analysis.ts'
import {
  toCustomerCountryAnalysisView,
  toCustomerProfitAnalysisView,
} from '../src/lib/customer-profit-view.ts'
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
    order_id: 'order-1',
    customer_id: 'customer-1',
    customer_name: '客户甲',
    customer_country: '美国',
    received_amount: 1200,
    profit_amount: 300,
  }),
  row({
    order_id: 'order-2',
    customer_id: 'customer-2',
    customer_name: '客户乙',
    customer_country: '德国',
    received_amount: 800,
    profit_amount: 120,
  }),
  row({
    order_id: 'order-3',
    customer_id: 'customer-1',
    customer_name: '客户甲',
    customer_country: '美国',
    received_amount: 400,
    profit_amount: 180,
  }),
  row({
    order_id: 'order-4',
    customer_id: 'customer-3',
    customer_name: '客户丙',
    customer_country: null,
    received_amount: 300,
    profit_amount: 30,
  }),
]

test('客户利润视图剔除完整客户明细，四象限只保留渲染字段', () => {
  const analysis = buildCustomerProfitAnalysis(rows)
  const view = toCustomerProfitAnalysisView(analysis)

  assert.equal('customers' in view, false)
  assert.equal(view.totals.received, analysis.totals.received)
  assert.equal(view.totals.orderCount, 4)
  assert.equal(view.businessLines.length, 2)
  assert.deepEqual(
    view.quadrant.points.map((point) => Object.keys(point).sort()),
    [
      ['customerId', 'key', 'marginValue', 'name', 'profit', 'received', 'xValue'],
      ['customerId', 'key', 'marginValue', 'name', 'profit', 'received', 'xValue'],
      ['customerId', 'key', 'marginValue', 'name', 'profit', 'received', 'xValue'],
    ],
  )
  assert.deepEqual(
    view.quadrant.points.map((point) => point.customerId),
    ['customer-1', 'customer-2', 'customer-3'],
  )
  assert.deepEqual(
    view.quadrant.points.map((point) => point.name),
    ['客户甲', '客户乙', '客户丙'],
  )
  assert.equal(view.quadrant.points[0].received, 1600)
})

test('国家分析视图去掉重复的 countries，其余字段可直接 JSON 序列化', () => {
  const analysis = buildCustomerCountryAnalysis(rows)
  const view = toCustomerCountryAnalysisView(analysis)

  assert.equal('countries' in view, false)
  assert.equal(view.namedCountries.length, 2)
  assert.equal(view.unknownCountry?.name, '未填写国家')
  assert.equal(view.topCountry?.name, '美国')
  assert.deepEqual(
    view.comparableCountries.map((item) => item.name),
    ['美国', '德国'],
  )
  assert.deepEqual(view.lossCountries, [])
  assert.deepEqual(
    view.quadrant.points.map((point) => Object.keys(point).sort()),
    [
      ['country', 'key', 'marginValue', 'name', 'profit', 'received', 'xValue'],
      ['country', 'key', 'marginValue', 'name', 'profit', 'received', 'xValue'],
    ],
  )
  assert.equal(view.quadrant.points[0].received, 1600)
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(view))), JSON.stringify(view))
})
