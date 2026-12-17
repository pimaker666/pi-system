import { redirect } from 'next/navigation'
import { requireApproved } from '@/lib/auth'
import { fetchCurrentCustomerCountries } from '@/lib/business-daily-orders-server'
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

const ORDER_SELECT =
  'id, order_number, customer_snapshot, order_date, currency, total_amount, total_shipping_received_amount, salesperson_id, salesperson:profiles!salesperson_id(chinese_name, full_name, email)'

type OrderRow = {
  id: string
  order_number: string
  customer_snapshot: CustomerSnapshot | null
  order_date: string | null
  currency: string | null
  total_amount: number | string | null
  total_shipping_received_amount: number | string | null
  salesperson_id: string | null
  salesperson: {
    chinese_name: string | null
    full_name: string | null
    email: string | null
  } | null
}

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

  const [tracksResult, ordersResult, ownOrdersResult, ownersResult, overridesResult] = await Promise.all([
    supabase
      .from('shipment_tracks')
      .select(
        '*, owner:profiles!shipment_tracks_owner_id_fkey(id, chinese_name, full_name, email), creator:profiles!shipment_tracks_created_by_fkey(id, chinese_name, full_name, email), images:shipment_track_images(id, track_id, storage_path, file_name, mime_type, size_bytes, created_at)',
      )
      .order('created_at', { ascending: false }),
    supabase
      .from('business_orders')
      .select(ORDER_SELECT)
      .order('created_at', { ascending: false })
      .limit(300),
    // 最近 300 条会把较早的自有订单挤出列表，单独补取后合并，确保自己的订单一定可见。
    supabase
      .from('business_orders')
      .select(ORDER_SELECT)
      .eq('salesperson_id', profile.id)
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
    supabase
      .from('shipment_freight_received_overrides')
      .select('order_id, track_id, amount'),
  ])

  if (tracksResult.error) {
    throw new Error(`物流数据读取失败：${tracksResult.error.message}`)
  }
  if (overridesResult.error) {
    throw new Error(`运费收款读取失败：${overridesResult.error.message}`)
  }

  const orderOverrides = new Map<string, number>()
  const trackOverrides = new Map<string, number>()
  for (const row of (overridesResult.data ?? []) as Array<{
    order_id: string | null
    track_id: string | null
    amount: number | string
  }>) {
    const amount = Number(row.amount)
    if (!Number.isFinite(amount)) continue
    if (row.order_id) orderOverrides.set(row.order_id, amount)
    else if (row.track_id) trackOverrides.set(row.track_id, amount)
  }
  const tracks = ((tracksResult.data ?? []) as ShipmentTrack[]).map((track) =>
    toShipmentTrackView({
      ...track,
      freight_received_override: track.order_id
        ? orderOverrides.get(track.order_id) ?? null
        : trackOverrides.get(track.id) ?? null,
    }),
  )
  const orderRowsById = new Map<string, OrderRow>()
  for (const row of [
    ...((ownOrdersResult.data ?? []) as unknown as OrderRow[]),
    ...((ordersResult.data ?? []) as unknown as OrderRow[]),
  ]) {
    if (!orderRowsById.has(row.id)) orderRowsById.set(row.id, row)
  }
  // 自动关联到的历史订单可能不在最近 300 条里，按运单上的 order_id 补齐，
  // 保证「运费收款」能抓到所有关联订单的总运费实收。
  const missingOrderIds = [
    ...new Set(tracks.map((track) => track.order_id).filter((id): id is string => Boolean(id))),
  ].filter((id) => !orderRowsById.has(id))
  for (let index = 0; index < missingOrderIds.length; index += 200) {
    const batch = missingOrderIds.slice(index, index + 200)
    const missingResult = await supabase
      .from('business_orders')
      .select(ORDER_SELECT)
      .in('id', batch)
    if (missingResult.error) {
      throw new Error(`关联订单读取失败：${missingResult.error.message}`)
    }
    for (const row of (missingResult.data ?? []) as unknown as OrderRow[]) {
      orderRowsById.set(row.id, row)
    }
  }
  const orderRows = [...orderRowsById.values()]
  // 国家读客户表实时值（与每日订单台账一致）；读取失败时退回订单快照，不影响关联操作。
  let currentCountries = new Map<string, string | null>()
  try {
    currentCountries = await fetchCurrentCustomerCountries(
      supabase,
      orderRows.map((order) => order.id),
    )
  } catch {
    currentCountries = new Map<string, string | null>()
  }
  const orders: ShipmentOrderOption[] = orderRows.map((order) => {
    const snapshot = order.customer_snapshot
    return {
      id: order.id,
      order_number: order.order_number,
      customer_name: snapshot?.name ?? snapshot?.company ?? null,
      order_date: order.order_date ?? null,
      country: currentCountries.get(order.id) ?? snapshot?.country ?? null,
      currency: order.currency ?? null,
      total_amount: order.total_amount == null ? null : Number(order.total_amount),
      total_shipping_received_amount:
        order.total_shipping_received_amount == null
          ? null
          : Number(order.total_shipping_received_amount),
      salesperson_id: order.salesperson_id,
      salesperson_name:
        order.salesperson?.chinese_name ||
        order.salesperson?.full_name ||
        order.salesperson?.email ||
        null,
    }
  })
  const owners = (ownersResult.data ?? []) as ShipmentOwnerOption[]

  return (
    <ShipmentBoard
      tracks={tracks}
      orders={orders}
      owners={owners}
      currentUserId={profile.id}
      canAssignOwner={canAssignOwner}
      canEditFreight={canEditFreight}
      scopeLabel={scopeLabel}
    />
  )
}
