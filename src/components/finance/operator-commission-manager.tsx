'use client'

import Link from 'next/link'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { CheckCircle2, ChevronDown, ChevronRight, Download, Plus, RotateCcw, Save, Settings2, Trash2, XCircle } from 'lucide-react'
import { toast } from 'sonner'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { DateRangePicker } from '@/components/shared/date-range-picker'
import {
  cancelOperatorCommissionClearance,
  confirmOperatorCommissionClearance,
  rejectOperatorCommissionClearance,
  resetOperatorCommissionClearance,
  saveOperatorCommissionExchangeRate,
  saveOperatorCommissionItemRate,
  saveOperatorCommissionOverride,
  saveOrderOperatorAssignments,
  saveShopOperatorRules,
  submitOperatorCommissionClearance,
} from '@/lib/actions/operator-commission'
import type { BusinessOrderCommissionFilters } from '@/lib/business-order-commission'
import { businessOrderCommissionFilterQuery, formatCommissionAmount } from '@/lib/business-order-commission'
import { groupTotalsByYearMonth } from '@/lib/commission-summary-group'
import { chinaCurrentMonth, chinaToday } from '@/lib/china-date'
import { OPERATOR_COMMISSION_PAGE_SIZE, type OperatorRuleInput } from '@/lib/operator-commission'
import type { OperatorCandidate, ShopOperatorRuleWithName } from '@/lib/operator-commission-server'
import type {
  CommissionRule,
  CurrencyCode,
  OperatorCommissionProductLine,
  OperatorCommissionRow,
  OperatorCommissionSummaryTotal,
  OperatorRateMode,
  UserRole,
} from '@/types'
import { CommissionRuleSettings } from '@/components/finance/commission-rule-settings'
import { formatDailyMoney } from '@/lib/daily-orders'
import { cn, formatAmount } from '@/lib/utils'

interface RuleDraft {
  operator_id: string
  share_percent: string
  product_commission_rate: string
  rate_mode: OperatorRateMode
}

function toDraft(rules: OperatorRuleInput[]): RuleDraft[] {
  return rules.map((rule) => ({
    operator_id: rule.operator_id,
    share_percent: String(rule.share_percent),
    product_commission_rate: String(rule.product_commission_rate),
    rate_mode: rule.rate_mode,
  }))
}

function parseDrafts(drafts: RuleDraft[]): { rules: OperatorRuleInput[] } | { error: string } {
  const rules: OperatorRuleInput[] = []
  const seen = new Set<string>()
  for (const draft of drafts) {
    if (!draft.operator_id) return { error: '请选择运营人员' }
    if (seen.has(draft.operator_id)) return { error: '同一运营人员重复配置' }
    seen.add(draft.operator_id)
    const share = Number(draft.share_percent)
    const rate = Number(draft.product_commission_rate)
    if (!Number.isFinite(share) || share <= 0 || share > 100) return { error: '份额须在 0-100 之间' }
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) return { error: '提点须在 0-100 之间' }
    rules.push({
      operator_id: draft.operator_id,
      share_percent: share,
      product_commission_rate: rate,
      rate_mode: draft.rate_mode,
    })
  }
  return { rules }
}

const STATUS_LABELS: Record<string, string> = {
  pending: '待确认',
  confirmed: '已结清',
  rejected: '已驳回',
}

function statusBadgeClass(status: string | null) {
  if (status === 'confirmed') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  if (status === 'pending') return 'border-amber-200 bg-amber-50 text-amber-700'
  if (status === 'rejected') return 'border-rose-200 bg-rose-50 text-rose-700'
  return 'border-muted bg-muted text-muted-foreground'
}

function money(value: number, currency: CurrencyCode) {
  return formatDailyMoney(value, currency)
}

/** 美元行必须已保存结清汇率；人民币行恒为 1。 */
function settlementRate(row: OperatorCommissionRow) {
  if (row.currency !== 'USD') return 1
  const rate = row.settlement_exchange_rate_to_cny
  return rate != null && rate > 0 ? rate : null
}

/** 展示口径：页面已填汇率优先（与业务提成一致），其次订单已保存汇率；人民币行恒为 1。 */
function displayRate(row: OperatorCommissionRow, pageRate: number | null) {
  if (row.currency !== 'USD') return 1
  const rate = pageRate ?? row.settlement_exchange_rate_to_cny
  return rate != null && rate > 0 ? rate : null
}

function formatRowCny(value: number, row: OperatorCommissionRow, pageRate: number | null) {
  const rate = displayRate(row, pageRate)
  if (rate == null) return '请填写汇率'
  return formatCommissionAmount(value * rate)
}

function rowHasRate(row: OperatorCommissionRow) {
  return settlementRate(row) != null
}

/** 手动调整可编辑：未提交（pending）且未确认（confirmed）。 */
function rowIsCommissionEditable(row: OperatorCommissionRow) {
  return row.clearance_status !== 'pending' && row.clearance_status !== 'confirmed'
}

function overrideSummary(row: OperatorCommissionRow) {
  const parts: string[] = []
  if (row.override_product_commission_rate != null) {
    parts.push(`订单提点 ${row.override_product_commission_rate}%`)
  }
  const itemRates = [
    ...new Set(
      row.products
        .map((product) => product.override_commission_rate)
        .filter((value): value is number => value != null),
    ),
  ]
  if (itemRates.length > 0) {
    parts.push(`产品提点 ${itemRates.join('/')}%`)
  }
  if (row.override_share_percent != null) {
    parts.push(`份额 ${row.override_share_percent}%`)
  }
  if (row.override_commission_amount != null) {
    parts.push(`提成 ${money(row.override_commission_amount, row.currency)}`)
  }
  const summary = parts.length > 0 ? parts.join(' · ') : '手动调整'
  return row.override_note ? `${summary}；备注：${row.override_note}` : summary
}

/**
 * 表格内直接编辑订单份额：留空保存即恢复规则份额。
 */
function OperatorShareEditor({ row }: { row: OperatorCommissionRow }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const overrideValue = row.override_share_percent
  const initialValue = overrideValue == null ? '' : String(overrideValue)
  const [draft, setDraft] = useState(initialValue)
  const normalized = draft.trim()
  const unchanged = normalized === initialValue

  const hint =
    overrideValue != null ? '手动份额' : row.has_assignment ? '订单指定份额' : '规则份额'

  function save() {
    let nextValue: number | null = null
    if (normalized !== '') {
      nextValue = Number(normalized)
      if (!Number.isFinite(nextValue)) {
        toast.error('份额必须是数字')
        return
      }
      if (nextValue <= 0 || nextValue > 100) {
        toast.error('份额必须大于 0 且不超过 100')
        return
      }
    }
    const reset = nextValue == null
    startTransition(async () => {
      const result = await saveOperatorCommissionOverride({
        business_order_id: row.order_id,
        operator_id: row.operator_id,
        product_commission_rate: row.override_product_commission_rate,
        share_percent: nextValue,
        commission_amount: row.override_commission_amount,
        note: row.override_note,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '保存失败')
        return
      }
      toast.success(reset ? '已恢复规则份额' : '运营份额已保存')
      router.refresh()
    })
  }

  return (
    <div className="w-full min-w-0 leading-tight">
      <div className="flex items-center justify-end gap-1">
        <div className="relative min-w-0 w-16">
          <Input
            type="number"
            min={0}
            max={100}
            step="0.0001"
            disabled={pending}
            value={draft}
            placeholder={String(row.share_percent)}
            title={`当前 ${row.share_percent}%（${hint}）；留空保存恢复自动值`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !pending && !unchanged) {
                event.preventDefault()
                save()
              }
            }}
            className={cn(
              'h-7 w-full px-1 pr-5 text-xs',
              overrideValue != null && 'border-amber-300 text-amber-700',
            )}
            aria-label={`手动调整订单 ${row.order_number || row.order_id} 的运营份额`}
          />
          <span className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">
            %
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-7 w-7 shrink-0"
          disabled={pending || unchanged}
          onClick={save}
          title="保存；留空则恢复规则份额"
          aria-label={`保存订单 ${row.order_number || row.order_id} 的运营份额`}
        >
          <Save className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div
        className={cn(
          'mt-0.5 truncate text-[10px]',
          overrideValue != null ? 'text-amber-600' : 'text-muted-foreground',
        )}
        title={hint}
      >
        {hint}
      </div>
    </div>
  )
}

/**
 * 产品行提点编辑：保存后服务端按「产品实收 × 提点% × 份额%」自动重算提成。
 * 留空保存即恢复归属规则 / 固定点数。
 */
