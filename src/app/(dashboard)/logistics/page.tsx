import { redirect } from 'next/navigation'
import { requireApproved } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { toShipmentTrackView } from '@/lib/logistics/status'
import { ShipmentBoard } from '@/components/logistics/shipment-board'
import type { CustomerSnapshot, ShipmentOrderOption, ShipmentTrack } from '@/types'

export const dynamic = 'force-dynamic'

const ALLOWED_ROLES = ['sales', 'supervisor', 'admin', 'finance'] as const

export default async function LogisticsPage() {
  const profile = await requireApproved()
  if (!ALLOWED_ROLES.includes(profile.role as (typeof ALLOWED_ROLES)[number])) {
    redirect('/dashboard')
  }

  const scopeLabel =
    profile.role === 'admin' || profile.role === 'finance'
      ? '全部运单'
      : profile.role === 'supervisor'
        ? '本人及下属'
        : '仅本人'

  const supabase = await createClient()

  const [tracksResult, ordersResult] = await Promise.all([
    supabase
      .from('shipment_tracks')
      .select(
        '*, images:shipment_track_images(id, track_id, storage_path, file_name, mime_type, size_bytes, created_at)',
      )
      .order('created_at', { ascending: false }),
    supabase
      .from('business_orders')
      .select('id, order_number, customer_snapshot, order_date')
      .order('created_at', { ascending: false })
      .limit(300),
  ])

  if (tracksResult.error) {
    throw new Error(`物流数据读取失败：${tracksResult.error.message}`)
  }

  const tracks = ((tracksResult.data ?? []) as ShipmentTrack[]).map(toShipmentTrackView)
  const orders: ShipmentOrderOption[] = (ordersResult.data ?? []).map((order) => {
    const snapshot = order.customer_snapshot as CustomerSnapshot | null
    return {
      id: order.id as string,
      order_number: order.order_number as string,
      customer_name: snapshot?.name ?? snapshot?.company ?? null,
      order_date: (order.order_date as string | null) ?? null,
    }
  })

  return <ShipmentBoard tracks={tracks} orders={orders} scopeLabel={scopeLabel} />
}
