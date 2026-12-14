'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { hasCurrentPermission, requireAdmin, requireApproved, requireFinanceAccess } from '@/lib/auth'
import {
  isMergedBusinessDailyItemFullyPaid,
  isMergedBusinessDailyItemPaidAndShipped,
  mergeBusinessDailyItems,
  type BusinessDailyLedgerOrder,
} from '@/lib/business-daily-orders'
import { buildCommissionRowsForOrders } from '@/lib/business-order-commissions-server'
import { allocateProportional } from '@/lib/commission-allocation'
import type { ActionResult } from './products'

// 校验 schema 为本文件私有（原 @/schemas/business-order-commission 只有一个消费者，已并入）。
const shippingCategories = ['stock', 'sample', 'custom_sample', 'custom', 'purchase'] as const

const percentRate = z
  .number({ invalid_type_error: '提点必须是数字' })
  .min(0, '提点不能为负')
  .max(100, '提点不能超过 100')
  .refine((value) => value === Math.round(value * 10000) / 10000, '提点最多保留 4 位小数')

const money = z
  .number({ invalid_type_error: '金额必须是数字' })
  .min(0, '金额不能为负')
  .max(999999999999, '金额超出允许范围')
  .refine((value) => value === Math.round(value * 10000) / 10000, '金额最多保留 4 位小数')

/** 产品明细行产品提点覆盖；rate 为 null 表示清除覆盖、回退到发货分类默认值。 */
const businessOrderItemCommissionSchema = z.object({
  business_order_item_ids: z
    .array(z.string().uuid('订单明细行 ID 无效'))
    .min(1, '至少选择一条订单明细行'),
  rate: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? null : Number(value)),
    percentRate.nullable(),
  ),
})

/** 订单级运费成本与运费提点。 */
const businessOrderCommissionSchema = z.object({
  business_order_id: z.string().uuid('订单 ID 无效'),
  freight_cost: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? 0 : Number(value)),
    money,
  ),
  settlement_exchange_rate_to_cny: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? null : Number(value)),
    z.number().positive('汇率必须大于 0').max(1000, '汇率超出允许范围').nullable(),
  ),
})

const businessOrderFreightCommissionRateSchema = z.object({
  business_order_ids: z.array(z.string().uuid('订单 ID 无效')).min(1, '至少选择一个订单'),
  freight_commission_rate: percentRate,
})

/** 按发货分类设置默认产品提点。 */
const commissionCategoryRateSchema = z.object({
  category: z.enum(shippingCategories),
  product_commission_rate: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? 0 : Number(value)),
    percentRate,
  ),
})

/** 按客户累计定制订单数设置产品提点上限。 */
const customerCustomOrderCommissionRateSchema = z.object({
  maximum_custom_order_count: z.coerce
    .number()
    .int('定制单数必须是整数')
    .min(0, '定制单数不能为负')
    .max(1000000, '定制单数超出允许范围'),
  product_commission_rate: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? 0 : Number(value)),
    percentRate,
  ),
})

const customerCustomOrderCommissionRatesSchema = z
  .array(customerCustomOrderCommissionRateSchema)
  .max(50, '规则数量不能超过 50 个')
  .superRefine((rates, ctx) => {
    const seen = new Set<number>()
    rates.forEach((rate, index) => {
      if (seen.has(rate.maximum_custom_order_count)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '同一定制单数只能设置一条规则',
          path: [index, 'maximum_custom_order_count'],
        })
      }
      seen.add(rate.maximum_custom_order_count)
    })
  })

/** 提成结清提交：财务选择一组产品行并指定归属年月；direct=true 时财务直接结清，不再走业务确认。 */
const businessOrderCommissionClearanceSubmitSchema = z.object({
  business_order_item_ids: z
    .array(z.string().uuid('订单明细行 ID 无效'))
    .min(1, '至少选择一条订单明细行'),
  period: z.string().regex(/^\d{4}-\d{2}$/, '请选择有效年月'),
  direct: z.boolean().optional(),
})

/** 业务员确认结清。 */
const businessOrderCommissionClearanceConfirmSchema = z.object({
  business_order_item_ids: z
    .array(z.string().uuid('订单明细行 ID 无效'))
    .min(1, '至少选择一条订单明细行'),
})

/** 运费提成结清：订单级，与产品行结清相互独立。 */
const businessOrderFreightClearanceSubmitSchema = z.object({
  business_order_ids: z
    .array(z.string().uuid('订单 ID 无效'))
    .min(1, '至少选择一个订单'),
  period: z.string().regex(/^\d{4}-\d{2}$/, '请选择有效年月'),
  direct: z.boolean().optional(),
})

const businessOrderFreightClearanceOrderSchema = z.object({
  business_order_ids: z
    .array(z.string().uuid('订单 ID 无效'))
    .min(1, '至少选择一个订单'),
})

const businessOrderFreightClearanceRejectSchema = z.object({
  business_order_ids: z
    .array(z.string().uuid('订单 ID 无效'))
    .min(1, '至少选择一个订单'),
  reason: z.string().trim().min(1, '请填写驳回原因').max(500, '驳回原因不能超过 500 字'),
})

/** 业务员驳回结清。 */
const businessOrderCommissionClearanceRejectSchema = z.object({
  business_order_item_ids: z
    .array(z.string().uuid('订单明细行 ID 无效'))
    .min(1, '至少选择一条订单明细行'),
  reason: z.string().trim().min(1, '请填写驳回原因').max(500, '驳回原因不能超过 500 字'),
})

const hexColor = z
  .string()
  .trim()
  .regex(/^#[0-9A-Fa-f]{6}$/, '颜色格式错误（应为 #RRGGBB）')

/** 客户标记提点定义：颜色 + 含义 + 产品提点（百分数）。 */
const customerCommissionTagSchema = z.object({
  tag_color: hexColor,
  label: z.string().trim().min(1, '请填写标记含义').max(50, '标记含义不能超过 50 字'),
  product_commission_rate: z.preprocess(
    (value) => (value === '' || value === null || value === undefined ? 0 : Number(value)),
    percentRate,
  ),
  sort_order: z.coerce.number().int().min(0).max(9999).optional().default(0),
})

const customerCommissionTagsSchema = z
  .array(customerCommissionTagSchema)
  .max(50, '标记数量不能超过 50 个')
  .superRefine((tags, ctx) => {
    const seen = new Set<string>()
    tags.forEach((tag, index) => {
      const key = tag.tag_color.toLowerCase()
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '同一颜色只能有一个标记',
          path: [index, 'tag_color'],
        })
      }
      seen.add(key)
    })
  })

