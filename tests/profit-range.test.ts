import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  filterProfitRowsByColumns,
  filterProfitRowsByPeriods,
  parseProfitMonths,
  parseProfitRange,
  parseProfitYear,
  profitExpenseByPeriod,
  profitPeriodsForRange,
  profitRangeLabel,
  productProfitRatePercent,
  profitRatePercent,
  profitYearOptions,
  sortProfitRows,
  summarizeProfitByMonth,
} from '../src/lib/profit-range.ts'
import type { BusinessOrderProfitRow } from '../src/lib/business-order-profit-query.ts'

function row(overrides: Partial<BusinessOrderProfitRow> & {
  order_id: string
  profit_period: string
}): BusinessOrderProfitRow {
  return {
    order_date: '2026-01-10',
    order_number: overrides.order_id,
    external_order_number: null,
    shop_id: 's1',
    shop_name: '佛山京妍',
    salesperson_name: '陈泽彬',
    currency: 'CNY',
    received_amount: 100,
    product_received_amount: 100,
    product_cost: 20,
    freight_cost: 0,
    commission_amount: 0,
    product_commission_amount: 0,
    salesperson_commission_amount: 0,
    supervisor_commission_name: null,
    supervisor_commission_amount: 0,
    freight_commission_amount: 0,
    fee_amount: 0,
    profit_amount: 80,
    ...overrides,
  }
}

test('默认统计本年全年，旧 period 链接兼容单月', () => {
  assert.equal(parseProfitYear(undefined, '2026'), '2026')
  assert.equal(parseProfitYear('2025', '2026'), '2025')
  assert.equal(parseProfitYear('abc', '2026'), '2026')

  const full = parseProfitRange({}, '2026')
  assert.equal(full.year, '2026')
  assert.deepEqual(full.monthCodes, [])
  assert.equal(full.periods.length, 12)
  assert.equal(full.label, '2026年全年')
  assert.equal(full.isFullYear, true)

  const legacy = parseProfitRange({ period: '2025-03' }, '2026')
  assert.equal(legacy.year, '2025')
  assert.deepEqual(legacy.periods, ['2025-03'])
  assert.equal(legacy.label, '2025年 3月')
  assert.equal(legacy.isFullYear, false)
})

test('月份支持逗号、重复参数与全选归一', () => {
  assert.deepEqual(parseProfitMonths('03,01,03', '2026'), ['01', '03'])
  assert.deepEqual(parseProfitMonths(['01', '2026-02'], '2026'), ['01', '02'])
  assert.deepEqual(parseProfitMonths('13,00,abc', '2026'), [])
  assert.deepEqual(
    parseProfitMonths(Array.from({ length: 12 }, (_, index) => String(index + 1)), '2026'),
    [],
  )
  assert.deepEqual(profitPeriodsForRange('2026', ['02', '03']), ['2026-02', '2026-03'])
  assert.equal(profitRangeLabel('2026', ['01', '03', '05']), '2026年 1、3、5月')
})

test('按选中月份过滤订单行', () => {
  const rows = [
    row({ order_id: 'o1', profit_period: '2026-01' }),
    row({ order_id: 'o2', profit_period: '2026-02' }),
    row({ order_id: 'o3', profit_period: '2026-03' }),
  ]
  assert.deepEqual(
    filterProfitRowsByPeriods(rows, ['2026-01', '2026-03']).map((item) => item.order_id),
    ['o1', 'o3'],
  )
})

test('月度序列包含零订单月份，并扣减对应月份费用', () => {
  const rows = [
    row({ order_id: 'o1', profit_period: '2026-01', received_amount: 100, profit_amount: 80 }),
    row({ order_id: 'o1', profit_period: '2026-01', received_amount: 50, profit_amount: 20 }),
    row({ order_id: 'o3', profit_period: '2026-03', received_amount: 200, profit_amount: 50 }),
  ]
  const expense = profitExpenseByPeriod([
    { period: '2026-01', amount_cny: 30 },
    { period: '2026-03', amount_cny: 10 },
  ])
  const monthly = summarizeProfitByMonth(rows, ['2026-01', '2026-02', '2026-03'], expense)

  assert.deepEqual(monthly.map((item) => item.period), ['2026-01', '2026-02', '2026-03'])
  assert.equal(monthly[0].orderCount, 1)
  assert.equal(monthly[0].received, 150)
  assert.equal(monthly[0].profit, 100)
  assert.equal(monthly[0].netProfit, 70)
  assert.equal(monthly[1].orderCount, 0)
  assert.equal(monthly[1].expense, 0)
  assert.equal(monthly[1].netMargin, null)
  assert.equal(monthly[2].netProfit, 40)
})

test('年度下拉包含当前年份和 URL 选中年份', () => {
  assert.deepEqual(profitYearOptions('2026', '2026', 2), ['2026', '2025', '2024'])
  assert.deepEqual(profitYearOptions('2026', '2022', 2), ['2026', '2025', '2024', '2022'])
})

