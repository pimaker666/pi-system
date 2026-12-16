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
  shop_name: string | null
  salesperson_name: string | null
  product_name?: string | null
  product_sku?: string | null
  shipping_category?: string | null
  quantity?: number
  shop_id?: string | null
  currency: 'CNY'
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
  for (let index = 0; index < itemIds.length; index += 200) {
    const batch = itemIds.slice(index, index + 200)
    const { data, error } = await supabase.rpc(
      'get_business_order_profit_commission_attributions',
      { p_item_ids: batch },
    )
    if (error) throw new Error(`利润核算提成归属读取失败：${error.message}`)
    for (const attr of (data ?? []) as CommissionAttributionRow[]) {
      attrMap.set(attr.item_id, attr)
    }
  }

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
  for (let index = 0; index < itemIds.length; index += 200) {
    const batch = itemIds.slice(index, index + 200)
    const { data, error } = await supabase
      .from('business_order_items')
      .select('id, source_type, product_id, sku_snapshot')
      .in('id', batch)
    if (error) throw new Error(`利润核算商品信息读取失败：${error.message}`)
    for (const item of (data ?? []) as ProfitItemDisplayRow[]) itemMap.set(item.id, item)
  }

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

/** 利润 RPC 只返回店铺名，这里补上 shop_id，供月度费用按店铺分摊使用。 */
async function attachShopIds(
  supabase: SupabaseClient,
  rows: BusinessOrderProfitRow[],
): Promise<BusinessOrderProfitRow[]> {
  const orderIds = [...new Set(rows.map((row) => row.order_id))]
  if (orderIds.length === 0) return rows

  const shopMap = new Map<string, { shop_id: string | null; shop_name: string | null }>()
  for (let index = 0; index < orderIds.length; index += 100) {
    const batch = orderIds.slice(index, index + 100)
    const { data, error } = await supabase
      .from('business_orders')
      .select('id, shop_id, shop_name_snapshot')
      .in('id', batch)
    if (error) throw new Error(`利润核算店铺信息读取失败：${error.message}`)
    for (const order of (data ?? []) as {
      id: string
      shop_id: string | null
      shop_name_snapshot: string | null
    }[]) {
      shopMap.set(order.id, {
        shop_id: order.shop_id,
        shop_name: order.shop_name_snapshot,
      })
    }
  }

  return rows.map((row) => {
    const shop = shopMap.get(row.order_id)
    return {
      ...row,
      shop_id: shop?.shop_id ?? null,
      shop_name: row.shop_name ?? shop?.shop_name ?? null,
    }
  })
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
  const rows = await attachCommissionAttributions(
    supabase,
    await attachProfitProductDisplay(supabase, normalizeProfitRows(data)),
  )
  return attachShopIds(supabase, rows)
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
  const rows = await attachCommissionAttributions(
    supabase,
    await attachProfitProductDisplay(supabase, normalizeProfitRows(data)),
  )
  return options?.attachShopIds ? attachShopIds(supabase, rows) : rows
}