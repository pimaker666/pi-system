import { notFound } from 'next/navigation'
import { requireProfile } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { ProductForm } from '@/components/products/product-form'
import type { Product, ProductGroup } from '@/types'

export default async function EditProductPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{
    q?: string | string[]
    group?: string | string[]
    financialNumber?: string | string[]
  }>
}) {
  await requireProfile()
  const { id } = await params
  const filters = await searchParams
  const listParams = new URLSearchParams()
  for (const key of ['q', 'group', 'financialNumber'] as const) {
    const raw = filters[key]
    const value = Array.isArray(raw) ? raw[0] : raw
    if (value) listParams.set(key, value)
  }
  const listQuery = listParams.toString()
  const returnHref = listQuery ? `/products?${listQuery}` : '/products'
  const supabase = await createClient()

  const [{ data }, { data: groupData }] = await Promise.all([
    supabase.from('products').select('*').eq('id', id).single(),
    supabase.from('product_groups').select('*').order('sort_order'),
  ])
  if (!data) notFound()

  const groups = (groupData ?? []) as ProductGroup[]

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">编辑产品</h1>
      <ProductForm product={data as Product} groups={groups} returnHref={returnHref} />
    </div>
  )
}
