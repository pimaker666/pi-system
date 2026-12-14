import type { ShipmentOrderContext } from '@/types'

export interface ShipmentItemRow {
  item: ShipmentOrderContext['items'][number]
  total: number
  shipped: number
  returned: number
  netShipped: number
  remaining: number
}

/** 与订单详情发货界面一致：剩余数量 = 订单数量 - max(0, 有效发货数量 - 有效退货数量) */
export function buildShipmentItemRows(context: ShipmentOrderContext): ShipmentItemRow[] {
  const activeShipmentIds = new Set(
    context.shipments.filter((shipment) => !shipment.voided_at).map((shipment) => shipment.id),
  )
  const shippedByOrderItem = context.shipment_items.reduce<Record<string, number>>(
    (totals, item) => {
      if (activeShipmentIds.has(item.shipment_id)) {
        totals[item.order_item_id] = (totals[item.order_item_id] ?? 0) + Number(item.quantity)
      }
      return totals
    },
    {},
  )
  const activeReturnIds = new Set(
    context.returns.filter((record) => !record.voided_at).map((record) => record.id),
  )
  const returnedByOrderItem = context.return_items.reduce<Record<string, number>>(
    (totals, item) => {
      if (activeReturnIds.has(item.return_id)) {
        totals[item.order_item_id] = (totals[item.order_item_id] ?? 0) + Number(item.quantity)
      }
      return totals
    },
    {},
  )
  return context.items.map((item) => {
    const total = Number(item.quantity)
    const shipped = shippedByOrderItem[item.id] ?? 0
    const returned = returnedByOrderItem[item.id] ?? 0
    const netShipped = Math.max(0, shipped - returned)
    return {
      item,
      total,
      shipped,
      returned,
      netShipped,
      remaining: Math.max(0, total - netShipped),
    }
  })
}

export function canManageShipmentContext(context: ShipmentOrderContext) {
  return Boolean(
    context.can_ship &&
      !context.order.closed_at &&
      !context.order.voided_at &&
      context.order.status === 'approved' &&
      context.order.approval_status === 'approved',
  )
}
