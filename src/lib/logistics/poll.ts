import { createAdminClient } from '@/lib/supabase/admin'
import { fetchForwarderTrack } from './forwarder'

export interface PollResult {
  checked: number
  updated: number
  failed: number
  errors: string[]
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type AdminClient = ReturnType<typeof createAdminClient>

async function syncOne(admin: AdminClient, id: string, trackingNumber: string) {
  const fetchedAt = new Date().toISOString()
  const track = await fetchForwarderTrack(trackingNumber)

  if (!track.found) {
    const { error } = await admin
      .from('shipment_tracks')
      .update({ fetch_error: '货代系统暂无该单记录', last_fetched_at: fetchedAt })
      .eq('id', id)
    if (error) throw new Error(error.message)
    return
  }

  const { error } = await admin
    .from('shipment_tracks')
    .update({
      forwarder_ref: track.forwarder_ref || null,
      destination_country: track.destination_country || null,
      pieces: track.pieces,
      recipient: track.recipient || null,
      latest_status: track.latest_status || null,
      latest_event_at: track.latest_event_at,
      events: track.events,
      fetch_error: null,
      last_fetched_at: fetchedAt,
    })
    .eq('id', id)
  if (error) throw new Error(error.message)
}

/** 录入后立即抓一次，失败不影响录入本身 */
export async function refreshShipmentTrack(id: string, trackingNumber: string) {
  const admin = createAdminClient()
  try {
    await syncOne(admin, id, trackingNumber)
    return true
  } catch (err) {
    const message = err instanceof Error ? err.message : '未知错误'
    await admin
      .from('shipment_tracks')
      .update({ fetch_error: message.slice(0, 500), last_fetched_at: new Date().toISOString() })
      .eq('id', id)
    return false
  }
}

/**
 * 批量抓取货代轨迹。后台任务没有用户会话，用 service_role 写库；
 * 只更新轨迹字段，不动订单/客户关联（关联由 upsert_shipment_track 负责）。
 */
export async function pollShipmentTracks(options?: {
  limit?: number
  /** 仅抓取指定运单（页面用户刷新走 RLS 过滤后的 id）；不传则抓取全局最久未更新的一批。 */
  ids?: string[]
  /** 是否顺带全量重关联订单；页面用户刷新传 false，避免无权限地改动他人运单。 */
  relink?: boolean
}): Promise<PollResult> {
  const result: PollResult = { checked: 0, updated: 0, failed: 0, errors: [] }
  if (options?.ids && options.ids.length === 0) return result

  const limit = Math.min(Math.max(options?.limit ?? 30, 1), 100)
  const admin = createAdminClient()

  const baseQuery = admin
    .from('shipment_tracks')
    .select('id, tracking_number')
    .order('updated_at', { ascending: true })
  const { data, error } = options?.ids
    ? await baseQuery.in('id', options.ids)
    : await baseQuery.limit(limit)

  if (error) throw new Error(error.message)

  for (const row of data ?? []) {
    result.checked += 1
    try {
      await syncOne(admin, row.id, row.tracking_number)
      result.updated += 1
    } catch (err) {
      result.failed += 1
      const message = err instanceof Error ? err.message : '未知错误'
      result.errors.push(`${row.tracking_number}: ${message}`)
      await admin
        .from('shipment_tracks')
        .update({ fetch_error: message.slice(0, 500), last_fetched_at: new Date().toISOString() })
        .eq('id', row.id)
    }
    await sleep(300)
  }

  // 订单侧后补发货记录时，让已有物流单在下一次刷新自动挂上订单。
  // 仅定时任务 / 后台刷新执行，页面用户刷新不触碰其他人的运单。
  if (options?.relink !== false) {
    try {
      await admin.rpc('relink_shipment_tracks')
    } catch {
      // 关联失败不影响轨迹刷新结果
    }
  }

  return result
}
