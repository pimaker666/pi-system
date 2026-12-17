import type { SupabaseClient } from '@supabase/supabase-js'
import {
  fetchProductFinancialLabels,
  resolveProductDisplay,
} from '@/lib/business-order-financials'
import type { BusinessOrderItemSourceType } from '@/types'

export interface BusinessOrderProfitRow {
  order_id: string
  /** 双结清商品行 ID；同一订单可能返回多行（现货/定制分别结清）。 */
  item_id?: string
  profit_period: string
  order_date: string
  order_number: string
  external_order_number: string | null
  /** 订单发货单号（business_orders.daily_shipping_number）；未登记时为 null。 */
  shipping_number?: string | null
  shop_name: string | null
  salesperson_name: string | null
  /** 客户利润分析用；仅在查询时显式附加。 */
  customer_id?: string | null
  customer_name?: string | null
  /** 客户档案当前国家（客户利润分析的国家板块用）；仅显式附加，未绑定/未填写为 null。 */
  customer_country?: string | null
  product_name?: string | null
  product_sku?: string | null
  /** 产品品类（产品分组）ID：普通产品取 products.group_id，定制产品取最新版本分组；产品品类利润分析用。 */
  product_group_id?: string | null
  /** 产品品类名称（product_groups.name）；未分组时为 null。 */
  product_group_name?: string | null
  shipping_category?: string | null
  quantity?: number
  shop_id?: string | null
  currency: 'CNY'
  /** 订单原始币种：CNY=1688，USD=国际站；客户利润分析按它拆分业务线，金额仍为折算后人民币。 */
  order_currency?: 'CNY' | 'USD' | null
  received_amount: number
  product_received_amount: number
  product_cost: number
  freight_cost: number
  commission_amount: number
  /** 产品提成总成本（业务员实得 + 主管分成），用于利润与利润率计算。 */
  product_commission_amount: number
  /** 产品提成中业务员实得部分（主管 split 分成后）。 */
  salesperson_commission_amount: number
  /** 主管分成归属人名称；无主管分成时为 null。 */
  supervisor_commission_name: string | null
  /** 主管分成金额。 */
  supervisor_commission_amount: number
  freight_commission_amount: number
  fee_amount: number
  profit_amount: number
}

function normalizeProfitRows(data: unknown): BusinessOrderProfitRow[] {
  const rows = (data ?? []) as BusinessOrderProfitRow[]
  return rows.map((row) => {
    const productCommission = Number(row.product_commission_amount ?? 0)
    return {
      ...row,
      shop_id: row.shop_id ?? null,
      product_name: row.product_name ?? null,
      product_sku: row.product_sku ?? null,
      shipping_category: row.shipping_category ?? null,
      quantity: row.quantity == null ? undefined : Number(row.quantity),
      profit_period: String(row.profit_period).slice(0, 7),
      received_amount: Number(row.received_amount),
      product_received_amount: Number(row.product_received_amount ?? 0),
      product_cost: Number(row.product_cost),
      freight_cost: Number(row.freight_cost),
      commission_amount: Number(row.commission_amount),
      product_commission_amount: productCommission,
      salesperson_commission_amount:
        row.salesperson_commission_amount == null
          ? productCommission
          : Number(row.salesperson_commission_amount),
      supervisor_commission_name: row.supervisor_commission_name ?? null,
      supervisor_commission_amount: Number(row.supervisor_commission_amount ?? 0),
      freight_commission_amount: Number(row.freight_commission_amount ?? 0),
      fee_amount: Number(row.fee_amount),
      profit_amount: Number(row.profit_amount),
    }
  })
}

const ATTACH_BATCH_CONCURRENCY = 6

/**
 * 按批次读取附加信息，批次之间受控并发。
 * 全年范围下订单/商品行可能上千条，串行 await 每批 100 条会产生几十次串行往返。
 */
async function forEachBatch<T>(
  items: T[],
  size: number,
  worker: (batch: T[]) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return
  const batches: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size))
  }
  let cursor = 0
  const runners = Array.from(
    { length: Math.min(ATTACH_BATCH_CONCURRENCY, batches.length) },
    async () => {
      while (cursor < batches.length) {
        const batch = batches[cursor]
        cursor += 1
        await worker(batch)
      }
    },
  )
  await Promise.all(runners)
}

