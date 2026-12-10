import { test } from 'node:test'
import assert from 'node:assert/strict'

import { matchesClearancePeriodRange } from '../src/lib/business-order-commission.ts'

test('结清日期按结清归属月匹配，整月范围包含该月订单', () => {
  assert.equal(matchesClearancePeriodRange(['2026-10'], '2026-10-01', '2026-10-31'), true)
  assert.equal(matchesClearancePeriodRange(['2026-10'], '2026-09-01', '2026-10-31'), true)
  assert.equal(matchesClearancePeriodRange(['2026-10'], '2026-11-01', '2026-11-30'), false)
})

test('日期选择器只选月内部分日期也按整月匹配', () => {
  assert.equal(matchesClearancePeriodRange(['2026-10'], '2026-10-15', '2026-10-20'), true)
  assert.equal(matchesClearancePeriodRange(['2026-10'], '2026-10-31', '2026-10-31'), true)
})

test('跨月范围包含两端月份', () => {
  assert.equal(matchesClearancePeriodRange(['2026-10'], '2026-10-01', '2026-11-30'), true)
  assert.equal(matchesClearancePeriodRange(['2026-11'], '2026-10-01', '2026-11-30'), true)
  assert.equal(matchesClearancePeriodRange(['2026-09'], '2026-10-01', '2026-11-30'), false)
})

test('多行中任一结清归属月命中即可', () => {
  assert.equal(
    matchesClearancePeriodRange([null, '2026-10', '2026-11'], '2026-10-01', '2026-10-31'),
    true,
  )
})

test('未设置范围时放行，设置范围但无结清归属月时排除', () => {
  assert.equal(matchesClearancePeriodRange([], undefined, undefined), true)
  assert.equal(matchesClearancePeriodRange([null], '2026-10-01', undefined), false)
  assert.equal(matchesClearancePeriodRange([null], undefined, '2026-10-31'), false)
})