function OperatorItemRateEditor({
  row,
  product,
}: {
  row: OperatorCommissionRow
  product: OperatorCommissionProductLine
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const overrideValue = product.override_commission_rate
  const initialValue = overrideValue == null ? '' : String(overrideValue)
  const [draft, setDraft] = useState(initialValue)
  const normalized = draft.trim()
  const unchanged = normalized === initialValue

  const hint =
    overrideValue != null
      ? '手动设置'
      : row.override_product_commission_rate != null
        ? '订单统一提点'
        : row.rate_mode === 'rules'
          ? (row.commission_rule_name ?? '规则未命中（0%）')
          : '固定点数'

  function save() {
    let nextValue: number | null = null
    if (normalized !== '') {
      nextValue = Number(normalized)
      if (!Number.isFinite(nextValue)) {
        toast.error('提点必须是数字')
        return
      }
      if (nextValue < 0 || nextValue > 100) {
        toast.error('提点必须是 0~100 的数字')
        return
      }
    }
    const reset = nextValue == null
    startTransition(async () => {
      const result = await saveOperatorCommissionItemRate({
        business_order_id: row.order_id,
        operator_id: row.operator_id,
        business_order_item_ids: product.item_ids,
        product_commission_rate: nextValue,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '提点保存失败')
        return
      }
      toast.success(reset ? '已恢复自动提点' : '产品提点已保存，提成已重算')
      router.refresh()
    })
  }

  return (
    <div className="w-full min-w-0 leading-tight">
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Input
            type="number"
            min={0}
            max={100}
            step="0.0001"
            disabled={pending}
            value={draft}
            placeholder={String(product.commission_rate)}
            title={`当前 ${product.commission_rate}%（${hint}）；留空保存恢复自动提点`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !pending && !unchanged) {
                event.preventDefault()
                save()
              }
            }}
            className={cn(
              'h-7 w-full min-w-0 px-1 pr-5 text-xs',
              overrideValue != null && 'border-amber-300 text-amber-700',
            )}
            aria-label={`手动调整订单 ${row.order_number || row.order_id} 产品 ${product.product_name} 的运营提点`}
          />
          <span className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">
            %
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-7 w-7 shrink-0"
          disabled={pending || unchanged}
          onClick={save}
          title="保存；留空则恢复自动提点"
          aria-label={`保存订单 ${row.order_number || row.order_id} 产品 ${product.product_name} 的运营提点`}
        >
          <Save className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div
        className={cn(
          'mt-0.5 truncate text-[10px]',
          overrideValue != null ? 'text-amber-600' : 'text-muted-foreground',
        )}
        title={hint}
      >
        {hint}
      </div>
    </div>
  )
}

/**
 * 旧版订单级「手动提成金额」仍生效时的提示；可点击恢复为按产品提点自动计算。
 */
function OperatorManualAmountNote({
  row,
  pageRate,
  readOnly,
}: {
  row: OperatorCommissionRow
  pageRate: number | null
  readOnly: boolean
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  function restore() {
    startTransition(async () => {
      const result = await saveOperatorCommissionOverride({
        business_order_id: row.order_id,
        operator_id: row.operator_id,
        product_commission_rate: row.override_product_commission_rate,
        share_percent: row.override_share_percent,
        commission_amount: null,
        note: row.override_note,
      })
      if (!result.ok) {
        toast.error(result.error ?? '恢复失败')
        return
      }
      toast.success('已恢复按提点自动计算')
      router.refresh()
    })
  }

  return (
    <div className="text-[10px] font-normal text-amber-600">
      手动合计 {formatRowCny(row.override_commission_amount ?? 0, row, pageRate)}
      {!readOnly && (
        <>
          {' · '}
          <button
            type="button"
            disabled={pending}
            onClick={restore}
            className="underline-offset-2 hover:underline"
          >
            恢复自动计算
          </button>
        </>
      )}
    </div>
  )
}

interface OperatorTotals {
  rowCount: number
  missingRateRows: number
  receivedTotal: number
  commissionTotal: number
}

function summarizeOperatorRows(
  rows: OperatorCommissionRow[],
  pageRate: number | null = null,
): OperatorTotals {
  const totals: OperatorTotals = {
    rowCount: rows.length,
    missingRateRows: 0,
    receivedTotal: 0,
    commissionTotal: 0,
  }
  for (const row of rows) {
    const rate = displayRate(row, pageRate)
    if (rate == null) {
      totals.missingRateRows += 1
      continue
    }
    totals.receivedTotal += row.product_received_amount * rate
    totals.commissionTotal += row.commission_amount * rate
  }
  return totals
}

function OperatorTotalsRow({
  label,
  totals,
  showCheckboxColumn,
  showActionColumn,
  extraColumns,
}: {
  label: string
  totals: OperatorTotals
  showCheckboxColumn: boolean
  showActionColumn: boolean
  extraColumns: number
}) {
  return (
    <TableRow className="border-t-2 bg-muted/60">
      {showCheckboxColumn && <TableCell />}
      <TableCell colSpan={10 + extraColumns} className="font-medium">
        {label}
        {totals.missingRateRows > 0 && (
          <span className="ml-2 text-xs font-normal text-amber-600">
            {totals.missingRateRows} 个美元订单缺汇率未计
          </span>
        )}
      </TableCell>
      <TableCell className="text-right font-medium tabular-nums">
        {formatCommissionAmount(totals.receivedTotal)}
      </TableCell>
      <TableCell />
      <TableCell />
      <TableCell className="bg-sky-50 text-right font-semibold text-sky-950 tabular-nums">
        {formatCommissionAmount(totals.commissionTotal)}
      </TableCell>
      <TableCell />
      {showActionColumn && <TableCell />}
    </TableRow>
  )
}

const OPTIONAL_OPERATOR_COLUMNS = [
  ['shipping_date', '发货日期'],
  ['shop_group', '店铺分组'],
] as const

type OptionalOperatorColumn = (typeof OPTIONAL_OPERATOR_COLUMNS)[number][0]

interface FilterOption {
  id: string
  name: string
}

function MultiSelect({
  name,
  label,
  options,
  selected,
}: {
  name: string
  label: string
  options: FilterOption[]
  selected: string[]
}) {
  const selectedKey = selected.join('|')
  const [lastSelectedKey, setLastSelectedKey] = useState(selectedKey)
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    options.filter((option) => selected.includes(option.id)).map((option) => option.id),
  )
  const selectAllRef = useRef<HTMLInputElement>(null)
  const detailsRef = useRef<HTMLDetailsElement>(null)
  const latestRef = useRef({ options, selected })
  latestRef.current = { options, selected }

  useEffect(() => {
    const form = detailsRef.current?.closest('form')
    if (!form) return
    const handleReset = () => {
      const latest = latestRef.current
      setSelectedIds(
        latest.options
          .filter((option) => latest.selected.includes(option.id))
          .map((option) => option.id),
      )
    }
    form.addEventListener('reset', handleReset)
    return () => form.removeEventListener('reset', handleReset)
  }, [])

  if (selectedKey !== lastSelectedKey) {
    setLastSelectedKey(selectedKey)
    setSelectedIds(options.filter((option) => selected.includes(option.id)).map((option) => option.id))
  }

  const activeIds = options
    .filter((option) => selectedIds.includes(option.id))
    .map((option) => option.id)
  const count = activeIds.length
  const allSelected = options.length > 0 && count === options.length
  const someSelected = count > 0 && count < options.length
  const selectedNames = options
    .filter((option) => activeIds.includes(option.id))
    .map((option) => option.name)
    .join('、')

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected
  }, [someSelected])

  function toggleOption(id: string, checked: boolean) {
    setSelectedIds((current) =>
      checked
        ? current.includes(id)
          ? current
          : [...current, id]
        : current.filter((value) => value !== id),
    )
  }

  function toggleAll(checked: boolean) {
    setSelectedIds(checked ? options.map((option) => option.id) : [])
  }

  return (
    <details ref={detailsRef} className="group relative shrink-0">
      <summary
        title={count ? `${label}：${selectedNames}` : `${label}：全部`}
        className="flex h-10 min-w-[144px] cursor-pointer list-none items-center justify-between gap-2 whitespace-nowrap rounded-md border bg-background px-3 text-sm transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden"
      >
        <span className="flex items-center gap-1.5">
          <span className="font-medium text-foreground">{label}</span>
          <span aria-hidden className="text-muted-foreground/40">·</span>
          <span className={count ? 'font-medium text-primary' : 'text-muted-foreground'}>
            {count ? `已选 ${count}` : '全部'}
          </span>
        </span>
        <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="absolute left-0 z-50 mt-1 w-56 rounded-md border bg-background p-2 shadow-md">
        {options.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">暂无可选项</p>
        ) : (
          <>
            <label className="mb-1 flex cursor-pointer items-center gap-2 rounded border-b px-2 pb-2 text-sm font-medium hover:bg-muted">
              <input
                ref={selectAllRef}
                type="checkbox"
                checked={allSelected}
                onChange={(event) => toggleAll(event.target.checked)}
                className="h-4 w-4 rounded border-gray-300"
              />
              <span>{allSelected ? '取消全选' : '全选'}</span>
              <span className="ml-auto text-xs font-normal text-muted-foreground">
                {count}/{options.length}
              </span>
            </label>
            <div className="max-h-56 overflow-auto">
              {options.map((option) => (
                <label
                  key={option.id}
                  className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted"
                >
                  <input
                    type="checkbox"
                    name={name}
                    value={option.id}
                    checked={activeIds.includes(option.id)}
                    onChange={(event) => toggleOption(option.id, event.target.checked)}
                    className="h-4 w-4 rounded border-gray-300"
                  />
                  <span className="truncate">{option.name}</span>
                </label>
              ))}
            </div>
            <div className="mt-1 flex items-center justify-between border-t pt-1.5">
              <button
                type="button"
                disabled={count === 0}
                onClick={() => setSelectedIds([])}
                className="rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                清空选择
              </button>
            </div>
          </>
        )}
      </div>
    </details>
  )
}

