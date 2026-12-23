'use server'

import { revalidatePath } from 'next/cache'
import { requirePortalCustomer } from './context'
import {
  portalPiInputSchema,
  portalWeightInputSchema,
} from '@/schemas/portal'

export interface PortalActionResult {
  ok: boolean
  error?: string
  id?: string
  number?: string
}

function rpcMessage(message: string): string {
  if (message.includes('Customer portal access is not enabled')) return '客户门户权限未启用，请联系管理员'
  if (message.includes('not available for customer portal')) return '所选产品已下架或不再对客户开放，请刷新后重试'
  if (message.includes('currency')) return '所选产品币种与 PI 币种不一致，请调整后重试'
  if (message.includes('Quantity')) return '数量必须是 1 到 1,000,000 的整数'
  if (message.includes('Product line count')) return '产品行数超出限制'
  if (message.includes('Source PI')) return '来源 PI 不可用，请重新选择'
  if (message.includes('Weight')) return '克重超出允许范围'
  return message || '操作失败'
}

export async function createPortalPi(rawInput: unknown): Promise<PortalActionResult> {
  const context = await requirePortalCustomer()
  const parsed = portalPiInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? '输入内容有误' }
  }
  const input = parsed.data
  const { data, error } = await context.supabase.rpc('create_portal_pi', {
    p_currency: input.currency,
    p_items: input.items,
    p_tax_rate: input.tax_rate,
    p_shipping_fee: input.shipping_fee,
    p_discount: input.discount,
    p_notes: input.notes || null,
    p_terms: input.terms || null,
    p_shipping_method: input.shipping_method || null,
    p_show_specification: input.show_specification,
    p_show_weight: input.show_weight,
  })
  if (error) return { ok: false, error: rpcMessage(error.message) }
  const row = (Array.isArray(data) ? data[0] : data) as { id: string; pi_number: string } | undefined
  if (!row?.id) return { ok: false, error: 'PI 生成失败，请稍后重试' }
  revalidatePath('/portal/pi/history')
  return { ok: true, id: row.id, number: row.pi_number }
}

export async function createPortalWeightCalc(rawInput: unknown): Promise<PortalActionResult> {
  const context = await requirePortalCustomer()
  const parsed = portalWeightInputSchema.safeParse(rawInput)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? '输入内容有误' }
  }
  const input = parsed.data
  const { data, error } = await context.supabase.rpc('create_portal_weight_calc', {
    p_title: input.title || null,
    p_source_pi_id: input.source_pi_id ?? null,
    p_items: input.items.map((item) => ({
      product_id: item.product_id,
      quantity: item.quantity,
      weight_g: item.weight_g ?? null,
    })),
  })
  if (error) return { ok: false, error: rpcMessage(error.message) }
  const row = (Array.isArray(data) ? data[0] : data) as { id: string; calc_number: string } | undefined
  if (!row?.id) return { ok: false, error: '保存失败，请稍后重试' }
  revalidatePath('/portal/weight-calc')
  return { ok: true, id: row.id, number: row.calc_number }
}

export async function deletePortalWeightCalc(calcId: string): Promise<PortalActionResult> {
  const context = await requirePortalCustomer()
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(calcId)) {
    return { ok: false, error: '计算单无效' }
  }
  const { error } = await context.supabase.rpc('delete_portal_weight_calc', { p_calc_id: calcId })
  if (error) {
    return {
      ok: false,
      error: error.message.includes('not found') ? '计算单不存在或无权删除' : rpcMessage(error.message),
    }
  }
  revalidatePath('/portal/weight-calc')
  return { ok: true }
}

export interface PortalPiWeightImport {
  items: Array<{
    product_id: string
    sku: string | null
    name: string
    image_url: string | null
    weight_g: number | null
    quantity: number | null
  }>
  skipped: number
}

export async function getPortalPiItemsForWeight(piId: string): Promise<PortalPiWeightImport> {
  const context = await requirePortalCustomer()
  const empty = { items: [], skipped: 0 }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(piId)) return empty

  const { data: pi } = await context.admin
    .from('proforma_invoices')
    .select('id')
    .eq('id', piId)
    .eq('customer_id', context.customerId)
    .is('deleted_at', null)
    .eq('status', 'active')
    .maybeSingle()
  if (!pi) return empty

  const { data: itemRows } = await context.admin
    .from('pi_items')
    .select('product_id, sku, name, image_url, weight_g, quantity, sort_order')
    .eq('pi_id', piId)
    .order('sort_order')

  const { data: openProducts } = await context.admin
    .from('products')
    .select('id')
    .eq('is_active', true)
    .eq('customer_visible', true)
  const openIds = new Set((openProducts ?? []).map((p) => p.id as string))

  const all = (itemRows ?? []) as Array<{
    product_id: string | null
    sku: string | null
    name: string
    image_url: string | null
    weight_g: number | null
    quantity: number | null
  }>
  const items: PortalPiWeightImport['items'] = []
  let skipped = 0
  for (const row of all) {
    if (!row.product_id || !openIds.has(row.product_id)) {
      skipped += 1
      continue
    }
    items.push({
      product_id: row.product_id,
      sku: row.sku,
      name: row.name,
      image_url: row.image_url,
      weight_g: row.weight_g == null ? null : Number(row.weight_g),
      quantity: row.quantity == null ? null : Number(row.quantity),
    })
  }
  return { items, skipped }
}