/** 并行挂载的各步骤字段互不重叠，按位置合并回一行。 */
function mergeProfitRowExtras(
  base: BusinessOrderProfitRow[],
  extras: BusinessOrderProfitRow[],
): BusinessOrderProfitRow[] {
  return base.map((row, index) => ({ ...row, ...extras[index] }))
}

interface CommissionAttributionRow {
  item_id: string
  salesperson_commission_amount: number | string
  supervisor_commission_name: string | null
  supervisor_commission_amount: number | string
}

/** 用结清快照里的主管分成补全产品提成归属；无快照行默认整笔归业务员。 */
async function attachCommissionAttributions(
  supabase: SupabaseClient,
  rows: BusinessOrderProfitRow[],
): Promise<BusinessOrderProfitRow[]> {
  const itemIds = [
    ...new Set(rows.map((row) => row.item_id).filter((id): id is string => Boolean(id))),
  ]
  if (itemIds.length === 0) return rows

  const attrMap = new Map<string, CommissionAttributionRow>()
  await forEachBatch(itemIds, 200, async (batch) => {
    const { data, error } = await supabase.rpc(
      'get_business_order_profit_commission_attributions',
      { p_item_ids: batch },
    )
    if (error) throw new Error(`利润核算提成归属读取失败：${error.message}`)
    for (const attr of (data ?? []) as CommissionAttributionRow[]) {
      attrMap.set(attr.item_id, attr)
    }
  })

  return rows.map((row) => {
    const attr = row.item_id ? attrMap.get(row.item_id) : undefined
    if (!attr) return row
    const supervisorCommission = Number(attr.supervisor_commission_amount ?? 0)
    const salespersonCommission = Number(
      attr.salesperson_commission_amount ?? row.product_commission_amount - supervisorCommission,
    )
    return {
      ...row,
      salesperson_commission_amount: Number.isFinite(salespersonCommission)
        ? salespersonCommission
        : row.product_commission_amount,
      supervisor_commission_name: attr.supervisor_commission_name ?? null,
      supervisor_commission_amount: Number.isFinite(supervisorCommission)
        ? supervisorCommission
        : 0,
    }
  })
}

interface ProfitItemDisplayRow {
  id: string
  source_type: BusinessOrderItemSourceType
  product_id: string | null
  sku_snapshot: string
}

/**
 * 利润核算沿用订单展示口径：普通产品维护了财务产品名称时，名称用财务产品名称、
 * 编码用财务编号；未维护或定制产品保持订单快照不变。同步覆盖页面与 Excel 导出。
 */
async function attachProfitProductDisplay(
  supabase: SupabaseClient,
  rows: BusinessOrderProfitRow[],
): Promise<BusinessOrderProfitRow[]> {
  const itemIds = [
    ...new Set(rows.map((row) => row.item_id).filter((id): id is string => Boolean(id))),
  ]
  if (itemIds.length === 0) return rows

  const itemMap = new Map<string, ProfitItemDisplayRow>()
  await forEachBatch(itemIds, 200, async (batch) => {
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, source_type, product_id, sku_snapshot')
      .in('id', batch)
    if (error) throw new Error(`利润核算商品信息读取失败：${error.message}`)
    for (const item of (data ?? []) as ProfitItemDisplayRow[]) itemMap.set(item.id, item)
  })

  const hasOrdinaryProduct = [...itemMap.values()].some(
    (item) => item.source_type !== 'custom' && item.product_id,
  )
  if (!hasOrdinaryProduct) return rows
  const labels = await fetchProductFinancialLabels(supabase)

  return rows.map((row) => {
    const item = row.item_id ? itemMap.get(row.item_id) : undefined
    if (!item) return row
    const display = resolveProductDisplay(
      item.source_type,
      item.product_id,
      { sku: item.sku_snapshot },
      labels,
    )
    if (!display) return row
    return { ...row, product_name: display.name, product_sku: display.sku }
  })
}

interface ProfitItemGroupRow {
  id: string
  product_id: string | null
  custom_product_id: string | null
}

const GROUP_ID_BATCH_SIZE = 200
const GROUP_PAGE_SIZE = 1000

/**
 * 产品品类利润分析：按商品行补产品分组（品类）。
 * 口径与业绩页 / 已结算订单一致：普通产品取 products.group_id，
 * 定制产品取该定制产品最新版本（version_no 最大）的 product_group_id。
 */
