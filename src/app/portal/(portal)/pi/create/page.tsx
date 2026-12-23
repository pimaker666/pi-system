import { requirePortalCustomer } from '@/lib/portal/context'
import { PortalPiCreateClient, type PortalProductOption } from '@/components/portal/portal-pi-create-client'
import type { ProductGroup } from '@/types'

export default async function PortalPiCreatePage() {
  const { admin, customer, userId } = await requirePortalCustomer()

  const [productsResult, groupsResult, activeProfile, company] = await Promise.all([
    admin
      .from('products')
      .select('id, sku, name, description, specification, weight_g, unit, unit_price, currency, image_url, group_id')
      .eq('is_active', true)
      .eq('customer_visible', true)
      .order('name'),
    admin.from('product_groups').select('*').order('sort_order'),
    admin
      .from('company_profiles')
      .select('pi_currency, default_terms')
      .eq('is_active', true)
      .eq('created_by', userId)
      .limit(1)
      .maybeSingle(),
    admin.from('company_settings').select('pi_currency, default_terms').eq('id', 1).maybeSingle(),
  ])

  const products = ((productsResult.data ?? []) as PortalProductOption[]).map((p) => ({
    ...p,
    unit_price: Number(p.unit_price),
    weight_g: p.weight_g == null ? null : Number(p.weight_g),
  }))
  const activeCompanyProfile = activeProfile.data as
    | { pi_currency: 'USD' | 'CNY' | null; default_terms: string | null }
    | null
  const defaultCurrency =
    activeCompanyProfile?.pi_currency ?? company.data?.pi_currency ?? 'USD'
  const defaultTerms = activeCompanyProfile
    ? (activeCompanyProfile.default_terms ?? '')
    : (company.data?.default_terms ?? '')

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold">开具 Proforma Invoice</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          选择已开放的产品并填写数量，系统将按产品库价格自动核算并生成 PI。
        </p>
      </div>
      <PortalPiCreateClient
        products={products}
        groups={(groupsResult.data ?? []) as ProductGroup[]}
        customer={{
          name: customer.name,
          company: customer.company,
          email: customer.email,
          phone: customer.phone,
          country: customer.country,
          contact_person: customer.contact_person,
        }}
        defaultTerms={defaultTerms}
        defaultCurrency={defaultCurrency}
      />
    </div>
  )
}
