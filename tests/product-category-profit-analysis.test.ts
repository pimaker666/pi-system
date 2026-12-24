import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildProductCategoryProfitAnalysis,
  filterRowsByShippingCategory,
  filterRowsByShippingGroup,
  filterRowsForCategoryQuadrant,
  summarizeShippingCategories,
} from '../src/lib/product-category-profit-analysis.ts'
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
    product_name: '面膜',
    product_sku: 'MASK-1',
    product_group_id: 'group-1',
    product_group_name: '面膜品类',
    shipping_category: 'stock',
    quantity: 10,
    received_amount: 1000,
    profit_amount: 300,
  }),
  row({
    order_id: 'order-a',
    product_name: '面膜',
    product_sku: 'MASK-1',
    product_group_id: 'group-1',
    product_group_name: '面膜品类',
    shipping_category: 'stock',
    quantity: 5,
    received_amount: 500,
    profit_amount: 100,
  }),
  row({
    order_id: 'order-b',
    product_name: '睡眠面膜',
    product_sku: 'MASK-2',
    product_group_id: 'group-1',
    product_group_name: '面膜品类',
    shipping_category: 'custom',
    quantity: 3,
    received_amount: 2000,
    profit_amount: 100,
  }),
  row({
    order_id: 'order-c',
    product_name: '精华',
    product_sku: 'SER-1',
    product_group_id: 'group-2',
    product_group_name: '精华品类',
    shipping_category: 'sample',
    quantity: 2,
    received_amount: 300,
    profit_amount: -60,
  }),
  row({
    order_id: 'order-d',
    product_name: '洗面奶',
    product_sku: null,
    product_group_id: null,
    product_group_name: null,
    shipping_category: null,
    quantity: 1,
    received_amount: 400,
    profit_amount: 40,
  }),
]

test('产品品类聚合实收、利润、订单、产品数与品类内发货分类', () => {
  const analysis = buildProductCategoryProfitAnalysis(rows)
  assert.equal(analysis.totals.categoryCount, 3)
  assert.equal(analysis.totals.productCount, 4)
  assert.equal(analysis.totals.orderCount, 4)
  assert.equal(analysis.totals.lineCount, 5)
  assert.equal(analysis.totals.received, 4200)
  assert.equal(analysis.totals.profit, 480)
  assert.equal(analysis.totals.margin, 11.4286)
  assert.equal(analysis.totals.quantity, 21)

  assert.deepEqual(
    analysis.categories.map((category) => [
      category.name,
      category.orderCount,
      category.productCount,
      category.received,
      category.profit,
      category.margin,
    ]),
    [
      ['面膜品类', 2, 2, 3500, 500, 14.2857],
      ['(未分类)', 1, 1, 400, 40, 10],
      ['精华品类', 1, 1, 300, -60, -20],
    ],
  )

  const mask = analysis.categories[0]
  const shipping = Object.fromEntries(
    mask.shipping.map((slice) => [slice.key, [slice.received, slice.profit, slice.orderCount]]),
  )
  assert.deepEqual(shipping.stock, [1500, 400, 1])
  assert.deepEqual(shipping.custom, [2000, 100, 1])
  assert.deepEqual(shipping.sample, [0, 0, 0])
  assert.equal(mask.shipping.length, 6)
  assert.equal(analysis.topCategorySay?.name, '面膜品类')
  assert.equal(analysis.businessLines.length, 2)
  assert.equal(analysis.businessLines[0].received, 4200)
})

test('发货分类汇总与筛选覆盖未填写分类', () => {
  const totals = summarizeShippingCategories(rows)
  assert.equal(totals.length, 6)
  const byKey = Object.fromEntries(totals.map((slice) => [slice.key, slice.received]))
  assert.equal(byKey.stock, 1500)
  assert.equal(byKey.custom, 2000)
  assert.equal(byKey.sample, 300)
  assert.equal(byKey.uncategorized, 400)
  assert.equal(byKey.purchase, 0)

  const stockOnly = buildProductCategoryProfitAnalysis(
    filterRowsByShippingCategory(rows, 'stock'),
  )
  assert.equal(stockOnly.totals.received, 1500)
  assert.equal(stockOnly.totals.profit, 400)
  assert.equal(stockOnly.totals.categoryCount, 1)

  const uncategorizedOnly = buildProductCategoryProfitAnalysis(
    filterRowsByShippingCategory(rows, 'uncategorized'),
  )
  assert.equal(uncategorizedOnly.totals.received, 400)
  assert.equal(uncategorizedOnly.categories[0].name, '(未分类)')
})

