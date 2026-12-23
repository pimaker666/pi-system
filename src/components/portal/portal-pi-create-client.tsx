'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import Image from 'next/image'
import { FilePlus2, ImageIcon, Loader2, Plus, Search, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { createPortalPi } from '@/lib/portal/actions'
import { toImageSrc } from '@/lib/supabase/image'
import { formatCurrency } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { ProductGroup } from '@/types'

export interface PortalProductOption {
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

const ALL_GROUPS = '__all__'

const SHIPPING_METHOD_PRESETS = [
  'Sea transportation, 22~40 days',
  'land transportation, 20~28 days',
  'air transportation, 10~14 days',
  'Transportation within China, 7days',
] as const

function normalizeInput(value: string): number {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

export function PortalPiCreateClient({
  products,
  groups,
  customer,
  defaultTerms,
  defaultCurrency,
}: {
  products: PortalProductOption[]
  groups: ProductGroup[]
  customer: {
    name: string
    company: string | null
    email: string | null
    phone: string | null
    country: string | null
    contact_person: string | null
  }
  defaultTerms: string
  defaultCurrency: string
}) {
  const router = useRouter()
  const currencies = useMemo(
    () => Array.from(new Set(products.map((p) => p.currency))).sort(),
    [products],
  )
  const initialCurrency = currencies.includes(defaultCurrency)
    ? defaultCurrency
    : currencies[0] ?? defaultCurrency

  const [currency, setCurrency] = useState(initialCurrency)
  const [query, setQuery] = useState('')
  const [groupFilter, setGroupFilter] = useState(ALL_GROUPS)
  const [cart, setCart] = useState<Record<string, number>>({})
  const [taxRate, setTaxRate] = useState('0')
  const [shippingFee, setShippingFee] = useState('0')
  const [discount, setDiscount] = useState('0')
  const [shippingMethod, setShippingMethod] = useState('')
  const [notes, setNotes] = useState('')
  const [terms, setTerms] = useState(defaultTerms)
  const [showSpecification, setShowSpecification] = useState(true)
  const [showWeight, setShowWeight] = useState(false)
  const [pending, startTransition] = useTransition()

  const groupName = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups])
  const availableGroups = useMemo(
    () =>
      groups.filter((group) =>
        products.some((p) => p.currency === currency && p.group_id === group.id),
      ),
    [groups, products, currency],
  )

  const filteredProducts = useMemo(() => {
    const term = query.trim().toLowerCase()
    return products.filter((p) => {
      if (p.currency !== currency) return false
      if (groupFilter !== ALL_GROUPS && p.group_id !== groupFilter) return false
      if (!term) return true
      return (
        p.name.toLowerCase().includes(term) ||
        p.sku.toLowerCase().includes(term) ||
        (p.specification ?? '').toLowerCase().includes(term)
      )
    })
  }, [products, currency, groupFilter, query])

  const lines = useMemo(
    () =>
      Object.entries(cart)
        .map(([productId, quantity]) => {
          const product = products.find((p) => p.id === productId)
          return product ? { product, quantity } : null
        })
        .filter((line): line is { product: PortalProductOption; quantity: number } => Boolean(line)),
    [cart, products],
  )

  const subtotal = lines.reduce((sum, line) => sum + line.product.unit_price * line.quantity, 0)
  const discountValue = Math.min(normalizeInput(discount), subtotal)
  const taxable = subtotal - discountValue
  const taxValue = taxable * normalizeInput(taxRate) / 100
  const shippingValue = normalizeInput(shippingFee)
  const total = taxable + taxValue + shippingValue
  const totalQuantity = lines.reduce((sum, line) => sum + line.quantity, 0)

  function changeCurrency(next: string) {
    if (next === currency) return
    setCurrency(next)
    setCart({})
    setGroupFilter(ALL_GROUPS)
  }

  function addProduct(product: PortalProductOption) {
    setCart((prev) => (prev[product.id] ? prev : { ...prev, [product.id]: 1 }))
  }

  function setQuantity(productId: string, value: string) {
    const raw = Math.floor(Number(value))
    setCart((prev) => {
      if (!prev[productId]) return prev
      const nextQty = Number.isFinite(raw) ? Math.min(1_000_000, Math.max(1, raw)) : 1
      return { ...prev, [productId]: nextQty }
    })
  }

  function removeLine(productId: string) {
    setCart((prev) => {
      const next = { ...prev }
      delete next[productId]
      return next
    })
  }

  function submit() {
    if (lines.length === 0) {
      toast.error('请至少添加一个产品')
      return
    }
    const invalid = lines.find((line) => !Number.isInteger(line.quantity) || line.quantity < 1)
    if (invalid) {
      toast.error(`请填写「${invalid.product.name}」的有效数量`)
      return
    }
    startTransition(async () => {
      const result = await createPortalPi({
        currency,
        items: lines.map((line) => ({ product_id: line.product.id, quantity: line.quantity })),
        tax_rate: normalizeInput(taxRate),
        shipping_fee: normalizeInput(shippingFee),
        discount: normalizeInput(discount),
        notes: notes.trim() || null,
        terms: terms.trim() || null,
        shipping_method: shippingMethod.trim() || null,
        show_specification: showSpecification,
        show_weight: showWeight,
      })
      if (!result.ok || !result.id) {
        toast.error(result.error ?? '生成失败')
        return
      }
      toast.success(`PI ${result.number ?? ''} 已生成`)
      setCart({})
      router.push(`/portal/pi/${result.id}`)
    })
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">客户信息</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <div><span className="text-muted-foreground">客户：</span>{customer.name}</div>
          {customer.company && <div><span className="text-muted-foreground">公司：</span>{customer.company}</div>}
          {customer.contact_person && <div><span className="text-muted-foreground">联系人：</span>{customer.contact_person}</div>}
          {customer.email && <div><span className="text-muted-foreground">邮箱：</span>{customer.email}</div>}
          {customer.phone && <div><span className="text-muted-foreground">电话：</span>{customer.phone}</div>}
          {customer.country && <div><span className="text-muted-foreground">国家：</span>{customer.country}</div>}
          <p className="mt-2 text-xs text-muted-foreground sm:col-span-2">
            PI 将以此客户资料自动生成，如需更新请联系对接业务员。
          </p>
        </CardContent>
      </Card>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)] lg:items-start">
        <Card className="lg:sticky lg:top-20">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">选择产品</CardTitle>
              <div className="flex items-center gap-2">
                <Label htmlFor="portal-pi-currency" className="text-xs text-muted-foreground">币种</Label>
                <Select value={currency} onValueChange={changeCurrency}>
                  <SelectTrigger id="portal-pi-currency" className="h-8 w-24">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(currencies.length > 0 ? currencies : [currency]).map((c) => (
                      <SelectItem key={c} value={c}>{c}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索产品名称、SKU 或规格"
                  className="pl-9"
                />
              </div>
              <Select value={groupFilter} onValueChange={setGroupFilter}>
                <SelectTrigger className="w-32">
                  <SelectValue placeholder="全部品类" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_GROUPS}>全部品类</SelectItem>
                  {availableGroups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="max-h-[520px] space-y-2 overflow-y-auto pr-1">
              {filteredProducts.map((p) => {
                const selected = Boolean(cart[p.id])
                return (
                  <div key={p.id} className="flex items-center gap-3 rounded-md border p-2.5">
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
                        {p.sku}
                        {p.specification ? ` · ${p.specification}` : ''}
                        {p.weight_g != null ? ` · ${p.weight_g} g` : ''}
                      </div>
                      <div className="mt-0.5 text-xs font-medium">
                        {formatCurrency(p.unit_price, p.currency)} / {p.unit}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant={selected ? 'secondary' : 'default'}
                      disabled={selected}
                      onClick={() => addProduct(p)}
                    >
                      {selected ? '已加入' : <><Plus className="h-3.5 w-3.5" />加入</>}
                    </Button>
                  </div>
                )
              })}
              {filteredProducts.length === 0 && (
                <p className="rounded-md border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">
                  当前币种下暂无符合条件的开放产品
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">已选产品（{lines.length}）</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {lines.length === 0 ? (
                <p className="rounded-md border border-dashed px-3 py-8 text-center text-sm text-muted-foreground">
                  从左侧产品库中添加产品
                </p>
              ) : (
                lines.map((line) => (
                  <div key={line.product.id} className="flex flex-wrap items-center gap-3 rounded-md border p-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{line.product.name}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span>{line.product.sku}</span>
                        {line.product.group_id && groupName.has(line.product.group_id) && (
                          <Badge variant="outline" className="text-[10px]">{groupName.get(line.product.group_id)}</Badge>
                        )}
                        <span>单价 {formatCurrency(line.product.unit_price, line.product.currency)}</span>
                      </div>
                    </div>
                    <Input
                      type="number"
                      min={1}
                      max={1_000_000}
                      step={1}
                      value={line.quantity}
                      onChange={(e) => setQuantity(line.product.id, e.target.value)}
                      className="h-8 w-24 text-right"
                      aria-label={`${line.product.name} 数量`}
                    />
                    <span className="w-24 text-right text-sm font-medium tabular-nums">
                      {formatCurrency(line.product.unit_price * line.quantity, line.product.currency)}
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8 text-muted-foreground hover:text-destructive"
                      onClick={() => removeLine(line.product.id)}
                      title="移除"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">费用与条款</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-2">
                  <Label htmlFor="portal-tax-rate">税率 (%)</Label>
                  <Input id="portal-tax-rate" type="number" min={0} max={100} step="0.01" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="portal-shipping-fee">运费 ({currency})</Label>
                  <Input id="portal-shipping-fee" type="number" min={0} step="0.0001" value={shippingFee} onChange={(e) => setShippingFee(e.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="portal-discount">折扣 ({currency})</Label>
                  <Input id="portal-discount" type="number" min={0} step="0.0001" value={discount} onChange={(e) => setDiscount(e.target.value)} />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="portal-shipping-method">运输方式与时间</Label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id="portal-shipping-method"
                    value={shippingMethod}
                    onChange={(e) => setShippingMethod(e.target.value)}
                    placeholder="输入运输方式与时间（可留空）"
                  />
                  <Select
                    value={SHIPPING_METHOD_PRESETS.includes(shippingMethod as typeof SHIPPING_METHOD_PRESETS[number]) ? shippingMethod : ''}
                    onValueChange={setShippingMethod}
                  >
                    <SelectTrigger className="sm:w-56"><SelectValue placeholder="常用运输方式" /></SelectTrigger>
                    <SelectContent>
                      {SHIPPING_METHOD_PRESETS.map((preset) => (
                        <SelectItem key={preset} value={preset}>{preset}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex flex-wrap gap-5 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="h-4 w-4 accent-primary" checked={showSpecification} onChange={(e) => setShowSpecification(e.target.checked)} />
                  显示规格列
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="h-4 w-4 accent-primary" checked={showWeight} onChange={(e) => setShowWeight(e.target.checked)} />
                  显示克重列
                </label>
              </div>

              <div className="space-y-2">
                <Label htmlFor="portal-notes">备注</Label>
                <Textarea id="portal-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="可留空" />
              </div>
              <div className="space-y-2">
                <Label htmlFor="portal-terms">条款与条件</Label>
                <Textarea id="portal-terms" rows={5} value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="可留空" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="space-y-2 p-4 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">产品数量合计</span>
                <span className="tabular-nums">{totalQuantity}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">小计</span>
                <span className="tabular-nums">{formatCurrency(subtotal, currency)}</span>
              </div>
              {discountValue > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">折扣</span>
                  <span className="tabular-nums">-{formatCurrency(discountValue, currency)}</span>
                </div>
              )}
              {normalizeInput(taxRate) > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">税 ({normalizeInput(taxRate)}%)</span>
                  <span className="tabular-nums">{formatCurrency(taxValue, currency)}</span>
                </div>
              )}
              {shippingValue > 0 && (
                <div className="flex justify-between">
                  <span className="text-muted-foreground">运费</span>
                  <span className="tabular-nums">{formatCurrency(shippingValue, currency)}</span>
                </div>
              )}
              <div className="flex justify-between border-t pt-2 text-base font-semibold">
                <span>总计</span>
                <span className="tabular-nums">{formatCurrency(total, currency)}</span>
              </div>
              <p className="text-xs text-muted-foreground">最终金额以提交时服务端核算为准。</p>
              <Button className="w-full" onClick={submit} disabled={pending || lines.length === 0}>
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus2 className="h-4 w-4" />}
                {pending ? '生成中…' : '生成 PI'}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  )
}
