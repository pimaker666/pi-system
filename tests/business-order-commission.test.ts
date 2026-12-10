import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  matchesClearanceDateRange,
  orderClearanceDate,
} from '../src/lib/business-order-commission.ts'

test('结清日期取订单最后一次确认时间，并转换为北京时间日历日', () => {
  assert.equal(
    orderClearanceDate([
      '2026-10-08T02:00:00.000Z',
      null,
      '2026-10-09T15:30:00.000Z',
      undefined,
    ]),
    '2026-10-09',
  )
})

test('UTC 晚间确认归到北京时间次日', () => {
  assert.equal(orderClearanceDate(['2026-09-30T16:30:00.000Z']), '2026-10-01')
})

test('没有有效确认时间时返回 null', () => {
  assert.equal(orderClearanceDate([]), null)
  assert.equal(orderClearanceDate([null, undefined, 'not-a-date']), null)
})

test('结清日期筛选为闭区间', () => {
  const at = ['2026-10-01T04:00:00.000Z']
  assert.equal(matchesClearanceDateRange(at, '2026-10-01', '2026-10-01'), true)
  assert.equal(matchesClearanceDateRange(at, '2026-10-02', undefined), false)
  assert.equal(matchesClearanceDateRange(at, undefined, '2026-09-30'), false)
})

test('未设置日期范围时放行，设置范围但订单无结清日期时排除', () => {
  assert.equal(matchesClearanceDateRange([], undefined, undefined), true)
  assert.equal(matchesClearanceDateRange([null], '2026-10-01', undefined), false)
  assert.equal(matchesClearanceDateRange([null], undefined, '2026-10-31'), false)
})
