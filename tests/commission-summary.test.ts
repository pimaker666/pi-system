import { test } from 'node:test'
import assert from 'node:assert/strict'

import { summarizeCommissionByPeriod } from '../src/lib/business-order-commission.ts'
import type { BusinessOrderCommissionRow } from '../src/types/index.ts'

function row(overrides: Partial<BusinessOrderCommissionRow> = {}): BusinessOrderCommissionRow {
  return {
    order_id: 'o1',
    item_id: 'i1',
    item_ids: ['i1'],
    item_amounts: [100],
    order_date: '2026-10-01',
    shipping_dates: [],
    shop_name: null,
    shop_group_name: null,
    salesperson_id: 'sales-chenzebin',
    salesperson_name: '陈泽彬',
    commission_mode: 'rule',
    order_number: 'BO-1',
    external_order_number: null,
    customer_name: null,
    commission_calculable: true,
    customer_tag_color: null,
    customer_tag_label: null,
    custom_order_count: 0,
    shipping_category: 'stock',
    product_name: '产品',
    product_sku: 'SKU-1',
    image_url: null,
    quantity: 1,
    unit_price: 100,
    product_received_amount: 100,
    currency: 'CNY',
    order_total_amount: 100,
    product_commission_rate: 10,
    product_commission_rate_source: 'rule',
    product_commission_rate_overridden: false,
    product_commission_rule_name: null,
    category_default_rate: null,
    custom_order_count_rate: null,
    product_commission_amount: 100,
    product_commission_amount_source: 'rate',
    commission_batch_id: null,
    supervisor_id: null,
    supervisor_name: null,
    supervisor_mode: null,
    supervisor_rate: 0,
    supervisor_amount: 0,
    salesperson_commission_amount: 100,
    freight_received_amount: 0,
    freight_cost: 0,
    freight_cost_source: 'manual',
    freight_profit: 0,
    freight_commission_rate: 0,
    freight_commission_amount: 0,
    settlement_exchange_rate_to_cny: null,
    is_order_lead_row: true,
    order_row_span: 1,
    clearance_status: 'confirmed',
    clearance_period: '2026-10',
    freight_clearance_status: null,
    freight_clearance_period: null,
    ...overrides,
  }
}

test('100% split：业务员实得为 0，主管分成全额单独归到主管', () => {
  const totals = summarizeCommissionByPeriod(
    [
      row({
        supervisor_id: 'supervisor-chenyuzheng',
        supervisor_name: '陈宇恒',
        supervisor_mode: 'split',
        supervisor_rate: 100,
        supervisor_amount: 100,
        salesperson_commission_amount: 0,
      }),
    ],
    { includeSupervisorShares: true },
  )

  assert.equal(totals.length, 2)
  const salesperson = totals.find((total) => total.salespersonName === '陈泽彬')
  const supervisor = totals.find((total) => total.salespersonName === '陈宇恒')
  assert.equal(salesperson?.productAmount, 0)
  assert.equal(salesperson?.supervisorAmount, 0)
  assert.equal(supervisor?.productAmount, 0)
  assert.equal(supervisor?.supervisorAmount, 100)
})

test('部分 split：业务员拿剩余，主管拿分成；总提成按各自收益相加', () => {
  const totals = summarizeCommissionByPeriod(
    [
      row({
        supervisor_id: 'supervisor-chenyuzheng',
        supervisor_name: '陈宇恒',
        supervisor_mode: 'split',
        supervisor_rate: 30,
        supervisor_amount: 30,
        salesperson_commission_amount: 70,
      }),
    ],
    { includeSupervisorShares: true },
  )

  const salesperson = totals.find((total) => total.salespersonName === '陈泽彬')
  const supervisor = totals.find((total) => total.salespersonName === '陈宇恒')
  assert.equal(salesperson?.productAmount, 70)
  assert.equal(supervisor?.supervisorAmount, 30)
})

test('extra 模式不扣业务员，主管分成额外计入', () => {
  const totals = summarizeCommissionByPeriod(
    [
      row({
        supervisor_id: 'supervisor-chenyuzheng',
        supervisor_name: '陈宇恒',
        supervisor_mode: 'extra',
        supervisor_rate: 20,
        supervisor_amount: 20,
        salesperson_commission_amount: 100,
      }),
    ],
    { includeSupervisorShares: true },
  )

  assert.equal(totals.find((total) => total.salespersonName === '陈泽彬')?.productAmount, 100)
  assert.equal(totals.find((total) => total.salespersonName === '陈宇恒')?.supervisorAmount, 20)
})

