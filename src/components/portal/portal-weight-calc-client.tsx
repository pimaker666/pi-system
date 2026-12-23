'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import {
  Download,
  Eraser,
  FileDown,
  ImageIcon,
  Save,
  Search,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  createPortalWeightCalc,
  deletePortalWeightCalc,
  getPortalPiItemsForWeight,
} from '@/lib/portal/actions'
import { toImageSrc } from '@/lib/supabase/image'
import { formatAmount, formatDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import type { ProductGroup, WeightCalcHistoryRow, WeightCalcLineItem } from '@/types'

interface PortalWeightProduct {
  id: string
  sku: string
  name: string
  image_url: string | null
  weight_g: number | null
  group_id: string | null
}

const ALL_GROUPS = '__all__'
const NO_GROUP = '__none__'

function gToKg(grams: number): string {
  return formatAmount(grams / 1000)
}

function fmtNum(n: number): string {
  return formatAmount(n)
}

export function PortalWeightCalcClient({
  products,
  groups,
  pis,
  history,
}: {
  products: PortalWeightProduct[]
  groups: ProductGroup[]
  pis: Array<{ id: string; pi_number: string; created_at: string }>
  history: WeightCalcHistoryRow[]
}) {
  const router = useRouter()
  const [items, setItems] = useState<WeightCalcLineItem[]>([])
  const [query, setQuery] = useState('')
  const [groupFilter, setGroupFilter] = useState(ALL_GROUPS)
  const [bulkQty, setBulkQty] = useState('')
  const [selectedPi, setSelectedPi] = useState('')
  const [importing, startImport] = useTransition()
  const [title, setTitle] = useState('')
  const [sourcePiId, setSourcePiId] = useState<string | null>(null)
  const [saving, startSave] = useTransition()
  const [saved, setSaved] = useState<{ id: string; calc_number: string } | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [, startDelete] = useTransition()

  const groupName = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return products
      .filter((p) => {
        const matchQuery = !q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)
        const matchGroup =
          groupFilter === ALL_GROUPS
            ? true
            : groupFilter === NO_GROUP
              ? !p.group_id
              : p.group_id === groupFilter
        return matchQuery && matchGroup
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [products, query, groupFilter])

  const has = (productId: string) => items.some((i) => i.product_id === productId)

  function addProduct(p: PortalWeightProduct) {
    if (has(p.id)) return
    setSaved(null)
    setItems((prev) => [
      ...prev,
      {
        product_id: p.id,
        sku: p.sku,
        name: p.name,
        image_url: p.image_url,
        weight_g: p.weight_g,
        quantity: null,
      },
    ])
  }

  function removeItem(productId: string) {
    setSaved(null)
    setItems((prev) => prev.filter((i) => i.product_id !== productId))
  }

  function setWeight(productId: string, value: string) {
    setSaved(null)
    setItems((prev) =>
      prev.map((item) =>
        item.product_id === productId
          ? { ...item, weight_g: value === '' ? null : Math.max(0, Number(value)) }
          : item,
      ),
    )
  }

  function setQuantity(productId: string, value: string) {
    setSaved(null)
    setItems((prev) =>
      prev.map((item) =>
        item.product_id === productId
          ? { ...item, quantity: value === '' ? null : Math.max(0, Math.floor(Number(value))) }
          : item,
      ),
    )
  }

  function applyBulkQty() {
    const normalized =
      bulkQty === '' || Number.isNaN(Number(bulkQty))
        ? null
        : Math.max(0, Math.floor(Number(bulkQty)))
    setSaved(null)
    setItems((prev) => prev.map((i) => ({ ...i, quantity: normalized })))
  }

  function clearAll() {
    setItems([])
    setSelectedPi('')
    setSourcePiId(null)
    setSaved(null)
    setTitle('')
  }

  function importPi() {
    if (!selectedPi) {
      toast.error('请先选择一张 PI')
      return
    }
    startImport(async () => {
      const result = await getPortalPiItemsForWeight(selectedPi)
      if (result.items.length === 0) {
        toast.error('该 PI 中没有当前开放的产品可导入')
        return
      }
      setItems(result.items)
      setSourcePiId(selectedPi)
      setSaved(null)
      const label = pis.find((p) => p.id === selectedPi)?.pi_number ?? ''
      if (label && !title.trim()) setTitle(label)
      if (result.skipped > 0) {
        toast.success(`已导入 ${result.items.length} 项，${result.skipped} 项已下架/未开放产品未导入`)
      } else {
        toast.success(`已从 ${label} 导入 ${result.items.length} 项产品`)
      }
    })
  }

  function saveCalc() {
    if (items.length === 0) {
      toast.error('请先添加产品')
      return
    }
    const invalid = items.find(
      (i) => i.quantity == null || !Number.isInteger(i.quantity) || i.quantity < 1,
    )
    if (invalid) {
      toast.error(`请填写「${invalid.name}」的有效数量（正整数）`)
      return
    }
    startSave(async () => {
      const result = await createPortalWeightCalc({
        title: title.trim() || null,
        source_pi_id: sourcePiId,
        items: items.map((i) => ({
          product_id: i.product_id,
          quantity: i.quantity ?? 0,
          weight_g: i.weight_g ?? null,
        })),
      })
      if (!result.ok || !result.id) {
        toast.error(result.error ?? '保存失败')
        return
      }
      setSaved({ id: result.id, calc_number: result.number ?? '' })
      toast.success(`已保存到计算历史：${result.number ?? ''}`)
      router.refresh()
    })
  }

  function confirmDelete() {
    if (!deletingId) return
    const target = deletingId
    startDelete(async () => {
      const result = await deletePortalWeightCalc(target)
      if (!result.ok) {
        toast.error(result.error ?? '删除失败')
        return
      }
      toast.success('计算单已删除')
      setDeletingId(null)
      if (saved?.id === target) setSaved(null)
      router.refresh()
    })
  }

  const totalQty = items.reduce((sum, i) => sum + (i.quantity ?? 0), 0)
  const totalWeightG = items.reduce((sum, i) => sum + (i.weight_g ?? 0) * (i.quantity ?? 0), 0)

  return (
    <div className="space-y-8">
      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-3 lg:col-span-2">
          <div className="rounded-md border bg-muted/40 p-3">
            <div className="mb-1.5 text-xs font-medium text-muted-foreground">
              从贵司已有 PI 导入（自动生成计算表）
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Select value={selectedPi} onValueChange={setSelectedPi}>
                <SelectTrigger className="flex-1">
                  <SelectValue placeholder="选择一张 PI" />
                </SelectTrigger>
                <SelectContent>
                  {pis.length === 0 ? (
                    <div className="px-2 py-1.5 text-sm text-muted-foreground">暂无有效 PI</div>
                  ) : (
                    pis.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.pi_number} · {formatDate(p.created_at)}
                      </SelectItem>
                    ))
                  )}
                </SelectContent>
              </Select>
              <Button variant="outline" className="shrink-0" onClick={importPi} disabled={importing}>
                <FileDown className="mr-1 h-4 w-4" />
                {importing ? '导入中…' : '导入 PI'}
              </Button>
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              仅导入当前仍开放的 PI 产品；克重取自 PI 快照或产品库，可手动修改（不会修改产品库）。
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="搜索产品名称或 SKU"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={groupFilter} onValueChange={setGroupFilter}>
              <SelectTrigger className="sm:w-36">
                <SelectValue placeholder="全部品类" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_GROUPS}>全部品类</SelectItem>
                <SelectItem value={NO_GROUP}>未分类</SelectItem>
                {groups.map((g) => (
                  <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="max-h-[520px] space-y-2 overflow-y-auto pr-1">
            {filtered.map((p) => {
              const selected = has(p.id)
              return (
                <div key={p.id} className="flex items-center gap-3 rounded-md border p-3">
                  <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded border bg-muted">
                    {p.image_url ? (
                      <Image src={toImageSrc(p.image_url)} alt={p.name} fill className="object-cover" sizes="44px" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                        <ImageIcon className="h-4 w-4" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{p.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {p.sku} · {p.weight_g != null ? `${p.weight_g} g` : '克重未填'}
                    </div>
                    {p.group_id && groupName.has(p.group_id) ? (
                      <Badge variant="outline" className="mt-1 text-[10px]">{groupName.get(p.group_id)}</Badge>
                    ) : (
                      <span className="text-[10px] text-muted-foreground">未分类</span>
                    )}
                  </div>
                  <Button size="sm" variant={selected ? 'secondary' : 'default'} disabled={selected} onClick={() => addProduct(p)}>
                    {selected ? '已加入' : '加入'}
                  </Button>
                </div>
              )
            })}
            {filtered.length === 0 && (
              <p className="rounded-md border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">
                没有匹配的开放产品
              </p>
            )}
          </div>
        </div>

        <div className="space-y-3 lg:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium">重量计算表</h2>
            <div className="flex items-center gap-2">
              {saved && (
                <Button size="sm" variant="outline" asChild>
                  <a href={`/api/weight-calc/${saved.id}/xlsx`}>
                    <Download className="mr-1 h-3.5 w-3.5" />
                    下载 Excel
                  </a>
                </Button>
              )}
              <Button size="sm" onClick={saveCalc} disabled={items.length === 0 || saving}>
                <Save className="mr-1 h-3.5 w-3.5" />
                {saving ? '保存中…' : '保存到历史'}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={title}
              placeholder="计算单标题（可选，如批次/名称）"
              onChange={(e) => { setTitle(e.target.value); setSaved(null) }}
              className="h-8 max-w-xs flex-1"
            />
            <Input
              type="number"
              min={0}
              value={bulkQty}
              placeholder="统一数量"
              onChange={(e) => setBulkQty(e.target.value)}
              className="h-8 w-28"
            />
            <Button size="sm" variant="outline" onClick={applyBulkQty} disabled={items.length === 0}>
              应用数量
            </Button>
            <Button size="sm" variant="ghost" onClick={clearAll} disabled={items.length === 0} className="text-muted-foreground">
              <Eraser className="mr-1 h-3.5 w-3.5" />
              清空
            </Button>
          </div>

          {items.length === 0 ? (
            <p className="rounded-md border border-dashed p-10 text-center text-sm text-muted-foreground">
              从左侧加入开放产品，或从贵司 PI 导入，自动生成重量计算表
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <Table className="table-fixed min-w-[640px]">
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10 text-center">#</TableHead>
                    <TableHead className="min-w-[9rem]">产品</TableHead>
                    <TableHead className="w-28 text-right">克重 (g)</TableHead>
                    <TableHead className="w-24 text-right">数量</TableHead>
                    <TableHead className="w-28 text-right">总重量 (KG)</TableHead>
                    <TableHead className="w-10" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item, index) => {
                    const lineG = (item.weight_g ?? 0) * (item.quantity ?? 0)
                    return (
                      <TableRow key={item.product_id}>
                        <TableCell className="text-center text-muted-foreground">{index + 1}</TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded border bg-muted">
                              {item.image_url ? (
                                <Image src={toImageSrc(item.image_url)} alt={item.name} fill className="object-cover" sizes="40px" />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                                  <ImageIcon className="h-4 w-4" />
                                </div>
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="truncate text-sm font-medium">{item.name}</div>
                              {item.sku && <div className="truncate text-xs text-muted-foreground">{item.sku}</div>}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <Input
                            type="number"
                            min={0}
                            step="0.001"
                            value={item.weight_g ?? ''}
                            placeholder="克重"
                            onChange={(e) => setWeight(item.product_id, e.target.value)}
                            className="h-8 text-right"
                          />
                        </TableCell>
                        <TableCell className="text-right">
                          <Input
                            type="number"
                            min={1}
                            step={1}
                            value={item.quantity ?? ''}
                            placeholder="数量"
                            onChange={(e) => setQuantity(item.product_id, e.target.value)}
                            className="h-8 text-right"
                          />
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">{gToKg(lineG)}</TableCell>
                        <TableCell>
                          <button
                            onClick={() => removeItem(item.product_id)}
                            className="text-muted-foreground hover:text-destructive"
                            title="移除"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                  <TableRow className="bg-muted/50 font-semibold">
                    <TableCell />
                    <TableCell className="text-right">合计</TableCell>
                    <TableCell />
                    <TableCell className="text-right tabular-nums">{fmtNum(totalQty)}</TableCell>
                    <TableCell className="text-right tabular-nums">{gToKg(totalWeightG)}</TableCell>
                    <TableCell />
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </div>

      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">计算历史</h2>
          <p className="text-sm text-muted-foreground">仅展示当前账号保存的克重计算单，可下载 Excel 或删除。</p>
        </div>
        {history.length === 0 ? (
          <p className="rounded-md border border-dashed bg-card p-8 text-center text-sm text-muted-foreground">
            还没有保存的克重计算单
          </p>
        ) : (
          <div className="overflow-x-auto rounded-md border bg-card">
            <Table className="min-w-[620px]">
              <TableHeader>
                <TableRow>
                  <TableHead>编号</TableHead>
                  <TableHead>标题</TableHead>
                  <TableHead className="text-right">总数量</TableHead>
                  <TableHead className="text-right">总重量 (KG)</TableHead>
                  <TableHead>创建时间</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-medium">{row.calc_number}</TableCell>
                    <TableCell className="text-muted-foreground">{row.title || '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtNum(Number(row.total_quantity))}</TableCell>
                    <TableCell className="text-right tabular-nums">{gToKg(Number(row.total_weight_g))}</TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(row.created_at)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="icon" className="h-8 w-8" title="下载 Excel" asChild>
                          <a href={`/api/weight-calc/${row.id}/xlsx`}><Download className="h-4 w-4" /></a>
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive"
                          title="删除"
                          onClick={() => setDeletingId(row.id)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <AlertDialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除克重计算单？</AlertDialogTitle>
            <AlertDialogDescription>删除后不可恢复，明细将一并删除。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); confirmDelete() }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