async function attachProductGroups(
  supabase: SupabaseClient,
  rows: BusinessOrderProfitRow[],
): Promise<BusinessOrderProfitRow[]> {
  const itemIds = [
    ...new Set(rows.map((row) => row.item_id).filter((id): id is string => Boolean(id))),
  ]
  if (itemIds.length === 0) return rows

  const itemMap = new Map<string, ProfitItemGroupRow>()
  await forEachBatch(itemIds, GROUP_ID_BATCH_SIZE, async (batch) => {
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, product_id, custom_product_id')
      .in('id', batch)
    if (error) throw new Error(`利润核算商品品类读取失败：${error.message}`)
    for (const item of (data ?? []) as ProfitItemGroupRow[]) itemMap.set(item.id, item)
  })

  const productIds = [
    ...new Set(
      [...itemMap.values()]
        .map((item) => item.product_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ]
  const customProductIds = [
    ...new Set(
      [...itemMap.values()]
        .map((item) => item.custom_product_id)
        .filter((id): id is string => Boolean(id)),
    ),
  ]

  const productGroupByProduct = new Map<string, string | null>()
  await forEachBatch(productIds, GROUP_ID_BATCH_SIZE, async (batch) => {
    const { data, error } = await supabase
      .from('products')
      .select('id, group_id')
      .in('id', batch)
    if (error) throw new Error(`利润核算产品品类读取失败：${error.message}`)
    for (const product of (data ?? []) as { id: string; group_id: string | null }[]) {
      productGroupByProduct.set(product.id, product.group_id ?? null)
    }
  })

  const latestGroupByCustomProduct = new Map<string, string | null>()
  await forEachBatch(customProductIds, GROUP_ID_BATCH_SIZE, async (batch) => {
    const seen = new Set<string>()
    for (let from = 0; ; from += GROUP_PAGE_SIZE) {
      const { data, error } = await supabase
        .from('business_custom_product_versions')
        .select('custom_product_id, product_group_id, version_no')
        .in('custom_product_id', batch)
        .order('version_no', { ascending: false })
        .range(from, from + GROUP_PAGE_SIZE - 1)
      if (error) throw new Error(`利润核算定制产品品类读取失败：${error.message}`)
      const page = (data ?? []) as {
        custom_product_id: string
        product_group_id: string | null
        version_no: number
      }[]
      for (const version of page) {
        if (seen.has(version.custom_product_id)) continue
        seen.add(version.custom_product_id)
        latestGroupByCustomProduct.set(
          version.custom_product_id,
          version.product_group_id ?? null,
        )
      }
      if (page.length < GROUP_PAGE_SIZE || seen.size >= batch.length) break
    }
  })

  const groupIds = [
    ...new Set(
      [...productGroupByProduct.values(), ...latestGroupByCustomProduct.values()].filter(
        (id): id is string => Boolean(id),
      ),
    ),
  ]
  const groupNameById = new Map<string, string>()
  await forEachBatch(groupIds, GROUP_ID_BATCH_SIZE, async (batch) => {
    const { data, error } = await supabase
      .from('product_groups')
      .select('id, name')
      .in('id', batch)
    if (error) throw new Error(`利润核算产品品类名称读取失败：${error.message}`)
    for (const group of (data ?? []) as { id: string; name: string | null }[]) {
      if (group.name?.trim()) groupNameById.set(group.id, group.name.trim())
    }
  })

  return rows.map((row) => {
    const item = row.item_id ? itemMap.get(row.item_id) : undefined
    const groupId =
      (item?.product_id ? productGroupByProduct.get(item.product_id) ?? null : null) ??
      (item?.custom_product_id
        ? latestGroupByCustomProduct.get(item.custom_product_id) ?? null
        : null)
    return {
      ...row,
      product_group_id: groupId,
      product_group_name: groupId ? groupNameById.get(groupId) ?? null : null,
    }
  })
}

/** 利润 RPC 只返回店铺名，这里补上 shop_id 与订单原始币种：前者供月度费用分摊，后者供客户利润分析区分 1688 / 国际站。 */
async function attachShopIds(
  supabase: SupabaseClient,
  rows: BusinessOrderProfitRow[],
): Promise<BusinessOrderProfitRow[]> {
  const orderIds = [...new Set(rows.map((row) => row.order_id))]
  if (orderIds.length === 0) return rows

  const shopMap = new Map<
    string,
    {
      shop_id: string | null
      shop_name: string | null
      order_currency: 'CNY' | 'USD' | null
      shipping_number: string | null
    }
  >()
  await forEachBatch(orderIds, 100, async (batch) => {
    const { data, error } = await supabase
      .from('business_orders')
      .select('id, shop_id, shop_name_snapshot, currency, daily_shipping_number')
      .in('id', batch)
    if (error) throw new Error(`利润核算店铺信息读取失败：${error.message}`)
    for (const order of (data ?? []) as {
      id: string
      shop_id: string | null
      shop_name_snapshot: string | null
      currency: 'CNY' | 'USD' | null
      daily_shipping_number: string | null
    }[]) {
      shopMap.set(order.id, {
        shop_id: order.shop_id,
        shop_name: order.shop_name_snapshot,
        order_currency: order.currency ?? null,
        shipping_number: order.daily_shipping_number?.trim() || null,
      })
    }
  })

  return rows.map((row) => {
    const shop = shopMap.get(row.order_id)
    return {
      ...row,
      shop_id: shop?.shop_id ?? null,
      shop_name: row.shop_name ?? shop?.shop_name ?? null,
      order_currency: shop?.order_currency ?? null,
      shipping_number: shop?.shipping_number ?? null,
    }
  })
}

/** 客户利润分析：按订单补客户 id 与下单时的客户名称快照，不改变原利润口径。 */
async function attachCustomerInfo(
  supabase: SupabaseClient,
  rows: BusinessOrderProfitRow[],
): Promise<BusinessOrderProfitRow[]> {
  const orderIds = [...new Set(rows.map((row) => row.order_id))]
  if (orderIds.length === 0) return rows

  const customerMap = new Map<
    string,
    { customer_id: string | null; customer_name: string | null }
  >()
  const missingNameIds = new Set<string>()
  await forEachBatch(orderIds, 100, async (batch) => {
    const { data, error } = await supabase
      .from('business_orders')
      .select('id, customer_id, customer_snapshot')
      .in('id', batch)
    if (error) throw new Error(`利润核算客户信息读取失败：${error.message}`)
    for (const order of (data ?? []) as {
      id: string
      customer_id: string | null
      customer_snapshot: { name?: string | null; company?: string | null } | null
    }[]) {
      const snapshot = order.customer_snapshot
      const snapshotName =
        snapshot && typeof snapshot === 'object'
          ? snapshot.name?.trim() || snapshot.company?.trim() || null
          : null
      if (!snapshotName && order.customer_id) missingNameIds.add(order.customer_id)
      customerMap.set(order.id, {
        customer_id: order.customer_id ?? null,
        customer_name: snapshotName,
      })
    }
  })

  // 历史订单可能没有客户名称快照，用客户档案当前名称兜底，避免都落到「未绑定客户」。
  const currentNames = new Map<string, string>()
  if (missingNameIds.size > 0) {
    await forEachBatch([...missingNameIds], 100, async (batch) => {
      const { data, error } = await supabase
        .from('customers')
        .select('id, name')
        .in('id', batch)
      if (error) throw new Error(`利润核算客户名称读取失败：${error.message}`)
      for (const customer of (data ?? []) as { id: string; name: string | null }[]) {
        if (customer.name?.trim()) currentNames.set(customer.id, customer.name.trim())
      }
    })
  }

  return rows.map((row) => {
    const customer = customerMap.get(row.order_id)
    const fallbackName = customer?.customer_id ? currentNames.get(customer.customer_id) : null
    return {
      ...row,
      customer_id: customer?.customer_id ?? null,
      customer_name: customer?.customer_name ?? fallbackName ?? null,
    }
  })
}

/**
 * 客户利润分析：按订单补客户档案当前国家（与订单台账/业绩页国旗口径一致）。
 * 走 security definer RPC，未绑定客户或无权查看的订单不返回，前端归入「未填写国家」。
 */
async function attachCustomerCountry(
  supabase: SupabaseClient,
  rows: BusinessOrderProfitRow[],
): Promise<BusinessOrderProfitRow[]> {
  const orderIds = [...new Set(rows.map((row) => row.order_id))]
  if (orderIds.length === 0) return rows

  const countryMap = new Map<string, string | null>()
  await forEachBatch(orderIds, 1000, async (batch) => {
    const { data, error } = await supabase.rpc('get_business_orders_customer_country', {
      p_order_ids: batch,
    })
    if (error) throw new Error(`利润核算客户国家读取失败：${error.message}`)
    for (const item of (data ?? []) as { order_id: string; country: string | null }[]) {
      countryMap.set(item.order_id, item.country)
    }
  })

  return rows.map((row) => ({
    ...row,
    customer_country: countryMap.get(row.order_id) ?? null,
  }))
}

export async function queryBusinessOrderProfitRows(
  supabase: SupabaseClient,
  input: {
    period?: string
    salespersonIds?: string[]
    shopIds?: string[]
  },
): Promise<BusinessOrderProfitRow[]> {
  const { data, error } = await supabase.rpc('get_business_order_profit_rows', {
    p_period: input.period ? `${input.period}-01` : null,
    p_salesperson_ids: input.salespersonIds?.length ? input.salespersonIds : null,
    p_shop_ids: input.shopIds?.length ? input.shopIds : null,
  })
  if (error) throw new Error(`利润核算读取失败：${error.message}`)
  const base = normalizeProfitRows(data)
  // 三个挂载步骤字段互不重叠，并行执行，避免串行往返。
  const [displayRows, attributionRows, shopRows] = await Promise.all([
    attachProfitProductDisplay(supabase, base),
    attachCommissionAttributions(supabase, base),
    attachShopIds(supabase, base),
  ])
  return mergeProfitRowExtras(mergeProfitRowExtras(displayRows, attributionRows), shopRows)
}

export async function queryBusinessOrderProfitRowsFiltered(
  supabase: SupabaseClient,
  input: {
    dateFrom?: string
    dateTo?: string
    salespersonIds?: string[]
    shopIds?: string[]
    productGroupIds?: string[]
    shippingCategories?: string[]
  },
  options?: {
    /** 利润年度看板需要按店铺归集费用，RPC 只返回店铺名时补一次 shop_id。 */
    attachShopIds?: boolean
    /** 客户利润分析需要按客户归集，额外读取订单上的客户信息。 */
    attachCustomerInfo?: boolean
    /** 客户利润分析的国家板块需要，额外读取客户档案当前国家。 */
    attachCustomerCountry?: boolean
    /** 产品品类利润分析需要按品类归集，额外读取商品行对应的产品分组。 */
    attachProductGroups?: boolean
  },
): Promise<BusinessOrderProfitRow[]> {
  const { data, error } = await supabase.rpc('get_business_order_profit_rows_filtered', {
    p_period_from: input.dateFrom ? `${input.dateFrom.slice(0, 7)}-01` : null,
    p_period_to: input.dateTo ? `${input.dateTo.slice(0, 7)}-01` : null,
    p_salesperson_ids: input.salespersonIds?.length ? input.salespersonIds : null,
    p_shop_ids: input.shopIds?.length ? input.shopIds : null,
    p_product_group_ids: input.productGroupIds?.length ? input.productGroupIds : null,
    p_shipping_categories: input.shippingCategories?.length ? input.shippingCategories : null,
  })
  if (error) throw new Error(`利润核算读取失败：${error.message}`)
  const base = normalizeProfitRows(data)
  const [displayRows, attributionRows] = await Promise.all([
    attachProfitProductDisplay(supabase, base),
    attachCommissionAttributions(supabase, base),
  ])
  let result = mergeProfitRowExtras(displayRows, attributionRows)
  const extraTasks: Array<Promise<BusinessOrderProfitRow[]>> = []
  if (options?.attachCustomerInfo) extraTasks.push(attachCustomerInfo(supabase, result))
  if (options?.attachCustomerCountry) extraTasks.push(attachCustomerCountry(supabase, result))
  if (options?.attachProductGroups) extraTasks.push(attachProductGroups(supabase, result))
  if (options?.attachShopIds) extraTasks.push(attachShopIds(supabase, result))
  const extras = await Promise.all(extraTasks)
  for (const extra of extras) result = mergeProfitRowExtras(result, extra)
  return result
}
