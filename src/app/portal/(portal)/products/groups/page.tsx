import Link from 'next/link'
import { ArrowLeft, Boxes } from 'lucide-react'
import { requirePortalCustomer } from '@/lib/portal/context'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import type { ProductGroup } from '@/types'

export default async function PortalProductGroupsPage() {
  const { admin } = await requirePortalCustomer()

  const [{ data: groupData }, { data: productData }] = await Promise.all([
    admin.from('product_groups').select('*').order('sort_order'),
    admin
      .from('products')
      .select('id, group_id')
      .eq('is_active', true)
      .eq('customer_visible', true),
  ])

  const groups = (groupData ?? []) as ProductGroup[]
  const openProducts = (productData ?? []) as Array<{ id: string; group_id: string | null }>
  const counts = new Map<string, number>()
  for (const row of openProducts) {
    if (row.group_id) counts.set(row.group_id, (counts.get(row.group_id) ?? 0) + 1)
  }
  const visibleGroups = groups.filter((g) => (counts.get(g.id) ?? 0) > 0)
  const uncategorized = openProducts.filter((row) => !row.group_id).length

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">产品品类</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            查看已对客户开放的产品分类与数量。
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link href="/portal/products">
            <ArrowLeft className="h-4 w-4" />
            返回产品库
          </Link>
        </Button>
      </div>

      {visibleGroups.length === 0 && uncategorized === 0 ? (
        <div className="rounded-lg border border-dashed bg-card p-12 text-center text-sm text-muted-foreground">
          <Boxes className="mx-auto mb-2 h-8 w-8 opacity-50" />
          暂无开放的品类
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visibleGroups.map((group) => (
            <Link key={group.id} href={`/portal/products?group=${group.id}`}>
              <Card className="h-full transition hover:border-primary/50 hover:shadow-sm">
                <CardHeader className="flex flex-row items-start justify-between space-y-0">
                  <CardTitle className="text-base">{group.name}</CardTitle>
                  <Badge variant="secondary">{counts.get(group.id) ?? 0} 个产品</Badge>
                </CardHeader>
                {group.description && (
                  <CardContent className="pt-0 text-sm text-muted-foreground">
                    {group.description}
                  </CardContent>
                )}
              </Card>
            </Link>
          ))}
          {uncategorized > 0 && (
            <Card className="h-full">
              <CardHeader className="flex flex-row items-start justify-between space-y-0">
                <CardTitle className="text-base">其他</CardTitle>
                <Badge variant="secondary">{uncategorized} 个产品</Badge>
              </CardHeader>
              <CardContent className="pt-0 text-sm text-muted-foreground">未归类的开放产品</CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  )
}
