'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Building2, Check, ChevronDown, Lock, Pencil, Plus, Tags, Trash2, Unlock, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import {
  maskCountText,
  maskMoneyText,
  maskPercentText,
  useProfitHidden,
} from '@/components/finance/profit-privacy'
import {
  deleteProfitExpenseCategory,
  saveProfitExpenseCategory,
  setProfitPeriodLock,
  saveProfitExpense,
  voidProfitExpense,
} from '@/lib/actions/profit-expenses'
import {
  ALLOCATION_BASIS_LABELS,
  allocateByWeights,
  round2,
  totalsFromExpenseEntries,
  weightsForBasis,
  type ProfitAllocationBasis,
  type ProfitExpenseAllocation,
  type ProfitExpenseCategory,
  type ProfitExpenseCategoryOption,
  type ProfitExpenseEntry,
  type ProfitExpenseOverview,
  type ProfitExpenseScope,
  type ShopStat,
} from '@/lib/profit-expenses'

const CNY = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** 费用明细默认展示的前几项数量。 */
const DEFAULT_VISIBLE_ENTRIES = 3

function money(value: number) {
  return `¥${CNY.format(value)}`
}

function percent(value: number) {
  return `${(value * 100).toFixed(2)}%`
}

function monthLabel(value: string) {
  return `${value.slice(0, 4)}年${Number(value.slice(5))}月`
}