test('板块筛选：现货含现货样品，定制含定制打样，外采与未分类不计入', () => {
  const stockRows = filterRowsByShippingGroup(rows, 'stock')
  assert.equal(stockRows.length, 3)
  const stock = buildProductCategoryProfitAnalysis(stockRows)
  assert.equal(stock.totals.received, 1800)
  assert.equal(stock.totals.orderCount, 2)

  const customRows = filterRowsByShippingGroup(rows, 'custom')
  assert.equal(customRows.length, 1)
  assert.equal(buildProductCategoryProfitAnalysis(customRows).totals.received, 2000)

  const mixed = [
    ...rows,
    row({ order_id: 'order-e', shipping_category: 'custom_sample', received_amount: 700 }),
    row({ order_id: 'order-f', shipping_category: 'purchase', received_amount: 900 }),
  ]
  assert.equal(filterRowsByShippingGroup(mixed, 'custom').length, 2)
  assert.equal(filterRowsByShippingGroup(mixed, 'stock').length, 3)
  assert.equal(
    filterRowsByShippingGroup(mixed, 'custom').some((item) => item.order_id === 'order-f'),
    false,
  )
})

test('品类集中度按实收降序累计并保留全部品类行', () => {
  const analysis = buildProductCategoryProfitAnalysis(rows)
  assert.equal(analysis.concentration[0].label, 'TOP1')
  assert.equal(analysis.concentration[0].received, 3500)
  assert.ok(Math.abs(analysis.concentration[0].receivedShare - 83.3333) < 0.0001)
  assert.equal(analysis.concentration.at(-1)?.label, '全部品类')
  assert.equal(analysis.concentration.at(-1)?.count, 3)
})

test('品类利润率分布五档覆盖全部有实收品类且利润合计一致', () => {
  const analysis = buildProductCategoryProfitAnalysis(rows)
  assert.equal(analysis.marginBuckets.length, 5)
  assert.equal(
    analysis.marginBuckets.reduce((sum, bucket) => sum + bucket.categoryCount, 0),
    3,
  )
  assert.ok(
    Math.abs(
      analysis.marginBuckets.reduce((sum, bucket) => sum + bucket.profit, 0) - 480,
    ) < 0.0001,
  )
  assert.equal(analysis.marginBuckets[0].label, '< 0%')
  assert.equal(analysis.marginBuckets[0].categoryCount, 1)
  assert.equal(analysis.marginBuckets[2].categoryCount, 2)
  assert.equal(analysis.marginBuckets[4].categoryCount, 0)
})

test('品类四象限以实收中位数和整体加权利润率分界', () => {
  const analysis = buildProductCategoryProfitAnalysis(rows)
  assert.equal(analysis.quadrant.amountSplit, 400)
  assert.equal(analysis.quadrant.marginSplit, 11.4286)
  assert.equal(analysis.quadrant.points.length, 3)
  assert.deepEqual(analysis.quadrant.counts, {
    core: 1,
    scale: 1,
    potential: 0,
    longTail: 1,
  })
})

test('四象限剔除「其他」「其他费用」，分界与统计按剩余品类重算', () => {
  const quadrantRows: BusinessOrderProfitRow[] = [
    row({
      order_id: 'custom-a',
      product_name: '面膜',
      product_sku: 'MASK-1',
      product_group_id: 'group-1',
      product_group_name: '面膜品类',
      shipping_category: 'custom',
      received_amount: 1000,
      profit_amount: 300,
    }),
    row({
      order_id: 'custom-b',
      product_name: '其他',
      product_sku: 'OTHER-1',
      product_group_id: 'group-other',
      product_group_name: '其他',
      shipping_category: 'custom',
      received_amount: 9000,
      profit_amount: 900,
    }),
    row({
      order_id: 'custom-c',
      product_name: '其他费用',
      product_sku: 'FEE-1',
      product_group_id: 'group-fee',
      product_group_name: '其他费用',
      shipping_category: 'custom',
      received_amount: 8000,
      profit_amount: 800,
    }),
    row({
      order_id: 'custom-d',
      product_name: '精华',
      product_sku: 'SER-1',
      product_group_id: 'group-2',
      product_group_name: '精华品类',
      shipping_category: 'custom',
      received_amount: 500,
      profit_amount: 50,
    }),
  ]

  // 其他分析口径不受四象限剔除影响
  assert.equal(buildProductCategoryProfitAnalysis(quadrantRows).totals.received, 18500)

  const quadrant = buildProductCategoryProfitAnalysis(
    filterRowsForCategoryQuadrant(quadrantRows),
  ).quadrant
  assert.deepEqual(
    quadrant.points.map((point) => point.name).sort(),
    ['精华品类', '面膜品类'].sort(),
  )
  assert.equal(quadrant.amountSplit, 750)
  assert.equal(quadrant.marginSplit, 23.3333)
  assert.deepEqual(quadrant.counts, {
    core: 1,
    scale: 0,
    potential: 0,
    longTail: 1,
  })
  assert.equal(quadrant.excludedCount, 0)
})