function revalidateCommission() {
  revalidatePath('/finance/commission')
}

type CommissionSupabase = Awaited<ReturnType<typeof createClient>>

// Kong 网关 URI 上限约 8k，PostgREST 的 .in() 每批最多 100 个 UUID。
const ID_CHUNK = 100

function chunkIds(ids: readonly string[]): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += ID_CHUNK) {
    chunks.push(ids.slice(index, index + ID_CHUNK))
  }
  return chunks
}

const ACTIVE_CLEARANCE_STATUSES = ['pending', 'confirmed'] as const

/** 数据库英文报错直接弹给财务太晦涩，结清相关的高频错误翻成中文。 */
function clearanceDbError(message: string): string {
  if (/row-level security policy/i.test(message)) {
    return '数据库拒绝了本次结清操作：当前账号没有对应权限。请确认使用财务或管理员账号；若刚调整过角色权限，刷新页面后再试'
  }
  if (/duplicate key value/i.test(message)) {
    return '该产品行已有结清记录，请刷新页面后再试'
  }
  return message
}

/**
 * 已提交或已结清的产品行金额已经对外承诺，改提点/运费/汇率前必须撤销结清。
 * 使用用户态客户端，销售只能读到本人订单的结清记录。
 */
async function findLockedClearanceItemIds(
  supabase: CommissionSupabase,
  itemIds: string[],
): Promise<{ locked: Set<string>; error: string | null }> {
  const locked = new Set<string>()
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .select('business_order_item_id')
      .in('business_order_item_id', chunk)
      .in('status', [...ACTIVE_CLEARANCE_STATUSES])
    if (error) return { locked, error: `提成结清状态读取失败：${error.message}` }
    for (const row of (data ?? []) as { business_order_item_id: string }[]) {
      locked.add(row.business_order_item_id)
    }
  }
  return { locked, error: null }
}

async function findLockedOrderIds(
  supabase: CommissionSupabase,
  orderIds: string[],
): Promise<{ locked: Set<string>; error: string | null }> {
  const locked = new Set<string>()
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, order_id')
      .in('order_id', chunk)
    if (error) return { locked, error: `订单明细读取失败：${error.message}` }
    const items = (data ?? []) as { id: string; order_id: string }[]
    const itemLock = await findLockedClearanceItemIds(supabase, items.map((item) => item.id))
    if (itemLock.error) return { locked, error: itemLock.error }
    for (const item of items) {
      if (itemLock.locked.has(item.id)) locked.add(item.order_id)
    }
  }
  return { locked, error: null }
}

/** 运费结清只锁定运费字段；产品结清不再影响运费成本/提点维护。 */
async function findLockedFreightOrderIds(
  supabase: CommissionSupabase,
  orderIds: string[],
): Promise<{ locked: Set<string>; error: string | null }> {
  const locked = new Set<string>()
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .select('business_order_id')
      .in('business_order_id', chunk)
      .in('status', [...ACTIVE_CLEARANCE_STATUSES])
    if (error) return { locked, error: `运费提成结清状态读取失败：${error.message}` }
    for (const row of (data ?? []) as { business_order_id: string }[]) {
      locked.add(row.business_order_id)
    }
  }
  return { locked, error: null }
}

/** 汇率同时服务产品与运费，任一结清处于待确认/已结清都锁定。 */
async function findLockedAnyOrderIds(
  supabase: CommissionSupabase,
  orderIds: string[],
): Promise<{ locked: Set<string>; error: string | null }> {
  const [product, freight] = await Promise.all([
    findLockedOrderIds(supabase, orderIds),
    findLockedFreightOrderIds(supabase, orderIds),
  ])
  if (product.error) return product
  if (freight.error) return freight
  return { locked: new Set([...product.locked, ...freight.locked]), error: null }
}

export async function saveBusinessOrderItemCommission(input: {
  business_order_item_ids: string[]
  rate: number | null
}): Promise<ActionResult> {
  const profile = await requireApproved()
  const parsed = businessOrderItemCommissionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const itemIds = parsed.data.business_order_item_ids
  const itemOrders: Array<{
    id: string
    order: {
      customer_id: string | null
      voided_at: string | null
      salesperson_id: string | null
    }
  }> = []
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, order:business_orders!inner(customer_id, voided_at, salesperson_id)')
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    itemOrders.push(...((data ?? []) as unknown as typeof itemOrders))
  }
  if (itemOrders.length !== itemIds.length) {
    return { ok: false, error: '部分订单明细行不存在' }
  }
  const orderMeta = itemOrders.map((item) => item.order as unknown as {
    customer_id: string | null
    voided_at: string | null
    salesperson_id: string | null
  })
  const hasUncalculableOrder = orderMeta.some((order) => !order.customer_id || order.voided_at)
  if (hasUncalculableOrder) {
    return { ok: false, error: '请先为订单关联客户，再设置产品提点' }
  }
  if (profile.role !== 'admin' && profile.role !== 'finance') {
    if (orderMeta.some((order) => order.salesperson_id !== profile.id)) {
      return { ok: false, error: '只能维护自己订单的产品提点' }
    }
  }

  const lock = await findLockedClearanceItemIds(supabase, itemIds)
  if (lock.error) return { ok: false, error: lock.error }
  if (lock.locked.size > 0) {
    return { ok: false, error: '该产品行已提交或已结清，如需调整提点请先撤销结清' }
  }

  // 整批分摊金额优先于提点；清空提点会删除整行覆盖，导致分摊金额一起丢失，必须先从整批里撤销。
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commissions')
      .select('business_order_item_id, commission_batch_id')
      .in('business_order_item_id', chunk)
      .not('commission_batch_id', 'is', null)
    if (error) return { ok: false, error: error.message }
    if ((data ?? []).length > 0) {
      return { ok: false, error: '该产品行已参与整批分摊，请先在「整批分摊提成」里撤销后再调整提点' }
    }
  }

  if (parsed.data.rate === null) {
    for (const chunk of chunkIds(itemIds)) {
      const { error } = await supabase
        .from('finance_business_order_item_commissions')
        .delete()
        .in('business_order_item_id', chunk)
      if (error) return { ok: false, error: error.message }
    }
    revalidateCommission()
    return { ok: true }
  }

  const rows = itemIds.map((id) => ({
    business_order_item_id: id,
    commission_rate: parsed.data.rate,
    updated_by: profile.id,
  }))
  const { error } = await supabase
    .from('finance_business_order_item_commissions')
    .upsert(rows, { onConflict: 'business_order_item_id' })
  if (error) return { ok: false, error: clearanceDbError(error.message) }

  revalidateCommission()
  return { ok: true }
}