function DisplayColumnSelector({
  visibleColumns,
  onToggle,
}: {
  visibleColumns: Set<OptionalOperatorColumn>
  onToggle: (column: OptionalOperatorColumn, checked: boolean) => void
}) {
  const selectAllRef = useRef<HTMLInputElement>(null)
  const totalCount = OPTIONAL_OPERATOR_COLUMNS.length
  const allSelected = visibleColumns.size === totalCount
  const someSelected = visibleColumns.size > 0 && !allSelected

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected
  }, [someSelected])

  function toggleAll(checked: boolean) {
    for (const [column] of OPTIONAL_OPERATOR_COLUMNS) {
      if (visibleColumns.has(column) !== checked) onToggle(column, checked)
    }
  }

  return (
    <details className="group relative shrink-0">
      <summary className="flex h-10 min-w-[128px] cursor-pointer list-none items-center justify-between gap-2 whitespace-nowrap rounded-md border bg-background px-3 text-sm transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-1.5">
          <span className="font-medium text-foreground">显示列</span>
          <span aria-hidden className="text-muted-foreground/40">·</span>
          <span className={visibleColumns.size ? 'font-medium text-primary' : 'text-muted-foreground'}>
            {visibleColumns.size}
          </span>
        </span>
        <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="absolute right-0 z-50 mt-1 w-48 rounded-md border bg-background p-2 shadow-md max-sm:left-0 max-sm:right-auto">
        <label className="mb-1 flex cursor-pointer items-center gap-2 rounded border-b px-2 pb-2 text-sm font-medium hover:bg-muted">
          <input
            ref={selectAllRef}
            type="checkbox"
            checked={allSelected}
            onChange={(event) => toggleAll(event.target.checked)}
            className="h-4 w-4 rounded border-gray-300"
          />
          <span>{allSelected ? '取消全选' : '全选'}</span>
          <span className="ml-auto text-xs font-normal text-muted-foreground">
            {visibleColumns.size}/{totalCount}
          </span>
        </label>
        {OPTIONAL_OPERATOR_COLUMNS.map(([column, label]) => (
          <label key={column} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
            <input
              type="checkbox"
              checked={visibleColumns.has(column)}
              onChange={(event) => onToggle(column, event.target.checked)}
              className="h-4 w-4 rounded border-gray-300"
            />
            {label}
          </label>
        ))}
      </div>
    </details>
  )
}

function RateModeSelect({
  value,
  onChange,
}: {
  value: OperatorRateMode
  onChange: (value: OperatorRateMode) => void
}) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as OperatorRateMode)}>
      <SelectTrigger>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="fixed">固定点数</SelectItem>
        <SelectItem value="rules">按规则</SelectItem>
      </SelectContent>
    </Select>
  )
}

type OperatorCommissionExportMode = 'filtered' | 'all' | 'selected'

interface OperatorCommissionManagerProps {
  rows: OperatorCommissionRow[]
  totalCount: number
  filters: BusinessOrderCommissionFilters
  summary?: OperatorCommissionSummaryTotal[]
  shopRules: ShopOperatorRuleWithName[]
  operators: OperatorCandidate[]
  shops: Array<{ id: string; name: string }>
  salespeople: Array<{ id: string; name: string }>
  shopGroups: Array<{ id: string; name: string }>
  commissionRules?: CommissionRule[]
  tagOptions?: Array<{ color: string; label: string }>
  actorRole: UserRole
  actorId: string
  canManageRules: boolean
  canManageClearance: boolean
  /** 允许维护美元结清汇率（finance.exchange_rate 权限）。 */
  canManageExchangeRate?: boolean
  /** 运营本人可在「我的提成」确认/驳回自己的待确认记录。 */
  canConfirmSelf?: boolean
  /** 财务/管理员可逐行手动调整运营提点、份额或金额。 */
  canEditCommission?: boolean
  /** 财务/管理员可取消已确认结清的记录（已结清页使用）。 */
  canCancelClearances?: boolean
  readOnly?: boolean
  showSummary?: boolean
  showFilters?: boolean
  /** 导出范围：财务待结清页默认 pending，已结清「我的提成」传 settled。 */
  exportScope?: 'pending' | 'settled'
  /** 运营「我的提成」待确认区只导出 pending 状态，与页面列表一致。 */
  exportPendingOnly?: boolean
}