test('没有主管快照的历史结清保持全额，且不产生主管行', () => {
  const totals = summarizeCommissionByPeriod([row()], { includeSupervisorShares: true })

  assert.equal(totals.length, 1)
  assert.equal(totals[0].salespersonName, '陈泽彬')
  assert.equal(totals[0].productAmount, 100)
  assert.equal(totals[0].supervisorAmount, 0)
})

test('不请求主管分成时只返回业务员实得行（我的提成口径）', () => {
  const totals = summarizeCommissionByPeriod([
    row({
      supervisor_id: 'supervisor-chenyuzheng',
      supervisor_name: '陈宇恒',
      supervisor_mode: 'split',
      supervisor_rate: 100,
      supervisor_amount: 100,
      salesperson_commission_amount: 0,
    }),
  ])

  assert.deepEqual(
    totals.map((total) => [total.salespersonName, total.productAmount]),
    [['陈泽彬', 0]],
  )
})

test('运费提成只计订单首行，主管不参与运费提成', () => {
  const totals = summarizeCommissionByPeriod(
    [
      row({
        item_id: 'i1',
        item_ids: ['i1'],
        supervisor_id: 'supervisor-chenyuzheng',
        supervisor_name: '陈宇恒',
        supervisor_mode: 'split',
        supervisor_rate: 10,
        supervisor_amount: 10,
        salesperson_commission_amount: 90,
        freight_received_amount: 100,
        freight_cost: 0,
        freight_commission_rate: 10,
        freight_clearance_status: 'confirmed',
        freight_clearance_period: '2026-11',
      }),
      row({
        item_id: 'i2',
        item_ids: ['i2'],
        is_order_lead_row: false,
        supervisor_id: 'supervisor-chenyuzheng',
        supervisor_name: '陈宇恒',
        supervisor_mode: 'split',
        supervisor_rate: 10,
        supervisor_amount: 10,
        salesperson_commission_amount: 90,
        freight_received_amount: 100,
        freight_cost: 0,
        freight_commission_rate: 10,
        freight_clearance_status: 'confirmed',
        freight_clearance_period: '2026-11',
      }),
    ],
    { includeSupervisorShares: true },
  )

  const salesperson = totals.find((total) => total.salespersonName === '陈泽彬' && total.period === '2026-11')
  const supervisor = totals.find((total) => total.salespersonName === '陈宇恒' && total.period === '2026-10')
  assert.equal(salesperson?.freightAmount, 10)
  assert.equal(supervisor?.freightAmount, 0)
  assert.equal(supervisor?.supervisorAmount, 20)
})

test('美元缺结清汇率时业务员与主管都不计入，只提示缺汇率行数', () => {
  const totals = summarizeCommissionByPeriod(
    [
      row({
        currency: 'USD',
        settlement_exchange_rate_to_cny: null,
        supervisor_id: 'supervisor-chenyuzheng',
        supervisor_name: '陈宇恒',
        supervisor_mode: 'split',
        supervisor_rate: 100,
        supervisor_amount: 100,
        salesperson_commission_amount: 0,
      }),
    ],
    { includeSupervisorShares: true },
  )

  assert.equal(totals.length, 1)
  assert.equal(totals[0].salespersonName, '陈泽彬')
  assert.equal(totals[0].missingRateCount, 1)
  assert.equal(totals[0].productAmount, 0)
  assert.equal(totals[0].supervisorAmount, 0)
})

test('实收金额按结清汇率折算并独立归集到产品与运费结清月份', () => {
  const totals = summarizeCommissionByPeriod(
    [
      row({
        currency: 'USD',
        settlement_exchange_rate_to_cny: 7,
        product_received_amount: 100,
        product_commission_amount: 10,
        salesperson_commission_amount: 10,
        freight_received_amount: 50,
        freight_cost: 0,
        freight_commission_rate: 10,
        freight_commission_amount: 35,
        clearance_period: '2026-10',
        freight_clearance_status: 'confirmed',
        freight_clearance_period: '2026-11',
      }),
    ],
    { includeSupervisorShares: true },
  )

  const productMonth = totals.find((total) => total.period === '2026-10')
  const freightMonth = totals.find((total) => total.period === '2026-11')
  assert.equal(productMonth?.productReceivedAmount, 700)
  assert.equal(productMonth?.freightReceivedAmount, 0)
  assert.equal(freightMonth?.productReceivedAmount, 0)
  assert.equal(freightMonth?.freightReceivedAmount, 350)
})
