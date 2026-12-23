import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { BusinessOrderForm } from '@/components/finance/business-order-form'
import { Button } from '@/components/ui/button'
import { requireApproved } from '@/lib/auth'
import { fetchDailyOrderOptions } from '@/lib/daily-orders-server'
import { createClient } from '@/lib/supabase/server'
import { fetchCollaboratingCustomerIds, ownedOrCollaboratingFilter } from '@/lib/customer-collaboration'
import type {
  Customer,
  CustomerGroup,
  Product,
  ProductFinancialLabelView,
  ProductGroup,
} from '@/types'

export default async function NewBusinessOrderPage() {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    redirect('/finance/daily-orders')
  }

  const supabase = await createClient()
  const customersQuery = supabase
    .from('customers')
    .select('*')
    .is('deleted_at', null)
    .is('merged_into_id', null)
    .eq('pool_status', 'private')
  const collaboratingIds = ['admin', 'finance'].includes(profile.role)
    ? []
    : await fetchCollaboratingCustomerIds(supabase, profile.id)
  const [customersResult, customerGroupsResult, productsResult, productGroupsResult, financialsResult, dailyOptions] =
    await Promise.all([
      ['admin', 'finance'].includes(profile.role)
        ? customersQuery.order('name')
        : customersQuery.or(ownedOrCollaboratingFilter(profile.id, collaboratingIds)).order('name'),
      supabase.from('customer_groups').select('*').order('name'),
      supabase.from('products').select('*').order('name'),
      supabase.from('product_groups').select('*').order('sort_order'),
      supabase.from('product_financial_labels').select('product_id, financial_number, product_name'),
      fetchDailyOrderOptions(supabase),
    ])

  const error =
    customersResult.error ||
    customerGroupsResult.error ||
    productsResult.error ||
    productGroupsResult.error
  if (error) throw new Error(`订单基础数据读取失败：${error.message}`)

  const financials = (financialsResult.data ?? []) as ProductFinancialLabelView[]
  const financialByProductId = new Map(financials.map((item) => [item.product_id, item]))
  const products = ((productsResult.data ?? []) as Product[]).map((product) => ({
    ...product,
    financial_number: financialByProductId.get(product.id)?.financial_number ?? null,
    financial_product_name: financialByProductId.get(product.id)?.product_name ?? null,
  }))

  return (
    <div className="space-y-6">
      <section className="rounded-xl border bg-card p-5 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="flex items-start gap-3">
          <Button asChild variant="ghost" size="icon" className="h-8 w-8 shrink-0">
            <Link href="/finance/daily-orders"><ArrowLeft className="h-4 w-4" /></Link>
          </Button>
          <div className="min-w-0">
            <div className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
              业务订单
            </div>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">新建业务订单</h1>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
              先创建订单草稿，再登记每笔收款及截图凭证。
            </p>
          </div>
        </div>
      </section>
      <BusinessOrderForm
        profile={profile}
        customers={(customersResult.data ?? []) as Customer[]}
        customerGroups={(customerGroupsResult.data ?? []) as CustomerGroup[]}
        productGroups={(productGroupsResult.data ?? []) as ProductGroup[]}
        products={products}
        shops={dailyOptions.shops}
        salespeople={dailyOptions.salespeople}
        paymentAccounts={dailyOptions.paymentAccounts}
      />
    </div>
  )
}
