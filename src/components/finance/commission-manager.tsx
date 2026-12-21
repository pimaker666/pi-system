'use client'

import Link from 'next/link'
import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import { CheckCircle2, ChevronDown, Download, ListOrdered, Plus, RotateCcw, Save, SlidersHorizontal, Tag, Trash2 } from 'lucide-react'
import { usePathname, useRouter } from 'next/navigation'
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
import { CommissionBatchDialog } from '@/components/finance/commission-batch-dialog'
import { CommissionRuleSettings } from '@/components/finance/commission-rule-settings'
import { SalespersonCommissionDialog } from '@/components/finance/salesperson-commission-dialog'
import { SupervisorCommissionDialog } from '@/components/finance/supervisor-commission-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DateRangePicker } from '@/components/shared/date-range-picker'
import { ImagePreview } from '@/components/ui/image-preview'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import {
  cancelBusinessOrderCommissionClearance,
  cancelBusinessOrderFreightClearance,
  confirmBusinessOrderCommissionClearance,
  confirmBusinessOrderFreightClearance,
  rejectBusinessOrderCommissionClearance,
  rejectBusinessOrderFreightClearance,
  saveBusinessOrderCommission,
  saveBusinessOrderCommissionExchangeRate,
  saveBusinessOrderFreightCommissionRate,
  saveBusinessOrderItemCommission,
  saveCommissionCategoryRates,
  saveCustomerCommissionTags,
  saveCustomerCustomOrderCommissionRates,
  submitBusinessOrderCommissionClearance,
  submitBusinessOrderFreightClearance,
  withdrawBusinessOrderFreightClearance,
} from '@/lib/actions/commission'
import {
  BUSINESS_ORDER_COMMISSION_COLUMNS,
  COMMISSION_PAGE_SIZE,
  businessOrderCommissionFilterQuery,
  formatCommissionAmount,
} from '@/lib/business-order-commission'
import { chinaCurrentMonth, chinaToday } from '@/lib/china-date'
import { formatDailyMoney, SHIPPING_LABELS } from '@/lib/daily-orders'
import { cn, displayProfileName } from '@/lib/utils'
import type { BusinessOrderCommissionFilters } from '@/lib/business-order-commission'
import type {
  BusinessOrderCommissionClearanceStatus,
  BusinessOrderCommissionRow,
  CommissionCategoryRate,
  CommissionRule,
  CustomerCommissionTag,
  CustomerCustomOrderCommissionRate,
  DailyOrderShippingCategory,
  DailyOrderShop,
  DailyOrderShopGroup,
  Profile,
} from '@/types'

const mergedCellClassName = 'bg-muted/20 align-top'

function commissionColumnClassName(label: string) {
  switch (label) {
    case '客户':
    case '产品实收金额':
    case '产品提点':
    case '产品提成':
    case '运费实收金额':
    case '运费成本':
    case '运费利润':
      return 'w-24 min-w-24'
    case '发货分类':
      return 'w-16 min-w-16'
    case '产品图片':
      return 'w-12 min-w-12'
    case '产品名称':
      return 'w-52 min-w-52'
    case '运费提成':
      return 'w-28 min-w-28'
    case '提成结清状态':
      return 'w-20 min-w-20'
    default:
      return ''
  }
}

function quantityText(value: number) {
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 }).format(value)
}

function round4(value: number) {
  return Math.round(value * 10000) / 10000
}

function settlementExchangeRate(row: BusinessOrderCommissionRow, pageRate: number | null) {
  if (row.currency !== 'USD') return 1
  return pageRate ?? row.settlement_exchange_rate_to_cny
}

function formatCommissionMoney(
  value: number,
  row: BusinessOrderCommissionRow,
  pageRate: number | null,
) {
  const rate = settlementExchangeRate(row, pageRate)
  if (rate == null) return '请填写汇率'
  return formatCommissionAmount(value * rate)
}

function clearanceLabel(status: BusinessOrderCommissionClearanceStatus | null) {
  if (status === 'confirmed') return '已结清'
  if (status === 'pending') return '待确认'
  if (status === 'rejected') return '已驳回'
  return '未结清'
}

function clearanceVariant(status: BusinessOrderCommissionClearanceStatus | null) {
  if (status === 'confirmed') return 'success'
  if (status === 'pending') return 'default'
  if (status === 'rejected') return 'destructive'
  return 'secondary'
}

/** 运费可结清判定：订单首行、有正提成且未被提交/结清锁定。 */
function isFreightRowSettleable(row: BusinessOrderCommissionRow) {
  return (
    row.is_order_lead_row &&
    row.freight_clearance_status !== 'pending' &&
    row.freight_clearance_status !== 'confirmed' &&
    row.commission_calculable &&
    row.freight_commission_amount > 0
  )
}

interface CommissionTotals {
  rowCount: number
  quantity: number
  missingRateRows: number
  productReceived: number
  productCommission: number
  freightReceived: number
  freightCost: number
  freightProfit: number
  freightCommission: number
}

/** 运费列为订单级：只统计订单首行，避免同一订单多行重复累加。 */
function summarizeCommissionTotals(
  rows: BusinessOrderCommissionRow[],
  exchangeRate: number | null,
  readOnly: boolean,
  defaultFreightCommissionRate: number,
): CommissionTotals {
  const totals: CommissionTotals = {
    rowCount: rows.length,
    quantity: 0,
    missingRateRows: 0,
    productReceived: 0,
    productCommission: 0,
    freightReceived: 0,
    freightCost: 0,
    freightProfit: 0,
    freightCommission: 0,
  }
  for (const row of rows) {
    totals.quantity += row.quantity
    const rate = settlementExchangeRate(row, exchangeRate)
    if (rate == null) {
      totals.missingRateRows += 1
      continue
    }
    totals.productReceived += row.product_received_amount * rate
    totals.productCommission += row.product_commission_amount * rate
    if (!row.is_order_lead_row) continue
    const freightClearanceActive =
      row.freight_clearance_status === 'pending' || row.freight_clearance_status === 'confirmed'
    const freightReceived = round4(row.freight_received_amount * rate)
    const freightRate = row.freight_cost > 0
      ? freightClearanceActive || readOnly
        ? row.freight_commission_rate
        : defaultFreightCommissionRate
      : 0
    const profit = round4(freightReceived - row.freight_cost)
    totals.freightReceived += freightReceived
    totals.freightCost += row.freight_cost
    totals.freightProfit += profit
    // 已提交/已结清运费按快照金额，避免页面默认提点覆盖锁定值。
    totals.freightCommission += freightClearanceActive
      ? row.freight_commission_amount
      : round4((profit * freightRate) / 100)
  }
  return totals
}

function CommissionTotalsRow({
  label,
  totals,
  showCheckboxColumn,
  optionalColumns,
}: {
  label: string
  totals: CommissionTotals
  showCheckboxColumn: boolean
  optionalColumns: OptionalCommissionColumn[]
}) {
  return (
    <TableRow className="border-t-2 bg-muted/60">
      {showCheckboxColumn && <TableCell />}
      {optionalColumns.map((column) => (
        <TableCell
          key={column}
          className={cn(optionalCommissionColumnClassName(column), 'font-medium tabular-nums')}
        >
          {column === 'quantity' ? quantityText(totals.quantity) : null}
        </TableCell>
      ))}
      <TableCell colSpan={4} className="font-medium">
        {label}
        {totals.missingRateRows > 0 && (
          <span className="ml-2 text-xs font-normal text-amber-600">
            {totals.missingRateRows} 行美元缺汇率未计
          </span>
        )}
      </TableCell>
      <TableCell className="font-medium tabular-nums">{formatCommissionAmount(totals.productReceived)}</TableCell>
      <TableCell />
      <TableCell className="bg-sky-50 font-semibold text-sky-950 tabular-nums">
        {formatCommissionAmount(totals.productCommission)}
      </TableCell>
      <TableCell className="font-medium tabular-nums">{formatCommissionAmount(totals.freightReceived)}</TableCell>
      <TableCell className="font-medium tabular-nums">{formatCommissionAmount(totals.freightCost)}</TableCell>
      <TableCell className="font-medium tabular-nums">{formatCommissionAmount(totals.freightProfit)}</TableCell>
      <TableCell className="bg-amber-50 font-semibold text-amber-950 tabular-nums">
        {formatCommissionAmount(totals.freightCommission)}
      </TableCell>
      <TableCell />
    </TableRow>
  )
}

function hasCalculatedCommission(row: BusinessOrderCommissionRow) {
  return row.currency !== 'USD' || (row.settlement_exchange_rate_to_cny ?? 0) > 0
}

function isClearanceSelectable(row: BusinessOrderCommissionRow) {
  return (
    row.commission_calculable &&
    // 不提成的产品与运费提成都为 0，不依赖美元汇率，也应允许提交结清归档。
    (row.commission_mode === 'none' || hasCalculatedCommission(row)) &&
    row.clearance_status !== 'confirmed'
  )
}

/** 整批分摊不依赖客户：未关联客户的整批店铺/业务员产品行也可勾选，结清时再要求绑定客户。 */
function isBatchAllocatable(row: BusinessOrderCommissionRow) {
  return (
    row.commission_mode === 'batch' &&
    row.currency === 'CNY' &&
    row.clearance_status !== 'pending' &&
    row.clearance_status !== 'confirmed'
  )
}

