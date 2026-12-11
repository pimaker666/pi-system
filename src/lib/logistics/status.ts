import type { ShipmentTrack, ShipmentTrackStatus, ShipmentTrackView } from '@/types'

const DELIVERED_PATTERN = /签收|妥投|已送达|delivered/i
const EXCEPTION_PATTERN = /异常|退件|退回|丢失|扣关|销毁|拒收/

export function detectCarrier(trackingNumber: string) {
  const value = trackingNumber.toUpperCase()
  if (/^9[2345]\d{20}$/.test(value)) return 'USPS'
  if (/^1Z/.test(value)) return 'UPS'
  if (/^EG[A-Z0-9]+$/.test(value)) return 'StarTrack'
  if (/^\d{12}$/.test(value)) return 'FedEx'
  return '未知'
}

export function classifyShipmentTrack(
  track: Pick<ShipmentTrack, 'local_status' | 'latest_status' | 'local_note' | 'latest_event_at'>,
): ShipmentTrackStatus {
  if (track.local_status === 'delivered') return 'delivered'

  const text = `${track.latest_status ?? ''} ${track.local_note ?? ''}`
  if (DELIVERED_PATTERN.test(text)) return 'delivered'
  if (EXCEPTION_PATTERN.test(text)) return 'exception'
  if (track.latest_status || track.latest_event_at) return 'transit'
  return 'unknown'
}

export function shipmentStaleDays(latestEventAt: string | null) {
  if (!latestEventAt) return null
  const timestamp = Date.parse(latestEventAt)
  if (Number.isNaN(timestamp)) return null
  return Math.max(0, Math.floor((Date.now() - timestamp) / 86_400_000))
}

export function toShipmentTrackView(track: ShipmentTrack): ShipmentTrackView {
  const status = classifyShipmentTrack(track)
  const staleDays = shipmentStaleDays(track.latest_event_at)
  return {
    ...track,
    status,
    stale_days: staleDays,
    needs_attention: status !== 'delivered' && staleDays !== null && staleDays >= 7,
  }
}
