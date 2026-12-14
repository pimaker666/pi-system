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

const labelImageSchema = z
  .object({
    number: z.string().trim().min(1),
    path: z
      .string()
      .trim()
      .regex(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpe?g|png|webp)$/,
        '面单原图路径无效',
      ),
    file_name: z.string().trim().max(255).optional(),
    mime_type: z.enum(['image/jpeg', 'image/png', 'image/webp']),
    size_bytes: z.number().int().positive().max(20 * 1024 * 1024),
  })
  .strict()

const labelImagesSchema = z.array(labelImageSchema).max(200, '面单原图附件过多')

const shipmentIdSchema = z.string().uuid('记录不存在')

const shipmentOrderSchema = z
  .object({
    id: z.string().uuid('记录不存在'),
    order_id: z.string().uuid('订单不存在').nullable(),
  })
  .strict()

const shipmentOwnerSchema = z
  .object({
    id: z.string().uuid('记录不存在'),
    owner_id: z.string().uuid('请选择归属业务'),
  })
  .strict()

const shipmentFreightCostSchema = z
  .object({
    id: z.string().uuid('记录不存在'),
    freight_cost: z
      .number({ invalid_type_error: '运费成本必须是数字' })
      .finite('运费成本必须是有效数字')
      .min(0, '运费成本不能为负数')
      .max(999999999, '运费成本超出允许范围'),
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
): Promise<ActionResult & { added?: string[]; imageWarning?: string }> {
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

  const rawImages = String(formData.get('label_images') ?? '').trim()
  let labelImages: z.infer<typeof labelImagesSchema> = []
  if (rawImages) {
    let decoded: unknown
    try {
      decoded = JSON.parse(rawImages)
    } catch {
      return { ok: false, error: '面单原图信息格式错误' }
    }
    const imageParsed = labelImagesSchema.safeParse(decoded)
    if (!imageParsed.success) {
      return { ok: false, error: '面单原图信息无效，请重新选择图片' }
    }
    labelImages = imageParsed.data
  }

  // 路径必须是当前账号目录，且只能绑定本次录入的单号。
  const numberSet = new Set(parsed.data.tracking_numbers)
  const normalizedImages = labelImages.map((image) => ({
    ...image,
    number: normalizeTrackingNumber(image.number),
  }))
  if (
    normalizedImages.some(
      (image) => !numberSet.has(image.number) || !image.path.startsWith(`${profile.id}/`),
    )
  ) {
    return { ok: false, error: '面单原图信息与本次录入的单号不一致' }
  }

  const supabase = await createClient()
  const added: string[] = []
  const trackIds = new Map<string, string>()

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
      trackIds.set(trackingNumber, String(trackId))
      await refreshShipmentTrack(String(trackId), trackingNumber)
    }
  }

  let imageWarning: string | undefined
  for (const image of normalizedImages) {
    const trackId = trackIds.get(image.number)
    if (!trackId) continue
    const { error } = await supabase.rpc('attach_shipment_track_image', {
      p_track_id: trackId,
      p_storage_path: image.path,
      p_file_name: image.file_name ?? null,
      p_mime_type: image.mime_type,
      p_size_bytes: image.size_bytes,
    })
    if (error) {
      imageWarning = `运单已录入，但面单原图保存失败：${error.message}`
      break
    }
  }

  revalidatePath('/logistics')
  return { ok: true, added, imageWarning }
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

export async function setShipmentTrackOwner(
  id: string,
  ownerId: string,
): Promise<ActionResult> {
  const profile = await requireProfile()
  if (profile.status !== 'approved') {
    return { ok: false, error: '账号未通过审核' }
  }

  const parsed = shipmentOwnerSchema.safeParse({ id, owner_id: ownerId })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { error } = await supabase.rpc('set_shipment_track_owner', {
    p_id: parsed.data.id,
    p_owner_id: parsed.data.owner_id,
  })
  if (error) {
    if (error.code === 'P0002') {
      return { ok: false, error: '运单或归属业务不存在，请刷新后重试' }
    }
    if (error.code === '42501') {
      return { ok: false, error: '你没有转派该运单的权限' }
    }
    return { ok: false, error: error.message }
  }

  revalidatePath('/logistics')
  return { ok: true }
}

export async function setShipmentTrackFreightCost(
  id: string,
  freightCost: number,
): Promise<ActionResult> {
  const profile = await requireProfile()
  if (profile.status !== 'approved') {
    return { ok: false, error: '账号未通过审核' }
  }
  if (profile.role !== 'finance' && profile.role !== 'admin') {
    return { ok: false, error: '只有财务和管理员可以修改运费成本' }
  }

  const parsed = shipmentFreightCostSchema.safeParse({ id, freight_cost: freightCost })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { error } = await supabase.rpc('set_shipment_track_freight_cost', {
    p_id: parsed.data.id,
    p_cost: parsed.data.freight_cost,
  })
  if (error) {
    if (error.code === 'P0002') {
      return { ok: false, error: '运单不存在，请刷新后重试' }
    }
    if (error.code === '42501') {
      return { ok: false, error: '只有财务和管理员可以修改运费成本' }
    }
    return { ok: false, error: error.message }
  }

  revalidatePath('/logistics')
  revalidatePath('/finance/commissions')
  revalidatePath('/finance/profit')
  revalidatePath('/finance/performance')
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
