import { requirePortalCustomer } from '@/lib/portal/context'
import { PortalWeightCalcClient } from '@/components/portal/portal-weight-calc-client'
import type { ProductGroup, WeightCalcHistoryRow } from '@/types'

export default async function PortalWeightCalcPage() {
  const { admin, customerId, userId } = await requirePortalCustomer()

  const [productsResult, groupsResult, pisResult, historyResult] = await Promise.all([
    admin
      .from('products')
      .select('id, sku, name, image_url, weight_g, group_id')
      .eq('is_active', true)
      .eq('customer_visible', true)
      .order('name'),
    admin.from('product_groups').select('*').order('sort_order'),
    admin
      .from('proforma_invoices')
      .select('id, pi_number, created_at')
      .eq('customer_id', customerId)
      .is('deleted_at', null)
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .limit(200),
    admin
      .from('weight_calculations')
      .select('id, calc_number, title, total_quantity, total_weight_g, created_by, creator_display_name_snapshot, created_at')
      .eq('created_by', userId)
      .order('created_at', { ascending: false })
      .limit(200),
  ])

  const products = ((productsResult.data ?? []) as Array<{
    id: string
    sku: string
    name: string
    image_url: string | null
    weight_g: number | string | null
    group_id: string | null
  }>).map((p) => ({
    ...p,
    weight_g: p.weight_g == null ? null : Number(p.weight_g),
  }))

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">计算重量</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          从开放产品或贵司已有 PI 导入产品，按克重与数量计算总重量（单位 KG），并保存到贵司计算历史。
        </p>
      </div>
      <PortalWeightCalcClient
        products={products}
        groups={(groupsResult.data ?? []) as ProductGroup[]}
        pis={(pisResult.data ?? []) as Array<{ id: string; pi_number: string; created_at: string }>}
        history={(historyResult.data ?? []) as WeightCalcHistoryRow[]}
      />
    </div>
  )
}
