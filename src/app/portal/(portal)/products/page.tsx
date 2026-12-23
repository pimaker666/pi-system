import Image from 'next/image'
import Link from 'next/link'
import { Boxes, PackageSearch, Search, Weight } from 'lucide-react'
import { requirePortalCustomer } from '@/lib/portal/context'
import { toImageSrc } from '@/lib/supabase/image'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { formatCurrency } from '@/lib/utils'
import type { ProductGroup } from '@/types'

interface PortalProductRow {
  id: string
  sku: string
  name: string
  description: string | null
  specification: string | null
  weight_g: number | null
  unit: string
  unit_price: number
  currency: string
  image_url: string | null
  group_id: string | null
}

export default async function PortalProductsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; group?: string }>
}) {
  const { q, group } = await searchParams
  const { admin, customerId } = await requirePortalCustomer()

  let query = admin
    .from('products')
    .select('id, sku, name, description, specification, weight_g, unit, unit_price, currency, image_url, group_id')
    .eq('is_active', true)
    .eq('customer_visible', true)
    .order('name')
  if (group === '__none__') query = query.is('group_id', null)
  else if (group) query = query.eq('group_id', group)

  const [{ data }, { data: groupData }] = await Promise.all([
    query,
    admin.from('product_groups').select('*').order('sort_order'),
  ])

  let products = (data ?? []) as PortalProductRow[]
  if (q?.trim()) {
    const term = q.trim().toLowerCase()
    products = products.filter(
      (p) =>
        p.name.toLowerCase().includes(term) ||
        p.sku.toLowerCase().includes(term) ||
        (p.specification ?? '').toLowerCase().includes(term),
    )
  }
  const groups = (groupData ?? []) as ProductGroup[]
  const groupName = new Map(groups.map((g) => [g.id, g.name]))

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">产品库</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            展示贵司可选购的开放产品，价格以下单时系统确认为准。
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href="/portal/products/groups">
            <Boxes className="h-4 w-4" />
            查看产品品类
          </Link>
        </Button>
      </div>

      <form className="flex flex-wrap gap-2" action="/portal/products">
        <div className="relative min-w-[220px] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input name="q" defaultValue={q ?? ''} placeholder="搜索产品名称、SKU 或规格…" className="pl-9" />
        </div>
        {group && <input type="hidden" name="group" value={group} />}
        <Button type="submit" variant="outline">搜索</Button>
        {(q || group) && (
          <Button asChild variant="ghost">
            <Link href="/portal/products">清除筛选</Link>
          </Button>
        )}
      </form>

      <div className="flex flex-wrap gap-1.5">
        <Link
          href={q ? `/portal/products?q=${encodeURIComponent(q)}` : '/portal/products'}
          className={`rounded-full border px-3 py-1 text-xs ${!group ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground'}`}
        >
          全部品类
        </Link>
        {groups.map((g) => {
          const params = new URLSearchParams()
          if (q) params.set('q', q)
          params.set('group', g.id)
          return (
            <Link
              key={g.id}
              href={`/portal/products?${params.toString()}`}
              className={`rounded-full border px-3 py-1 text-xs ${group === g.id ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground'}`}
            >
              {g.name}
            </Link>
          )
        })}
      </div>

      {products.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-card p-12 text-center text-sm text-muted-foreground">
          <PackageSearch className="mx-auto mb-2 h-8 w-8 opacity-50" />
          暂无符合条件的开放产品
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {products.map((p) => (
            <Card key={p.id} className="overflow-hidden">
              <div className="relative aspect-[4/3] w-full bg-muted">
                {p.image_url ? (
                  <Image
                    src={toImageSrc(p.image_url)}
                    alt={p.name}
                    fill
                    className="object-cover"
                    sizes="(min-width: 1280px) 33vw, (min-width: 640px) 50vw, 100vw"
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-muted-foreground">
                    <PackageSearch className="h-8 w-8" />
                  </div>
                )}
              </div>
              <CardContent className="space-y-2 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="line-clamp-2 font-medium leading-snug">{p.name}</h3>
                    <p className="mt-0.5 font-mono text-xs text-muted-foreground">{p.sku}</p>
                  </div>
                  {p.group_id && groupName.has(p.group_id) && (
                    <Badge variant="outline" className="shrink-0">{groupName.get(p.group_id)}</Badge>
                  )}
                </div>
                {p.specification && (
                  <p className="text-sm text-muted-foreground">规格：{p.specification}</p>
                )}
                {p.description && (
                  <p className="line-clamp-2 text-xs text-muted-foreground">{p.description}</p>
                )}
                <div className="flex items-center justify-between gap-2 border-t pt-2">
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Weight className="h-3.5 w-3.5" />
                    {p.weight_g != null ? `${Number(p.weight_g)} g` : '—'}
                  </span>
                  <span className="text-right text-sm font-semibold">
                    {formatCurrency(Number(p.unit_price), p.currency)} / {p.unit}
                  </span>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