function formatDateTime(value: string | null) {
  if (!value) return '—'
  return new Date(value).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

const CATEGORY_STYLES = [
  'bg-sky-50 text-sky-700',
  'bg-violet-50 text-violet-700',
  'bg-amber-50 text-amber-700',
  'bg-emerald-50 text-emerald-700',
  'bg-rose-50 text-rose-700',
  'bg-slate-100 text-slate-700',
]

function categoryStyle(code: string) {
  let hash = 0
  for (let index = 0; index < code.length; index += 1) {
    hash = (hash * 31 + code.charCodeAt(index)) % 997
  }
  return CATEGORY_STYLES[hash % CATEGORY_STYLES.length]
}

interface ProfitExpensesProps {
  period: string
  /** 当前年度可编辑的 12 个归属月。 */
  periodOptions: string[]
  /** 看板筛选参数（year / months），切换费用月份时保留。 */
  rangeQuery: string
  overview: ProfitExpenseOverview
  stats: ShopStat[]
  /** 传入后切换费用月份只更新本地状态与地址栏，不再触发整页服务端导航。 */
  onPeriodChange?: (period: string) => void
}

interface FormState {
  period: string
  category: ProfitExpenseCategory
  title: string
  amount: string
  scope: ProfitExpenseScope
  directShopId: string
  basis: ProfitAllocationBasis
  note: string
  selectedShopIds: string[]
  manualAmounts: Record<string, string>
}

function emptyForm(period: string, category = 'other_freight'): FormState {
  return {
    period,
    category,
    title: '',
    amount: '',
    scope: 'direct',
    directShopId: '',
    basis: 'revenue',
    note: '',
    selectedShopIds: [],
    manualAmounts: {},
  }
}

export function ProfitExpenses({
  period,
  periodOptions,
  rangeQuery,
  overview,
  stats,
  onPeriodChange,
}: ProfitExpensesProps) {
  const router = useRouter()
  const hidden = useProfitHidden()
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<ProfitExpenseEntry | null>(null)
  const defaultCategory =
    overview.categories.find((category) => category.code === 'other_freight')?.code ??
    overview.categories.find((category) => category.is_active)?.code ??
    'other_freight'
  const [form, setForm] = useState<FormState>(() => emptyForm(period, defaultCategory))
  const [pending, startTransition] = useTransition()
  const [categoryOpen, setCategoryOpen] = useState(false)
  const [newCategoryName, setNewCategoryName] = useState('')
  const [renamingCode, setRenamingCode] = useState<string | null>(null)
  const [renamingName, setRenamingName] = useState('')
  // 费用明细默认只展示前 3 项，其余折叠，点「展开其他项」后再显示全部。
  const [entriesExpanded, setEntriesExpanded] = useState(false)
  const hiddenEntryCount = Math.max(0, overview.entries.length - DEFAULT_VISIBLE_ENTRIES)
  const visibleEntries = entriesExpanded
    ? overview.entries
    : overview.entries.slice(0, DEFAULT_VISIBLE_ENTRIES)

  const totals = useMemo(() => totalsFromExpenseEntries(overview.entries), [overview.entries])
  const statsShops = useMemo(
    () =>
      stats
        .filter((stat) => stat.shop_id !== '__unassigned__')
        .map((stat) => ({ id: stat.shop_id, name: stat.shop_name, is_active: true })),
    [stats],
  )
  const periodChanged = form.period !== period
  const selectionShops =
    form.scope === 'shared' && form.basis !== 'manual' && !periodChanged
      ? statsShops
      : overview.shops.map((shop) => ({ id: shop.id, name: shop.name, is_active: shop.is_active }))
  const monthOptions = useMemo(() => {
    const options = [...periodOptions]
    if (!options.includes(form.period)) options.push(form.period)
    return [...new Set(options)].sort()
  }, [form.period, periodOptions])
  const excludedShopNames = useMemo(() => {
    if (periodChanged || form.scope !== 'shared' || form.basis === 'manual') return []
    const statsShopIds = new Set(statsShops.map((shop) => shop.id))
    return overview.shops
      .filter((shop) => shop.is_active && !statsShopIds.has(shop.id))
      .map((shop) => shop.name)
  }, [form.basis, form.scope, overview.shops, periodChanged, statsShops])

  const categoryOptions = useMemo(() => {
    const options = overview.categories.filter((category) => category.is_active)
    const current = overview.categories.find((category) => category.code === form.category)
    if (current && !options.some((category) => category.code === current.code)) {
      return [...options, current]
    }
    return options
  }, [form.category, overview.categories])

  const summaryCategories = useMemo(() => {
    const used = new Set(Object.keys(totals.byCategory))
    return overview.categories.filter(
      (category) => category.is_active || used.has(category.code),
    )
  }, [overview.categories, totals.byCategory])

  const amountNumber = useMemo(() => {
    const parsed = Number(form.amount)
    return Number.isFinite(parsed) ? parsed : 0
  }, [form.amount])

  const autoAllocations = useMemo(() => {
    if (periodChanged || form.scope !== 'shared' || form.basis === 'manual' || amountNumber <= 0) {
      return []
    }
    const weights = weightsForBasis(stats, form.basis, form.selectedShopIds)
    return allocateByWeights(amountNumber, weights).map((allocation) => ({
      ...allocation,
      shop_id: allocation.shop_id === '__unassigned__' ? null : allocation.shop_id,
    }))
  }, [amountNumber, form.basis, form.scope, form.selectedShopIds, periodChanged, stats])

  const manualAllocations = useMemo<ProfitExpenseAllocation[]>(() => {
    if (form.scope !== 'shared' || form.basis !== 'manual') return []
    return form.selectedShopIds.map((shopId) => {
      const shop = overview.shops.find((item) => item.id === shopId)
      const value = Number(form.manualAmounts[shopId] ?? 0)
      return {
        shop_id: shopId,
        shop_name: shop?.name ?? '未知店铺',
        ratio: amountNumber > 0 ? value / amountNumber : 0,
        amount_cny: Number.isFinite(value) ? round2(value) : 0,
      }
    })
  }, [amountNumber, form.manualAmounts, form.scope, form.basis, form.selectedShopIds, overview.shops])

  const manualTotal = useMemo(
    () => round2(manualAllocations.reduce((sum, allocation) => sum + allocation.amount_cny, 0)),
    [manualAllocations],
  )
  const manualRemainder = round2(amountNumber - manualTotal)

  function reset() {
    setEditing(null)
    setForm(emptyForm(period, defaultCategory))
  }

  function openCreate() {
    reset()
    setOpen(true)
  }

  function openEdit(entry: ProfitExpenseEntry) {
    setEditing(entry)
    setForm({
      period: entry.period,
      category: entry.category,
      title: entry.title,
      amount: String(entry.amount_cny),
      scope: entry.scope,
      directShopId: entry.direct_shop_id ?? '',
      basis: entry.allocation_basis ?? 'revenue',
      note: entry.note ?? '',
      selectedShopIds: entry.allocations
        .map((allocation) => allocation.shop_id)
        .filter((shopId): shopId is string => Boolean(shopId)),
      manualAmounts: Object.fromEntries(
        entry.allocations
          .filter((allocation) => allocation.shop_id)
          .map((allocation) => [allocation.shop_id as string, String(allocation.amount_cny)]),
      ),
    })
    setOpen(true)
  }

  function handleCategoryChange(next: ProfitExpenseCategory) {
    setForm((current) => {
      const patch: Partial<FormState> = { category: next }
      if (!editing && next === 'salary') {
        patch.scope = 'shared'
        patch.basis = 'manual'
      }
      return { ...current, ...patch }
    })
  }

  function toggleShop(shopId: string) {
    setForm((current) => {
      if (current.selectedShopIds.includes(shopId)) {
        const nextAmounts = { ...current.manualAmounts }
        delete nextAmounts[shopId]
        return {
          ...current,
          selectedShopIds: current.selectedShopIds.filter((id) => id !== shopId),
          manualAmounts: nextAmounts,
        }
      }
      return { ...current, selectedShopIds: [...current.selectedShopIds, shopId] }
    })
  }

  function fillEvenly() {
    const shopIds = form.selectedShopIds.length
      ? form.selectedShopIds
      : overview.shops.filter((shop) => shop.is_active).map((shop) => shop.id)
    if (shopIds.length === 0) {
      toast.error('没有可分摊的店铺')
      return
    }
    if (amountNumber <= 0) {
      toast.error('请先填写费用金额')
      return
    }
    const allocations = allocateByWeights(
      amountNumber,
      shopIds.map((shopId) => ({
        shop_id: shopId,
        shop_name: overview.shops.find((shop) => shop.id === shopId)?.name ?? '未知店铺',
        weight: 1,
      })),
    )
    setForm((current) => ({
      ...current,
      selectedShopIds: shopIds,
      manualAmounts: Object.fromEntries(
        allocations
          .filter((allocation) => allocation.shop_id)
          .map((allocation) => [allocation.shop_id as string, String(allocation.amount_cny)]),
      ),
    }))
  }

  function buildAllocations(): ProfitExpenseAllocation[] | null {
    if (form.scope === 'company') {
      return [{ shop_id: null, shop_name: '公司', ratio: 1, amount_cny: amountNumber }]
    }
    if (form.scope === 'direct') {
      const shop = overview.shops.find((item) => item.id === form.directShopId)
      if (!shop) {
        toast.error('请选择直接归属的店铺')
        return null
      }
      return [{ shop_id: shop.id, shop_name: shop.name, ratio: 1, amount_cny: amountNumber }]
    }
    if (form.basis === 'manual') {
      if (form.selectedShopIds.length === 0) {
        toast.error('手工指定至少选择一个店铺')
        return null
      }
      return manualAllocations
    }
    if (periodChanged) {
      // 目标月份的分摊权重由服务端按该月订单数据重算，这里只占位保证金额校验通过。
      return [
        {
          shop_id: null,
          shop_name: `${monthLabel(form.period)}数据分摊`,
          ratio: 1,
          amount_cny: amountNumber,
        },
      ]
    }
    if (autoAllocations.length === 0) {
      toast.error('当前没有可用的分摊权重，请改用手工指定')
      return null
    }
    return autoAllocations
  }

  function submit() {
    const title = form.title.trim()
    if (!title) {
      toast.error('请填写项目名称')
      return
    }
    if (amountNumber <= 0) {
      toast.error('请填写有效费用金额')
      return
    }
    if (Math.abs(Math.round(amountNumber * 100) - amountNumber * 100) > 1e-4) {
      toast.error('费用金额最多保留两位小数')
      return
    }
    const allocations = buildAllocations()
    if (!allocations) return
    if (allocations.some((allocation) => allocation.amount_cny < 0)) {
      toast.error('分摊金额不能为负数')
      return
    }
    const total = round2(allocations.reduce((sum, allocation) => sum + allocation.amount_cny, 0))
    if (Math.abs(total - amountNumber) > 0.005) {
      toast.error(
        `分摊合计 ${maskMoneyText(hidden, money(total))} 与费用金额 ${maskMoneyText(hidden, money(amountNumber))} 不一致`,
      )
      return
    }

    const targetPeriod = form.period
    startTransition(async () => {
      const result = await saveProfitExpense({
        entryId: editing?.id ?? null,
        period: targetPeriod,
        category: form.category,
        title,
        amountCny: amountNumber,
        scope: form.scope,
        directShopId: form.scope === 'direct' ? form.directShopId : null,
        allocationBasis: form.scope === 'shared' ? form.basis : null,
        allocationShopIds: form.scope === 'shared' ? form.selectedShopIds : undefined,
        note: form.note.trim() || null,
        allocations,
      })
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      const moved = targetPeriod !== period
      toast.success(
        moved
          ? `费用已移动到 ${monthLabel(targetPeriod)}`
          : editing
            ? '费用已更新'
            : '费用已添加',
      )
      setOpen(false)
      reset()
      if (moved) {
        if (onPeriodChange) {
          onPeriodChange(targetPeriod)
          router.refresh()
        } else {
          const params = new URLSearchParams(rangeQuery)
          params.set('expensePeriod', targetPeriod)
          router.push(`/finance/profit?${params.toString()}`)
        }
      } else {
        router.refresh()
      }
    })
  }

  function toggleLock() {
    const nextLocked = !overview.locked
    const message = nextLocked
      ? `锁定 ${period} 的费用后，本月费用和分摊将不可修改。确定锁定吗？`
      : `解锁 ${period} 的费用后，管理员和财务可以继续修改本月费用。确定解锁吗？`
    if (!window.confirm(message)) return
    startTransition(async () => {
      const result = await setProfitPeriodLock(period, nextLocked)
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success(nextLocked ? '本月费用已锁定' : '本月费用已解锁')
      router.refresh()
    })
  }

  function addCategory() {
    const name = newCategoryName.trim()
    if (!name) {
      toast.error('请填写科目名称')
      return
    }
    startTransition(async () => {
      const result = await saveProfitExpenseCategory({ name })
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success('科目已新增')
      setNewCategoryName('')
      router.refresh()
    })
  }

  function startRename(category: ProfitExpenseCategoryOption) {
    setRenamingCode(category.code)
    setRenamingName(category.name)
  }

  function submitRename() {
    if (!renamingCode) return
    const name = renamingName.trim()
    if (!name) {
      toast.error('请填写科目名称')
      return
    }
    startTransition(async () => {
      const result = await saveProfitExpenseCategory({ code: renamingCode, name })
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success('科目已重命名')
      setRenamingCode(null)
      setRenamingName('')
      router.refresh()
    })
  }

  function enableCategory(category: ProfitExpenseCategoryOption) {
    startTransition(async () => {
      const result = await saveProfitExpenseCategory({
        code: category.code,
        name: category.name,
        isActive: true,
      })
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success('科目已启用')
      router.refresh()
    })
  }

  function removeCategory(category: ProfitExpenseCategoryOption) {
    const message = `删除科目「${category.name}」？如果已有历史费用，只会停用并从新增下拉中隐藏，历史费用不受影响。`
    if (!window.confirm(message)) return
    startTransition(async () => {
      const result = await deleteProfitExpenseCategory(category.code)
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success(result.action === 'archived' ? '科目已停用' : '科目已删除')
      if (renamingCode === category.code) {
        setRenamingCode(null)
        setRenamingName('')
      }
      router.refresh()
    })
  }

  function handleVoid(entry: ProfitExpenseEntry) {
    if (!window.confirm(`确定作废「${entry.title}」这笔费用吗？作废后不再参与分摊。`)) return
    startTransition(async () => {
      const result = await voidProfitExpense(entry.id)
      if (!result.ok) {
        toast.error(result.error)
        return
      }
      toast.success('费用已作废')
      router.refresh()
    })
  }

  function changePeriod(nextPeriod: string) {
    if (nextPeriod === period) return
    if (onPeriodChange) {
      onPeriodChange(nextPeriod)
      return
    }
    const params = new URLSearchParams(rangeQuery)
    params.set('expensePeriod', nextPeriod)
    startTransition(() => {
      router.push(`/finance/profit?${params.toString()}`)
    })
  }

  return (
    <section className="overflow-hidden rounded-xl border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-medium">月度其他费用</h2>
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            归属月份
            <select
              aria-label="费用归属月份"
              value={period}
              onChange={(event) => changePeriod(event.target.value)}
              disabled={pending}
              className="h-8 rounded-md border bg-background px-2 text-xs text-foreground disabled:cursor-not-allowed disabled:opacity-60"
            >
              {periodOptions.map((option) => (
                <option key={option} value={option}>
                  {option.slice(0, 4)}年{Number(option.slice(5))}月
                </option>
              ))}
            </select>
          </label>
          {overview.locked ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
              <Lock className="h-3 w-3" />
              已锁定
            </span>
          ) : (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">
              可编辑
            </span>
          )}
          {overview.locked_at && (
            <span className="text-xs text-muted-foreground">锁定于 {formatDateTime(overview.locked_at)}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setCategoryOpen(true)}>
            <Tags className="mr-1.5 h-4 w-4" />
            管理科目
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={toggleLock} disabled={pending}>
            {overview.locked ? <Unlock className="mr-1.5 h-4 w-4" /> : <Lock className="mr-1.5 h-4 w-4" />}
            {overview.locked ? '解锁本月' : '锁定本月'}
          </Button>
          <Button type="button" size="sm" onClick={openCreate} disabled={overview.locked || pending}>
            <Plus className="mr-1.5 h-4 w-4" />
            新增费用
          </Button>
        </div>
      </div>

      <div className="grid gap-3 border-b px-5 py-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-lg border bg-muted/20 px-3 py-2">
          <div className="text-xs text-muted-foreground">费用合计</div>
          <div className="mt-0.5 text-lg font-semibold tabular-nums">
            {maskMoneyText(hidden, money(totals.total))}
          </div>
          {totals.company > 0 && (
            <div className="mt-0.5 text-[11px] text-muted-foreground">
              其中公司费用 {maskMoneyText(hidden, money(totals.company))}
            </div>
          )}
        </div>
        {summaryCategories.map((category) => (
          <div key={category.code} className="rounded-lg border bg-muted/20 px-3 py-2">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="truncate">{category.name}</span>
              {!category.is_active && <span className="shrink-0 text-[10px]">（已停用）</span>}
            </div>
            <div className="mt-0.5 text-lg font-semibold tabular-nums">
              {maskMoneyText(hidden, money(totals.byCategory[category.code] ?? 0))}
            </div>
          </div>
        ))}
      </div>

      {totals.unallocated > 0.005 && (
        <div className="border-b bg-amber-50/60 px-5 py-2 text-xs text-amber-700">
          未分摊余额 {maskMoneyText(hidden, money(totals.unallocated))}
          ：该部分不会计入任何店铺的摊后净利。
        </div>
      )}

      {overview.locked && (
        <div className="border-b bg-muted/30 px-5 py-2 text-xs text-muted-foreground">
          本月费用已锁定，新增、编辑、作废均不可用；管理员和财务可解锁后继续维护。
        </div>
      )}

      <Table className="min-w-[960px]">
        <TableHeader>
          <TableRow>
            <TableHead>科目</TableHead>
            <TableHead>项目</TableHead>
            <TableHead className="text-right">金额</TableHead>
            <TableHead>分摊</TableHead>
            <TableHead>备注</TableHead>
            <TableHead className="w-24 text-right">操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {visibleEntries.map((entry) => {
            const allocated = entry.allocations.filter((allocation) => allocation.shop_id)
            const unallocated = entry.allocations.filter((allocation) => !allocation.shop_id)
            return (
              <TableRow key={entry.id}>
                <TableCell>
                  <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${categoryStyle(entry.category)}`}>
                    {entry.category_name}
                  </span>
                </TableCell>
                <TableCell className="max-w-[260px]">
                  <div className="truncate font-medium">{entry.title}</div>
                  {entry.scope === 'shared' && entry.allocation_basis && (
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {ALLOCATION_BASIS_LABELS[entry.allocation_basis]}
                    </div>
                  )}
                </TableCell>
                <TableCell className="text-right font-medium tabular-nums">
                  {maskMoneyText(hidden, money(entry.amount_cny))}
                </TableCell>
                <TableCell className="min-w-[220px] text-sm">
                  {entry.scope === 'company' ? (
                    <>
                      <span className="inline-flex items-center gap-1.5">
                        <Building2 className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                        公司承担
                      </span>
                      <div className="mt-0.5 text-xs text-muted-foreground">不计入店铺</div>
                    </>
                  ) : entry.scope === 'direct' ? (
                    <span>{allocated[0]?.shop_name ?? '—'}</span>
                  ) : (
                    <details className="group">
                      <summary className="flex cursor-pointer list-none items-center gap-1 text-primary">
                        分摊至 {maskCountText(hidden, allocated.length)} 个店铺
                        <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                      </summary>
                      <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                        {allocated.map((allocation) => (
                          <div key={allocation.shop_id} className="flex justify-between gap-3">
                            <span className="truncate">{allocation.shop_name}</span>
                            <span className="whitespace-nowrap tabular-nums">
                              {maskMoneyText(hidden, money(allocation.amount_cny))} ·{' '}
                              {maskPercentText(hidden, percent(allocation.ratio))}
                            </span>
                          </div>
                        ))}
                        {unallocated.map((allocation) => (
                          <div key="unallocated" className="flex justify-between gap-3 text-amber-700">
                            <span>未分摊</span>
                            <span className="whitespace-nowrap tabular-nums">
                              {maskMoneyText(hidden, money(allocation.amount_cny))}
                            </span>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                  {entry.scope === 'direct' && allocated[0] && (
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {maskPercentText(hidden, percent(allocated[0].ratio))}
                    </div>
                  )}
                </TableCell>
                <TableCell className="max-w-[200px] truncate text-sm text-muted-foreground">
                  {entry.note || '—'}
                </TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7"
                      aria-label={`编辑 ${entry.title}`}
                      title={overview.locked ? '已锁定，无法编辑' : '编辑'}
                      disabled={overview.locked || pending}
                      onClick={() => openEdit(entry)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-destructive"
                      aria-label={`作废 ${entry.title}`}
                      title={overview.locked ? '已锁定，无法作废' : '作废'}
                      disabled={overview.locked || pending}
                      onClick={() => handleVoid(entry)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
          {overview.entries.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                本月还没有录入其他费用。其他运费、人工工资和其他费用可在这里按月录入并分摊到店铺。
              </TableCell>
            </TableRow>
          )}
        </TableBody>
        {hiddenEntryCount > 0 && (
          <TableFooter>
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={6} className="py-2 text-center">
                <button
                  type="button"
                  onClick={() => setEntriesExpanded((value) => !value)}
                  aria-expanded={entriesExpanded}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-primary hover:bg-primary/5"
                >
                  {entriesExpanded ? '收起其他项' : `展开其他项（${hiddenEntryCount}）`}
                  <ChevronDown
                    className={`h-3.5 w-3.5 transition-transform ${entriesExpanded ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              </TableCell>
            </TableRow>
          </TableFooter>
        )}
      </Table>

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen)
          if (!nextOpen) reset()
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editing ? '编辑费用' : '新增费用'}</DialogTitle>
            <DialogDescription>
              费用按归属方式计入店铺摊后净利或公司总支出，不会改写订单明细中的利润。
              归属月份可调整；改月后自动分摊会按新月份的订单数据重算。
              人工工资请填写未包含在订单提成中的部分，避免重复扣减。
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="expense-period">归属月份</Label>
                <Select
                  value={form.period}
                  onValueChange={(value) => setForm((current) => ({ ...current, period: value }))}
                >
                  <SelectTrigger id="expense-period">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {monthOptions.map((option) => (
                      <SelectItem key={option} value={option}>
                        {monthLabel(option)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="expense-category">费用科目</Label>
                <Select
                  value={form.category}
                  onValueChange={handleCategoryChange}
                >
                  <SelectTrigger id="expense-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {categoryOptions.map((category) => (
                      <SelectItem key={category.code} value={category.code}>
                        {category.name}
                        {!category.is_active ? '（已停用）' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="expense-amount">金额（人民币）</Label>
                <Input
                  id="expense-amount"
                  type={hidden ? 'password' : 'text'}
                  autoComplete="off"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={form.amount}
                  onChange={(event) => setForm({ ...form, amount: event.target.value })}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="expense-title">项目名称</Label>
              <Input
                id="expense-title"
                placeholder="例如：10 月海运费差额 / 运营工资 / 办公费"
                value={form.title}
                onChange={(event) => setForm({ ...form, title: event.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <Label>归属方式</Label>
              <div className="inline-flex rounded-lg border bg-muted/30 p-1">
                <button
                  type="button"
                  className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                    form.scope === 'direct' ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground'
                  }`}
                  onClick={() => setForm({ ...form, scope: 'direct' })}
                >
                  直接归店
                </button>
                <button
                  type="button"
                  className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                    form.scope === 'shared' ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground'
                  }`}
                  onClick={() => setForm({ ...form, scope: 'shared' })}
                >
                  多店分摊
                </button>
                <button
                  type="button"
                  className={`rounded-md px-3 py-1.5 text-sm transition-colors ${
                    form.scope === 'company' ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground'
                  }`}
                  onClick={() => setForm({ ...form, scope: 'company' })}
                >
                  归属公司
                </button>
              </div>
              <p className="text-xs text-muted-foreground">
                直接归店：全额计入一个店铺；多店分摊：按实收、订单净利、订单数或手工金额拆到多个店铺；
                归属公司：全额作为公司支出，从总利润中扣减，不摊入店铺。
              </p>
            </div>

            {form.scope === 'direct' ? (
              <div className="space-y-1.5">
                <Label>归属店铺</Label>
                <Select
                  value={form.directShopId || undefined}
                  onValueChange={(value) => setForm({ ...form, directShopId: value })}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="选择店铺" />
                  </SelectTrigger>
                  <SelectContent>
                    {overview.shops.map((shop) => (
                      <SelectItem key={shop.id} value={shop.id}>
                        {shop.name}
                        {!shop.is_active ? '（已停用）' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : form.scope === 'shared' ? (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label>分摊方式</Label>
                  <Select
                    value={form.basis}
                    onValueChange={(value) => setForm({ ...form, basis: value as ProfitAllocationBasis })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(ALLOCATION_BASIS_LABELS).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label>参与分摊的店铺</Label>
                    {form.basis === 'manual' ? (
                      <div className="flex items-center gap-2">
                        <span className={`text-xs tabular-nums ${Math.abs(manualRemainder) > 0.005 ? 'text-amber-700' : 'text-emerald-700'}`}>
                          已分配 {maskMoneyText(hidden, money(manualTotal))} / 剩余{' '}
                          {maskMoneyText(hidden, money(manualRemainder))}
                        </span>
                        <Button type="button" variant="outline" size="sm" onClick={fillEvenly}>
                          平均分配
                        </Button>
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {periodChanged ? '不勾选时按目标月份有数据店铺分摊' : '不勾选时按全部有数据店铺分摊'}
                      </span>
                    )}
                  </div>
                  <div className="max-h-52 space-y-1 overflow-y-auto rounded-lg border p-2">
                    {selectionShops.map((shop) => {
                      const checked = form.selectedShopIds.includes(shop.id)
                      return (
                        <div key={shop.id} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-muted/40">
                          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              className="h-4 w-4 shrink-0 accent-primary"
                              checked={checked}
                              onChange={() => toggleShop(shop.id)}
                            />
                            <span className="truncate">{shop.name}</span>
                            {!shop.is_active && (
                              <span className="text-xs text-muted-foreground">停用</span>
                            )}
                          </label>
                          {form.basis === 'manual' && checked && (
                            <Input
                              className="h-8 w-28 text-right"
                              type={hidden ? 'password' : 'text'}
                              autoComplete="off"
                              inputMode="decimal"
                              placeholder="0.00"
                              value={form.manualAmounts[shop.id] ?? ''}
                              onChange={(event) =>
                                setForm({
                                  ...form,
                                  manualAmounts: {
                                    ...form.manualAmounts,
                                    [shop.id]: event.target.value,
                                  },
                                })
                              }
                            />
                          )}
                        </div>
                      )
                    })}
                    {selectionShops.length === 0 && (
                      <div className="px-2 py-4 text-center text-sm text-muted-foreground">
                        本月没有可分摊的店铺数据
                      </div>
                    )}
                  </div>
                  {excludedShopNames.length > 0 && (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      本月无已结清利润数据、未参与自动分摊：{excludedShopNames.join('、')}。如需分摊给这些店铺，请改用「手工指定」。
                    </p>
                  )}
                </div>

                <div className="rounded-lg border border-dashed bg-muted/20 px-3 py-2">
                  <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                    <span>分摊预览</span>
                    <span>合计 {maskMoneyText(hidden, money(amountNumber))}</span>
                  </div>
                  <div className="space-y-0.5 text-sm">
                    {periodChanged && form.basis !== 'manual' ? (
                      <div className="text-xs leading-relaxed text-muted-foreground">
                        已改为 {monthLabel(form.period)}，保存时将按该月订单数据重新计算各店分摊；
                        如该月没有订单数据，请改用手工指定。
                      </div>
                    ) : (
                      <>
                        {(form.basis === 'manual' ? manualAllocations : autoAllocations).map((allocation, index) => (
                          <div key={allocation.shop_id ?? `unallocated-${index}`} className="flex justify-between gap-3">
                            <span className="truncate">{allocation.shop_name}</span>
                            <span className="whitespace-nowrap tabular-nums">
                              {maskMoneyText(hidden, money(allocation.amount_cny))} ·{' '}
                              {maskPercentText(hidden, percent(allocation.ratio))}
                            </span>
                          </div>
                        ))}
                        {(form.basis === 'manual' ? manualAllocations : autoAllocations).length === 0 && (
                          <div className="text-xs text-muted-foreground">填写金额后显示分摊结果</div>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed bg-muted/20 px-3 py-3 text-sm text-muted-foreground">
                <div className="flex items-center gap-2 font-medium text-foreground">
                  <Building2 className="h-4 w-4" aria-hidden="true" />
                  公司统一支出
                </div>
                <p className="mt-1 leading-6">
                  该费用不归属任何店铺，将全额计入 {period} 公司支出，直接扣减总利润和月度净利；
                  店铺摊后净利不受影响。
                </p>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="expense-note">备注</Label>
              <Textarea
                id="expense-note"
                rows={2}
                placeholder="选填，例如付款对象、期间说明"
                value={form.note}
                onChange={(event) => setForm({ ...form, note: event.target.value })}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              取消
            </Button>
            <Button type="button" onClick={submit} disabled={pending || overview.locked}>
              {pending ? '保存中…' : editing ? '保存修改' : '添加费用'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={categoryOpen}
        onOpenChange={(nextOpen) => {
          setCategoryOpen(nextOpen)
          if (!nextOpen) {
            setNewCategoryName('')
            setRenamingCode(null)
            setRenamingName('')
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>管理费用科目</DialogTitle>
            <DialogDescription>
              科目用于费用分类和汇总。重命名会同步到历史费用；已被使用的科目删除时只停用，不影响历史数据。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Input
                aria-label="新科目名称"
                placeholder="新科目名称，例如：平台服务费"
                maxLength={30}
                value={newCategoryName}
                onChange={(event) => setNewCategoryName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addCategory()
                  }
                }}
              />
              <Button type="button" size="sm" onClick={addCategory} disabled={pending}>
                <Plus className="mr-1 h-4 w-4" />
                新增
              </Button>
            </div>

            <div className="max-h-72 space-y-1 overflow-y-auto rounded-lg border p-2">
              {overview.categories.map((category) => (
                <div
                  key={category.code}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-muted/40"
                >
                  {renamingCode === category.code ? (
                    <>
                      <Input
                        aria-label={`重命名 ${category.name}`}
                        className="h-8"
                        maxLength={30}
                        value={renamingName}
                        autoFocus
                        onChange={(event) => setRenamingName(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            submitRename()
                          }
                          if (event.key === 'Escape') {
                            setRenamingCode(null)
                            setRenamingName('')
                          }
                        }}
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="保存科目名称"
                        disabled={pending}
                        onClick={submitRename}
                      >
                        <Check className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label="取消重命名"
                        disabled={pending}
                        onClick={() => {
                          setRenamingCode(null)
                          setRenamingName('')
                        }}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate text-sm">{category.name}</span>
                      {!category.is_active && (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                          已停用
                        </span>
                      )}
                      {!category.is_active && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label={`启用 ${category.name}`}
                          title="启用"
                          disabled={pending}
                          onClick={() => enableCategory(category)}
                        >
                          <Check className="h-4 w-4" />
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8"
                        aria-label={`重命名 ${category.name}`}
                        title="重命名"
                        disabled={pending}
                        onClick={() => startRename(category)}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 text-destructive"
                        aria-label={`删除 ${category.name}`}
                        title="删除或停用"
                        disabled={pending}
                        onClick={() => removeCategory(category)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              ))}
            </div>

            <p className="text-xs text-muted-foreground">
              新增科目后可在「新增费用」下拉中直接选择；停用科目不会出现在新费用里，但历史费用仍按原科目展示。
            </p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setCategoryOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}