test('利润明细数字列支持升降序，利润率按展示口径排序', () => {
  const rows = [
    row({ order_id: 'a', profit_period: '2026-01', received_amount: 100, profit_amount: 50 }),
    row({ order_id: 'b', profit_period: '2026-01', received_amount: 200, profit_amount: 20 }),
    row({ order_id: 'c', profit_period: '2026-01', received_amount: 0, profit_amount: 0 }),
  ]

  assert.deepEqual(
    sortProfitRows(rows, 'received_amount', 'desc').map((item) => item.order_id),
    ['b', 'a', 'c'],
  )
  assert.deepEqual(
    sortProfitRows(rows, 'profit_amount', 'asc').map((item) => item.order_id),
    ['c', 'b', 'a'],
  )
  assert.deepEqual(
    sortProfitRows(rows, 'profit_rate', 'desc').map((item) => item.order_id),
    ['a', 'b', 'c'],
  )
  assert.equal(profitRatePercent(rows[2]), null)

  const lossRow = row({
    order_id: 'loss',
    profit_period: '2026-01',
    received_amount: 100,
    profit_amount: -25,
  })
  assert.equal(profitRatePercent(lossRow), -25)
  assert.deepEqual(
    sortProfitRows([...rows, lossRow], 'profit_rate', 'asc').map((item) => item.order_id),
    ['c', 'loss', 'b', 'a'],
  )
})

test('产品利润率只看产品实收，剔除运费与手续费', () => {
  const sample = row({
    order_id: 'p1',
    profit_period: '2026-01',
    received_amount: 200,
    product_received_amount: 160,
    product_cost: 60,
    product_commission_amount: 20,
    freight_cost: 10,
    freight_commission_amount: 5,
    fee_amount: 4,
    profit_amount: 101,
  })

  // (160 − 60 − 20) / 160 = 50%
  assert.equal(productProfitRatePercent(sample), 50)
  assert.equal(profitRatePercent(sample), 50.5)

  assert.equal(
    productProfitRatePercent(row({ order_id: 'p2', profit_period: '2026-01', product_received_amount: 0 })),
    null,
  )
  assert.equal(
    productProfitRatePercent(
      row({
        order_id: 'p3',
        profit_period: '2026-01',
        product_received_amount: 50,
        product_cost: 60,
        product_commission_amount: 0,
      }),
    ),
    -20,
  )
})

test('分类 / 店铺 / 业务员列多选筛选：空选不限、多选为或、跨列取交集', () => {
  const rows = [
    row({ order_id: 'o1', profit_period: '2026-01', shipping_category: 'stock', shop_name: '佛山京妍', salesperson_name: '陈泽彬' }),
    row({ order_id: 'o2', profit_period: '2026-01', shipping_category: 'custom', shop_name: '义乌工厂', salesperson_name: '陈泽彬' }),
    row({ order_id: 'o3', profit_period: '2026-01', shipping_category: null, shop_name: ' 佛山京妍 ', salesperson_name: '李四' }),
    row({ order_id: 'o4', profit_period: '2026-01', shipping_category: 'stock', shop_name: null, salesperson_name: null }),
  ]

  assert.equal(filterProfitRowsByColumns(rows, {}).length, 4)

  assert.deepEqual(
    filterProfitRowsByColumns(rows, { categories: ['stock', 'custom'] }).map((item) => item.order_id),
    ['o1', 'o2', 'o4'],
  )
  // 未分类（null）按空串匹配
  assert.deepEqual(
    filterProfitRowsByColumns(rows, { categories: [''] }).map((item) => item.order_id),
    ['o3'],
  )
  // 店铺名按 trim 后比较
  assert.deepEqual(
    filterProfitRowsByColumns(rows, { shops: ['佛山京妍'] }).map((item) => item.order_id),
    ['o1', 'o3'],
  )
  assert.deepEqual(
    filterProfitRowsByColumns(rows, { salespeople: ['陈泽彬'] }).map((item) => item.order_id),
    ['o1', 'o2'],
  )
  // 跨列取交集
  assert.deepEqual(
    filterProfitRowsByColumns(rows, {
      categories: ['stock'],
      shops: ['佛山京妍'],
      salespeople: ['李四', '陈泽彬'],
    }).map((item) => item.order_id),
    ['o1'],
  )
})

test('产品利润率可按列排序', () => {
  const rows = [
    row({ order_id: 'a', profit_period: '2026-01', product_received_amount: 100, product_cost: 80 }),
    row({ order_id: 'b', profit_period: '2026-01', product_received_amount: 100, product_cost: 20 }),
    row({ order_id: 'c', profit_period: '2026-01', product_received_amount: 0, product_cost: 0 }),
  ]

  assert.deepEqual(
    sortProfitRows(rows, 'product_profit_rate', 'desc').map((item) => item.order_id),
    ['b', 'a', 'c'],
  )
  assert.deepEqual(
    sortProfitRows(rows, 'product_profit_rate', 'asc').map((item) => item.order_id),
    ['c', 'a', 'b'],
  )
})
