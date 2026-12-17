'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireFinanceAccess, requireFinancePage } from '@/lib/auth'
import {
  queryBusinessOrderProfitRows,
  queryBusinessOrderProfitRowsFiltered,
  type BusinessOrderProfitRow,
} from '@/lib/business-order-profit-query'
import { createClient } from '@/lib/supabase/server'

export type { BusinessOrderProfitRow }

export async function getBusinessOrderProfitRows(input: {
  period?: string
  salespersonIds?: string[]
  shopIds?: string[]
}): Promise<BusinessOrderProfitRow[]> {
  await requireFinancePage('profit')
  const supabase = await createClient()
  return queryBusinessOrderProfitRows(supabase, input)
}

/** 利润年度看板：一次取回选中月份（可能不连续）并补齐 shop_id。 */
export async function getBusinessOrderProfitRowsForRange(input: {
  periods: string[]
}): Promise<BusinessOrderProfitRow[]> {
  await requireFinancePage('profit')
  const periods = [...new Set(input.periods.filter((period) => /^\d{4}-\d{2}$/.test(period)))]
    .sort()
    .slice(0, 24)
  if (periods.length === 0) return []
  const supabase = await createClient()
  const rows = await queryBusinessOrderProfitRowsFiltered(
    supabase,
    {
      dateFrom: periods[0],
      dateTo: periods[periods.length - 1],
    },
    { attachShopIds: true },
  )
  const allowed = new Set(periods)
  return rows.filter((row) => allowed.has(row.profit_period))
}

/** 客户利润分析：沿用利润年度看板口径，额外带上订单客户信息。 */
export async function getCustomerProfitRowsForRange(input: {
  periods: string[]
}): Promise<BusinessOrderProfitRow[]> {
  await requireFinancePage('profit')
  const periods = [...new Set(input.periods.filter((period) => /^\d{4}-\d{2}$/.test(period)))]
    .sort()
    .slice(0, 24)
  if (periods.length === 0) return []
  const supabase = await createClient()
  const rows = await queryBusinessOrderProfitRowsFiltered(
    supabase,
    {
      dateFrom: periods[0],
      dateTo: periods[periods.length - 1],
    },
    { attachShopIds: true, attachCustomerInfo: true, attachCustomerCountry: true },
  )
  const allowed = new Set(periods)
  return rows.filter((row) => allowed.has(row.profit_period))
}

/** 产品品类利润：沿用利润年度看板口径，额外带上商品行的产品品类（产品分组）。 */
export async function getProductProfitRowsForRange(input: {
  periods: string[]
}): Promise<BusinessOrderProfitRow[]> {
  await requireFinancePage('profit')
  const periods = [...new Set(input.periods.filter((period) => /^\d{4}-\d{2}$/.test(period)))]
    .sort()
    .slice(0, 24)
  if (periods.length === 0) return []
  const supabase = await createClient()
  const rows = await queryBusinessOrderProfitRowsFiltered(
    supabase,
    {
      dateFrom: periods[0],
      dateTo: periods[periods.length - 1],
    },
    { attachShopIds: true, attachProductGroups: true },
  )
  const allowed = new Set(periods)
  return rows.filter((row) => allowed.has(row.profit_period))
}

export async function getBusinessOrderProfitRowsForPerformance(input: {
  dateFrom?: string
  dateTo?: string
  salespersonIds?: string[]
  shopIds?: string[]
  productGroupIds?: string[]
  shippingCategories?: string[]
}): Promise<BusinessOrderProfitRow[]> {
  await requireFinanceAccess()
  const supabase = await createClient()
  return queryBusinessOrderProfitRowsFiltered(supabase, input)
}

const feeSchema = z.object({
  businessOrderId: z.string().uuid(),
  feeAmount: z.coerce.number().min(0).max(999999999999),
})

export async function saveBusinessOrderProfitFee(input: {
  businessOrderId: string
  feeAmount: number
}) {
  const profile = await requireFinanceAccess()
  const parsed = feeSchema.safeParse(input)
  if (!parsed.success) return { ok: false, error: '手续费金额无效' }
  const supabase = await createClient()
  const { error } = await supabase.from('finance_business_order_profit_fees').upsert({
    business_order_id: parsed.data.businessOrderId,
    fee_amount: parsed.data.feeAmount,
    updated_by: profile.id,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/finance/profit')
  revalidatePath('/finance/performance')
  return { ok: true }
}
