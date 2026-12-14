import { redirect } from 'next/navigation'
import { requireApproved } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { toShipmentTrackView } from '@/lib/logistics/status'
import { ShipmentBoard } from '@/components/logistics/shipment-board'
import type {
  CustomerSnapshot,
  ShipmentOrderOption,
  ShipmentOwnerOption,
  ShipmentTrack,
} from '@/types'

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
  const canAssignOwner = profile.role === 'admin' || profile.role === 'supervisor'
  const canEditFreight = profile.role === 'admin' || profile.role === 'finance'

  const [tracksResult, ordersResult, ownersResult] = await Promise.all([
    supabase
      .from('shipment_tracks')
      .select(
        '*, owner:profiles!shipment_tracks_owner_id_fkey(id, chinese_name, full_name, email), creator:profiles!shipment_tracks_created_by_fkey(id, chinese_name, full_name, email), images:shipment_track_images(id, track_id, storage_path, file_name, mime_type, size_bytes, created_at)',
      )
      .order('created_at', { ascending: false }),
    supabase
      .from('business_orders')
      .select('id, order_number, customer_snapshot, order_date')
      .order('created_at', { ascending: false })
      .limit(300),
    canAssignOwner
      ? supabase
          .from('profiles')
          .select('id, chinese_name, full_name, email')
          .in('role', ['sales', 'supervisor', 'admin'])
          .eq('status', 'approved')
          .order('chinese_name')
      : Promise.resolve({ data: [], error: null }),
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
  const owners = (ownersResult.data ?? []) as ShipmentOwnerOption[]

  return (
    <ShipmentBoard
      tracks={tracks}
      orders={orders}
      owners={owners}
      canAssignOwner={canAssignOwner}
      canEditFreight={canEditFreight}
      scopeLabel={scopeLabel}
    />
  )
}
