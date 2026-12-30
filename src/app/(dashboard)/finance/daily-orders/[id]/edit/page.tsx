import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { BusinessOrderForm } from '@/components/finance/business-order-form'
import { Button } from '@/components/ui/button'
import { getBusinessOrderEditConstraints } from '@/lib/actions/business-orders'
import { requireApproved } from '@/lib/auth'
import { fetchDailyOrderOptions } from '@/lib/daily-orders-server'
import { createClient } from '@/lib/supabase/server'
import { fetchCollaboratingCustomerIds, ownedOrCollaboratingFilter } from '@/lib/customer-collaboration'
import type {
  BusinessOrderWithDetails,
  Customer,
  CustomerGroup,
  Product,
  ProductFinancialLabelView,
  ProductGroup,
} from '@/types'

export default async function EditBusinessOrderPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const profile = await requireApproved()
  const supabase = await createClient()

  const { data, error } = await supabase
    .from('business_orders')
    .select(
      '*, business_order_items(*), business_order_payments(*), business_order_attachments(*)',
    )
    .eq('id', id)
    .eq('business_order_attachments.status', 'active')
    .single()

  if (error || !data) notFound()
  const order = data as BusinessOrderWithDetails & {
    closed_at?: string | null
    voided_at?: string | null
  }
  const constraintsResult = await getBusinessOrderEditConstraints(id)
  if (!constraintsResult.ok || !constraintsResult.data) {
    throw new Error(constraintsResult.error ?? '订单编辑约束读取失败')
  }
  const canEdit =
    constraintsResult.data.can_edit_order &&
    (profile.role === 'admin' ||
      profile.role === 'finance' ||
      ((profile.role === 'sales' || profile.role === 'supervisor') &&
        order.salesperson_id === profile.id))
  const canInspectLocked =
    (profile.role === 'admin' || profile.role === 'finance') &&
    (order.status === 'completed' || Boolean(order.closed_at) || Boolean(order.voided_at))
  if (!canEdit && !canInspectLocked) redirect(`/finance/daily-orders/${id}`)

  const collaboratingIds =
    profile.role === 'admin' || profile.role === 'finance'
      ? []
      : await fetchCollaboratingCustomerIds(supabase, profile.id)
  const [
    customersResult,
    customerGroupsResult,
    productsResult,
    productGroupsResult,
    financialsResult,
    dailyOptions,
  ] = await Promise.all([
    profile.role === 'finance'
      ? Promise.resolve({ data: [] as Customer[], error: null })
      : profile.role === 'admin'
        ? supabase.from('customers').select('*').is('deleted_at', null).is('merged_into_id', null).eq('pool_status', 'private').order('name')
        : supabase.from('customers').select('*').is('deleted_at', null).is('merged_into_id', null).eq('pool_status', 'private').or(ownedOrCollaboratingFilter(profile.id, collaboratingIds)).order('name'),
    profile.role === 'finance'
      ? Promise.resolve({ data: [] as CustomerGroup[], error: null })
      : supabase.from('customer_groups').select('*').order('name'),
    supabase.from('products').select('*').order('name'),
    supabase.from('product_groups').select('*').order('sort_order'),
    supabase.from('product_financial_labels').select('product_id, financial_number, product_name'),
    fetchDailyOrderOptions(supabase),
  ])

  const loadError =
    customersResult.error ||
    customerGroupsResult.error ||
    productsResult.error ||
    productGroupsResult.error
  if (loadError) throw new Error(`订单基础数据读取失败：${loadError.message}`)

  const financials = (financialsResult.data ?? []) as ProductFinancialLabelView[]
  const financialByProductId = new Map(financials.map((item) => [item.product_id, item]))
  const products = ((productsResult.data ?? []) as Product[]).map((product) => ({
    ...product,
    financial_number: financialByProductId.get(product.id)?.financial_number ?? null,
    financial_product_name: financialByProductId.get(product.id)?.product_name ?? null,
  }))

  const customers = [...((customersResult.data ?? []) as Customer[])]
  if (order.customer_id && !customers.some((customer) => customer.id === order.customer_id)) {
    customers.push({
      id: order.customer_id,
      ...order.customer_snapshot,
      brand_name: null,
      logo_url: null,
      logo_urls: [],
      remarks: null,
      group_id: null,
      acquisition_shop_id: null,
      created_by: order.salesperson_id,
      pool_status: 'private',
      public_released_at: null,
      public_released_by: null,
      public_release_source: null,
      public_released_from_user_id: null,
      public_released_from_name: null,
      public_release_reason: null,
      created_at: order.created_at,
      updated_at: order.updated_at,
      deleted_at: null,
      deleted_by: null,
      merged_into_id: null,
      merged_at: null,
      merged_by: null,
    })
  }

  const shops = [...dailyOptions.shops]
  if (order.shop_id && !shops.some((shop) => shop.id === order.shop_id)) {
    shops.push({
      id: order.shop_id,
      name: order.shop_name_snapshot ?? '已停用店铺',
      group_id: order.shop_group_id,
      is_active: false,
      default_currency: order.currency,
      commission_mode: null,
      created_by: null,
      created_at: order.created_at,
      updated_at: order.updated_at,
      salespersonIds: order.salesperson_id ? [order.salesperson_id] : [],
    })
  } else if (order.shop_id && order.salesperson_id) {
    const currentShop = shops.find((shop) => shop.id === order.shop_id)
    if (currentShop && !currentShop.salespersonIds.includes(order.salesperson_id)) {
      currentShop.salespersonIds = [...currentShop.salespersonIds, order.salesperson_id]
    }
  }

  const salespeople = [...dailyOptions.salespeople]
  if (order.salesperson_id && !salespeople.some((person) => person.id === order.salesperson_id)) {
    salespeople.push({
      id: order.salesperson_id,
      full_name: order.salesperson_name_snapshot,
      email: '',
      chinese_name: order.salesperson_name_snapshot,
    })
  }

  return (
    <div className="space-y-6">
      <section className="rounded-xl border bg-card p-5 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="flex items-start gap-3">
          <Button asChild variant="ghost" size="icon" className="h-8 w-8 shrink-0">
            <Link href={`/finance/daily-orders/${id}`}><ArrowLeft className="h-4 w-4" /></Link>
          </Button>
          <div className="min-w-0">
            <div className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
              业务订单
            </div>
            <h1 className="mt-2 text-2xl font-semibold tracking-tight">编辑 {order.order_number}</h1>
            <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
              {order.status === 'completed' || order.closed_at || order.voided_at
                ? '订单已锁定；此页仅用于查看数据库返回的编辑约束。'
                : '有有效收款分摊或发货事实的明细会按数据库规则限制修改。'}
            </p>
          </div>
        </div>
      </section>
      <BusinessOrderForm
        profile={profile}
        customers={customers}
        customerGroups={(customerGroupsResult.data ?? []) as CustomerGroup[]}
        productGroups={(productGroupsResult.data ?? []) as ProductGroup[]}
        products={products}
        shops={shops}
        salespeople={salespeople}
        paymentAccounts={dailyOptions.paymentAccounts}
        initialOrder={order}
        editConstraints={constraintsResult.data}
      />
    </div>
  )
}
