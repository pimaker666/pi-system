import Link from 'next/link'
import { FilePlus2, FileText, Search } from 'lucide-react'
import { requirePortalCustomer } from '@/lib/portal/context'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { formatCurrency, formatDate } from '@/lib/utils'

interface PortalPiRow {
  id: string
  pi_number: string
  currency: string
  total: number
  status: 'active' | 'void'
  source: string
  created_at: string
}

export default async function PortalPiHistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>
}) {
  const { q } = await searchParams
  const { admin, customerId } = await requirePortalCustomer()

  let query = admin
    .from('proforma_invoices')
    .select('id, pi_number, currency, total, status, source, created_at')
    .eq('customer_id', customerId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(200)
  if (q?.trim()) query = query.ilike('pi_number', `%${q.trim()}%`)

  const { data } = await query
  const rows = (data ?? []) as PortalPiRow[]

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">PI 历史</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            查看贵司名下全部 PI（含业务员代为开具与自助开具），仅支持查看、打印与下载。
          </p>
        </div>
        <Button asChild>
          <Link href="/portal/pi/create">
            <FilePlus2 className="h-4 w-4" />
            开具 PI
          </Link>
        </Button>
      </div>

      <form className="flex gap-2" action="/portal/pi/history">
        <div className="relative max-w-xs flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input name="q" defaultValue={q ?? ''} placeholder="按 PI 编号搜索…" className="pl-9" />
        </div>
        <Button type="submit" variant="outline">搜索</Button>
        {q && (
          <Button asChild variant="ghost">
            <Link href="/portal/pi/history">清除</Link>
          </Button>
        )}
      </form>

      {rows.length === 0 ? (
        <div className="rounded-lg border border-dashed bg-card p-12 text-center text-sm text-muted-foreground">
          <FileText className="mx-auto mb-2 h-8 w-8 opacity-50" />
          暂无 PI 记录
        </div>
      ) : (
        <>
          <div className="hidden overflow-hidden rounded-lg border bg-card md:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>PI 编号</TableHead>
                  <TableHead>开具时间</TableHead>
                  <TableHead>来源</TableHead>
                  <TableHead className="text-right">金额</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-medium">{row.pi_number}</TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(row.created_at, true)}</TableCell>
                    <TableCell>
                      <Badge variant="outline">
                        {row.source === 'customer_portal' ? '自助开具' : '业务员开具'}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCurrency(Number(row.total), row.currency)}
                    </TableCell>
                    <TableCell>
                      {row.status === 'void' ? (
                        <Badge variant="destructive">已作废</Badge>
                      ) : (
                        <Badge variant="success">有效</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/portal/pi/${row.id}`}>查看</Link>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="space-y-3 md:hidden">
            {rows.map((row) => (
              <Card key={row.id}>
                <CardContent className="space-y-2 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{row.pi_number}</span>
                    {row.status === 'void' ? (
                      <Badge variant="destructive">已作废</Badge>
                    ) : (
                      <Badge variant="success">有效</Badge>
                    )}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {formatDate(row.created_at, true)} · {row.source === 'customer_portal' ? '自助开具' : '业务员开具'}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{formatCurrency(Number(row.total), row.currency)}</span>
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/portal/pi/${row.id}`}>查看</Link>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
