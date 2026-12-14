import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  buildShipmentItemRows,
  canManageShipmentContext,
} from '../src/lib/logistics/shipment-context.ts'
import type { ShipmentOrderContext } from '../src/types/index.ts'

function context(overrides: Partial<ShipmentOrderContext> = {}): ShipmentOrderContext {
  return {
    order: {
      id: 'o1',
      order_number: 'PI-001',
      status: 'approved',
      approval_status: 'approved',
      closed_at: null,
      voided_at: null,
      completion_gate_version: 1,
      salesperson_name: '张三',
    },
    items: [
      {
        id: 'item-1',
        display_name: '产品 A',
        display_sku: 'SKU-A',
        specification: null,
        unit: '件',
        quantity: 10,
      },
    ],
    shipments: [],
    shipment_items: [],
    returns: [],
    return_items: [],
    can_ship: true,
    ...overrides,
  }
}

test('剩余数量按有效发货减有效退货计算', () => {
  const rows = buildShipmentItemRows(
    context({
      shipments: [
        { id: 's1', voided_at: null },
        { id: 's2', voided_at: '2026-01-01T00:00:00Z' },
      ],
      shipment_items: [
        { shipment_id: 's1', order_item_id: 'item-1', quantity: 6 },
        { shipment_id: 's2', order_item_id: 'item-1', quantity: 4 },
      ],
      returns: [
        { id: 'r1', voided_at: null },
        { id: 'r2', voided_at: '2026-01-02T00:00:00Z' },
      ],
      return_items: [
        { return_id: 'r1', order_item_id: 'item-1', quantity: 2 },
        { return_id: 'r2', order_item_id: 'item-1', quantity: 2 },
      ],
    }),
  )

  assert.equal(rows[0].shipped, 6)
  assert.equal(rows[0].returned, 2)
  assert.equal(rows[0].netShipped, 4)
  assert.equal(rows[0].remaining, 6)
})

test('退货超过发货时净发货不为负', () => {
  const rows = buildShipmentItemRows(
    context({
      shipments: [{ id: 's1', voided_at: null }],
      shipment_items: [{ shipment_id: 's1', order_item_id: 'item-1', quantity: 2 }],
      returns: [{ id: 'r1', voided_at: null }],
      return_items: [{ return_id: 'r1', order_item_id: 'item-1', quantity: 3 }],
    }),
  )

  assert.equal(rows[0].netShipped, 0)
  assert.equal(rows[0].remaining, 10)
})

test('仅已审核且未关闭作废且有发货权限时可登记发货', () => {
  assert.equal(canManageShipmentContext(context()), true)
  assert.equal(canManageShipmentContext(context({ can_ship: false })), false)
  assert.equal(
    canManageShipmentContext(context({ order: { ...context().order, closed_at: '2026-01-01' } })),
    false,
  )
  assert.equal(
    canManageShipmentContext(context({ order: { ...context().order, approval_status: 'pending' } })),
    false,
  )
})