function RateEditor({ row, readOnly }: { row: BusinessOrderCommissionRow; readOnly?: boolean }) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const rate = row.product_commission_rate_source === 'none' ? null : row.product_commission_rate
  const rateText = rate == null ? '—' : `${rate}%`
  const initialValue = rate == null ? '' : String(rate)
  const [draft, setDraft] = useState(initialValue)
  const normalized = draft.trim()
  const unchanged = normalized === initialValue

  function save() {
    const nextRate = normalized === '' ? null : Number(normalized)
    if (nextRate !== null && (!Number.isFinite(nextRate) || nextRate < 0 || nextRate > 100)) {
      toast.error('提点必须是 0~100 的数字')
      return
    }
    startTransition(async () => {
      const result = await saveBusinessOrderItemCommission({
        business_order_item_ids: row.item_ids,
        rate: nextRate,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '产品提点保存失败')
        return
      }
      toast.success(
        nextRate === null
          ? row.commission_mode === 'fixed'
            ? '已恢复业务员固定提点'
            : '已恢复默认提点'
          : '产品提点已保存',
      )
      router.refresh()
    })
  }

  const sourceLabel =
    row.product_commission_rate_source === 'override'
      ? '手动设置'
      : row.product_commission_rate_source === 'customer_tag'
        ? '客户标记'
        : row.product_commission_rate_source === 'custom_order_count'
          ? '定制单数'
          : row.product_commission_rate_source === 'shipping_category'
            ? '分类默认'
            : row.product_commission_rate_source === 'rule'
              ? '提成规则'
              : row.product_commission_rate_source === 'salesperson_fixed'
                ? '业务员固定提点'
                : row.product_commission_rate_source === 'salesperson_none'
                  ? '业务员不提成'
                  : '未设置'
  const sourceDetail =
    row.product_commission_rate_source === 'customer_tag' && row.customer_tag_label
      ? `${sourceLabel}：${row.customer_tag_label}`
      : row.product_commission_rule_name
        ? `${sourceLabel}：${row.product_commission_rule_name}`
        : sourceLabel

  if (row.commission_mode === 'none') {
    return (
      <div className="leading-tight">
        <div className="text-sm font-semibold">不提成</div>
        <div className="text-[11px] text-muted-foreground">
          {row.clearance_status
            ? '该业务员已设为不提成；已提交/结清金额按快照保留'
            : '该业务员设为不提成，产品与运费提成均为 0，可照常提交结清'}
        </div>
      </div>
    )
  }

  if (!row.commission_calculable) {
    return <span className="text-sm text-muted-foreground">待补客户</span>
  }

  if (row.commission_mode === 'batch') {
    const allocated = row.product_commission_amount_source === 'batch'
    return (
      <div className="leading-tight">
        <div className="text-sm font-semibold">{allocated ? '整批分摊' : '待分摊'}</div>
        <div className="text-[11px] text-muted-foreground">
          {allocated ? '按整批总额分摊，金额优先于提点' : '该店铺按整批分摊计提，不使用提成规则'}
        </div>
      </div>
    )
  }

  if (readOnly) {
    return (
      <div className="leading-tight tabular-nums">
        <div className="font-semibold">{rateText}</div>
        <div className="truncate text-[11px] text-muted-foreground" title={sourceDetail}>
          {sourceDetail}
        </div>
      </div>
    )
  }

  return (
    <div className="w-full min-w-0 leading-tight">
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Input
            value={draft}
            type="number"
            min={0}
            max={100}
            step="0.0001"
            disabled={pending}
            placeholder={rate == null ? '—' : String(rate)}
            title={
              row.product_commission_rate_overridden
                ? `当前 ${rateText}（手动设置）；留空保存则恢复${row.commission_mode === 'fixed' ? '业务员固定提点' : '默认提点'}`
                : `当前 ${rateText}（${sourceDetail}）`
            }
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !pending && !unchanged) {
                event.preventDefault()
                save()
              }
            }}
            className="h-7 w-full min-w-0 px-1 pr-5 text-xs"
          />
          <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] text-muted-foreground">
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
          aria-label={`保存订单 ${row.order_number} 的产品提点`}
          title="保存；留空则恢复默认提点"
        >
          <Save className="h-3.5 w-3.5" />
        </Button>
      </div>
      <div className="mt-0.5 truncate text-[11px] text-muted-foreground" title={sourceDetail}>
        {sourceDetail}
      </div>
    </div>
  )
}

function FreightEditor({
  row,
  rowSpan,
  readOnly,
  exchangeRate,
  defaultFreightCommissionRate,
  onCostDraftChange,
}: {
  row: BusinessOrderCommissionRow
  rowSpan: number
  readOnly?: boolean
  exchangeRate: number | null
  defaultFreightCommissionRate: number
  // 未保存的运费成本草稿登记到父组件，结清前先落库，避免预览值与服务端快照不一致。
  onCostDraftChange?: (orderId: string, value: string | null) => void
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const initialCost = row.freight_cost === 0 ? '' : String(row.freight_cost)
  const [costDraft, setCostDraft] = useState(initialCost)
  const unchanged = costDraft.trim() === initialCost

  const cost = costDraft.trim() === '' ? 0 : Number(costDraft)
  // 业务员设置为不提成时，运费提成同样为 0（成本仍可维护，成本与利润不受影响）。
  const freightRate = row.commission_mode === 'none'
    ? 0
    : cost > 0
      ? readOnly
        ? row.freight_commission_rate
        : defaultFreightCommissionRate
      : 0
  const rateToCny = settlementExchangeRate(row, exchangeRate)
  const freightReceived = rateToCny == null ? null : round4(row.freight_received_amount * rateToCny)
  const profit = freightReceived == null ? null : round4(freightReceived - cost)
  const freightClearanceActive =
    row.freight_clearance_status === 'pending' || row.freight_clearance_status === 'confirmed'
  const commission = freightClearanceActive
    ? round4(row.freight_commission_amount)
    : profit == null
      ? null
      : round4((profit * freightRate) / 100)

  function save() {
    if (!Number.isFinite(cost) || cost < 0) {
      toast.error('运费成本必须是非负数字')
      return
    }
    if (row.currency === 'USD' && rateToCny == null) {
      toast.error('请先填写美元兑人民币汇率')
      return
    }
    startTransition(async () => {
      const result = await saveBusinessOrderCommission({
        business_order_id: row.order_id,
        freight_cost: cost,
        settlement_exchange_rate_to_cny: row.currency === 'USD' ? rateToCny : null,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '运费提成保存失败')
        return
      }
      toast.success('运费成本与提点已保存')
      onCostDraftChange?.(row.order_id, null)
      router.refresh()
    })
  }

  if (readOnly) {
    return (
      <>
        <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} tabular-nums`}>
          {freightReceived == null ? '请填写汇率' : formatCommissionAmount(freightReceived)}
        </TableCell>
        <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} w-20 min-w-20 tabular-nums`}>
          <div>{formatCommissionAmount(row.freight_cost)}</div>
          {row.freight_cost_source === 'shipment' && (
            <div className="text-[10px] font-normal text-muted-foreground">物流单合计</div>
          )}
        </TableCell>
        <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} tabular-nums`}>
          {profit == null ? '请填写汇率' : formatCommissionAmount(profit)}
        </TableCell>
        <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} bg-amber-50 font-semibold text-amber-950 tabular-nums`}>
          {commission == null ? '请填写汇率' : formatCommissionAmount(commission)}
        </TableCell>
      </>
    )
  }

  return (
    <>
      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} tabular-nums`}>
        {freightReceived == null ? '请填写汇率' : formatCommissionAmount(freightReceived)}
      </TableCell>
      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} w-20 min-w-20`}>
        <div className="w-20">
          <Input
            value={costDraft}
            type="number"
            min={0}
            step="0.0001"
            disabled={pending}
            placeholder="未填写"
            title="运费成本（人民币）；留空按 0 计算"
            onChange={(event) => {
              const value = event.target.value
              setCostDraft(value)
              onCostDraftChange?.(row.order_id, value.trim() === initialCost ? null : value)
            }}
            className="h-7 w-20 px-1 text-xs"
          />
          {!unchanged && (
            <div className="mt-0.5 text-[10px] text-amber-600">未保存</div>
          )}
        </div>
      </TableCell>
      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} tabular-nums`}>
        {profit == null ? '请填写汇率' : formatCommissionAmount(profit)}
      </TableCell>
      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} bg-amber-50 font-semibold text-amber-950 tabular-nums`}>
        <div className="flex min-w-28 items-center gap-1">
          {commission == null ? '请填写汇率' : formatCommissionAmount(commission)}
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="h-7 w-7 shrink-0"
            disabled={pending || unchanged}
            onClick={save}
            aria-label={`保存订单 ${row.order_number} 的运费成本`}
            title="保存运费成本；正数成本自动套用默认运费提点"
          >
            <Save className="h-3.5 w-3.5" />
          </Button>
        </div>
      </TableCell>
    </>
  )
}