export async function saveBusinessOrderCommission(input: {
  business_order_id: string
  freight_cost: number
  settlement_exchange_rate_to_cny: number | null
}): Promise<ActionResult> {
  const profile = await requireApproved()
  if (profile.role !== 'finance' && profile.role !== 'admin') {
    return { ok: false, error: '只有财务和管理员可以修改运费成本' }
  }
  const parsed = businessOrderCommissionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { data: order, error: orderError } = await supabase
    .from('business_orders')
    .select('customer_id, voided_at')
    .eq('id', parsed.data.business_order_id)
    .maybeSingle()
  if (orderError) return { ok: false, error: orderError.message }
  if (!order || order.voided_at || !order.customer_id) {
    return { ok: false, error: '请先为订单关联客户，再设置运费提成' }
  }

  // 物流成本一旦由运单合计接管，提成页只读；避免人工值被下一次物流同步覆盖。
  const { data: existingFreight } = await supabase
    .from('finance_business_order_commissions')
    .select('freight_cost, freight_cost_source, settlement_exchange_rate_to_cny')
    .eq('business_order_id', parsed.data.business_order_id)
    .maybeSingle()
  if (existingFreight?.freight_cost_source === 'shipment') {
    return {
      ok: false,
      error: '该订单运费成本由关联物流单合计，请到物流看板修改',
    }
  }

  // 运费结清只锁运费字段；产品结清不影响补录运费成本，但美元汇率仍被任一结清锁定。
  const freightLock = await findLockedFreightOrderIds(supabase, [parsed.data.business_order_id])
  if (freightLock.error) return { ok: false, error: freightLock.error }
  if (freightLock.locked.size > 0) {
    return {
      ok: false,
      error: '该订单运费提成已提交结清，如需修改运费成本或提点请先撤销运费结清',
    }
  }
  const previousRate = existingFreight?.settlement_exchange_rate_to_cny == null
    ? null
    : Number(existingFreight.settlement_exchange_rate_to_cny)
  const nextRate = parsed.data.settlement_exchange_rate_to_cny
  if (nextRate !== previousRate) {
    const productLock = await findLockedOrderIds(supabase, [parsed.data.business_order_id])
    if (productLock.error) return { ok: false, error: productLock.error }
    if (productLock.locked.size > 0) {
      return {
        ok: false,
        error: '该订单已有产品行提交结清，如需修改结算汇率请先撤销产品结清',
      }
    }
  }

  const { data: settings, error: settingsError } = await supabase
    .from('finance_freight_commission_settings')
    .select('freight_commission_rate')
    .eq('id', 1)
    .single()
  if (settingsError) return { ok: false, error: settingsError.message }

  const freightCommissionRate = parsed.data.freight_cost > 0
    ? Number(settings.freight_commission_rate)
    : 0
  const { error } = await supabase.from('finance_business_order_commissions').upsert(
    {
      business_order_id: parsed.data.business_order_id,
      freight_cost: parsed.data.freight_cost,
      freight_commission_rate: freightCommissionRate,
      settlement_exchange_rate_to_cny: parsed.data.settlement_exchange_rate_to_cny,
      updated_by: profile.id,
    },
    { onConflict: 'business_order_id' },
  )
  if (error) return { ok: false, error: clearanceDbError(error.message) }

  revalidateCommission()
  revalidatePath('/finance/profit')
  revalidatePath('/finance/performance')
  return { ok: true }
}

const commissionExchangeRateSchema = z.object({
  business_order_ids: z.array(z.string().uuid()).min(1),
  settlement_exchange_rate_to_cny: z.number().positive('汇率必须大于 0').max(1000, '汇率超出允许范围'),
})

