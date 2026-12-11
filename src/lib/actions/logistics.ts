'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { requireProfile } from '@/lib/auth'
import { pollShipmentTracks, refreshShipmentTrack } from '@/lib/logistics/poll'
import type { ActionResult } from './products'

const normalizeTrackingNumber = (value: string) =>
  value.replace(/[\s-]/g, '').toUpperCase()

const shipmentAddSchema = z
  .object({
    tracking_numbers: z
      .array(z.string().trim().min(1))
      .min(1, '至少填一个单号')
      .max(50, '一次最多录入 50 个单号')
      .transform((values) => {
        const seen = new Set<string>()
        const result: string[] = []
        for (const value of values) {
          const normalized = normalizeTrackingNumber(value)
          if (!normalized || seen.has(normalized)) continue
          seen.add(normalized)
          result.push(normalized)
        }
        return result
      })
      .refine((values) => values.length > 0, '至少填一个有效单号')
      .refine(
        (values) => values.every((value) => /^[A-Z0-9]{6,64}$/.test(value)),
        '单号只能是字母和数字，长度 6-64 位',
      ),
    note: z.string().trim().max(1000, '备注不能超过 1000 字').optional().or(z.literal('')),
  })
  .strict()

const shipmentNoteSchema = z
  .object({
    id: z.string().uuid('记录不存在'),
    note: z.string().trim().max(1000, '备注不能超过 1000 字'),
    local_status: z.union([z.literal(''), z.literal('delivered')]),
    expected_updated_at: z.string().datetime({ offset: true }),
  })
  .strict()

const shipmentIdSchema = z.string().uuid('记录不存在')

const shipmentOrderSchema = z
  .object({
    id: z.string().uuid('记录不存在'),
    order_id: z.string().uuid('订单不存在').nullable(),
  })
  .strict()

function parseTrackingNumbers(formData: FormData) {
  const raw = String(formData.get('tracking_numbers') ?? '')
  return raw
    .split(/[\s,;，；]+/)
    .map((value) => value.trim())
    .filter(Boolean)
}

export async function addShipmentTracks(
  formData: FormData,
): Promise<ActionResult & { added?: string[] }> {
  const profile = await requireProfile()
  if (profile.status !== 'approved') {
    return { ok: false, error: '账号未通过审核' }
  }

  const parsed = shipmentAddSchema.safeParse({
    tracking_numbers: parseTrackingNumbers(formData),
    note: String(formData.get('note') ?? ''),
  })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const added: string[] = []

  for (const trackingNumber of parsed.data.tracking_numbers) {
    const { data: trackId, error } = await supabase.rpc('upsert_shipment_track', {
      p_tracking_number: trackingNumber,
      p_note: parsed.data.note || null,
    })
    if (error) {
      return { ok: false, error: `单号 ${trackingNumber} 录入失败：${error.message}` }
    }
    added.push(trackingNumber)
    if (trackId) {
      await refreshShipmentTrack(String(trackId), trackingNumber)
    }
  }

  revalidatePath('/logistics')
  return { ok: true, added }
}

export async function saveShipmentTrackNote(input: {
  id: string
  note: string
  local_status: '' | 'delivered'
  expected_updated_at: string
}): Promise<ActionResult & { conflict?: boolean; missing?: boolean }> {
  const profile = await requireProfile()
  if (profile.status !== 'approved') {
    return { ok: false, error: '账号未通过审核' }
  }

  const parsed = shipmentNoteSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { error } = await supabase.rpc('update_shipment_track', {
    p_id: parsed.data.id,
    p_local_note: parsed.data.note,
    p_local_status: parsed.data.local_status,
    p_expected_updated_at: parsed.data.expected_updated_at,
  })
  if (error) {
    if (error.code === '40001') {
      return { ok: false, conflict: true, error: '这票刚被别人修改过，已载入最新内容' }
    }
    if (error.code === 'P0002') {
      return { ok: false, missing: true, error: '这票已被删除' }
    }
    return { ok: false, error: error.message }
  }

  revalidatePath('/logistics')
  return { ok: true }
}

export async function setShipmentTrackOrder(
  id: string,
  orderId: string | null,
): Promise<ActionResult> {
  const profile = await requireProfile()
  if (profile.status !== 'approved') {
    return { ok: false, error: '账号未通过审核' }
  }

  const parsed = shipmentOrderSchema.safeParse({ id, order_id: orderId })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { error } = await supabase.rpc('set_shipment_track_order', {
    p_id: parsed.data.id,
    p_order_id: parsed.data.order_id,
  })
  if (error) {
    if (error.code === 'P0002') {
      return { ok: false, error: '运单或订单不存在，请刷新后重试' }
    }
    return { ok: false, error: error.message }
  }

  revalidatePath('/logistics')
  return { ok: true }
}

export async function deleteShipmentTrack(id: string): Promise<ActionResult> {
  const profile = await requireProfile()
  if (profile.status !== 'approved') {
    return { ok: false, error: '账号未通过审核' }
  }

  const parsed = shipmentIdSchema.safeParse(id)
  if (!parsed.success) {
    return { ok: false, error: '记录不存在' }
  }

  const supabase = await createClient()
  const { error } = await supabase.rpc('delete_shipment_track', { p_id: parsed.data })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/logistics')
  return { ok: true }
}

export async function refreshShipmentTracks(): Promise<ActionResult & { updated?: number; failed?: number }> {
  const profile = await requireProfile()
  if (profile.status !== 'approved') {
    return { ok: false, error: '账号未通过审核' }
  }

  try {
    const supabase = await createClient()
    // 先按 RLS 取出当前账号可见的运单，再交给后台抓取；
    // 避免业务员刷新时顺带更新或统计其他人的运单。
    const { data, error } = await supabase
      .from('shipment_tracks')
      .select('id')
      .order('updated_at', { ascending: true })
      .limit(40)
    if (error) throw new Error(error.message)

    const ids = (data ?? []).map((row) => row.id as string)
    const result = await pollShipmentTracks({ ids, relink: false })
    revalidatePath('/logistics')
    if (result.failed > 0) {
      return {
        ok: true,
        updated: result.updated,
        failed: result.failed,
        error: result.errors[0],
      }
    }
    return { ok: true, updated: result.updated, failed: 0 }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '刷新失败' }
  }
}