interface Option {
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
  options: Option[]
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

const OPTIONAL_COMMISSION_COLUMNS = [
  ['order_number', '订单号'],
  ['order_date', '订单日期'],
  ['shipping_date', '发货日期'],
  ['shop', '店铺'],
  ['shop_group', '店铺分组'],
  ['salesperson', '业务员'],
  ['custom_order_count', '定制订单数'],
  ['quantity', '数量'],
  ['unit_price', '单价'],
] as const

type OptionalCommissionColumn = (typeof OPTIONAL_COMMISSION_COLUMNS)[number][0]

function optionalCommissionColumnClassName(column: OptionalCommissionColumn) {
  switch (column) {
    case 'order_number':
      return 'w-28 min-w-28'
    case 'order_date':
    case 'shipping_date':
    case 'shop':
    case 'shop_group':
    case 'salesperson':
      return 'w-24 min-w-24'
    case 'custom_order_count':
    case 'quantity':
      return 'w-16 min-w-16'
    case 'unit_price':
      return 'w-20 min-w-20'
  }
}

function DisplayColumnSelector({
  visibleColumns,
  onToggle,
}: {
  visibleColumns: Set<OptionalCommissionColumn>
  onToggle: (column: OptionalCommissionColumn, checked: boolean) => void
}) {
  const selectAllRef = useRef<HTMLInputElement>(null)
  const totalCount = OPTIONAL_COMMISSION_COLUMNS.length
  const allSelected = visibleColumns.size === totalCount
  const someSelected = visibleColumns.size > 0 && !allSelected

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected
  }, [someSelected])

  function toggleAll(checked: boolean) {
    for (const [column] of OPTIONAL_COMMISSION_COLUMNS) {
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
        {OPTIONAL_COMMISSION_COLUMNS.map(([column, label]) => (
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

const CATEGORY_ORDER: DailyOrderShippingCategory[] = ['stock', 'sample', 'custom_sample', 'custom', 'purchase']

function categoryRateDrafts(categoryRates: CommissionCategoryRate[]): Record<string, string> {
  const map = new Map(categoryRates.map((row) => [row.category, row.product_commission_rate]))
  return CATEGORY_ORDER.reduce<Record<string, string>>((acc, category) => {
    const value = map.get(category)
    acc[category] = value == null ? '' : String(value)
    return acc
  }, {})
}

function CategoryRatesDialog({
  categoryRates,
}: {
  categoryRates: CommissionCategoryRate[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const initial = useMemo(() => categoryRateDrafts(categoryRates), [categoryRates])
  const [drafts, setDrafts] = useState<Record<string, string>>(initial)

  function save() {
    const rates = CATEGORY_ORDER.map((category) => {
      const raw = drafts[category]?.trim()
      return { category, product_commission_rate: raw === '' || raw == null ? 0 : Number(raw) }
    })
    if (rates.some((row) => !Number.isFinite(row.product_commission_rate) || row.product_commission_rate < 0 || row.product_commission_rate > 100)) {
      toast.error('提点必须是 0~100 的数字')
      return
    }
    startTransition(async () => {
      const result = await saveCommissionCategoryRates({ rates })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '分类提点保存失败')
        return
      }
      toast.success('发货分类提点已保存，产品行未单独设置的将按此默认')
      setOpen(false)
      router.refresh()
    })
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          setDrafts(categoryRateDrafts(categoryRates))
          setOpen(true)
        }}
      >
        <SlidersHorizontal className="mr-1.5 h-4 w-4" />
        按发货分类设置提点
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>按发货分类设置产品提点</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              设置后，对应发货分类的产品行会自动套用该提点；单独修改过某行提点的仍以行内为准。
            </p>
            {CATEGORY_ORDER.map((category) => (
              <div key={category} className="flex items-center gap-3">
                <label className="w-16 text-sm font-medium" htmlFor={`rate-${category}`}>
                  {SHIPPING_LABELS[category]}
                </label>
                <div className="relative flex-1">
                  <Input
                    id={`rate-${category}`}
                    type="number"
                    min={0}
                    max={100}
                    step="0.0001"
                    value={drafts[category] ?? ''}
                    placeholder="0"
                    onChange={(event) =>
                      setDrafts((prev) => ({ ...prev, [category]: event.target.value }))
                    }
                    className="pr-7"
                  />
                  <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                    %
                  </span>
                </div>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button type="button" disabled={pending} onClick={save}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

interface TagDraft {
  key: string
  tag_color: string
  label: string
  rate: string
}

let tagKeySeq = 0
function nextTagKey() {
  tagKeySeq += 1
  return `tag-${tagKeySeq}`
}

function CustomerTagsDialog({ customerTags }: { customerTags: CustomerCommissionTag[] }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const initial = useMemo<TagDraft[]>(
    () =>
      customerTags.map((tag) => ({
        key: nextTagKey(),
        tag_color: tag.tag_color,
        label: tag.label,
        rate: String(tag.product_commission_rate),
      })),
    [customerTags],
  )
  const [drafts, setDrafts] = useState<TagDraft[]>(initial)

  function reset() {
    setDrafts(
      customerTags.map((tag) => ({
        key: nextTagKey(),
        tag_color: tag.tag_color,
        label: tag.label,
        rate: String(tag.product_commission_rate),
      })),
    )
  }

  function update(key: string, patch: Partial<TagDraft>) {
    setDrafts((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  function addRow() {
    setDrafts((prev) => [...prev, { key: nextTagKey(), tag_color: '#3b82f6', label: '', rate: '' }])
  }

  function removeRow(key: string) {
    setDrafts((prev) => prev.filter((row) => row.key !== key))
  }

  function save() {
    const seen = new Set<string>()
    const tags: Array<{ tag_color: string; label: string; product_commission_rate: number; sort_order: number }> = []
    for (let index = 0; index < drafts.length; index += 1) {
      const row = drafts[index]
      const color = row.tag_color.trim()
      if (!/^#[0-9A-Fa-f]{6}$/.test(color)) {
        toast.error('颜色格式错误（应为 #RRGGBB）')
        return
      }
      const key = color.toLowerCase()
      if (seen.has(key)) {
        toast.error('同一颜色只能有一个标记')
        return
      }
      seen.add(key)
      const label = row.label.trim()
      if (!label) {
        toast.error('请填写每个标记的含义')
        return
      }
      const rate = row.rate.trim() === '' ? 0 : Number(row.rate)
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        toast.error('提点必须是 0~100 的数字')
        return
      }
      tags.push({ tag_color: color, label, product_commission_rate: rate, sort_order: index })
    }
    startTransition(async () => {
      const result = await saveCustomerCommissionTags({ tags })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '客户标记保存失败')
        return
      }
      toast.success('客户标记已保存，选用该标记的客户将按此提点计算')
      setOpen(false)
      router.refresh()
    })
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          reset()
          setOpen(true)
        }}
      >
        <Tag className="mr-1.5 h-4 w-4" />
        按客户标记设置提成
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>按客户标记设置产品提点</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              维护一套客户标记（颜色 + 含义 + 产品提点）。客户库中选用某标记颜色的客户，其订单产品提点优先按标记计算；
              未打标记的客户回退到发货分类默认值。产品行单独改过提点的仍以行内为准。
            </p>
            <div className="space-y-2">
              {drafts.map((row) => (
                <div key={row.key} className="flex items-center gap-2">
                  <input
                    type="color"
                    value={row.tag_color || '#3b82f6'}
                    onChange={(event) => update(row.key, { tag_color: event.target.value })}
                    className="h-9 w-9 shrink-0 cursor-pointer rounded-md border-0 p-0"
                    aria-label="标记颜色"
                  />
                  <Input
                    value={row.label}
                    placeholder="标记含义，如 VIP 客户"
                    onChange={(event) => update(row.key, { label: event.target.value })}
                    className="h-9 flex-1"
                  />
                  <div className="relative w-28 shrink-0">
                    <Input
                      value={row.rate}
                      type="number"
                      min={0}
                      max={100}
                      step="0.0001"
                      placeholder="0"
                      title="产品提点（百分数）"
                      onChange={(event) => update(row.key, { rate: event.target.value })}
                      className="h-9 pr-7"
                    />
                    <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                      %
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-destructive"
                    onClick={() => removeRow(row.key)}
                    aria-label="删除该标记"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {drafts.length === 0 && (
                <p className="py-2 text-center text-sm text-muted-foreground">
                  暂无标记，点击下方按钮添加
                </p>
              )}
            </div>
            <Button type="button" variant="outline" size="sm" onClick={addRow}>
              <Plus className="mr-1.5 h-4 w-4" />
              添加标记
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button type="button" disabled={pending} onClick={save}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

interface CustomOrderRateDraft {
  key: string
  maximum: string
  rate: string
}

function CustomOrderCountRatesDialog({
  rates,
}: {
  rates: CustomerCustomOrderCommissionRate[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [drafts, setDrafts] = useState<CustomOrderRateDraft[]>([])

  function reset() {
    setDrafts(
      rates.map((rate) => ({
        key: nextTagKey(),
        maximum: String(rate.maximum_custom_order_count),
        rate: String(rate.product_commission_rate),
      })),
    )
  }

  function update(key: string, patch: Partial<CustomOrderRateDraft>) {
    setDrafts((previous) => previous.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  function save() {
    const seen = new Set<number>()
    const nextRates: Array<{ maximum_custom_order_count: number; product_commission_rate: number }> = []
    for (const row of drafts) {
      const maximum = Number(row.maximum.trim())
      const rate = Number(row.rate.trim())
      if (!Number.isInteger(maximum) || maximum < 0) {
        toast.error('定制单数必须是非负整数')
        return
      }
      if (seen.has(maximum)) {
        toast.error('同一定制单数只能设置一条规则')
        return
      }
      if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
        toast.error('提点必须是 0~100 的数字')
        return
      }
      seen.add(maximum)
      nextRates.push({ maximum_custom_order_count: maximum, product_commission_rate: rate })
    }
    startTransition(async () => {
      const result = await saveCustomerCustomOrderCommissionRates({ rates: nextRates })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '定制单数提点保存失败')
        return
      }
      toast.success('定制单数提点已保存')
      setOpen(false)
      router.refresh()
    })
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          reset()
          setOpen(true)
        }}
      >
        <ListOrdered className="mr-1.5 h-4 w-4" />
        按定制单数设置提点
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>按定制单数设置产品提点</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              客户累计定制订单数不超过规则单数时，按满足条件的最低上限套用。优先级低于客户标记，高于发货分类默认；产品行单独设置仍优先。
            </p>
            <div className="space-y-2">
              {drafts.map((row) => (
                <div key={row.key} className="flex items-center gap-2">
                  <Input
                    value={row.maximum}
                    type="number"
                    min={0}
                    step={1}
                    placeholder="定制单数"
                    aria-label="最高定制单数"
                    onChange={(event) => update(row.key, { maximum: event.target.value })}
                    className="h-9 flex-1"
                  />
                  <span className="text-sm text-muted-foreground">单及以下</span>
                  <div className="relative w-28 shrink-0">
                    <Input
                      value={row.rate}
                      type="number"
                      min={0}
                      max={100}
                      step="0.0001"
                      placeholder="0"
                      aria-label="产品提点"
                      onChange={(event) => update(row.key, { rate: event.target.value })}
                      className="h-9 pr-7"
                    />
                    <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">%</span>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="h-9 w-9 shrink-0 text-destructive"
                    onClick={() => setDrafts((previous) => previous.filter((draft) => draft.key !== row.key))}
                    aria-label="删除该规则"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {drafts.length === 0 && (
                <p className="py-2 text-center text-sm text-muted-foreground">暂无规则，点击下方按钮添加</p>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDrafts((previous) => [...previous, { key: nextTagKey(), maximum: '', rate: '' }])}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              添加规则
            </Button>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>取消</Button>
            <Button type="button" disabled={pending} onClick={save}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function FreightCommissionRateDialog({
  orderIds,
  defaultRate,
}: {
  orderIds: string[]
  defaultRate: number
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(String(defaultRate))
  const [pending, startTransition] = useTransition()

  function save() {
    const rate = Number(draft.trim())
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      toast.error('运费提点必须是 0~100 的数字')
      return
    }
    startTransition(async () => {
      const result = await saveBusinessOrderFreightCommissionRate({
        business_order_ids: orderIds,
        freight_commission_rate: rate,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '运费提点保存失败')
        return
      }
      toast.success(`已将运费提点应用到当前页 ${orderIds.length} 个订单`)
      setOpen(false)
      router.refresh()
    })
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={orderIds.length === 0}
        onClick={() => {
          setDraft(String(defaultRate))
          setOpen(true)
        }}
      >
        <SlidersHorizontal className="mr-1.5 h-4 w-4" />
        设置运费提点
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>设置运费提点</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              保存默认运费提点后，当前页正数运费成本订单立即套用；已提交或已结清的订单不会套用，需先撤销结清。未填写或为 0 的运费成本固定按 0% 计算，后续填写正数成本时自动套用。
            </p>
            <div className="relative">
              <Input
                value={draft}
                type="number"
                min={0}
                max={100}
                step="0.0001"
                aria-label="运费提点"
                onChange={(event) => setDraft(event.target.value)}
                className="pr-8"
              />
              <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">%</span>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>取消</Button>
            <Button type="button" disabled={pending} onClick={save}>保存并应用当前页</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

function CustomerTagsLegend({ customerTags }: { customerTags: CustomerCommissionTag[] }) {
  if (customerTags.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md border bg-muted/30 px-3 py-2 text-sm">
      <span className="text-muted-foreground">客户标记：</span>
      {customerTags.map((tag) => (
        <span key={tag.tag_color} className="flex items-center gap-1.5">
          <span
            className="inline-block h-3 w-3 shrink-0 rounded-full border"
            style={{ backgroundColor: tag.tag_color }}
          />
          <span>{tag.label}</span>
          <span className="tabular-nums text-muted-foreground">{tag.product_commission_rate}%</span>
        </span>
      ))}
    </div>
  )
}

export interface CommissionManagerProps {
  rows: BusinessOrderCommissionRow[]
  totalCount: number
  filters: BusinessOrderCommissionFilters
  categoryRates: CommissionCategoryRate[]
  customerTags: CustomerCommissionTag[]
  customOrderRates: CustomerCustomOrderCommissionRate[]
  commissionRules: CommissionRule[]
  defaultFreightCommissionRate: number
  canManageCategoryRates: boolean
  canManageExchangeRate: boolean
  isAdmin: boolean
  actor: Profile
  readOnly?: boolean
  canCancelClearances?: boolean
  /** 运费待结清订单数（已收齐且已发货、提成 > 0、尚未结清），用于顶部筛选。 */
  freightPendingCount?: number
  /** 导出范围：本页默认待结清，已结清页与「我的提成」传 settled。 */
  exportScope?: 'pending' | 'settled'
  options: {
    shops: DailyOrderShop[]
    groups: DailyOrderShopGroup[]
    salespeople: Pick<Profile, 'id' | 'full_name' | 'email' | 'chinese_name'>[]
  }
}

export function CommissionManager({
  rows,
  totalCount,
  filters,
  categoryRates,
  customerTags,
  customOrderRates,
  commissionRules,
  defaultFreightCommissionRate,
  canManageCategoryRates,
  canManageExchangeRate,
  isAdmin,
  actor,
  readOnly = false,
  canCancelClearances = false,
  freightPendingCount = 0,
  exportScope = 'pending',
  options,
}: CommissionManagerProps) {
  const router = useRouter()
  const pathname = usePathname()
  const currentPage = filters.page
  const totalPages = Math.max(1, Math.ceil(totalCount / COMMISSION_PAGE_SIZE))
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set())
  const [selectedConfirmationItemIds, setSelectedConfirmationItemIds] = useState<Set<string>>(new Set())
  const [selectedCancelledClearanceItemIds, setSelectedCancelledClearanceItemIds] = useState<Set<string>>(new Set())
  // 跨页保留已勾选行的数据快照：翻页后本页 rows 不包含前几页，合计与人数仍按已选总数展示。
  const [selectedRowSnapshots, setSelectedRowSnapshots] = useState<Map<string, BusinessOrderCommissionRow>>(
    () => new Map(),
  )
  const [cancelClearanceDialogOpen, setCancelClearanceDialogOpen] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [period, setPeriod] = useState(chinaCurrentMonth)
  const [submitPending, startSubmitTransition] = useTransition()
  const [cancelClearancePending, startCancelClearanceTransition] = useTransition()
  const [confirmPending, startConfirmTransition] = useTransition()
  const [rejectPending, startRejectTransition] = useTransition()
  const [rejectingRow, setRejectingRow] = useState<BusinessOrderCommissionRow | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [directSettleTargets, setDirectSettleTargets] = useState<BusinessOrderCommissionRow[] | null>(null)
  const [freightSettleTargets, setFreightSettleTargets] = useState<BusinessOrderCommissionRow[] | null>(null)
  // 运费待结清页面的订单级勾选：按订单聚合，翻页后仍保留已选订单快照。
  const [selectedFreightOrderIds, setSelectedFreightOrderIds] = useState<Set<string>>(new Set())
  const [freightRowSnapshots, setFreightRowSnapshots] = useState<Map<string, BusinessOrderCommissionRow>>(
    new Map(),
  )
  const [freightPeriod, setFreightPeriod] = useState(chinaCurrentMonth)
  const [freightActionPending, startFreightTransition] = useTransition()
  const [freightRejectTarget, setFreightRejectTarget] = useState<BusinessOrderCommissionRow | null>(null)
  const [freightRejectReason, setFreightRejectReason] = useState('')
  const [exchangeRate, setExchangeRate] = useState('')
  const [exchangeRatePending, startExchangeRateTransition] = useTransition()
  // 运费成本输入框的未保存草稿（按订单），结清前先持久化再提交快照。
  const freightCostDrafts = useRef(new Map<string, string>())
  const [visibleColumns, setVisibleColumns] = useState<Set<OptionalCommissionColumn>>(new Set())
  const [exportPending, setExportPending] = useState(false)

  const isSalespersonView = actor.role === 'sales' || actor.role === 'supervisor'
  const currentExchangeRate = useMemo(() => {
    const value = Number(exchangeRate)
    return Number.isFinite(value) && value > 0 ? value : null
  }, [exchangeRate])
  const usdOrderIds = useMemo(
    () => [
      ...new Set(
        rows
          .filter((row) => row.currency === 'USD' && row.commission_calculable)
          .map((row) => row.order_id),
      ),
    ],
    [rows],
  )
  const lockedUsdOrderIds = useMemo(
    () => new Set(
      rows
        .filter((row) =>
          row.currency === 'USD' &&
          (
            ['pending', 'confirmed'].includes(row.clearance_status ?? '') ||
            ['pending', 'confirmed'].includes(row.freight_clearance_status ?? '')
          ),
        )
        .map((row) => row.order_id),
    ),
    [rows],
  )
  const editableUsdOrderIds = useMemo(
    () => usdOrderIds.filter((orderId) => !lockedUsdOrderIds.has(orderId)),
    [lockedUsdOrderIds, usdOrderIds],
  )
  // 运费提点只受运费结清锁定，与产品结清无关。
  const freightCommissionOrderIds = useMemo(
    () => [
      ...new Set(
        rows
          .filter(
            (row) =>
              row.is_order_lead_row &&
              row.commission_calculable &&
              row.freight_clearance_status !== 'pending' &&
              row.freight_clearance_status !== 'confirmed',
          )
          .map((row) => row.order_id),
      ),
    ],
    [rows],
  )
  const canConfirmClearance = isSalespersonView
  const canDirectSettle = !readOnly && (actor.role === 'admin' || actor.role === 'finance')

  // 运费待结清页签按订单结算：列表只展示订单首行（每单一行），
  // 与页签徽标统计的待结清订单数保持一致，避免多产品订单多出产品行造成数量对不上。
  const displayRows = useMemo(
    () => (filters.freightOnly ? rows.filter((row) => row.is_order_lead_row) : rows),
    [rows, filters.freightOnly],
  )
  const groups = useMemo(() => {
    const map = new Map<string, BusinessOrderCommissionRow[]>()
    for (const row of displayRows) {
      const list = map.get(row.order_id) ?? []
      list.push(row)
      map.set(row.order_id, list)
    }
    return [...map.values()]
  }, [displayRows])

  const selectableRows = useMemo(
    () => rows.filter((row) => isClearanceSelectable(row) || isBatchAllocatable(row)),
    [rows],
  )
  const selectedCount = useMemo(
    () =>
      [...selectedRowSnapshots.values()].filter((row) =>
        row.item_ids.every((id) => selectedItemIds.has(id)),
      ).length,
    [selectedItemIds, selectedRowSnapshots],
  )
  const allSelected =
    selectableRows.length > 0 &&
    selectableRows.every((row) => row.item_ids.every((id) => selectedItemIds.has(id)))
  const confirmationSelectableRows = useMemo(
    () => rows.filter((row) => row.clearance_status === 'pending'),
    [rows],
  )
  const selectedConfirmationCount = useMemo(
    () =>
      [...selectedRowSnapshots.values()].filter((row) =>
        row.item_ids.every((id) => selectedConfirmationItemIds.has(id)),
      ).length,
    [selectedConfirmationItemIds, selectedRowSnapshots],
  )
  const allConfirmationSelected =
    confirmationSelectableRows.length > 0 &&
    confirmationSelectableRows.every((row) => row.item_ids.every((id) => selectedConfirmationItemIds.has(id)))
  const directSettleSelectableRows = useMemo(
    () => (canDirectSettle ? rows.filter((row) => row.clearance_status === 'pending') : []),
    [canDirectSettle, rows],
  )
  const cancelClearanceSelectableRows = useMemo(
    () => rows.filter((row) => row.clearance_status === 'confirmed'),
    [rows],
  )
  const selectedCancelledClearanceCount = useMemo(
    () =>
      [...selectedRowSnapshots.values()].filter((row) =>
        row.item_ids.every((id) => selectedCancelledClearanceItemIds.has(id)),
      ).length,
    [selectedCancelledClearanceItemIds, selectedRowSnapshots],
  )
  const allCancelledClearancesSelected =
    cancelClearanceSelectableRows.length > 0 &&
    cancelClearanceSelectableRows.every((row) =>
      row.item_ids.every((id) => selectedCancelledClearanceItemIds.has(id)),
    )
  // 运费待结清页：财务/管理员按订单勾选，支持全选后批量结清运费提成。
  const freightSelectionMode = !readOnly && canDirectSettle && filters.freightOnly
  const freightSettleableRows = useMemo(() => rows.filter(isFreightRowSettleable), [rows])
  const selectedFreightRows = useMemo(
    () =>
      [...freightRowSnapshots.values()].filter((row) => selectedFreightOrderIds.has(row.order_id)),
    [freightRowSnapshots, selectedFreightOrderIds],
  )
  const selectedFreightCount = selectedFreightRows.length
  const allFreightSelected =
    freightSettleableRows.length > 0 &&
    freightSettleableRows.every((row) => selectedFreightOrderIds.has(row.order_id))
  const bulkCheckboxRows = freightSelectionMode
    ? freightSettleableRows
    : readOnly
      ? cancelClearanceSelectableRows
      : isSalespersonView
        ? confirmationSelectableRows
        : selectableRows
  const bulkAllSelected = freightSelectionMode
    ? allFreightSelected
    : readOnly
      ? allCancelledClearancesSelected
      : isSalespersonView
        ? allConfirmationSelected
        : allSelected
  const activeSelection = readOnly
    ? selectedCancelledClearanceItemIds
    : isSalespersonView
      ? selectedConfirmationItemIds
      : selectedItemIds
  const selectedRows = useMemo(() => {
    const currentById = new Map(rows.map((row) => [row.item_id, row]))
    return [...selectedRowSnapshots.values()]
      .map((row) => currentById.get(row.item_id) ?? row)
      .filter((row) => row.item_ids.every((id) => activeSelection.has(id)))
  }, [activeSelection, rows, selectedRowSnapshots])
  // 整批分摊允许先勾选未关联客户的行；结清前必须补绑客户，这里单独提示。
  const selectedUnboundCount = useMemo(
    () => selectedRows.filter((row) => !isClearanceSelectable(row) && isBatchAllocatable(row)).length,
    [selectedRows],
  )
  const pageTotals = useMemo(
    () => summarizeCommissionTotals(displayRows, currentExchangeRate, readOnly, defaultFreightCommissionRate),
    [currentExchangeRate, defaultFreightCommissionRate, displayRows, readOnly],
  )
  const selectedTotals = useMemo(
    () => summarizeCommissionTotals(selectedRows, currentExchangeRate, readOnly, defaultFreightCommissionRate),
    [currentExchangeRate, defaultFreightCommissionRate, readOnly, selectedRows],
  )
  const visibleOptionalColumns = useMemo(
    () =>
      OPTIONAL_COMMISSION_COLUMNS
        .filter(([column]) => visibleColumns.has(column))
        .map(([column]) => column),
    [visibleColumns],
  )

  // 勾选/取消勾选统一维护「ID 集合 + 行快照」；全选只作用于本页，翻页不会清空前几页的选择。
  function applySelection(
    updateIds: (updater: (previous: Set<string>) => Set<string>) => void,
    changedRows: BusinessOrderCommissionRow[],
    checked: boolean,
  ) {
    updateIds((previous) => {
      const next = new Set(previous)
      for (const row of changedRows) {
        for (const id of row.item_ids) {
          if (checked) next.add(id)
          else next.delete(id)
        }
      }
      return next
    })
    setSelectedRowSnapshots((previous) => {
      const next = new Map(previous)
      for (const row of changedRows) {
        if (checked) next.set(row.item_id, row)
        else next.delete(row.item_id)
      }
      return next
    })
  }

  function toggleRow(row: BusinessOrderCommissionRow, checked: boolean) {
    applySelection(setSelectedItemIds, [row], checked)
  }

  function toggleSelectAll(checked: boolean) {
    applySelection(setSelectedItemIds, selectableRows, checked)
  }

  function toggleConfirmationRow(row: BusinessOrderCommissionRow, checked: boolean) {
    applySelection(setSelectedConfirmationItemIds, [row], checked)
  }

  function toggleSelectAllConfirmation(checked: boolean) {
    applySelection(setSelectedConfirmationItemIds, confirmationSelectableRows, checked)
  }

  function toggleCancelledClearanceRow(row: BusinessOrderCommissionRow, checked: boolean) {
    applySelection(setSelectedCancelledClearanceItemIds, [row], checked)
  }

  function toggleSelectAllCancelledClearances(checked: boolean) {
    applySelection(setSelectedCancelledClearanceItemIds, cancelClearanceSelectableRows, checked)
  }

  function toggleFreightRow(row: BusinessOrderCommissionRow, checked: boolean) {
    setSelectedFreightOrderIds((previous) => {
      const next = new Set(previous)
      if (checked) next.add(row.order_id)
      else next.delete(row.order_id)
      return next
    })
    setFreightRowSnapshots((previous) => {
      const next = new Map(previous)
      if (checked) next.set(row.order_id, row)
      else next.delete(row.order_id)
      return next
    })
  }

  function toggleSelectAllFreight(checked: boolean) {
    setSelectedFreightOrderIds((previous) => {
      const next = new Set(previous)
      for (const row of freightSettleableRows) {
        if (checked) next.add(row.order_id)
        else next.delete(row.order_id)
      }
      return next
    })
    setFreightRowSnapshots((previous) => {
      const next = new Map(previous)
      for (const row of freightSettleableRows) {
        if (checked) next.set(row.order_id, row)
        else next.delete(row.order_id)
      }
      return next
    })
  }

  function confirmCancelClearances() {
    const itemIds = [...selectedCancelledClearanceItemIds]
    if (itemIds.length === 0) return
    startCancelClearanceTransition(async () => {
      const result = await cancelBusinessOrderCommissionClearance({ business_order_item_ids: itemIds })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '取消结清失败')
        return
      }
      toast.success(`已取消 ${selectedCancelledClearanceCount} 个产品行结清`)
      setSelectedCancelledClearanceItemIds(new Set())
      setSelectedRowSnapshots(new Map())
      setCancelClearanceDialogOpen(false)
      router.refresh()
    })
  }

  function confirmSubmitClearance(direct = false) {
    const itemIds = [...selectedItemIds]
    if (itemIds.length === 0) {
      toast.error('请先勾选产品行')
      return
    }
    if (selectedUnboundCount > 0) {
      toast.error(`已选行中有 ${selectedUnboundCount} 个未关联客户，请先为订单关联客户再提交结清`)
      return
    }
    startSubmitTransition(async () => {
      const result = await submitBusinessOrderCommissionClearance({
        business_order_item_ids: itemIds,
        period,
        direct,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '提交结清失败')
        return
      }
      toast.success(
        direct
          ? `已由财务直接结清 ${selectedCount} 个产品行`
          : `已提交 ${selectedCount} 个产品行结清至 ${period}`,
      )
      setSelectedItemIds(new Set())
      setSelectedRowSnapshots(new Map())
      setDialogOpen(false)
      router.refresh()
    })
  }

  function confirmRowClearance(row: BusinessOrderCommissionRow) {
    startConfirmTransition(async () => {
      const result = await confirmBusinessOrderCommissionClearance({
        business_order_item_ids: row.item_ids,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '确认结清失败')
        return
      }
      toast.success('已确认提成结清')
      router.refresh()
    })
  }

  function confirmSelectedClearances() {
    const itemIds = [...selectedConfirmationItemIds]
    if (itemIds.length === 0) {
      toast.error('请先勾选待确认产品行')
      return
    }
    startConfirmTransition(async () => {
      const result = await confirmBusinessOrderCommissionClearance({ business_order_item_ids: itemIds })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '批量确认结清失败')
        return
      }
      toast.success(`已确认 ${selectedConfirmationCount} 个产品行结清`)
      setSelectedConfirmationItemIds(new Set())
      setSelectedRowSnapshots(new Map())
      router.refresh()
    })
  }

  function confirmDirectSettle() {
    if (!directSettleTargets?.length) return
    const rowCount = directSettleTargets.length
    const itemIds = directSettleTargets.flatMap((row) => row.item_ids)
    startConfirmTransition(async () => {
      const result = await confirmBusinessOrderCommissionClearance({
        business_order_item_ids: itemIds,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '直接结清失败')
        return
      }
      toast.success(`已由财务直接结清 ${rowCount} 个产品行`)
      setDirectSettleTargets(null)
      router.refresh()
    })
  }

  function submitRowRejection() {
    if (!rejectingRow) return
    const reason = rejectReason.trim()
    if (!reason) {
      toast.error('请填写驳回原因')
      return
    }
    startRejectTransition(async () => {
      const result = await rejectBusinessOrderCommissionClearance({
        business_order_item_ids: rejectingRow.item_ids,
        reason,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '驳回结清失败')
        return
      }
      toast.success('已驳回提成结清')
      setRejectingRow(null)
      setRejectReason('')
      router.refresh()
    })
  }

  function setFreightCostDraft(orderId: string, value: string | null) {
    if (value === null) freightCostDrafts.current.delete(orderId)
    else freightCostDrafts.current.set(orderId, value)
  }

  function submitFreightClearance(direct: boolean) {
    const targets = freightSettleTargets
    if (!targets || targets.length === 0) return
    const orderIds = [...new Set(targets.map((target) => target.order_id))]
    startFreightTransition(async () => {
      // 预览用的成本可能还停在输入框里；先落库，保证结清快照与界面一致。
      for (const target of targets) {
        const draft = freightCostDrafts.current.get(target.order_id)
        if (draft === undefined) continue
        const cost = draft.trim() === '' ? 0 : Number(draft)
        if (!Number.isFinite(cost) || cost < 0) {
          toast.error(`订单 ${target.external_order_number || target.order_number} 的运费成本必须是非负数字`)
          return
        }
        if (cost === Number(target.freight_cost)) continue
        const rateToCny = settlementExchangeRate(target, currentExchangeRate)
        if (target.currency === 'USD' && rateToCny == null) {
          toast.error('请先填写美元兑人民币汇率')
          return
        }
        const saved = await saveBusinessOrderCommission({
          business_order_id: target.order_id,
          freight_cost: cost,
          settlement_exchange_rate_to_cny: target.currency === 'USD' ? rateToCny : null,
        })
        if (!saved.ok) {
          const firstFieldError = Object.values(saved.fieldErrors ?? {}).flat()[0]
          toast.error(firstFieldError ?? saved.error ?? '运费成本保存失败')
          return
        }
      }
      const result = await submitBusinessOrderFreightClearance({
        business_order_ids: orderIds,
        period: freightPeriod,
        direct,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '提交运费结清失败')
        return
      }
      for (const orderId of orderIds) freightCostDrafts.current.delete(orderId)
      const scope = orderIds.length > 1 ? `${orderIds.length} 个订单的` : ''
      toast.success(
        direct
          ? `已由财务直接结清${scope}运费提成`
          : `已提交${scope}运费提成至 ${freightPeriod}，等待业务确认`,
      )
      setFreightSettleTargets(null)
      setSelectedFreightOrderIds(new Set())
      setFreightRowSnapshots(new Map())
      router.refresh()
    })
  }

  function confirmFreightRow(row: BusinessOrderCommissionRow) {
    startFreightTransition(async () => {
      const result = await confirmBusinessOrderFreightClearance({ business_order_ids: [row.order_id] })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '确认运费结清失败')
        return
      }
      toast.success('已确认运费提成结清')
      router.refresh()
    })
  }

  function withdrawFreightRow(row: BusinessOrderCommissionRow) {
    startFreightTransition(async () => {
      const result = await withdrawBusinessOrderFreightClearance({ business_order_ids: [row.order_id] })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '撤回运费结清失败')
        return
      }
      toast.success('已撤回运费结清，可重新维护运费')
      router.refresh()
    })
  }

  function cancelFreightRow(row: BusinessOrderCommissionRow) {
    startFreightTransition(async () => {
      const result = await cancelBusinessOrderFreightClearance({ business_order_ids: [row.order_id] })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '取消运费结清失败')
        return
      }
      toast.success('已取消运费结清')
      router.refresh()
    })
  }

  function submitFreightRejection() {
    if (!freightRejectTarget) return
    const reason = freightRejectReason.trim()
    if (!reason) {
      toast.error('请填写驳回原因')
      return
    }
    startFreightTransition(async () => {
      const result = await rejectBusinessOrderFreightClearance({
        business_order_ids: [freightRejectTarget.order_id],
        reason,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '驳回运费结清失败')
        return
      }
      toast.success('已驳回运费提成结清')
      setFreightRejectTarget(null)
      setFreightRejectReason('')
      router.refresh()
    })
  }

  function saveExchangeRate() {
    if (currentExchangeRate == null) {
      toast.error('请填写大于 0 的美元兑人民币汇率')
      return
    }
    if (editableUsdOrderIds.length === 0) {
      toast.error('当前页没有可修改汇率的美元订单（需已关联客户、已收齐且已发货、未提交结清）')
      return
    }
    startExchangeRateTransition(async () => {
      const result = await saveBusinessOrderCommissionExchangeRate({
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

  async function downloadExport() {
    if (exportPending) return
    setExportPending(true)
    try {
      const response = await fetch('/api/finance/commissions/export/xlsx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filterQuery: businessOrderCommissionFilterQuery({ ...filters, page: 1 }),
          scope: exportScope,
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
      const fileName = match ? decodeURIComponent(match[1]) : `业务提成明细_${date}.xlsx`
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      link.click()
      URL.revokeObjectURL(url)
      toast.success(`已导出当前筛选的 ${totalCount} 个订单提成`)
    } catch {
      toast.error('导出失败，请稍后重试')
    } finally {
      setExportPending(false)
    }
  }

  function toggleVisibleColumn(column: OptionalCommissionColumn, checked: boolean) {
    setVisibleColumns((previous) => {
      const next = new Set(previous)
      if (checked) next.add(column)
      else next.delete(column)
      return next
    })
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          已收齐且已发货的产品行自动进入本页；未关联客户的订单仅供补充客户信息，不能计算或结清提成。
          产品提成 = 产品实收金额 × 产品提点%；运费利润 = 运费实收 − 运费成本；运费提成 = 运费利润 × 运费提点%。
          产品提点优先级：手动逐行 &gt; 业务员提成方式 &gt; 店铺/分组提成规则（按规则顺序，命中第一条即采用）。旧设置中的客户标记 / 定制单数 / 发货分类会自动同步为规则。
          「整批分摊」的店铺或业务员不使用提点规则，由「整批分摊提成」输入总额后按订单金额分摊；主管分成按师徒对配置，提交结清时按快照锁定。
        </p>
        <div className="flex flex-wrap gap-2">
          {!readOnly && canManageCategoryRates && (
            <CommissionRuleSettings
              line="business"
              rules={commissionRules}
              tagOptions={customerTags.map((tag) => ({ color: tag.tag_color, label: tag.label }))}
            />
          )}
          {!readOnly && canManageCategoryRates && (
            <>
              <CommissionBatchDialog filters={filters} selectedItemIds={[...selectedItemIds]} selectedRowCount={selectedCount} />
              <SalespersonCommissionDialog />
              <SupervisorCommissionDialog />
            </>
          )}
          {!readOnly && isAdmin && <CustomerTagsDialog customerTags={customerTags} />}
          {!readOnly && canManageCategoryRates && <CustomOrderCountRatesDialog rates={customOrderRates} />}
          {!readOnly && canManageCategoryRates && <CategoryRatesDialog categoryRates={categoryRates} />}
          {!readOnly && canManageCategoryRates && (
            <FreightCommissionRateDialog
              orderIds={freightCommissionOrderIds}
              defaultRate={defaultFreightCommissionRate}
            />
          )}
          <Button
            type="button"
            variant="outline"
            disabled={exportPending}
            onClick={downloadExport}
            title="按当前筛选导出全部匹配记录（不受分页限制）"
          >
            <Download className="mr-1.5 h-4 w-4" />
            {exportPending ? '导出中…' : '导出 Excel'}
          </Button>
        </div>
      </div>

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`${pathname}?${businessOrderCommissionFilterQuery({ ...filters, freightOnly: false, page: 1 })}`}
            className={cn(
              'inline-flex h-8 items-center rounded-full border px-3 text-sm',
              filters.freightOnly ? 'hover:bg-muted' : 'bg-primary text-primary-foreground',
            )}
          >
            全部待结清
          </Link>
          <Link
            href={`${pathname}?${businessOrderCommissionFilterQuery({ ...filters, freightOnly: true, page: 1 })}`}
            className={cn(
              'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-sm',
              filters.freightOnly ? 'bg-primary text-primary-foreground' : 'hover:bg-muted',
            )}
            title="只看有运费提成且尚未结清的订单"
          >
            运费待结清
            <span
              className={cn(
                'rounded-full px-1.5 text-xs tabular-nums',
                filters.freightOnly ? 'bg-primary-foreground/20' : 'bg-muted',
              )}
            >
              {freightPendingCount}
            </span>
          </Link>
        </div>
      )}

      {!readOnly && <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <label htmlFor="commission-exchange-rate" className="text-sm font-medium">
          USD→CNY 汇率
        </label>
        <Input
          id="commission-exchange-rate"
          type="number"
          min="0"
          step="0.0001"
          placeholder="填写后美元金额自动换算为人民币"
          value={exchangeRate}
          onChange={(event) => setExchangeRate(event.target.value)}
          disabled={!canManageExchangeRate}
          className="w-[260px]"
        />
        {canManageExchangeRate && (
          <Button
            type="button"
            variant="outline"
            disabled={exchangeRatePending || currentExchangeRate == null}
            onClick={saveExchangeRate}
          >
            保存并应用当前页
          </Button>
        )}
        <span className="text-xs text-muted-foreground">
          美元订单的产品实收、提成和运费实收均按此汇率结算为人民币；运费成本始终填写人民币。提交结清后汇率锁定。
        </span>
      </div>}

      <CustomerTagsLegend customerTags={customerTags} />

      {!readOnly && canManageCategoryRates && !freightSelectionMode && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <span className="text-sm text-muted-foreground">已选 {selectedCount} 个产品行</span>
          <Button
            type="button"
            disabled={selectedCount === 0 || submitPending}
            onClick={() => setDialogOpen(true)}
          >
            <CheckCircle2 className="mr-1.5 h-4 w-4" />
            提交结清
          </Button>
          <span className="text-xs text-muted-foreground">
            仅“已收齐且已发货”的产品行可提交；提交时可选择交给业务确认，或由财务直接结清。
            {selectedUnboundCount > 0 && ` 其中 ${selectedUnboundCount} 个整批分摊行未关联客户，需先补绑客户才能结清。`}
          </span>
        </div>
      )}

      {freightSelectionMode && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <span className="text-sm text-muted-foreground">已选 {selectedFreightCount} 个订单</span>
          <Button
            type="button"
            disabled={selectedFreightCount === 0 || freightActionPending}
            onClick={() => setFreightSettleTargets(selectedFreightRows)}
          >
            <CheckCircle2 className="mr-1.5 h-4 w-4" />
            批量结清运费
          </Button>
          <span className="text-xs text-muted-foreground">
            仅勾选运费有提成且未结清的订单；提交前会自动保存输入框里未落库的运费成本，美元订单需先保存汇率。
          </span>
        </div>
      )}

      {!readOnly && isSalespersonView && confirmationSelectableRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <span className="text-sm text-muted-foreground">已选 {selectedConfirmationCount} 个待确认产品行</span>
          <Button
            type="button"
            disabled={selectedConfirmationCount === 0 || confirmPending}
            onClick={confirmSelectedClearances}
          >
            <CheckCircle2 className="mr-1.5 h-4 w-4" />
            批量确认结清
          </Button>
          <span className="text-xs text-muted-foreground">仅可批量确认本人待确认的产品行。</span>
        </div>
      )}

      {canDirectSettle && directSettleSelectableRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <span className="text-sm text-muted-foreground">
            当前页待确认 {directSettleSelectableRows.length} 个产品行
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={confirmPending}
            onClick={() => setDirectSettleTargets(directSettleSelectableRows)}
          >
            <CheckCircle2 className="mr-1.5 h-4 w-4" />
            直接结清当前页
          </Button>
          <span className="text-xs text-muted-foreground">
            财务可直接结清，无需业务再次确认；结清后金额锁定，如需修改须先取消结清。
          </span>
        </div>
      )}

      {readOnly && canCancelClearances && cancelClearanceSelectableRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
          <span className="text-sm text-muted-foreground">已选 {selectedCancelledClearanceCount} 个产品行</span>
          <Button
            type="button"
            variant="outline"
            disabled={selectedCancelledClearanceCount === 0 || cancelClearancePending}
            onClick={() => setCancelClearanceDialogOpen(true)}
          >
            <RotateCcw className="mr-1.5 h-4 w-4" />
            取消结清
          </Button>
          <span className="text-xs text-muted-foreground">仅可取消当前页已结清的产品行。</span>
        </div>
      )}

      <form className="rounded-xl border bg-card shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <h2 className="text-sm font-semibold">筛选提成产品行</h2>
          <span className="rounded-full bg-muted px-2.5 py-1 text-xs text-muted-foreground">
            共 {totalCount} 个订单
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3 p-4">
          <input type="hidden" name="page" value="1" />
          {/* 保留当前页签：GET 表单提交只带表单内字段，缺了它会在筛选后被重置回「全部待结清」。 */}
          {filters.freightOnly && <input type="hidden" name="freightOnly" value="1" />}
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
          <MultiSelect
            name="shops"
            label="店铺"
            options={options.shops.map((shop) => ({ id: shop.id, name: shop.name }))}
            selected={filters.shops}
          />
          {!isSalespersonView && (
            <MultiSelect
              name="salespeople"
              label="业务员"
              options={options.salespeople.map((person) => ({
                id: person.id,
                name: displayProfileName(person),
              }))}
              selected={filters.salespeople}
            />
          )}
          <MultiSelect
            name="shopGroups"
            label="店铺分组"
            options={options.groups.map((group) => ({ id: group.id, name: group.name }))}
            selected={filters.shopGroups}
          />
          <DisplayColumnSelector visibleColumns={visibleColumns} onToggle={toggleVisibleColumn} />
          <div className="flex w-full flex-wrap items-center gap-2">
            <Button type="submit">筛选</Button>
            <Button asChild type="button" variant="outline">
              <Link
                href={filters.freightOnly ? `${pathname}?freightOnly=1` : pathname}
                onClick={(event) => event.currentTarget.closest('form')?.reset()}
              >
                清空
              </Link>
            </Button>
          </div>
        </div>
      </form>

      <div className="min-w-[1300px] overflow-visible rounded-md border">
        <Table
          containerClassName="overflow-visible"
          className="w-full min-w-[1300px] table-fixed text-sm [&_th]:h-9 [&_th]:whitespace-normal [&_th]:leading-4 [&_th]:px-2 [&_th]:py-1.5 [&_td]:px-2 [&_td]:py-1.5"
        >
          <TableHeader>
            <TableRow className="bg-background">
              {(!readOnly || canCancelClearances) && (
                <TableHead className="sticky top-0 z-20 w-9 bg-background shadow-sm">
                  {bulkCheckboxRows.length > 0 && (
                    <input
                      type="checkbox"
                      aria-label="全选本页"
                      title={freightSelectionMode
                        ? '全选本页可结清运费的订单，翻页后再全选会累计已选订单'
                        : '全选本页，翻页后再全选会累计已选行'}
                      checked={bulkAllSelected}
                      onChange={(event) => {
                        if (freightSelectionMode) toggleSelectAllFreight(event.target.checked)
                        else if (readOnly) toggleSelectAllCancelledClearances(event.target.checked)
                        else if (isSalespersonView) toggleSelectAllConfirmation(event.target.checked)
                        else toggleSelectAll(event.target.checked)
                      }}
                    />
                  )}
                </TableHead>
              )}
              {OPTIONAL_COMMISSION_COLUMNS.filter(([column]) => visibleColumns.has(column)).map(([column, label]) => (
                <TableHead
                  key={label}
                  className={cn(
                    'sticky top-0 z-20 bg-background shadow-sm',
                    optionalCommissionColumnClassName(column),
                  )}
                >
                  {label}
                </TableHead>
              ))}
              {BUSINESS_ORDER_COMMISSION_COLUMNS.map((label) => (
                <TableHead
                  key={label}
                  className={cn(
                    'sticky top-0 z-20 bg-background shadow-sm',
                    commissionColumnClassName(label),
                  )}
                >
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {groups.map((group, groupIndex) => {
              const rowSpan = group.length
              return group.map((row, rowIndex) => {
                const isFirstRow = rowIndex === 0
                // 已提交或已结清的产品行金额已对外承诺，撤销结清前只读。
                const clearanceLocked =
                  row.clearance_status === 'pending' || row.clearance_status === 'confirmed'
                // 运费结清独立于产品结清：只锁定当前订单的运费字段。
                const freightClearanceLocked =
                  row.freight_clearance_status === 'pending' || row.freight_clearance_status === 'confirmed'
                const freightSettleable =
                  row.is_order_lead_row &&
                  !freightClearanceLocked &&
                  row.commission_calculable &&
                  row.freight_commission_amount > 0
                const displayOrderNumber = row.external_order_number || row.order_number
                return (
                  <TableRow
                    key={row.item_id}
                    className={isFirstRow && groupIndex > 0 ? 'border-t-2' : undefined}
                  >
                    {(!readOnly || canCancelClearances) && isFirstRow && (
                      <TableCell rowSpan={rowSpan} className={mergedCellClassName}>
                        <input
                          type="checkbox"
                          aria-label={freightSelectionMode
                            ? `选择订单 ${displayOrderNumber} 结清运费`
                            : `选择产品行 ${row.product_name}`}
                          checked={freightSelectionMode
                            ? selectedFreightOrderIds.has(row.order_id)
                            : readOnly
                              ? row.item_ids.every((id) => selectedCancelledClearanceItemIds.has(id))
                              : isSalespersonView
                                ? row.item_ids.every((id) => selectedConfirmationItemIds.has(id))
                                : row.item_ids.every((id) => selectedItemIds.has(id))}
                          disabled={freightSelectionMode
                            ? !isFreightRowSettleable(row)
                            : readOnly
                              ? row.clearance_status !== 'confirmed'
                              : isSalespersonView
                                ? row.clearance_status !== 'pending'
                                : !isClearanceSelectable(row) && !isBatchAllocatable(row)}
                          title={freightSelectionMode
                            ? isFreightRowSettleable(row)
                              ? '勾选该订单运费提成，批量结清'
                              : row.freight_clearance_status === 'pending'
                                ? '运费提成已提交待确认，如需修改请先撤回'
                                : row.freight_clearance_status === 'confirmed'
                                  ? '运费提成已结清'
                                  : !row.commission_calculable
                                    ? '请先为订单关联客户'
                                    : '运费没有可结清的提成（未补录成本或无利润）'
                            : readOnly
                              ? row.clearance_status === 'confirmed'
                                ? '取消该产品行提成结清'
                                : '仅已结清的产品行可取消结清'
                              : isSalespersonView
                                ? row.clearance_status === 'pending'
                                  ? '批量确认该产品行提成结清'
                                  : '仅待确认的产品行可批量确认'
                                : isClearanceSelectable(row)
                                  ? '提交该产品行提成结清'
                                  : isBatchAllocatable(row)
                                    ? row.commission_batch_id
                                      ? '已参与整批分摊；结清前需先为订单关联客户'
                                      : '可勾选参与整批分摊；提交结清前需先为订单关联客户'
                                    : !row.commission_calculable
                                      ? '请先为订单关联客户'
                                      : !hasCalculatedCommission(row)
                                        ? '请先保存美元兑人民币汇率，计算产品提成后再提交结清'
                                        : '已结清的产品行不可重复选择'}
                          onChange={(event) => {
                            if (freightSelectionMode) toggleFreightRow(row, event.target.checked)
                            else if (readOnly) toggleCancelledClearanceRow(row, event.target.checked)
                            else if (isSalespersonView) toggleConfirmationRow(row, event.target.checked)
                            else toggleRow(row, event.target.checked)
                          }}
                        />
                      </TableCell>
                    )}
                    {isFirstRow && visibleColumns.has('order_number') && (
                      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} ${optionalCommissionColumnClassName('order_number')}`}>
                        {readOnly ? (
                          <Link
                            href={`/finance/daily-orders/${row.order_id}`}
                            className="font-medium hover:underline"
                            title="打开订单详情，可按权限作废订单"
                          >
                            {displayOrderNumber}
                          </Link>
                        ) : displayOrderNumber}
                      </TableCell>
                    )}
                    {isFirstRow && visibleColumns.has('order_date') && (
                      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} ${optionalCommissionColumnClassName('order_date')}`}>{row.order_date}</TableCell>
                    )}
                    {isFirstRow && visibleColumns.has('shipping_date') && (
                      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} ${optionalCommissionColumnClassName('shipping_date')}`}>{row.shipping_dates.join('、') || '—'}</TableCell>
                    )}
                    {isFirstRow && visibleColumns.has('shop') && (
                      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} ${optionalCommissionColumnClassName('shop')}`}>{row.shop_name || '—'}</TableCell>
                    )}
                    {isFirstRow && visibleColumns.has('shop_group') && (
                      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} ${optionalCommissionColumnClassName('shop_group')}`}>{row.shop_group_name || '—'}</TableCell>
                    )}
                    {isFirstRow && visibleColumns.has('salesperson') && (
                      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} ${optionalCommissionColumnClassName('salesperson')}`}>{row.salesperson_name}</TableCell>
                    )}
                    {isFirstRow && visibleColumns.has('custom_order_count') && (
                      <TableCell rowSpan={rowSpan} className={`${mergedCellClassName} ${optionalCommissionColumnClassName('custom_order_count')} tabular-nums`}>{row.custom_order_count}</TableCell>
                    )}
                    {visibleColumns.has('quantity') && (
                      <TableCell className={`${optionalCommissionColumnClassName('quantity')} tabular-nums`}>{quantityText(row.quantity)}</TableCell>
                    )}
                    {visibleColumns.has('unit_price') && (
                      <TableCell className={`${optionalCommissionColumnClassName('unit_price')} tabular-nums`}>{formatDailyMoney(row.unit_price, row.currency)}</TableCell>
                    )}
                    {isFirstRow && (
                      <TableCell
                        rowSpan={rowSpan}
                        className={mergedCellClassName}
                        style={{ color: row.customer_tag_color ?? undefined }}
                        title={row.customer_tag_label ?? undefined}
                      >
                        {row.commission_calculable ? (
                          row.customer_name || '—'
                        ) : (
                          <div>
                            <div>未关联客户</div>
                            <div className="text-xs text-muted-foreground">补充后可计算提成</div>
                          </div>
                        )}
                      </TableCell>
                    )}

                    <TableCell>
                      {row.shipping_category ? SHIPPING_LABELS[row.shipping_category] : '—'}
                    </TableCell>
                    <TableCell>
                      <ImagePreview src={row.image_url} alt={row.product_name} size="h-8 w-8" sizes="32px" />
                    </TableCell>
                    <TableCell className="w-52 min-w-52 max-w-52">
                      <div className="truncate" title={row.product_name}>{row.product_name}</div>
                      {row.product_sku && (
                        <div className="truncate text-xs text-muted-foreground" title={row.product_sku}>
                          {row.product_sku}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {formatCommissionMoney(row.product_received_amount, row, currentExchangeRate)}
                    </TableCell>
                    <TableCell>
                      <RateEditor
                        row={row}
                        readOnly={
                          readOnly || isSalespersonView || !row.commission_calculable || clearanceLocked
                        }
                      />
                    </TableCell>
                    <TableCell className="bg-sky-50 font-semibold text-sky-950 tabular-nums">
                      <div>{formatCommissionMoney(row.product_commission_amount, row, currentExchangeRate)}</div>
                      {row.supervisor_mode && row.supervisor_amount > 0 && (
                        <div className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                          {row.supervisor_mode === 'split'
                            ? `主管 ${row.supervisor_name ?? '—'} 分成 ${formatCommissionMoney(row.supervisor_amount, row, currentExchangeRate)}，业务实得 ${formatCommissionMoney(row.salesperson_commission_amount, row, currentExchangeRate)}`
                            : `主管 ${row.supervisor_name ?? '—'} 额外 ${formatCommissionMoney(row.supervisor_amount, row, currentExchangeRate)}`}
                        </div>
                      )}
                    </TableCell>

                    {isFirstRow && (
                      <FreightEditor
                        row={row}
                        rowSpan={rowSpan}
                        readOnly={
                          readOnly ||
                          isSalespersonView ||
                          !row.commission_calculable ||
                          freightClearanceLocked ||
                          row.freight_cost_source === 'shipment'
                        }
                        exchangeRate={currentExchangeRate}
                        defaultFreightCommissionRate={defaultFreightCommissionRate}
                        onCostDraftChange={setFreightCostDraft}
                      />
                    )}
                    <TableCell>
                      <div className="space-y-1">
                        <Badge variant={clearanceVariant(row.clearance_status)}>
                          {clearanceLabel(row.clearance_status)}
                        </Badge>
                        {row.clearance_period && (
                          <div className="text-xs text-muted-foreground">{row.clearance_period}</div>
                        )}
                        {!readOnly && row.clearance_status === 'pending' && (canConfirmClearance || canDirectSettle) && (
                          <div className="flex items-center gap-1 pt-1">
                            {canConfirmClearance && (
                              <>
                                <Button type="button" variant="outline" size="sm" className="h-7 text-xs" disabled={confirmPending} onClick={() => confirmRowClearance(row)}>确认</Button>
                                <Button type="button" variant="outline" size="sm" className="h-7 text-xs text-destructive hover:bg-destructive hover:text-destructive-foreground" disabled={rejectPending} onClick={() => { setRejectingRow(row); setRejectReason('') }}>驳回</Button>
                              </>
                            )}
                            {canDirectSettle && (
                              <Button type="button" variant="outline" size="sm" className="h-7 text-xs" disabled={confirmPending} onClick={() => setDirectSettleTargets([row])}>直接结清</Button>
                            )}
                          </div>
                        )}
                        {row.is_order_lead_row &&
                          (row.freight_clearance_status != null ||
                            row.freight_cost > 0 ||
                            row.freight_commission_amount > 0) && (
                          <div className="space-y-1 border-t pt-1.5">
                            <div className="text-[11px] text-muted-foreground">运费</div>
                            <Badge variant={clearanceVariant(row.freight_clearance_status)}>
                              {clearanceLabel(row.freight_clearance_status)}
                            </Badge>
                            {row.freight_clearance_period && (
                              <div className="text-xs text-muted-foreground">{row.freight_clearance_period}</div>
                            )}
                            {!readOnly && row.freight_clearance_status === 'pending' && (canConfirmClearance || canDirectSettle) && (
                              <div className="flex items-center gap-1 pt-1">
                                {canConfirmClearance && (
                                  <>
                                    <Button type="button" variant="outline" size="sm" className="h-7 text-xs" disabled={freightActionPending} onClick={() => confirmFreightRow(row)}>确认运费</Button>
                                    <Button type="button" variant="outline" size="sm" className="h-7 text-xs text-destructive hover:bg-destructive hover:text-destructive-foreground" disabled={freightActionPending} onClick={() => { setFreightRejectTarget(row); setFreightRejectReason('') }}>驳回</Button>
                                  </>
                                )}
                                {canDirectSettle && (
                                  <Button type="button" variant="outline" size="sm" className="h-7 text-xs" disabled={freightActionPending} onClick={() => confirmFreightRow(row)}>直接结清运费</Button>
                                )}
                              </div>
                            )}
                            {!readOnly && row.freight_clearance_status === 'pending' && canDirectSettle && (
                              <Button type="button" variant="ghost" size="sm" className="h-6 px-1 text-[11px] text-muted-foreground" disabled={freightActionPending} onClick={() => withdrawFreightRow(row)}>撤回提交</Button>
                            )}
                            {!readOnly && !freightClearanceLocked && freightSettleable && canDirectSettle && (
                              <Button type="button" variant="outline" size="sm" className="mt-1 h-7 text-xs" disabled={freightActionPending} onClick={() => { setFreightPeriod(chinaCurrentMonth()); setFreightSettleTargets([row]) }}>结清运费</Button>
                            )}
                            {row.freight_clearance_status === 'confirmed' && (canDirectSettle || canCancelClearances) && (
                              <Button type="button" variant="ghost" size="sm" className="h-6 px-1 text-[11px] text-muted-foreground" disabled={freightActionPending} onClick={() => cancelFreightRow(row)}>取消运费结清</Button>
                            )}
                          </div>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })
            })}
            {rows.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={BUSINESS_ORDER_COMMISSION_COLUMNS.length + visibleColumns.size + (!readOnly || canCancelClearances ? 1 : 0)}
                  className="py-12 text-center text-muted-foreground"
                >
                  没有符合筛选条件的订单
                </TableCell>
              </TableRow>
            )}
            {rows.length > 0 && (
              <CommissionTotalsRow
                label={`本页合计（${pageTotals.rowCount} 行）`}
                totals={pageTotals}
                showCheckboxColumn={!readOnly || canCancelClearances}
                optionalColumns={visibleOptionalColumns}
              />
            )}
            {selectedRows.length > 0 && (
              <CommissionTotalsRow
                label={`已选合计（${selectedRows.length} 行）`}
                totals={selectedTotals}
                showCheckboxColumn={!readOnly || canCancelClearances}
                optionalColumns={visibleOptionalColumns}
              />
            )}
          </TableBody>
        </Table>
      </div>

      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-muted-foreground">
            共 {totalCount} 条订单，第 {currentPage}/{totalPages} 页
          </span>
          <div className="flex items-center gap-1">
            {currentPage > 1 && (
              <Link
                href={`${pathname}?${businessOrderCommissionFilterQuery({ ...filters, page: currentPage - 1 })}`}
                className="inline-flex h-8 items-center rounded-md border px-3 text-sm hover:bg-muted"
              >
                上一页
              </Link>
            )}
            {Array.from({ length: totalPages }, (_, i) => i + 1)
              .filter((p) => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 2)
              .reduce<(number | 'ellipsis')[]>((acc, p, i, arr) => {
                if (i > 0 && p - (arr[i - 1] as number) > 1) acc.push('ellipsis')
                acc.push(p)
                return acc
              }, [])
              .map((item, i) =>
                item === 'ellipsis' ? (
                  <span key={`e${i}`} className="px-1 text-muted-foreground">…</span>
                ) : (
                  <Link
                    key={item}
                    href={`${pathname}?${businessOrderCommissionFilterQuery({ ...filters, page: item })}`}
                    className={`inline-flex h-8 min-w-8 items-center justify-center rounded-md text-sm ${
                      item === currentPage
                        ? 'bg-primary text-primary-foreground'
                        : 'border hover:bg-muted'
                    }`}
                  >
                    {item}
                  </Link>
                ),
              )}
            {currentPage < totalPages && (
              <Link
                href={`${pathname}?${businessOrderCommissionFilterQuery({ ...filters, page: currentPage + 1 })}`}
                className="inline-flex h-8 items-center rounded-md border px-3 text-sm hover:bg-muted"
              >
                下一页
              </Link>
            )}
          </div>
        </div>
      )}

      <AlertDialog
        open={cancelClearanceDialogOpen}
        onOpenChange={(open) => !open && setCancelClearanceDialogOpen(false)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认取消结清？</AlertDialogTitle>
            <AlertDialogDescription>
              将取消 {selectedCancelledClearanceCount} 个产品行的提成结清，产品行会回到提成计算页。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelClearancePending}>取消</AlertDialogCancel>
            <AlertDialogAction disabled={cancelClearancePending} onClick={confirmCancelClearances}>
              确认取消结清
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={directSettleTargets != null}
        onOpenChange={(open) => !open && setDirectSettleTargets(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>财务直接结清？</AlertDialogTitle>
            <AlertDialogDescription>
              将直接结清 {directSettleTargets?.length ?? 0} 个产品行，无需业务再次确认；结清后金额锁定，如需修改须先在提成已结清中取消结清。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={confirmPending}>取消</AlertDialogCancel>
            <AlertDialogAction disabled={confirmPending} onClick={confirmDirectSettle}>
              确认结清
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>提交提成结清</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              已选择 {selectedCount} 个产品行，请选择结清归属年月。
            </p>
            <p className="text-xs text-muted-foreground">
              提交给业务确认：业务可确认或驳回；财务直接结清：立即生效并锁定金额，之后如需修改须先取消结清。
            </p>
            <div>
              <label htmlFor="clearance-period" className="block text-sm font-medium">
                结清年月
              </label>
              <Input
                id="clearance-period"
                type="month"
                value={period}
                onChange={(event) => setPeriod(event.target.value)}
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
              取消
            </Button>
            <Button type="button" variant="outline" disabled={submitPending} onClick={() => confirmSubmitClearance()}>
              提交给业务确认
            </Button>
            {canDirectSettle && (
              <Button type="button" disabled={submitPending} onClick={() => confirmSubmitClearance(true)}>
                财务直接结清
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={rejectingRow != null}
        onOpenChange={(open) => {
          if (!open) {
            setRejectingRow(null)
            setRejectReason('')
          }
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>驳回提成结清</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              订单 {rejectingRow?.order_number} 的 {rejectingRow?.product_name} 将被驳回，请填写原因。
            </p>
            <div>
              <label htmlFor="reject-reason" className="block text-sm font-medium">
                驳回原因
              </label>
              <Textarea
                id="reject-reason"
                value={rejectReason}
                placeholder="请填写驳回原因"
                maxLength={500}
                onChange={(event) => setRejectReason(event.target.value)}
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setRejectingRow(null)
                setRejectReason('')
              }}
            >
              取消
            </Button>
            <Button type="button" disabled={rejectPending} onClick={submitRowRejection}>
              确认驳回
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={(freightSettleTargets?.length ?? 0) > 0}
        onOpenChange={(open) => !open && setFreightSettleTargets(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {freightSettleTargets && freightSettleTargets.length > 1
                ? `批量结清 ${freightSettleTargets.length} 个订单的运费提成`
                : '结清运费提成'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {freightSettleTargets && freightSettleTargets.length > 1
                ? `已选 ${freightSettleTargets.length} 个订单，将分别按各自当前运费实收、成本与提点快照结清，请选择归属年月。`
                : `订单 ${freightSettleTargets?.[0]?.external_order_number || freightSettleTargets?.[0]?.order_number} 将按当前运费实收、成本与提点快照结清，请选择归属年月。`}
            </p>
            <p className="text-xs text-muted-foreground">
              提交给业务确认：业务可确认或驳回；财务直接结清：立即生效并锁定运费字段。运费结清与产品结清互不影响。
            </p>
            <div>
              <label htmlFor="freight-clearance-period" className="block text-sm font-medium">
                结清年月
              </label>
              <Input
                id="freight-clearance-period"
                type="month"
                value={freightPeriod}
                onChange={(event) => setFreightPeriod(event.target.value)}
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setFreightSettleTargets(null)}>
              取消
            </Button>
            <Button type="button" variant="outline" disabled={freightActionPending} onClick={() => submitFreightClearance(false)}>
              提交给业务确认
            </Button>
            {canDirectSettle && (
              <Button type="button" disabled={freightActionPending} onClick={() => submitFreightClearance(true)}>
                财务直接结清
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={freightRejectTarget != null}
        onOpenChange={(open) => {
          if (!open) {
            setFreightRejectTarget(null)
            setFreightRejectReason('')
          }
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>驳回运费提成结清</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              订单 {freightRejectTarget?.external_order_number || freightRejectTarget?.order_number} 的运费提成结清将被驳回，请填写原因。
            </p>
            <div>
              <label htmlFor="freight-reject-reason" className="block text-sm font-medium">
                驳回原因
              </label>
              <Textarea
                id="freight-reject-reason"
                value={freightRejectReason}
                placeholder="请填写驳回原因"
                maxLength={500}
                onChange={(event) => setFreightRejectReason(event.target.value)}
                className="mt-1"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setFreightRejectTarget(null)
                setFreightRejectReason('')
              }}
            >
              取消
            </Button>
            <Button type="button" disabled={freightActionPending} onClick={submitFreightRejection}>
              确认驳回
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