export async function saveBusinessOrderCommissionExchangeRate(input: {
  business_order_ids: string[]
  settlement_exchange_rate_to_cny: number
}): Promise<ActionResult & { appliedCount?: number; skippedCount?: number }> {
  const profile = await requireApproved()
  if (!await hasCurrentPermission('finance.exchange_rate')) {
    return { ok: false, error: '当前账号没有维护结清汇率权限' }
  }
  const parsed = commissionExchangeRateSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  // 订单提成表 INSERT 策略要求订单已关联客户且未作废；未关联客户的行不提成也不结清，保存汇率时跳过。
  const orderStatus = new Map<string, { customer_id: string | null; voided_at: string | null }>()
  for (const chunk of chunkIds(parsed.data.business_order_ids)) {
    const { data, error } = await supabase
      .from('business_orders')
      .select('id, customer_id, voided_at')
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    for (const order of (data ?? []) as Array<{
      id: string
      customer_id: string | null
      voided_at: string | null
    }>) {
      orderStatus.set(order.id, order)
    }
  }
  const eligibleOrderIds = parsed.data.business_order_ids.filter((id) => {
    const order = orderStatus.get(id)
    return order && order.customer_id && !order.voided_at
  })
  if (eligibleOrderIds.length === 0) {
    return { ok: false, error: '当前页美元订单都未关联客户，无法保存结清汇率；请先在订单里关联客户' }
  }
  const skippedCount = parsed.data.business_order_ids.length - eligibleOrderIds.length

  const lock = await findLockedAnyOrderIds(supabase, parsed.data.business_order_ids)
  if (lock.error) return { ok: false, error: lock.error }
  if (lock.locked.size > 0) {
    return {
      ok: false,
      error: `${lock.locked.size} 个订单的产品或运费提成已提交结清，请先撤销结清后再改汇率`,
    }
  }

  const existing: Array<{
    business_order_id: string
    freight_cost: number
    freight_commission_rate: number
  }> = []
  for (const chunk of chunkIds(eligibleOrderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_commissions')
      .select('business_order_id, freight_cost, freight_commission_rate')
      .in('business_order_id', chunk)
    if (error) return { ok: false, error: error.message }
    existing.push(...((data ?? []) as typeof existing))
  }

  const existingMap = new Map(existing.map((row) => [row.business_order_id, row]))
  const rows = eligibleOrderIds.map((businessOrderId) => {
    const commission = existingMap.get(businessOrderId)
    return {
      business_order_id: businessOrderId,
      freight_cost: commission?.freight_cost ?? 0,
      freight_commission_rate: commission?.freight_commission_rate ?? 0,
      settlement_exchange_rate_to_cny: parsed.data.settlement_exchange_rate_to_cny,
      updated_by: profile.id,
    }
  })
  const { error } = await supabase
    .from('finance_business_order_commissions')
    .upsert(rows, { onConflict: 'business_order_id' })
  if (error) return { ok: false, error: clearanceDbError(error.message) }

  revalidateCommission()
  revalidatePath('/finance/profit')
  revalidatePath('/finance/performance')
  return { ok: true, appliedCount: eligibleOrderIds.length, skippedCount }
}

export async function saveBusinessOrderFreightCommissionRate(input: {
  business_order_ids: string[]
  freight_commission_rate: number
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = businessOrderFreightCommissionRateSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  // 运费提点只受运费结清锁定；产品结清不再阻止维护运费提点。
  const lock = await findLockedFreightOrderIds(supabase, parsed.data.business_order_ids)
  if (lock.error) return { ok: false, error: lock.error }
  if (lock.locked.size > 0) {
    return {
      ok: false,
      error: `所选订单中有 ${lock.locked.size} 个已提交运费结清，请先撤销运费结清或取消勾选`,
    }
  }

  const { error: settingsError } = await supabase
    .from('finance_freight_commission_settings')
    .update({
      freight_commission_rate: parsed.data.freight_commission_rate,
      updated_by: profile.id,
    })
    .eq('id', 1)
  if (settingsError) return { ok: false, error: settingsError.message }

  for (const chunk of chunkIds(parsed.data.business_order_ids)) {
    const { error } = await supabase
      .from('finance_business_order_commissions')
      .update({
        freight_commission_rate: parsed.data.freight_commission_rate,
        updated_by: profile.id,
      })
      .in('business_order_id', chunk)
      .gt('freight_cost', 0)
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateCommission()
  revalidatePath('/finance/profit')
  revalidatePath('/finance/performance')
  return { ok: true }
}

const categoryRatesInput = z.object({
  rates: z.array(commissionCategoryRateSchema).min(1, '至少设置一个发货分类'),
})

/**
 * 旧设置入口（分类 / 定制单数 / 客户标记）继续可用，但提点值同步写入提成规则表，
 * 避免规则表与旧表各存一套真相。已有规则保留用户调整过的顺序与启用状态。
 */
type LegacyRuleSeed = {
  legacy_key: string
  name: string
  priority: number
  tag_color: string | null
  shipping_category: string | null
  custom_order_count_max: number | null
  product_commission_rate: number
}

async function syncLegacyBusinessRules(
  supabase: Awaited<ReturnType<typeof createClient>>,
  source: 'tag' | 'category' | 'custom_tier',
  seeds: LegacyRuleSeed[],
  replace: boolean,
): Promise<string | null> {
  const { data: existing, error } = await supabase
    .from('finance_commission_rules')
    .select('id, legacy_key')
    .eq('line', 'business')
    .eq('legacy_source', source)
  if (error) return error.message
  const current = (existing ?? []) as Array<{ id: string; legacy_key: string }>
  const keep = new Set(seeds.map((seed) => seed.legacy_key))

  if (replace) {
    const removeIds = current.filter((row) => !keep.has(row.legacy_key)).map((row) => row.id)
    for (const id of removeIds) {
      const { error: deleteError } = await supabase
        .from('finance_commission_rules')
        .delete()
        .eq('id', id)
      if (deleteError) return deleteError.message
    }
  }

  const byKey = new Map(current.map((row) => [row.legacy_key, row.id]))
  for (const seed of seeds) {
    const id = byKey.get(seed.legacy_key)
    if (id) {
      const { error: updateError } = await supabase
        .from('finance_commission_rules')
        .update({
          name: seed.name,
          tag_color: seed.tag_color,
          shipping_category: seed.shipping_category,
          custom_order_count_max: seed.custom_order_count_max,
          product_commission_rate: seed.product_commission_rate,
        })
        .eq('id', id)
      if (updateError) return updateError.message
    } else {
      const { error: insertError } = await supabase.from('finance_commission_rules').insert({
        line: 'business',
        name: seed.name,
        priority: seed.priority,
        tag_color: seed.tag_color,
        shipping_category: seed.shipping_category,
        custom_order_count_max: seed.custom_order_count_max,
        product_commission_rate: seed.product_commission_rate,
        legacy_source: source,
        legacy_key: seed.legacy_key,
      })
      if (insertError) return insertError.message
    }
  }
  return null
}

export async function saveCommissionCategoryRates(input: {
  rates: Array<{ category: string; product_commission_rate: number }>
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = categoryRatesInput.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const rows = parsed.data.rates.map((row) => ({
    category: row.category,
    product_commission_rate: row.product_commission_rate,
    updated_by: profile.id,
  }))
  const { error } = await supabase
    .from('finance_commission_category_rates')
    .upsert(rows, { onConflict: 'category' })
  if (error) return { ok: false, error: error.message }

  const syncError = await syncLegacyBusinessRules(
    supabase,
    'category',
    parsed.data.rates.map((row) => ({
      legacy_key: row.category,
      name: row.category,
      priority: 300,
      tag_color: null,
      shipping_category: row.category,
      custom_order_count_max: null,
      product_commission_rate: row.product_commission_rate,
    })),
    false,
  )
  if (syncError) return { ok: false, error: syncError }

  revalidateCommission()
  return { ok: true }
}

const customOrderRatesInput = z.object({ rates: customerCustomOrderCommissionRatesSchema })

export async function saveCustomerCustomOrderCommissionRates(input: {
  rates: Array<{ maximum_custom_order_count: number; product_commission_rate: number }>
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = customOrderRatesInput.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { error: deleteError } = await supabase
    .from('finance_customer_custom_order_commission_rates')
    .delete()
    .gte('maximum_custom_order_count', 0)
  if (deleteError) return { ok: false, error: deleteError.message }

  if (parsed.data.rates.length > 0) {
    const { error } = await supabase.from('finance_customer_custom_order_commission_rates').insert(
      parsed.data.rates.map((rate) => ({ ...rate, updated_by: profile.id })),
    )
    if (error) return { ok: false, error: error.message }
  }

  const syncError = await syncLegacyBusinessRules(
    supabase,
    'custom_tier',
    [...parsed.data.rates]
      .sort((a, b) => a.maximum_custom_order_count - b.maximum_custom_order_count)
      .map((rate, index) => ({
        legacy_key: String(rate.maximum_custom_order_count),
        name: `定制订单 ≤ ${rate.maximum_custom_order_count} 单`,
        priority: 200 + index + 1,
        tag_color: null,
        shipping_category: 'custom',
        custom_order_count_max: rate.maximum_custom_order_count,
        product_commission_rate: rate.product_commission_rate,
      })),
    true,
  )
  if (syncError) return { ok: false, error: syncError }

  revalidateCommission()
  return { ok: true }
}

const customerTagsInput = z.object({ tags: customerCommissionTagsSchema })

export async function saveCustomerCommissionTags(input: {
  tags: Array<{ tag_color: string; label: string; product_commission_rate: number; sort_order?: number }>
}): Promise<ActionResult> {
  const profile = await requireAdmin()
  const parsed = customerTagsInput.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const tags = parsed.data.tags

  // 小规模管理表（≤50 行），整表替换：先清空再插入，避免残留已删除的标记。
  const { error: deleteError } = await supabase
    .from('finance_customer_commission_tags')
    .delete()
    .gte('created_at', '1970-01-01')
  if (deleteError) return { ok: false, error: deleteError.message }

  if (tags.length > 0) {
    const rows = tags.map((tag, index) => ({
      tag_color: tag.tag_color,
      label: tag.label,
      product_commission_rate: tag.product_commission_rate,
      sort_order: tag.sort_order ?? index,
      updated_by: profile.id,
    }))
    const { error } = await supabase.from('finance_customer_commission_tags').insert(rows)
    if (error) return { ok: false, error: error.message }
  }

  const syncError = await syncLegacyBusinessRules(
    supabase,
    'tag',
    tags.map((tag, index) => {
      const sortOrder = tag.sort_order ?? index
      return {
        legacy_key: tag.tag_color.toLowerCase(),
        name: tag.label,
        priority: 100 + sortOrder,
        tag_color: tag.tag_color.toLowerCase(),
        shipping_category: null,
        custom_order_count_max: null,
        product_commission_rate: tag.product_commission_rate,
      }
    }),
    true,
  )
  if (syncError) return { ok: false, error: syncError }

  revalidateCommission()
  revalidatePath('/customers')
  return { ok: true }
}

function revalidateClearance() {
  revalidateCommission()
  revalidatePath('/finance/commission/settled')
  revalidatePath('/finance/my-commission')
  revalidatePath('/finance/daily-orders')
}

function clearancePeriodToDate(period: string): string {
  return `${period}-01`
}

export async function submitBusinessOrderCommissionClearance(input: {
  business_order_item_ids: string[]
  period: string
  direct?: boolean
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = businessOrderCommissionClearanceSubmitSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const itemIds = parsed.data.business_order_item_ids
  const direct = parsed.data.direct === true

  const items = []
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, order_id')
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    items.push(...(data ?? []))
  }
  if (items.length !== itemIds.length) {
    return { ok: false, error: '部分订单明细行不存在' }
  }

  // 页面可能停留较久：确认过的行不能被旧的提交请求重新拉回待确认。
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .select('business_order_item_id')
      .in('business_order_item_id', chunk)
      .eq('status', 'confirmed')
    if (error) return { ok: false, error: error.message }
    if ((data?.length ?? 0) > 0) {
      return { ok: false, error: '部分产品行已结清，请刷新页面后再提交' }
    }
  }

  const orderIds = [...new Set(items.map((item) => item.order_id))]
  const orders = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('business_orders')
      .select(
        'id, currency, status, voided_at, salesperson_id, customer_id, shop_id, shop_group_id, shop_name_snapshot, shop_group_name_snapshot, business_order_items(*), business_order_shipments(*, business_order_shipment_items(*)), business_order_returns(*, business_order_return_items(*)), business_order_payment_allocations(order_item_id, allocation_target, amount, voided_at, transfer:business_customer_transfers(voided_at))',
      )
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    orders.push(...(data ?? []))
  }

  const orderMap = new Map(orders.map((order) => [order.id, order]))
  const usdOrderIds = orders.filter((order) => order.currency === 'USD').map((order) => order.id)
  if (usdOrderIds.length > 0) {
    const commissions = []
    for (const chunk of chunkIds(usdOrderIds)) {
      const { data, error } = await supabase
        .from('finance_business_order_commissions')
        .select('business_order_id, settlement_exchange_rate_to_cny')
        .in('business_order_id', chunk)
      if (error) return { ok: false, error: error.message }
      commissions.push(...(data ?? []))
    }

    const exchangeRates = new Map(
      commissions.map((commission) => [
        commission.business_order_id,
        commission.settlement_exchange_rate_to_cny,
      ]),
    )
    const hasMissingExchangeRate = usdOrderIds.some((orderId) => {
      const rate = exchangeRates.get(orderId)
      return rate == null || !Number.isFinite(Number(rate)) || Number(rate) <= 0
    })
    if (hasMissingExchangeRate) {
      return { ok: false, error: '美元订单请先保存美元兑人民币汇率，计算产品提成后再提交结清' }
    }
  }

  for (const orderId of orderIds) {
    const order = orderMap.get(orderId)
    if (!order) return { ok: false, error: '订单不存在' }
    if (order.voided_at || !['approved', 'completed'].includes(order.status)) {
      return { ok: false, error: '只有已审核且未作废的订单才能提交提成结清' }
    }
    if (!order.customer_id) {
      return { ok: false, error: '请先为订单关联客户，再提交提成结清' }
    }
  }

  const selectedIds = new Set(itemIds)
  let matchedItemCount = 0
  for (const orderId of orderIds) {
    const order = orderMap.get(orderId) as unknown as BusinessDailyLedgerOrder
    for (const mergedItem of mergeBusinessDailyItems(order)) {
      const selectedItemCount = mergedItem.item_ids.filter((id) => selectedIds.has(id)).length
      if (selectedItemCount === 0) continue
      if (selectedItemCount !== mergedItem.item_ids.length) {
        return { ok: false, error: '提交结清必须包含完整的产品行' }
      }
      matchedItemCount += selectedItemCount
      if (!isMergedBusinessDailyItemPaidAndShipped(mergedItem)) {
        if (!isMergedBusinessDailyItemFullyPaid(mergedItem)) {
          return { ok: false, error: '存在未收齐的产品行，不能提交提成结清' }
        }
        return { ok: false, error: '存在未全部发货的产品行，不能提交提成结清' }
      }
    }
  }
  if (matchedItemCount !== itemIds.length) {
    return { ok: false, error: '部分订单明细未匹配到产品行' }
  }

  // 提交时快照产品提成与主管分成：金额按合并行的产品提成均分到明细行，
  // 主管分成再按比例均分，保证各行快照之和与页面展示一致。
  const commissionRows = await buildCommissionRowsForOrders(
    supabase,
    orders as unknown as BusinessDailyLedgerOrder[],
  )
  const itemCommissionMap = new Map<string, number>()
  const itemSupervisorMap = new Map<string, number>()
  const itemSupervisorMeta = new Map<
    string,
    { supervisorId: string | null; mode: 'split' | 'extra' | null; rate: number | null }
  >()
  for (const row of commissionRows) {
    const weights = row.item_ids.map(() => 1)
    const commissions = allocateProportional(row.product_commission_amount, weights)
    const supervisorAmounts = row.supervisor_mode
      ? allocateProportional(row.supervisor_amount, weights)
      : weights.map(() => 0)
    row.item_ids.forEach((id, index) => {
      itemCommissionMap.set(id, commissions[index])
      itemSupervisorMap.set(id, supervisorAmounts[index])
      itemSupervisorMeta.set(id, {
        supervisorId: row.supervisor_id,
        mode: row.supervisor_mode,
        rate: row.supervisor_rate,
      })
    })
  }

  const periodDate = clearancePeriodToDate(parsed.data.period)
  const now = new Date().toISOString()
  const rows = itemIds.map((id) => {
    const commissionAmount = itemCommissionMap.get(id) ?? null
    const supervisor = itemSupervisorMeta.get(id)
    const supervisorAmount = itemSupervisorMap.get(id) ?? 0
    const salespersonAmount =
      commissionAmount == null
        ? null
        : supervisor?.mode === 'split'
          ? Math.round((commissionAmount - supervisorAmount) * 10000) / 10000
          : commissionAmount
    return {
      business_order_item_id: id,
      period: periodDate,
      status: (direct ? 'confirmed' : 'pending') as 'confirmed' | 'pending',
      submitted_by: profile.id,
      submitted_at: now,
      confirmed_by: direct ? profile.id : null,
      confirmed_at: direct ? now : null,
      rejected_reason: null,
      rejected_read_at: null,
      commission_amount_snapshot: commissionAmount,
      // 运费提成改为订单级独立结清，产品行不再写运费提点快照。
      freight_commission_rate_snapshot: null,
      supervisor_id: supervisor?.supervisorId ?? null,
      supervisor_mode: supervisor?.mode ?? null,
      supervisor_rate: supervisor?.rate ?? null,
      supervisor_amount: supervisor?.mode ? supervisorAmount : null,
      salesperson_amount: salespersonAmount,
    }
  })

  const { error } = await supabase
    .from('finance_business_order_item_commission_clearances')
    .upsert(rows, { onConflict: 'business_order_item_id' })
  if (error) return { ok: false, error: clearanceDbError(error.message) }

  revalidateClearance()
  return { ok: true }
}

async function assertClearanceActorPermission(
  supabase: Awaited<ReturnType<typeof createClient>>,
  itemIds: string[],
  profile: { id: string; role: string },
): Promise<ActionResult | null> {
  const isFinanceOrAdmin = profile.role === 'admin' || profile.role === 'finance'
  if (isFinanceOrAdmin) return null

  const items: { id: string; order_id: string }[] = []
  for (const chunk of chunkIds(itemIds)) {
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, order_id')
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    items.push(...(data ?? []))
  }
  if (items.length !== itemIds.length) {
    return { ok: false, error: '部分订单明细行不存在' }
  }

  const orderIds = [...new Set(items.map((item) => item.order_id))]
  const orders: { id: string; salesperson_id: string }[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('business_orders')
      .select('id, salesperson_id')
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    orders.push(...(data ?? []))
  }

  const orderSalespeople = new Map(orders.map((order) => [order.id, order.salesperson_id]))
  for (const item of items) {
    if (orderSalespeople.get(item.order_id) !== profile.id) {
      return { ok: false, error: '只能处理自己订单的提成结清' }
    }
  }
  return null
}

export async function confirmBusinessOrderCommissionClearance(input: {
  business_order_item_ids: string[]
}): Promise<ActionResult> {
  const profile = await requireApproved()
  const parsed = businessOrderCommissionClearanceConfirmSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const itemIds = parsed.data.business_order_item_ids

  const chunkedItemIds = chunkIds(itemIds)
  let pendingRowCount = 0
  for (const chunk of chunkedItemIds) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .select('business_order_item_id')
      .in('business_order_item_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: error.message }
    pendingRowCount += data?.length ?? 0
  }
  if (pendingRowCount !== itemIds.length) {
    return { ok: false, error: '部分提成结清记录不存在或已处理' }
  }

  const permissionError = await assertClearanceActorPermission(supabase, itemIds, profile)
  if (permissionError) return permissionError

  for (const chunk of chunkedItemIds) {
    const { error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .update({
        status: 'confirmed',
        confirmed_by: profile.id,
        confirmed_at: new Date().toISOString(),
        rejected_reason: null,
        rejected_read_at: null,
      })
      .in('business_order_item_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateClearance()
  return { ok: true }
}

export async function withdrawBusinessOrderCommissionClearance(input: {
  business_order_item_ids: string[]
}): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = businessOrderCommissionClearanceConfirmSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const itemIds = parsed.data.business_order_item_ids
  const chunkedItemIds = chunkIds(itemIds)
  let pendingRowCount = 0
  for (const chunk of chunkedItemIds) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .select('business_order_item_id')
      .in('business_order_item_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: error.message }
    pendingRowCount += data?.length ?? 0
  }
  if (pendingRowCount !== itemIds.length) {
    return { ok: false, error: '部分待确认结清记录不存在或已处理' }
  }

  for (const chunk of chunkedItemIds) {
    const { error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .delete()
      .in('business_order_item_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateClearance()
  return { ok: true }
}

export async function cancelBusinessOrderCommissionClearance(input: {
  business_order_item_ids: string[]
}): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = businessOrderCommissionClearanceConfirmSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const itemIds = parsed.data.business_order_item_ids
  const chunkedItemIds = chunkIds(itemIds)
  let confirmedRowCount = 0
  for (const chunk of chunkedItemIds) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .select('business_order_item_id')
      .in('business_order_item_id', chunk)
      .eq('status', 'confirmed')
    if (error) return { ok: false, error: error.message }
    confirmedRowCount += data?.length ?? 0
  }
  if (confirmedRowCount !== itemIds.length) {
    return { ok: false, error: '部分已结清记录不存在或状态已变更' }
  }

  for (const chunk of chunkedItemIds) {
    const { error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .delete()
      .in('business_order_item_id', chunk)
      .eq('status', 'confirmed')
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateClearance()
  return { ok: true }
}

export async function markBusinessOrderCommissionRejectionsRead(): Promise<ActionResult> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const now = new Date().toISOString()
  // 产品行与运费两类驳回都要标记已读，否则顶部提示清不掉。
  const { error } = await supabase
    .from('finance_business_order_item_commission_clearances')
    .update({ rejected_read_at: now })
    .eq('status', 'rejected')
    .is('rejected_read_at', null)
  if (error) return { ok: false, error: clearanceDbError(error.message) }

  const { error: freightError } = await supabase
    .from('finance_business_order_commission_freight_clearances')
    .update({ rejected_read_at: now })
    .eq('status', 'rejected')
    .is('rejected_read_at', null)
  if (freightError) return { ok: false, error: clearanceDbError(freightError.message) }

  revalidateClearance()
  return { ok: true }
}

/** 运费结清按订单整体维护，只有业务员本人或财务/管理员可处理。 */
async function assertFreightClearanceActorPermission(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orderIds: string[],
  profile: { id: string; role: string },
): Promise<ActionResult | null> {
  if (profile.role === 'admin' || profile.role === 'finance') return null

  const orders: { id: string; salesperson_id: string }[] = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('business_orders')
      .select('id, salesperson_id')
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    orders.push(...(data ?? []))
  }
  const salespeople = new Map(orders.map((order) => [order.id, order.salesperson_id]))
  for (const orderId of orderIds) {
    if (salespeople.get(orderId) !== profile.id) {
      return { ok: false, error: '只能处理自己订单的运费提成结清' }
    }
  }
  return null
}

/**
 * 提交订单级运费提成结清。
 *
 * 运费提成与产品提成分开结清：这里只快照运费实收/成本/提点/提成与结算汇率。
 * 运费实收低于默认阈值、且人工没有补录成本时提成为 0，直接返回提示而不是建待办。
 */
export async function submitBusinessOrderFreightClearance(input: {
  business_order_ids: string[]
  period: string
  direct?: boolean
}): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  const parsed = businessOrderFreightClearanceSubmitSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const orderIds = [...new Set(parsed.data.business_order_ids)]
  const direct = parsed.data.direct === true

  const orders = []
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('business_orders')
      .select(
        'id, currency, status, voided_at, salesperson_id, customer_id, shop_id, shop_group_id, shop_name_snapshot, shop_group_name_snapshot, business_order_items(*), business_order_shipments(*, business_order_shipment_items(*)), business_order_returns(*, business_order_return_items(*)), business_order_payment_allocations(order_item_id, allocation_target, amount, voided_at, transfer:business_customer_transfers(voided_at))',
      )
      .in('id', chunk)
    if (error) return { ok: false, error: error.message }
    orders.push(...(data ?? []))
  }
  if (orders.length !== orderIds.length) {
    return { ok: false, error: '部分订单不存在' }
  }
  for (const order of orders) {
    if (order.voided_at || !['approved', 'completed'].includes(order.status)) {
      return { ok: false, error: '只有已审核且未作废的订单才能提交运费结清' }
    }
    if (!order.customer_id) {
      return { ok: false, error: '请先为订单关联客户，再提交运费结清' }
    }
  }

  const usdOrderIds = orders.filter((order) => order.currency === 'USD').map((order) => order.id)
  const exchangeRates = new Map<string, number | null>()
  if (usdOrderIds.length > 0) {
    const commissions: { business_order_id: string; settlement_exchange_rate_to_cny: number | null }[] = []
    for (const chunk of chunkIds(usdOrderIds)) {
      const { data, error } = await supabase
        .from('finance_business_order_commissions')
        .select('business_order_id, settlement_exchange_rate_to_cny')
        .in('business_order_id', chunk)
      if (error) return { ok: false, error: error.message }
      commissions.push(...(data ?? []))
    }
    for (const row of commissions) {
      exchangeRates.set(row.business_order_id, row.settlement_exchange_rate_to_cny)
    }
    const missing = usdOrderIds.some((orderId) => {
      const rate = Number(exchangeRates.get(orderId))
      return !Number.isFinite(rate) || rate <= 0
    })
    if (missing) {
      return { ok: false, error: '美元订单请先保存美元兑人民币汇率，再提交运费结清' }
    }
  }

  // 已确认的运费结清不能被旧页面请求覆盖；待确认的允许按新快照重提。
  for (const chunk of chunkIds(orderIds)) {
    const { data, error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .select('business_order_id')
      .in('business_order_id', chunk)
      .eq('status', 'confirmed')
    if (error) return { ok: false, error: error.message }
    if ((data?.length ?? 0) > 0) {
      return { ok: false, error: '部分订单运费已结清，请刷新页面后再提交' }
    }
  }

  const commissionRows = await buildCommissionRowsForOrders(
    supabase,
    orders as unknown as BusinessDailyLedgerOrder[],
  )
  const leadByOrder = new Map<string, (typeof commissionRows)[number]>()
  for (const row of commissionRows) {
    if (row.is_order_lead_row && !leadByOrder.has(row.order_id)) {
      leadByOrder.set(row.order_id, row)
    }
  }

  const periodDate = clearancePeriodToDate(parsed.data.period)
  const now = new Date().toISOString()
  const rows: Array<Record<string, unknown>> = []
  for (const order of orders) {
    const lead = leadByOrder.get(order.id)
    const commissionAmount = lead ? Math.round(lead.freight_commission_amount * 10000) / 10000 : 0
    if (!lead || commissionAmount <= 0) continue
    rows.push({
      business_order_id: order.id,
      period: periodDate,
      status: (direct ? 'confirmed' : 'pending') as 'confirmed' | 'pending',
      freight_received_amount: lead.freight_received_amount,
      freight_cost: lead.freight_cost,
      freight_commission_rate: lead.freight_commission_rate,
      freight_commission_amount: commissionAmount,
      settlement_exchange_rate_to_cny:
        order.currency === 'USD'
          ? lead.settlement_exchange_rate_to_cny ?? exchangeRates.get(order.id) ?? null
          : null,
      submitted_by: profile.id,
      submitted_at: now,
      confirmed_by: direct ? profile.id : null,
      confirmed_at: direct ? now : null,
      rejected_reason: null,
      rejected_read_at: null,
    })
  }

  if (rows.length === 0) {
    return {
      ok: false,
      error: '所选订单没有可结清的运费提成（运费无利润或未补录运费成本）',
    }
  }

  const { error } = await supabase
    .from('finance_business_order_commission_freight_clearances')
    .upsert(rows, { onConflict: 'business_order_id' })
  if (error) return { ok: false, error: clearanceDbError(error.message) }

  revalidateClearance()
  return { ok: true }
}

export async function confirmBusinessOrderFreightClearance(input: {
  business_order_ids: string[]
}): Promise<ActionResult> {
  const profile = await requireApproved()
  const parsed = businessOrderFreightClearanceOrderSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const orderIds = [...new Set(parsed.data.business_order_ids)]
  const chunked = chunkIds(orderIds)

  let pendingRowCount = 0
  for (const chunk of chunked) {
    const { data, error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .select('business_order_id')
      .in('business_order_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: error.message }
    pendingRowCount += data?.length ?? 0
  }
  if (pendingRowCount !== orderIds.length) {
    return { ok: false, error: '部分运费结清记录不存在或已处理' }
  }

  const permissionError = await assertFreightClearanceActorPermission(supabase, orderIds, profile)
  if (permissionError) return permissionError

  for (const chunk of chunked) {
    const { error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .update({
        status: 'confirmed',
        confirmed_by: profile.id,
        confirmed_at: new Date().toISOString(),
        rejected_reason: null,
        rejected_read_at: null,
      })
      .in('business_order_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateClearance()
  return { ok: true }
}

export async function withdrawBusinessOrderFreightClearance(input: {
  business_order_ids: string[]
}): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = businessOrderFreightClearanceOrderSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const orderIds = [...new Set(parsed.data.business_order_ids)]
  const chunked = chunkIds(orderIds)

  let pendingRowCount = 0
  for (const chunk of chunked) {
    const { data, error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .select('business_order_id')
      .in('business_order_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: error.message }
    pendingRowCount += data?.length ?? 0
  }
  if (pendingRowCount !== orderIds.length) {
    return { ok: false, error: '部分待确认运费结清记录不存在或已处理' }
  }

  for (const chunk of chunked) {
    const { error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .delete()
      .in('business_order_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateClearance()
  return { ok: true }
}

export async function cancelBusinessOrderFreightClearance(input: {
  business_order_ids: string[]
}): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = businessOrderFreightClearanceOrderSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const orderIds = [...new Set(parsed.data.business_order_ids)]
  const chunked = chunkIds(orderIds)

  let confirmedRowCount = 0
  for (const chunk of chunked) {
    const { data, error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .select('business_order_id')
      .in('business_order_id', chunk)
      .eq('status', 'confirmed')
    if (error) return { ok: false, error: error.message }
    confirmedRowCount += data?.length ?? 0
  }
  if (confirmedRowCount !== orderIds.length) {
    return { ok: false, error: '部分已结清运费记录不存在或状态已变更' }
  }

  for (const chunk of chunked) {
    const { error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .delete()
      .in('business_order_id', chunk)
      .eq('status', 'confirmed')
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateClearance()
  return { ok: true }
}

export async function rejectBusinessOrderFreightClearance(input: {
  business_order_ids: string[]
  reason: string
}): Promise<ActionResult> {
  const profile = await requireApproved()
  const parsed = businessOrderFreightClearanceRejectSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const orderIds = [...new Set(parsed.data.business_order_ids)]
  const chunked = chunkIds(orderIds)

  let pendingRowCount = 0
  for (const chunk of chunked) {
    const { data, error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .select('business_order_id')
      .in('business_order_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: error.message }
    pendingRowCount += data?.length ?? 0
  }
  if (pendingRowCount !== orderIds.length) {
    return { ok: false, error: '部分运费结清记录不存在或已处理' }
  }

  const permissionError = await assertFreightClearanceActorPermission(supabase, orderIds, profile)
  if (permissionError) return permissionError

  for (const chunk of chunked) {
    const { error } = await supabase
      .from('finance_business_order_commission_freight_clearances')
      .update({
        status: 'rejected',
        rejected_reason: parsed.data.reason,
        rejected_read_at: null,
        confirmed_by: null,
        confirmed_at: null,
      })
      .in('business_order_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateClearance()
  return { ok: true }
}

export async function rejectBusinessOrderCommissionClearance(input: {
  business_order_item_ids: string[]
  reason: string
}): Promise<ActionResult> {
  const profile = await requireApproved()
  const parsed = businessOrderCommissionClearanceRejectSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const itemIds = parsed.data.business_order_item_ids

  const chunkedItemIds = chunkIds(itemIds)
  let pendingRowCount = 0
  for (const chunk of chunkedItemIds) {
    const { data, error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .select('business_order_item_id')
      .in('business_order_item_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: error.message }
    pendingRowCount += data?.length ?? 0
  }
  if (pendingRowCount !== itemIds.length) {
    return { ok: false, error: '部分提成结清记录不存在或已处理' }
  }

  const permissionError = await assertClearanceActorPermission(supabase, itemIds, profile)
  if (permissionError) return permissionError

  for (const chunk of chunkedItemIds) {
    const { error } = await supabase
      .from('finance_business_order_item_commission_clearances')
      .update({
        status: 'rejected',
        rejected_reason: parsed.data.reason,
        rejected_read_at: null,
        confirmed_by: null,
        confirmed_at: null,
      })
      .in('business_order_item_id', chunk)
      .eq('status', 'pending')
    if (error) return { ok: false, error: clearanceDbError(error.message) }
  }

  revalidateClearance()
  return { ok: true }
}
