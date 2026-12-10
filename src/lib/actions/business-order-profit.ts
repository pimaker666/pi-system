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