export function OperatorCommissionManager({
  rows,
  totalCount,
  filters,
  summary,
  shopRules,
  operators,
  shops,
  salespeople,
  shopGroups,
  commissionRules = [],
  tagOptions = [],
  actorRole,
  actorId,
  canManageRules,
  canManageClearance,
  canManageExchangeRate = false,
  canConfirmSelf = false,
  canEditCommission = false,
  canCancelClearances = false,
  readOnly = false,
  showSummary = false,
  showFilters = true,
  exportScope = 'pending',
  exportPendingOnly = false,
}: OperatorCommissionManagerProps) {
  const router = useRouter()
  const pathname = usePathname()
  const keyOf = (row: OperatorCommissionRow) => `${row.order_id}\u0000${row.operator_id}`
  // 跨页勾选：保存行对象而不只是 key，翻页后仍能统计已选合计并提交结清。
  const [selectedRowsByKey, setSelectedRowsByKey] = useState<Map<string, OperatorCommissionRow>>(
    () => new Map(),
  )
  const [pending, startTransition] = useTransition()
  const [exchangeRate, setExchangeRate] = useState('')
  const [exchangeRatePending, startExchangeRateTransition] = useTransition()
  const [period, setPeriod] = useState(chinaCurrentMonth)
  const [submitDialogOpen, setSubmitDialogOpen] = useState(false)
  const [rejectDialogOpen, setRejectDialogOpen] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [withdrawDialogOpen, setWithdrawDialogOpen] = useState(false)
  const [cancelClearanceDialogOpen, setCancelClearanceDialogOpen] = useState(false)
  const [rulesDialogOpen, setRulesDialogOpen] = useState(false)
  const [rulesShopId, setRulesShopId] = useState(shops[0]?.id ?? '')
  const [rulesRows, setRulesRows] = useState<RuleDraft[]>([])
  const [assignmentTarget, setAssignmentTarget] = useState<OperatorCommissionRow | null>(null)
  const [assignmentRows, setAssignmentRows] = useState<RuleDraft[]>([])
  const [exportingMode, setExportingMode] = useState<OperatorCommissionExportMode | null>(null)
  // 已结清总览：年度、月份默认展开，进入页面即可看到运营人明细，需要时再收起。
  const [collapsedSummaryYears, setCollapsedSummaryYears] = useState<Set<string>>(() => new Set())
  const [collapsedSummaryPeriods, setCollapsedSummaryPeriods] = useState<Set<string>>(() => new Set())
  const summaryGroups = useMemo(() => groupTotalsByYearMonth(summary ?? []), [summary])
  const summarizeSummaryRows = (rows: OperatorCommissionSummaryTotal[]) =>
    rows.reduce(
      (sum, row) => ({
        amount: sum.amount + row.amount,
        missingRateCount: sum.missingRateCount + row.missingRateCount,
      }),
      { amount: 0, missingRateCount: 0 },
    )

  const selected = useMemo(() => new Set(selectedRowsByKey.keys()), [selectedRowsByKey])
  const rowsByKey = useMemo(() => new Map(rows.map((row) => [keyOf(row), row])), [rows])
  const selectedRows = useMemo(
    // 当前页的行用最新 props 覆盖缓存，翻页离开的行继续用勾选时的快照。
    () => [...selectedRowsByKey.entries()].map(([key, row]) => rowsByKey.get(key) ?? row),
    [selectedRowsByKey, rowsByKey],
  )
  // 筛选条件（不含页码）变化时，清空跨页勾选，避免把筛选外的旧行带进提交。
  const filterKey = [
    filters.q,
    filters.month,
    filters.dateFrom,
    filters.dateTo,
    filters.shippingDateFrom,
    filters.shippingDateTo,
    filters.clearanceDateFrom,
    filters.clearanceDateTo,
    filters.freightOnly ? '1' : '0',
    filters.shops.join(','),
    filters.salespeople.join(','),
    filters.shopGroups.join(','),
  ].join('|')
  const lastFilterKey = useRef(filterKey)
  useEffect(() => {
    if (lastFilterKey.current === filterKey) return
    lastFilterKey.current = filterKey
    setSelectedRowsByKey(new Map())
  }, [filterKey])
  const selectedItems = selectedRows.map((row) => ({
    business_order_id: row.order_id,
    operator_id: row.operator_id,
  }))
  const exportPending = exportingMode !== null
  /** 已结清页的「取消结清」模式：readOnly 下仅允许勾选已确认结清的记录。 */
  const selectingForCancel = readOnly && canCancelClearances
  const selectionEnabled = !readOnly || selectingForCancel
  const isRowSelectable = useCallback(
    (row: OperatorCommissionRow) =>
      selectingForCancel ? row.clearance_status === 'confirmed' : rowHasRate(row),
    [selectingForCancel],
  )
  const selectableRows = useMemo(
    () => rows.filter((row) => isRowSelectable(row)),
    [rows, isRowSelectable],
  )
  const allSelectableSelected =
    selectableRows.length > 0 && selectableRows.every((row) => selected.has(keyOf(row)))
  const someSelectableSelected = selectableRows.some((row) => selected.has(keyOf(row)))
  const selectAllRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelectableSelected && !allSelectableSelected
    }
  }, [someSelectableSelected, allSelectableSelected])
  const currentExchangeRate = useMemo(() => {
    const value = Number(exchangeRate)
    return Number.isFinite(value) && value > 0 ? value : null
  }, [exchangeRate])
  const pageTotals = useMemo(() => summarizeOperatorRows(rows, currentExchangeRate), [rows, currentExchangeRate])
  const selectedTotals = useMemo(
    () => summarizeOperatorRows(selectedRows, currentExchangeRate),
    [selectedRows, currentExchangeRate],
  )
  const pageProductRowCount = useMemo(
    () => rows.reduce((count, row) => count + Math.max(1, row.products.length), 0),
    [rows],
  )
  const selectedProductRowCount = useMemo(
    () => selectedRows.reduce((count, row) => count + Math.max(1, row.products.length), 0),
    [selectedRows],
  )
  /** 未提交/未确认结清的美元订单才允许改汇率（提交后汇率锁定）。 */
  const editableUsdOrderIds = useMemo(() => {
    const ids = new Set<string>()
    for (const row of rows) {
      if (row.currency !== 'USD') continue
      if (row.clearance_status === 'pending' || row.clearance_status === 'confirmed') continue
      ids.add(row.order_id)
    }
    return [...ids]
  }, [rows])

  const canAssignOrders =
    !readOnly && (canManageClearance || actorRole === 'sales' || actorRole === 'supervisor')
  const isSalespersonView = actorRole === 'sales' || actorRole === 'supervisor'
  // 调整提成已改为表内直接编辑，操作列只在需要「指定运营」时出现。
  const showActionColumn = !readOnly && canAssignOrders
  const [visibleColumns, setVisibleColumns] = useState<Set<OptionalOperatorColumn>>(new Set())
  const tableColumnCount =
    15 + (selectionEnabled ? 1 : 0) + (showActionColumn ? 1 : 0) + visibleColumns.size

  function toggleVisibleColumn(column: OptionalOperatorColumn, checked: boolean) {
    setVisibleColumns((current) => {
      const next = new Set(current)
      if (checked) next.add(column)
      else next.delete(column)
      return next
    })
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / OPERATOR_COMMISSION_PAGE_SIZE))

  function toggleRow(row: OperatorCommissionRow) {
    if (!rowHasRate(row)) return
    const key = keyOf(row)
    setSelectedRowsByKey((current) => {
      const next = new Map(current)
      if (next.has(key)) next.delete(key)
      else next.set(key, row)
      return next
    })
  }

  function toggleSelectAll(checked: boolean) {
    setSelectedRowsByKey((current) => {
      const next = new Map(current)
      // 全选只增删本页行，其他页已勾选的记录保留。
      for (const row of selectableRows) {
        const key = keyOf(row)
        if (checked) next.set(key, row)
        else next.delete(key)
      }
      return next
    })
  }

  const keepViewQuery = pathname.startsWith('/finance/commission') ? '?view=operator' : ''

  function pageHref(page: number) {
    const params = new URLSearchParams()
    if (filters.q) params.set('q', filters.q)
    if (filters.month) params.set('month', filters.month)
    if (filters.dateFrom) params.set('dateFrom', filters.dateFrom)
    if (filters.dateTo) params.set('dateTo', filters.dateTo)
    if (filters.shippingDateFrom) params.set('shippingDateFrom', filters.shippingDateFrom)
    if (filters.shippingDateTo) params.set('shippingDateTo', filters.shippingDateTo)
    if (filters.clearanceDateFrom) params.set('clearanceDateFrom', filters.clearanceDateFrom)
    if (filters.clearanceDateTo) params.set('clearanceDateTo', filters.clearanceDateTo)
    filters.shops.forEach((id) => params.append('shops', id))
    filters.salespeople.forEach((id) => params.append('salespeople', id))
    filters.shopGroups.forEach((id) => params.append('shopGroups', id))
    if (pathname.startsWith('/finance/commission')) params.set('view', 'operator')
    if (page > 1) params.set('page', String(page))
    const query = params.toString()
    return query ? `${pathname}?${query}` : pathname
  }

  function openRulesDialog() {
    const shopId = rulesShopId || shops[0]?.id || ''
    setRulesShopId(shopId)
    setRulesRows(
      toDraft(
        shopRules
          .filter((rule) => rule.shop_id === shopId)
          .map((rule) => ({
            operator_id: rule.operator_id,
            share_percent: Number(rule.share_percent),
            product_commission_rate: Number(rule.product_commission_rate),
            rate_mode: rule.rate_mode,
          })),
      ),
    )
    setRulesDialogOpen(true)
  }

  function changeRulesShop(shopId: string) {
    setRulesShopId(shopId)
    setRulesRows(
      toDraft(
        shopRules
          .filter((rule) => rule.shop_id === shopId)
          .map((rule) => ({
            operator_id: rule.operator_id,
            share_percent: Number(rule.share_percent),
            product_commission_rate: Number(rule.product_commission_rate),
            rate_mode: rule.rate_mode,
          })),
      ),
    )
  }

  function saveRules() {
    const parsed = parseDrafts(rulesRows)
    if ('error' in parsed) {
      toast.error(parsed.error)
      return
    }
    startTransition(async () => {
      const result = await saveShopOperatorRules({ shop_id: rulesShopId, rules: parsed.rules })
      if (!result.ok) {
        toast.error(result.error ?? '保存失败')
        return
      }
      toast.success('店铺运营规则已保存')
      setRulesDialogOpen(false)
      router.refresh()
    })
  }

  function openAssignmentDialog(row: OperatorCommissionRow) {
    const current = rows
      .filter((item) => item.order_id === row.order_id && item.has_assignment)
      .map((item) => ({
        operator_id: item.operator_id,
        share_percent: item.share_percent,
        product_commission_rate: item.product_commission_rate,
        rate_mode: item.rate_mode,
      }))
    setAssignmentTarget(row)
    setAssignmentRows(toDraft(current))
  }

  function saveAssignment(clear: boolean) {
    if (!assignmentTarget) return
    const rules = clear ? [] : parseDrafts(assignmentRows)
    if (!clear && 'error' in rules) {
      toast.error(rules.error)
      return
    }
    startTransition(async () => {
      const result = await saveOrderOperatorAssignments({
        business_order_id: assignmentTarget.order_id,
        rules: clear ? [] : (rules as { rules: OperatorRuleInput[] }).rules,
      })
      if (!result.ok) {
        toast.error(result.error ?? '保存失败')
        return
      }
      toast.success(clear ? '已清除订单指定，恢复店铺规则' : '订单运营已指定')
      setAssignmentTarget(null)
      setSelectedRowsByKey(new Map())
      router.refresh()
    })
  }

  function saveExchangeRate() {
    if (currentExchangeRate == null) {
      toast.error('请填写大于 0 的美元兑人民币汇率')
      return
    }
    if (editableUsdOrderIds.length === 0) {
      toast.error('当前页没有可修改汇率的美元订单（已提交结清的订单汇率已锁定）')
      return
    }
    startExchangeRateTransition(async () => {
      const result = await saveOperatorCommissionExchangeRate({
        business_order_ids: editableUsdOrderIds,
        settlement_exchange_rate_to_cny: currentExchangeRate,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '汇率保存失败')
        return
      }
      const applied = result.appliedCount ?? editableUsdOrderIds.length
      const skipped = result.skippedCount ?? 0
      toast.success(
        skipped > 0
          ? `已将汇率应用到当前页 ${applied} 个美元订单（${skipped} 个未关联客户已跳过）`
          : `已将汇率应用到当前页 ${applied} 个美元订单`,
      )
      router.refresh()
    })
  }

  /** 服务端单次最多处理 500 条；跨页勾选累计后需要分批提交。 */
  const MAX_CLEARANCE_ITEMS = 500
  function withinBatchLimit() {
    if (selectedItems.length <= MAX_CLEARANCE_ITEMS) return true
    toast.error(
      `单次最多处理 ${MAX_CLEARANCE_ITEMS} 条，当前已选 ${selectedItems.length} 条，请分批提交`,
    )
    return false
  }

  function submitClearance(direct: boolean) {
    if (selectedItems.length === 0 || !withinBatchLimit()) return
    if (selectedRows.some((row) => !rowHasRate(row))) {
      toast.error('所选记录中有美元订单缺汇率，请先保存美元兑人民币汇率')
      return
    }
    startTransition(async () => {
      const result = await submitOperatorCommissionClearance({
        items: selectedItems,
        period,
        direct,
      })
      if (!result.ok) {
        toast.error(result.error ?? '提交失败')
        return
      }
      toast.success(direct ? '已直接结清运营提成' : '已提交运营提成结清，等待运营确认')
      setSubmitDialogOpen(false)
      setSelectedRowsByKey(new Map())
      router.refresh()
    })
  }

  function withdrawSelected() {
    if (selectedItems.length === 0 || !withinBatchLimit()) return
    startTransition(async () => {
      const result = await resetOperatorCommissionClearance({ items: selectedItems })
      if (!result.ok) {
        toast.error(result.error ?? '撤回失败')
        return
      }
      toast.success('已撤回所选运营提成结清')
      setWithdrawDialogOpen(false)
      setSelectedRowsByKey(new Map())
      router.refresh()
    })
  }

  function cancelSelected() {
    if (selectedItems.length === 0 || !withinBatchLimit()) return
    startTransition(async () => {
      const result = await cancelOperatorCommissionClearance({ items: selectedItems })
      if (!result.ok) {
        toast.error(result.error ?? '取消结清失败')
        return
      }
      toast.success('已取消所选运营提成结清')
      setCancelClearanceDialogOpen(false)
      setSelectedRowsByKey(new Map())
      router.refresh()
    })
  }

  function confirmSelected() {
    if (selectedItems.length === 0 || !withinBatchLimit()) return
    startTransition(async () => {
      const result = await confirmOperatorCommissionClearance({ items: selectedItems })
      if (!result.ok) {
        toast.error(result.error ?? '确认失败')
        return
      }
      toast.success('运营提成已确认结清')
      setSelectedRowsByKey(new Map())
      router.refresh()
    })
  }

  function rejectSelected() {
    if (selectedItems.length === 0 || !withinBatchLimit()) return
    startTransition(async () => {
      const result = await rejectOperatorCommissionClearance({
        items: selectedItems,
        reason: rejectReason,
      })
      if (!result.ok) {
        toast.error(result.error ?? '驳回失败')
        return
      }
      toast.success('已驳回所选运营提成')
      setRejectDialogOpen(false)
      setRejectReason('')
      setSelectedRowsByKey(new Map())
      router.refresh()
    })
  }

  async function downloadExport(mode: OperatorCommissionExportMode = 'filtered') {
    if (exportPending) return
    if (mode === 'selected' && selectedItems.length === 0) return
    setExportingMode(mode)
    try {
      const response = await fetch('/api/finance/operator-commissions/export/xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filterQuery:
            mode === 'all' ? '' : businessOrderCommissionFilterQuery({ ...filters, page: 1 }),
          scope: exportScope,
          pendingOnly: exportPendingOnly,
          items: mode === 'selected' ? selectedItems : undefined,
        }),
      })
      if (!response.ok) {
        let message = `导出失败（${response.status}）`
        try {
          const data = (await response.json()) as { error?: string }
          if (data?.error) message = data.error
        } catch {
          // 错误体不是 JSON 时保留默认提示
        }
        toast.error(message)
        return
      }
      const blob = await response.blob()
      const match = response.headers
        .get('Content-Disposition')
        ?.match(/filename\*=UTF-8''([^;]+)/i)
      const date = chinaToday()
      const fileName = match ? decodeURIComponent(match[1]) : `运营提成明细_${date}.xlsx`
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      link.click()
      URL.revokeObjectURL(url)
      toast.success(
        mode === 'all'
          ? '已导出全部运营提成记录'
          : mode === 'selected'
            ? `已导出勾选的 ${selectedItems.length} 单运营提成`
            : `已导出当前筛选的 ${totalCount} 个订单提成`,
      )
    } catch {
      toast.error('导出失败，请稍后重试')
    } finally {
      setExportingMode(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-4 py-2 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <span className="text-xs text-muted-foreground">
          导出一个产品一行；可导出当前筛选、全部记录或勾选记录，均不受分页限制。
        </span>
        <div className="flex flex-wrap gap-2">
          {selectedRows.length > 0 && (
            <Button
              type="button"
              size="sm"
              disabled={exportPending}
              onClick={() => downloadExport('selected')}
              title="只导出当前勾选的记录"
            >
              <Download className="mr-1.5 h-4 w-4" />
              {exportingMode === 'selected'
                ? '导出中…'
                : `导出勾选（${selectedRows.length}）`}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={exportPending}
            onClick={() => downloadExport('filtered')}
            title="按当前筛选导出全部匹配记录（不受分页限制）"
          >
            <Download className="mr-1.5 h-4 w-4" />
            {exportingMode === 'filtered' ? '导出中…' : `导出当前筛选（${totalCount}）`}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={exportPending}
            onClick={() => downloadExport('all')}
            title="忽略筛选条件，导出该范围下的全部记录"
          >
            <Download className="mr-1.5 h-4 w-4" />
            {exportingMode === 'all' ? '导出中…' : '导出全部'}
          </Button>
        </div>
      </div>
      {showSummary && summary && (
        <section className="space-y-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-semibold">已结清运营提成总览</h2>
              <p className="text-sm text-muted-foreground">
                按年度 → 结清归属月汇总，展开月份可查看各运营人明细；美元按结清时锁定的汇率折算。
              </p>
            </div>
            {actorRole !== 'operations' && summary.length > 0 && (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setCollapsedSummaryYears(new Set())
                    setCollapsedSummaryPeriods(new Set())
                  }}
                >
                  展开全部明细
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setCollapsedSummaryYears(new Set(summaryGroups.map((group) => group.year)))
                    setCollapsedSummaryPeriods(
                      new Set(summaryGroups.flatMap((group) => group.months.map((month) => month.period))),
                    )
                  }}
                >
                  收起全部
                </Button>
              </div>
            )}
          </div>
          {summary.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">暂无已结清运营提成</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] text-sm">
                <thead className="border-b text-left text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">年度 / 月份 / 运营</th>
                    <th className="px-3 py-2 text-right font-medium">运营提成</th>
                  </tr>
                </thead>
                <tbody>
                  {summaryGroups.map((group) => {
                    const yearCollapsed = collapsedSummaryYears.has(group.year)
                    const yearAmounts = summarizeSummaryRows(group.months.flatMap((month) => month.rows))
                    return (
                      <Fragment key={group.year}>
                        <tr className="border-b bg-muted/50 font-medium">
                          <td className="px-3 py-2">
                            <button
                              type="button"
                              className="inline-flex items-center gap-1.5 text-left"
                              aria-expanded={!yearCollapsed}
                              onClick={() =>
                                setCollapsedSummaryYears((current) => {
                                  const next = new Set(current)
                                  if (next.has(group.year)) next.delete(group.year)
                                  else next.add(group.year)
                                  return next
                                })
                              }
                            >
                              {yearCollapsed ? (
                                <ChevronRight className="h-4 w-4" />
                              ) : (
                                <ChevronDown className="h-4 w-4" />
                              )}
                              <span>{group.year} 年</span>
                              <span className="text-xs font-normal text-muted-foreground">
                                {group.months.length} 个月
                              </span>
                            </button>
                          </td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums">
                            {formatCommissionAmount(yearAmounts.amount)}
                            {yearAmounts.missingRateCount > 0 && (
                              <span className="ml-2 text-xs font-normal text-amber-600">
                                {yearAmounts.missingRateCount} 条美元订单未计入
                              </span>
                            )}
                          </td>
                        </tr>
                        {!yearCollapsed &&
                          group.months.map((month) => {
                            const monthAmounts = summarizeSummaryRows(month.rows)
                            const monthExpanded =
                              actorRole !== 'operations' && !collapsedSummaryPeriods.has(month.period)
                            return (
                              <Fragment key={month.period}>
                                <tr className="border-b bg-muted/20 font-medium">
                                  <td className="px-3 py-2 pl-7">
                                    {actorRole !== 'operations' ? (
                                      <button
                                        type="button"
                                        className="inline-flex items-center gap-1.5 text-left"
                                        aria-expanded={monthExpanded}
                                        onClick={() =>
                                          setCollapsedSummaryPeriods((current) => {
                                            const next = new Set(current)
                                            if (next.has(month.period)) next.delete(month.period)
                                            else next.add(month.period)
                                            return next
                                          })
                                        }
                                      >
                                        {monthExpanded ? (
                                          <ChevronDown className="h-4 w-4" />
                                        ) : (
                                          <ChevronRight className="h-4 w-4" />
                                        )}
                                        <span className="tabular-nums">{month.period}</span>
                                        <span className="text-xs font-normal text-muted-foreground">
                                          {month.rows.length} 人
                                        </span>
                                      </button>
                                    ) : (
                                      <span className="tabular-nums">{month.period}</span>
                                    )}
                                  </td>
                                  <td className="px-3 py-2 text-right font-medium tabular-nums">
                                    {formatCommissionAmount(monthAmounts.amount)}
                                    {monthAmounts.missingRateCount > 0 && (
                                      <span className="ml-2 text-xs font-normal text-amber-600">
                                        {monthAmounts.missingRateCount} 条美元订单未计入
                                      </span>
                                    )}
                                  </td>
                                </tr>
                                {monthExpanded &&
                                  month.rows.map((total) => (
                                    <tr
                                      key={`${total.operatorName}-${total.period}`}
                                      className="border-b last:border-0"
                                    >
                                      <td className="px-3 py-2 pl-12">{total.operatorName}</td>
                                      <td className="px-3 py-2 text-right font-medium tabular-nums">
                                        {formatCommissionAmount(total.amount)}
                                        {total.missingRateCount > 0 && (
                                          <span className="ml-2 text-xs font-normal text-amber-600">
                                            {total.missingRateCount} 条美元订单未计入
                                          </span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                              </Fragment>
                            )
                          })}
                      </Fragment>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 font-semibold">
                    <td className="px-3 py-2">
                      合计
                      <span className="ml-2 text-xs font-normal text-muted-foreground">
                        共 {summaryGroups.length} 个年度 · {summary.length} 条汇总
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">
                      {formatCommissionAmount(summary.reduce((sum, total) => sum + total.amount, 0))}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </section>
      )}

      {!readOnly && (canManageClearance || canManageRules || canEditCommission || canConfirmSelf) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          {canManageClearance && (
            <>
              <Button
                type="button"
                disabled={selectedItems.length === 0}
                onClick={() => setSubmitDialogOpen(true)}
              >
                <CheckCircle2 className="mr-1.5 h-4 w-4" />
                提交结清（{selectedItems.length}）
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={selectedItems.length === 0}
                onClick={() => setWithdrawDialogOpen(true)}
              >
                <RotateCcw className="mr-1.5 h-4 w-4" />
                撤回结清
              </Button>
              {selectedRows.length > 0 && (
                <span className="text-sm text-muted-foreground">
                  已选 {selectedRows.length} 个订单提成 · {selectedProductRowCount} 个产品行 · 总提成{' '}
                  <span className="font-medium text-sky-950 tabular-nums">
                    {formatCommissionAmount(selectedTotals.commissionTotal)}
                  </span>
                </span>
              )}
            </>
          )}
          {canConfirmSelf && !canManageClearance && (
            <>
              <Button type="button" disabled={selectedItems.length === 0} onClick={confirmSelected}>
                <CheckCircle2 className="mr-1.5 h-4 w-4" />
                确认结清（{selectedItems.length}）
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={selectedItems.length === 0}
                onClick={() => setRejectDialogOpen(true)}
              >
                <XCircle className="mr-1.5 h-4 w-4" />
                驳回
              </Button>
            </>
          )}
          {canManageRules && (
            <Button type="button" variant="outline" onClick={openRulesDialog}>
              <Settings2 className="mr-1.5 h-4 w-4" />
              店铺运营规则
            </Button>
          )}
          {canManageRules && (
            <CommissionRuleSettings line="operator" rules={commissionRules} tagOptions={tagOptions} />
          )}
          <span className="text-xs text-muted-foreground">
            运营提成 = 产品实收 × 提点% × 本人份额%；订单指定运营后不再叠加店铺规则。未结清记录可逐个产品行修改提点或调整订单份额，提成按当前提点自动重算，留空保存即恢复自动值，提交结清后锁定。
          </span>
        </div>
      )}

      {selectingForCancel && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <Button
            type="button"
            variant="outline"
            disabled={selectedItems.length === 0 || pending}
            onClick={() => setCancelClearanceDialogOpen(true)}
          >
            <RotateCcw className="mr-1.5 h-4 w-4" />
            取消结清（{selectedItems.length}）
          </Button>
          {selectedRows.length > 0 && (
            <span className="text-sm text-muted-foreground">
              已选 {selectedRows.length} 个订单提成 · 总提成{' '}
              <span className="font-medium text-sky-950 tabular-nums">
                {formatCommissionAmount(selectedTotals.commissionTotal)}
              </span>
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            仅可取消当前页已结清的记录；取消后回到未结清状态，可重新调整提点/份额并再次提交，已结清汇总同步回退。
          </span>
        </div>
      )}

      {!readOnly && canManageExchangeRate && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <label htmlFor="operator-exchange-rate" className="text-sm font-medium">
            USD→CNY 汇率
          </label>
          <Input
            id="operator-exchange-rate"
            type="number"
            min="0"
            step="0.0001"
            placeholder="填写美元兑人民币汇率"
            value={exchangeRate}
            onChange={(event) => setExchangeRate(event.target.value)}
            className="w-[260px]"
          />
          <Button
            type="button"
            variant="outline"
            disabled={
              exchangeRatePending ||
              currentExchangeRate == null ||
              editableUsdOrderIds.length === 0
            }
            onClick={saveExchangeRate}
          >
            保存并应用当前页
          </Button>
          <span className="text-xs text-muted-foreground">
            美元订单需先保存汇率才能结清；提交结清后汇率锁定，与业务提成共用订单汇率。
          </span>
        </div>
      )}

      {showFilters && (
        <form className="rounded-xl border bg-card shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
            <h2 className="text-sm font-semibold">筛选运营提成</h2>
            <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
              共 {totalCount} 个订单提成
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 p-4">
            <input type="hidden" name="page" value="1" />
            {pathname.startsWith('/finance/commission') && <input type="hidden" name="view" value="operator" />}
            {filters.month && <input type="hidden" name="month" value={filters.month} />}
            <Input
              name="q"
              defaultValue={filters.q}
              placeholder="订单号/平台单号/发货单号/收款账户/产品/SKU"
              className="min-w-[280px] flex-[1_1_320px]"
            />
            <DateRangePicker
              key={`order-date-${filters.dateFrom ?? ''}-${filters.dateTo ?? ''}`}
              from={filters.dateFrom}
              to={filters.dateTo}
              label="下单日期"
              className="w-[190px] shrink-0"
            />
            {exportScope === 'settled' ? (
              <DateRangePicker
                key={`clearance-date-${filters.clearanceDateFrom ?? ''}-${filters.clearanceDateTo ?? ''}`}
                from={filters.clearanceDateFrom}
                to={filters.clearanceDateTo}
                nameFrom="clearanceDateFrom"
                nameTo="clearanceDateTo"
                label="结清日期"
                className="w-[190px] shrink-0"
              />
            ) : (
              <DateRangePicker
                key={`shipping-date-${filters.shippingDateFrom ?? ''}-${filters.shippingDateTo ?? ''}`}
                from={filters.shippingDateFrom}
                to={filters.shippingDateTo}
                nameFrom="shippingDateFrom"
                nameTo="shippingDateTo"
                label="发货日期"
                className="w-[190px] shrink-0"
              />
            )}
            <MultiSelect name="shops" label="店铺" options={shops} selected={filters.shops} />
            {!isSalespersonView && (
              <MultiSelect
                name="salespeople"
                label="业务员"
                options={salespeople}
                selected={filters.salespeople}
              />
            )}
            <MultiSelect
              name="shopGroups"
              label="店铺分组"
              options={shopGroups}
              selected={filters.shopGroups}
            />
            <DisplayColumnSelector
              visibleColumns={visibleColumns}
              onToggle={toggleVisibleColumn}
            />
            <div className="flex w-full flex-wrap items-center gap-2">
              <Button type="submit">筛选</Button>
              <Button asChild type="button" variant="outline">
                <Link
                  href={`${pathname}${keepViewQuery}`}
                  onClick={(event) => event.currentTarget.closest('form')?.reset()}
                >
                  清空
                </Link>
              </Button>
            </div>
          </div>
        </form>
      )}

      <div className="min-w-[1680px] overflow-visible rounded-md border">
        <Table containerClassName="overflow-visible" className="w-full min-w-[1680px] text-sm">
          <TableHeader>
            <TableRow className="bg-background">
              {selectionEnabled && (
                <TableHead className="sticky top-0 z-20 w-9 bg-background shadow-sm">
                  {selectableRows.length > 0 && (
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      className="h-4 w-4 rounded border-gray-300"
                      aria-label={selectingForCancel ? '全选本页已结清记录' : '全选本页可结清记录'}
                      title={selectingForCancel ? '全选本页已结清记录' : '全选本页可结清记录'}
                      checked={allSelectableSelected}
                      onChange={(event) => toggleSelectAll(event.target.checked)}
                    />
                  )}
                </TableHead>
              )}
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">订单日期</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">订单号</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">发货单号</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">店铺</TableHead>
              {OPTIONAL_OPERATOR_COLUMNS.filter(([column]) => visibleColumns.has(column)).map(
                ([column, label]) => (
                  <TableHead key={column} className="sticky top-0 z-20 bg-background shadow-sm">
                    {label}
                  </TableHead>
                ),
              )}
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">客户</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">业务员</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">运营</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">份额</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">产品名称 / 规格</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">数量</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">产品实收金额</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">汇率</TableHead>
              <TableHead className="sticky top-0 z-20 min-w-[176px] bg-background text-right shadow-sm">运营提点</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background text-right shadow-sm">运营提成</TableHead>
              <TableHead className="sticky top-0 z-20 bg-background shadow-sm">结清状态</TableHead>
              {showActionColumn && (
                <TableHead className="sticky top-0 z-20 w-32 bg-background shadow-sm">操作</TableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={tableColumnCount}
                  className="py-10 text-center text-sm text-muted-foreground"
                >
                  当前筛选下没有运营提成记录，请先配置店铺运营规则或在订单上指定运营。
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row, rowIndex) => {
                const key = keyOf(row)
                const isSelf = row.operator_id === actorId
                const hasRate = rowHasRate(row)
                const commissionEditable = rowIsCommissionEditable(row)
                const productLines = row.products?.length ? row.products : [null]
                const rowSpan = productLines.length
                return productLines.map((product, productIndex) => {
                  const isFirst = productIndex === 0
                  return (
                    <TableRow
                      key={`${key}-${productIndex}-${product?.item_id ?? 'none'}`}
                      className={cn(
                        isSelf && 'bg-primary/[0.03]',
                        isFirst && rowIndex > 0 && 'border-t-2 border-t-border',
                      )}
                    >
                      {isFirst && selectionEnabled && (
                        <TableCell rowSpan={rowSpan} className="align-top">
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded border-gray-300"
                            checked={selected.has(key)}
                            disabled={!isRowSelectable(row)}
                            title={
                              isRowSelectable(row)
                                ? undefined
                                : selectingForCancel
                                  ? '仅已结清记录可取消结清'
                                  : '请先保存美元兑人民币汇率，计算运营提成后再提交结清'
                            }
                            onChange={() => toggleRow(row)}
                          />
                        </TableCell>
                      )}
                      {isFirst && (
                        <>
                          <TableCell rowSpan={rowSpan} className="whitespace-nowrap align-top tabular-nums">
                            {row.order_date}
                          </TableCell>
                          <TableCell rowSpan={rowSpan} className="whitespace-nowrap align-top">
                            {row.order_number || '—'}
                          </TableCell>
                          <TableCell
                            rowSpan={rowSpan}
                            className="max-w-40 whitespace-normal break-words align-top text-xs"
                            title={row.shipping_number ?? undefined}
                          >
                            {row.shipping_number || '—'}
                          </TableCell>
                          <TableCell rowSpan={rowSpan} className="max-w-36 truncate align-top">
                            {row.shop_name || '—'}
                          </TableCell>
                          {visibleColumns.has('shipping_date') && (
                            <TableCell rowSpan={rowSpan} className="whitespace-nowrap align-top">
                              {row.shipping_dates.join('、') || '—'}
                            </TableCell>
                          )}
                          {visibleColumns.has('shop_group') && (
                            <TableCell rowSpan={rowSpan} className="max-w-32 truncate align-top">
                              {row.shop_group_name || '—'}
                            </TableCell>
                          )}
                          <TableCell rowSpan={rowSpan} className="max-w-36 truncate align-top">
                            {row.customer_name || '—'}
                          </TableCell>
                          <TableCell rowSpan={rowSpan} className="max-w-32 truncate align-top">
                            {row.salesperson_name}
                          </TableCell>
                          <TableCell rowSpan={rowSpan} className="whitespace-nowrap align-top">
                            {row.operator_name}
                            {row.has_assignment ? (
                              <Badge variant="outline" className="ml-1.5 border-sky-200 bg-sky-50 text-[10px] text-sky-700">
                                订单指定
                              </Badge>
                            ) : null}
                            {row.has_manual_override ? (
                              <Badge
                                variant="outline"
                                className="ml-1.5 border-amber-200 bg-amber-50 text-[10px] text-amber-700"
                                title={overrideSummary(row)}
                              >
                                手动调整
                              </Badge>
                            ) : null}
                          </TableCell>
                        </>
                      )}
                      <TableCell className="min-w-[128px] text-right align-top tabular-nums">
                        {isFirst ? (
                          canEditCommission && commissionEditable ? (
                            <OperatorShareEditor row={row} />
                          ) : (
                            <>
                              {row.share_percent}%
                              {row.override_share_percent != null && (
                                <div className="text-[10px] font-normal text-amber-600">手动</div>
                              )}
                              {canEditCommission && !commissionEditable && (
                                <div
                                  className="text-[10px] font-normal text-muted-foreground"
                                  title="已提交或已确认结清，需先撤回结清后才能修改"
                                >
                                  已锁定
                                </div>
                              )}
                            </>
                          )
                        ) : (
                          <span
                            className="text-xs text-muted-foreground tabular-nums"
                            title="同一订单的产品行共用订单级份额"
                          >
                            {row.share_percent}%
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="min-w-44 max-w-64 align-top">
                        <div className="truncate font-medium" title={product?.product_name ?? undefined}>
                          {product?.product_name || '—'}
                        </div>
                        <div className="mt-0.5 truncate text-xs text-muted-foreground">
                          {product?.product_sku ? `SKU ${product.product_sku}` : '无 SKU'}
                        </div>
                      </TableCell>
                      <TableCell className="text-right align-top tabular-nums">
                        {product ? formatAmount(product.quantity) : '—'}
                      </TableCell>
                      <TableCell className="text-right align-top tabular-nums">
                        {product ? formatRowCny(product.product_received_amount, row, currentExchangeRate) : '—'}
                      </TableCell>
                      {isFirst && (
                        <TableCell rowSpan={rowSpan} className="whitespace-nowrap text-right align-top tabular-nums">
                          {row.currency !== 'USD' ? (
                            <span className="text-xs text-muted-foreground">—</span>
                          ) : displayRate(row, currentExchangeRate) != null ? (
                            <span className="text-xs text-muted-foreground">
                              ×{Number(displayRate(row, currentExchangeRate)).toFixed(4)}
                              {hasRate ? null : (
                                <span className="ml-1 text-amber-600" title="页面填写的汇率尚未保存，保存后用于结清">
                                  未保存
                                </span>
                              )}
                            </span>
                          ) : (
                            <Badge
                              variant="outline"
                              className="border-amber-200 bg-amber-50 text-[10px] text-amber-700"
                            >
                              缺汇率
                            </Badge>
                          )}
                        </TableCell>
                      )}
                      <TableCell className="min-w-[176px] text-right align-top tabular-nums">
                        {canEditCommission && commissionEditable && product ? (
                          <OperatorItemRateEditor row={row} product={product} />
                        ) : (
                          <div className="leading-tight">
                            <div>{product ? `${product.commission_rate}%` : '—'}</div>
                            <div
                              className={cn(
                                'truncate text-[10px]',
                                product?.override_commission_rate != null
                                  ? 'text-amber-600'
                                  : 'text-muted-foreground',
                              )}
                              title={
                                product?.override_commission_rate != null
                                  ? '手动提点'
                                  : row.rate_mode === 'rules'
                                    ? (row.commission_rule_name ?? '规则未命中（0%）')
                                    : '固定点数'
                              }
                            >
                              {product?.override_commission_rate != null
                                ? '手动提点'
                                : row.rate_mode === 'rules'
                                  ? (row.commission_rule_name ?? '规则未命中（0%）')
                                  : '固定点数'}
                            </div>
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="min-w-[120px] text-right align-top font-medium tabular-nums">
                        <div>
                          {product ? formatRowCny(product.commission_amount, row, currentExchangeRate) : '—'}
                        </div>
                        {isFirst && row.override_commission_amount != null && (
                          <OperatorManualAmountNote
                            row={row}
                            pageRate={currentExchangeRate}
                            readOnly={!canEditCommission || !commissionEditable}
                          />
                        )}
                      </TableCell>
                      {isFirst && (
                        <>
                          <TableCell rowSpan={rowSpan} className="whitespace-nowrap align-top">
                            <Badge variant="outline" className={statusBadgeClass(row.clearance_status)}>
                              {row.clearance_status ? STATUS_LABELS[row.clearance_status] : '未结清'}
                            </Badge>
                            {row.clearance_period && (
                              <span className="ml-1.5 text-xs text-muted-foreground">{row.clearance_period}</span>
                            )}
                          </TableCell>
                          {showActionColumn && (
                            <TableCell rowSpan={rowSpan} className="align-top">
                              <div className="flex flex-wrap gap-1.5">
                                {canAssignOrders && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="whitespace-nowrap"
                                    onClick={() => openAssignmentDialog(row)}
                                  >
                                    指定运营
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          )}
                        </>
                      )}
                    </TableRow>
                  )
                })
              })
            )}
            {rows.length > 0 && (
              <OperatorTotalsRow
                label={`本页合计（${pageTotals.rowCount} 个订单提成 · ${pageProductRowCount} 个产品行）`}
                totals={pageTotals}
                showCheckboxColumn={selectionEnabled}
                showActionColumn={showActionColumn}
                extraColumns={visibleColumns.size}
              />
            )}
            {selectedRows.length > 0 && (
              <OperatorTotalsRow
                label={`已选合计（${selectedRows.length} 个订单提成 · ${selectedProductRowCount} 个产品行）`}
                totals={selectedTotals}
                showCheckboxColumn={selectionEnabled}
                showActionColumn={showActionColumn}
                extraColumns={visibleColumns.size}
              />
            )}
          </TableBody>
        </Table>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button asChild variant="outline" size="sm" disabled={filters.page <= 1}>
            <Link href={pageHref(Math.max(1, filters.page - 1))}>上一页</Link>
          </Button>
          <span className="tabular-nums text-muted-foreground">
            {filters.page} / {totalPages}
          </span>
          <Button asChild variant="outline" size="sm" disabled={filters.page >= totalPages}>
            <Link href={pageHref(Math.min(totalPages, filters.page + 1))}>下一页</Link>
          </Button>
        </div>
      )}

      <Dialog open={submitDialogOpen} onOpenChange={setSubmitDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>提交运营提成结清</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              已选 {selectedItems.length} 个订单提成（{selectedProductRowCount} 个产品行）。提交后运营在「我的提成」确认；直接结清会立即锁定金额。
            </p>
            <label className="block space-y-1">
              <span className="text-xs text-muted-foreground">结清归属月</span>
              <Input type="month" value={period} onChange={(event) => setPeriod(event.target.value)} />
            </label>
            <div className="rounded-md border bg-muted/40 px-3 py-2">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">已选记录</span>
                <span className="tabular-nums">{selectedRows.length} 个订单提成</span>
              </div>
              <div className="mt-1 flex items-center justify-between">
                <span className="font-medium">总提成</span>
                <span className="font-semibold text-sky-950 tabular-nums">
                  {formatCommissionAmount(selectedTotals.commissionTotal)}
                </span>
              </div>
              {selectedTotals.missingRateRows > 0 && (
                <p className="mt-1 text-xs text-amber-600">
                  {selectedTotals.missingRateRows} 条美元订单缺汇率未计入
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSubmitDialogOpen(false)}>
              取消
            </Button>
            <Button type="button" disabled={pending} onClick={() => submitClearance(false)}>
              提交待确认
            </Button>
            <Button type="button" disabled={pending} onClick={() => submitClearance(true)}>
              直接结清
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={rejectDialogOpen} onOpenChange={setRejectDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>驳回运营提成结清</DialogTitle>
          </DialogHeader>
          <Textarea
            value={rejectReason}
            onChange={(event) => setRejectReason(event.target.value)}
            placeholder="请填写驳回原因（会展示给财务）"
            rows={4}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRejectDialogOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={pending || rejectReason.trim().length === 0}
              onClick={rejectSelected}
            >
              确认驳回
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={withdrawDialogOpen} onOpenChange={setWithdrawDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>撤回所选运营提成结清？</AlertDialogTitle>
            <AlertDialogDescription>
              撤回后这些记录会回到未结清状态，已确认结清的记录不会被撤回。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={withdrawSelected}>确认撤回</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={cancelClearanceDialogOpen} onOpenChange={setCancelClearanceDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>取消所选运营提成结清？</AlertDialogTitle>
            <AlertDialogDescription>
              取消后这些记录会回到未结清状态，可从已结清汇总中回退，美元汇率随之解锁，可重新调整提点、份额后再次提交结清。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={cancelSelected}>确认取消结清</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={rulesDialogOpen} onOpenChange={setRulesDialogOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>店铺运营规则</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Select value={rulesShopId} onValueChange={changeRulesShop}>
              <SelectTrigger>
                <SelectValue placeholder="选择店铺" />
              </SelectTrigger>
              <SelectContent>
                {shops.map((shop) => (
                  <SelectItem key={shop.id} value={shop.id}>
                    {shop.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              份额按人独立：多人可以合计 100% 分摊，也可以每人 100% 各自拿全额。订单级指定优先于店铺规则。提点可选固定点数，或选「按规则」由运营提成规则按条件自动取点。
            </p>
            <div className="space-y-2">
              {rulesRows.map((rule, index) => (
                <div key={index} className="grid grid-cols-[1fr_88px_88px_104px_36px] items-center gap-2">
                  <Select
                    value={rule.operator_id}
                    onValueChange={(value) =>
                      setRulesRows((current) =>
                        current.map((item, i) => (i === index ? { ...item, operator_id: value } : item)),
                      )
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择运营" />
                    </SelectTrigger>
                    <SelectContent>
                      {operators.map((operator) => (
                        <SelectItem key={operator.id} value={operator.id}>
                          {operator.name}
                          {operator.role === 'admin' ? '（管理员）' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    value={rule.share_percent}
                    onChange={(event) =>
                      setRulesRows((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, share_percent: event.target.value } : item,
                        ),
                      )
                    }
                    placeholder="份额%"
                  />
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    disabled={rule.rate_mode === 'rules'}
                    value={rule.rate_mode === 'rules' ? '' : rule.product_commission_rate}
                    onChange={(event) =>
                      setRulesRows((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, product_commission_rate: event.target.value } : item,
                        ),
                      )
                    }
                    placeholder={rule.rate_mode === 'rules' ? '按规则' : '提点%'}
                  />
                  <RateModeSelect
                    value={rule.rate_mode}
                    onChange={(value) =>
                      setRulesRows((current) =>
                        current.map((item, i) => (i === index ? { ...item, rate_mode: value } : item)),
                      )
                    }
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() => setRulesRows((current) => current.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setRulesRows((current) => [
                  ...current,
                  { operator_id: '', share_percent: '100', product_commission_rate: '0', rate_mode: 'fixed' },
                ])
              }
            >
              <Plus className="mr-1.5 h-4 w-4" />
              添加运营
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRulesDialogOpen(false)}>
              取消
            </Button>
            <Button type="button" disabled={pending || !rulesShopId} onClick={saveRules}>
              <Save className="mr-1.5 h-4 w-4" />
              保存规则
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={assignmentTarget !== null} onOpenChange={(open) => !open && setAssignmentTarget(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>指定订单运营 · {assignmentTarget?.order_number || '订单'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">
              指定后本单不再使用店铺规则（指定即替代）。清空并保存即可恢复店铺规则。提点选「按规则」时由运营提成规则自动取点。
            </p>
            <div className="space-y-2">
              {assignmentRows.map((rule, index) => (
                <div key={index} className="grid grid-cols-[1fr_88px_88px_104px_36px] items-center gap-2">
                  <Select
                    value={rule.operator_id}
                    onValueChange={(value) =>
                      setAssignmentRows((current) =>
                        current.map((item, i) => (i === index ? { ...item, operator_id: value } : item)),
                      )
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="选择运营" />
                    </SelectTrigger>
                    <SelectContent>
                      {operators.map((operator) => (
                        <SelectItem key={operator.id} value={operator.id}>
                          {operator.name}
                          {operator.role === 'admin' ? '（管理员）' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    value={rule.share_percent}
                    onChange={(event) =>
                      setAssignmentRows((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, share_percent: event.target.value } : item,
                        ),
                      )
                    }
                    placeholder="份额%"
                  />
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    step="0.01"
                    disabled={rule.rate_mode === 'rules'}
                    value={rule.rate_mode === 'rules' ? '' : rule.product_commission_rate}
                    onChange={(event) =>
                      setAssignmentRows((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, product_commission_rate: event.target.value } : item,
                        ),
                      )
                    }
                    placeholder={rule.rate_mode === 'rules' ? '按规则' : '提点%'}
                  />
                  <RateModeSelect
                    value={rule.rate_mode}
                    onChange={(value) =>
                      setAssignmentRows((current) =>
                        current.map((item, i) => (i === index ? { ...item, rate_mode: value } : item)),
                      )
                    }
                  />
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() => setAssignmentRows((current) => current.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {assignmentRows.length === 0 && (
                <p className="rounded-md border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                  当前未指定运营，按店铺规则计算。
                </p>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setAssignmentRows((current) => [
                  ...current,
                  {
                    operator_id: '',
                    share_percent: '100',
                    product_commission_rate: String(assignmentTarget?.product_commission_rate ?? 0),
                    rate_mode: 'fixed',
                  },
                ])
              }
            >
              <Plus className="mr-1.5 h-4 w-4" />
              添加运营
            </Button>
            {assignmentTarget?.shop_name && (
              <p className="text-xs text-muted-foreground">所属店铺：{assignmentTarget.shop_name}</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAssignmentTarget(null)}>
              取消
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => saveAssignment(true)}
            >
              清除指定（用店铺规则）
            </Button>
            <Button type="button" disabled={pending} onClick={() => saveAssignment(false)}>
              <Save className="mr-1.5 h-4 w-4" />
              保存指定
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
