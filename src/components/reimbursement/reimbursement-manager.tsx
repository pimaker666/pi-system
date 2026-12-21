'use client'

import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import {
  Ban,
  Check,
  ChevronRight,
  CircleCheckBig,
  Clock3,
  Download,
  Eye,
  Info,
  Pencil,
  Plus,
  ReceiptText,
  Trash2,
  Upload,
  Wallet,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  completeReimbursementRequest,
  createReimbursementRequest,
  deleteReimbursementRequest,
  reviewReimbursementRequest,
  updateReimbursementRequest,
} from '@/lib/actions/reimbursement'
import { formatCny } from '@/lib/finance'
import { useFileDrop, useFilePaste, validateImageFile } from '@/lib/hooks/use-file-drop'
import { createClient } from '@/lib/supabase/client'
import { cn, displayProfileName, formatDate } from '@/lib/utils'
import type {
  FinanceReimbursementItem,
  FinanceReimbursementRequest,
  FinanceReimbursementStatus,
} from '@/types'
import { Badge } from '@/components/ui/badge'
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ImagePreview } from '@/components/ui/image-preview'

const RECEIPT_BUCKET = 'finance-reimbursement-receipts'

const STATUS_LABELS: Record<FinanceReimbursementStatus, string> = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已驳回',
  completed: '已完成',
}

const STATUS_VARIANTS: Record<FinanceReimbursementStatus, 'secondary' | 'success' | 'destructive' | 'outline'> = {
  pending: 'secondary',
  approved: 'success',
  rejected: 'destructive',
  completed: 'outline',
}

const STATUS_FILTERS: Array<{ value: FinanceReimbursementStatus | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'pending', label: '待审批' },
  { value: 'approved', label: '已通过' },
  { value: 'rejected', label: '已驳回' },
  { value: 'completed', label: '已完成' },
]

const STATUS_SUMMARY_ORDER: FinanceReimbursementStatus[] = [
  'pending',
  'approved',
  'completed',
  'rejected',
]

const STATUS_PILL_CLASSES: Record<FinanceReimbursementStatus, string> = {
  pending: 'bg-amber-50 text-amber-700',
  approved: 'bg-blue-50 text-blue-700',
  completed: 'bg-emerald-50 text-emerald-700',
  rejected: 'bg-red-50 text-red-700',
}

const STATUS_DOT_CLASSES: Record<FinanceReimbursementStatus, string> = {
  pending: 'bg-amber-500',
  approved: 'bg-blue-500',
  completed: 'bg-emerald-500',
  rejected: 'bg-red-500',
}

function StatusPill({ status }: { status: FinanceReimbursementStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold',
        STATUS_PILL_CLASSES[status],
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT_CLASSES[status])} />
      {STATUS_LABELS[status]}
    </span>
  )
}

function expenseMonthKey(expenseDate: string) {
  return expenseDate.slice(0, 7)
}

function monthTitle(month: string) {
  const [year, monthNumber] = month.split('-')
  return `${year} 年 ${Number(monthNumber)} 月`
}

function requestTotal(request: FinanceReimbursementRequest) {
  return (request.items ?? []).reduce((sum, item) => sum + Number(item.amount), 0)
}

function latestExpenseMonth(requests: FinanceReimbursementRequest[]) {
  return requests.reduce((latest, request) => {
    const month = expenseMonthKey(request.expense_date)
    return month > latest ? month : latest
  }, '')
}

interface ReimbursementMonthGroup {
  month: string
  requests: FinanceReimbursementRequest[]
  itemCount: number
  validTotal: number
  rejectedTotal: number
  completedTotal: number
  pendingTotal: number
  statusCounts: Record<FinanceReimbursementStatus, number>
}

interface ReimbursementManagerProps {
  requests: FinanceReimbursementRequest[]
  canReview: boolean
  currentUserId: string
  today: string
}

export function ReimbursementManager({
  requests,
  canReview,
  currentUserId,
  today,
}: ReimbursementManagerProps) {
  const [statusFilter, setStatusFilter] = useState<FinanceReimbursementStatus | 'all'>('all')
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<FinanceReimbursementRequest | null>(null)
  const [detailTarget, setDetailTarget] = useState<FinanceReimbursementRequest | null>(null)
  const [rejectTarget, setRejectTarget] = useState<FinanceReimbursementRequest | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [pending, setPending] = useState(false)
  const [expandedMonths, setExpandedMonths] = useState<Set<string>>(() => {
    const month = latestExpenseMonth(requests)
    return month ? new Set([month]) : new Set()
  })
  const [expandedRequests, setExpandedRequests] = useState<Set<string>>(new Set())
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [exporting, setExporting] = useState<null | 'all' | 'selected'>(null)

  // 刷新后报销单可能被删除或转移可见性，勾选集合随之收敛，避免导出幽灵 ID
  useEffect(() => {
    setSelectedIds((current) => {
      if (current.size === 0) return current
      const valid = new Set(requests.map((request) => request.id))
      let changed = false
      const next = new Set<string>()
      for (const id of current) {
        if (valid.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : current
    })
  }, [requests])

  const counts = useMemo(() => {
    const map = new Map<FinanceReimbursementStatus, number>()
    for (const request of requests) {
      map.set(request.status, (map.get(request.status) ?? 0) + 1)
    }
    return map
  }, [requests])

  const filtered = useMemo(
    () =>
      statusFilter === 'all'
        ? requests
        : requests.filter((request) => request.status === statusFilter),
    [requests, statusFilter],
  )

  const summary = useMemo(() => {
    let validTotal = 0
    let rejectedTotal = 0
    let pendingTotal = 0
    let completedTotal = 0
    let pendingCount = 0
    let completedCount = 0
    let rejectedCount = 0
    for (const request of filtered) {
      const total = requestTotal(request)
      if (request.status === 'rejected') {
        rejectedTotal += total
        rejectedCount += 1
        continue
      }
      validTotal += total
      if (request.status === 'completed') {
        completedTotal += total
        completedCount += 1
      } else {
        pendingTotal += total
        pendingCount += 1
      }
    }
    return {
      validTotal,
      rejectedTotal,
      pendingTotal,
      completedTotal,
      pendingCount,
      completedCount,
      rejectedCount,
    }
  }, [filtered])

  const monthGroups = useMemo(() => {
    const map = new Map<string, ReimbursementMonthGroup>()
    for (const request of filtered) {
      const month = expenseMonthKey(request.expense_date)
      let group = map.get(month)
      if (!group) {
        group = {
          month,
          requests: [],
          itemCount: 0,
          validTotal: 0,
          rejectedTotal: 0,
          completedTotal: 0,
          pendingTotal: 0,
          statusCounts: { pending: 0, approved: 0, rejected: 0, completed: 0 },
        }
        map.set(month, group)
      }
      const total = requestTotal(request)
      group.requests.push(request)
      group.itemCount += request.items?.length ?? 0
      group.statusCounts[request.status] += 1
      if (request.status === 'rejected') {
        group.rejectedTotal += total
        continue
      }
      group.validTotal += total
      if (request.status === 'completed') group.completedTotal += total
      else group.pendingTotal += total
    }
    return [...map.values()].sort((a, b) => b.month.localeCompare(a.month))
  }, [filtered])

  const filteredIds = useMemo(() => filtered.map((request) => request.id), [filtered])
  const allFilteredSelected =
    filteredIds.length > 0 && filteredIds.every((id) => selectedIds.has(id))
  const someFilteredSelected =
    !allFilteredSelected && filteredIds.some((id) => selectedIds.has(id))

  function changeStatusFilter(value: FinanceReimbursementStatus | 'all') {
    setStatusFilter(value)
    setExpandedRequests(new Set())
    // 导出「所选」只针对当前筛选可见的报销单，换筛选时清空选择避免导出隐藏行
    setSelectedIds(new Set())
    const next = value === 'all' ? requests : requests.filter((request) => request.status === value)
    const month = latestExpenseMonth(next)
    setExpandedMonths(month ? new Set([month]) : new Set())
  }

  function toggleSelection(requestId: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (checked) next.add(requestId)
      else next.delete(requestId)
      return next
    })
  }

  function toggleSelectAll(checked: boolean) {
    setSelectedIds(checked ? new Set(filteredIds) : new Set())
  }

  async function handleExport(mode: 'all' | 'selected') {
    const ids = mode === 'all' ? filteredIds : [...selectedIds]
    if (ids.length === 0) {
      toast.error(mode === 'all' ? '当前筛选没有可导出的报销单' : '请先勾选要导出的报销单')
      return
    }
    setExporting(mode)
    try {
      const response = await fetch('/api/reimbursement/export-list', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_ids: ids }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null
        toast.error(payload?.error ?? '导出失败，请稍后重试')
        return
      }
      const blob = await response.blob()
      const disposition = response.headers.get('Content-Disposition') ?? ''
      const encodedName = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
      const plainName = disposition.match(/filename="?([^";]+)"?/i)?.[1]
      const fileName = encodedName
        ? decodeURIComponent(encodedName)
        : (plainName ?? '费用报销明细.xlsx')
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      toast.success(`已导出 ${ids.length} 张报销单`)
    } catch {
      toast.error('导出失败，请稍后重试')
    } finally {
      setExporting(null)
    }
  }

  function toggleMonth(month: string) {
    setExpandedMonths((current) => {
      const next = new Set(current)
      if (next.has(month)) next.delete(month)
      else next.add(month)
      return next
    })
  }

  function toggleRequest(requestId: string) {
    setExpandedRequests((current) => {
      const next = new Set(current)
      if (next.has(requestId)) next.delete(requestId)
      else next.add(requestId)
      return next
    })
  }

  // detailTarget 只是打开时的快照，审批/完成后的最新状态要从刷新后的 requests 里取回
  const detailRequest = useMemo(
    () => (detailTarget ? requests.find((request) => request.id === detailTarget.id) ?? null : null),
    [requests, detailTarget],
  )

  async function runAction(action: () => Promise<{ ok: boolean; error?: string }>, success: string) {
    setPending(true)
    try {
      const result = await action()
      if (result.ok) {
        toast.success(success)
      } else {
        toast.error(result.error ?? '操作失败')
      }
      return result.ok
    } catch {
      toast.error('操作失败，请重试')
      return false
    } finally {
      setPending(false)
    }
  }

  function openCreate() {
    setEditing(null)
    setFormOpen(true)
  }

  function openEdit(request: FinanceReimbursementRequest) {
    setEditing(request)
    setFormOpen(true)
  }

  async function handleSubmit(payload: ReimbursementFormPayload) {
    const ok = editing
      ? await runAction(
          () => updateReimbursementRequest(editing.id, payload),
          editing.status === 'rejected' ? '已保存并重新提交审批' : '报销单已保存',
        )
      : await runAction(() => createReimbursementRequest(payload), '报销单已提交，等待管理员审批')
    if (ok) setFormOpen(false)
  }

  async function handleApprove(request: FinanceReimbursementRequest) {
    await runAction(
      () => reviewReimbursementRequest({ request_id: request.id, decision: 'approve' }),
      '已通过该报销单',
    )
  }

  async function handleConfirmReject() {
    if (!rejectTarget) return
    const ok = await runAction(
      () =>
        reviewReimbursementRequest({
          request_id: rejectTarget.id,
          decision: 'reject',
          reject_reason: rejectReason,
        }),
      '已驳回该报销单',
    )
    if (ok) {
      setRejectTarget(null)
      setRejectReason('')
    }
  }

  async function handleComplete(request: FinanceReimbursementRequest) {
    await runAction(() => completeReimbursementRequest(request.id), '已确认报销完成')
  }

  async function handleDelete(request: FinanceReimbursementRequest) {
    if (!window.confirm(`确定删除 ${displayProfileName(request.applicant)} ${formatDate(request.expense_date)} 的报销单吗？`)) {
      return
    }
    await runAction(() => deleteReimbursementRequest(request.id), '报销单已删除')
  }

  const monthHint =
    monthGroups
      .slice(0, 2)
      .map((group) => `${Number(group.month.slice(5))} 月 ${group.requests.length} 张`)
      .join(' · ') || '暂无报销单'
  const emptyFilterLabel =
    statusFilter === 'all'
      ? ''
      : STATUS_FILTERS.find((filter) => filter.value === statusFilter)?.label ?? ''

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium tracking-wide text-muted-foreground">财务管理 / 费用报销</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">费用报销</h1>
          <p className="mt-1.5 max-w-3xl text-sm text-muted-foreground">
            提交日常报销申请，管理员审批并确认报销完成；金额仅用于报销流程与日记账对账，不影响记账金额。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={exporting !== null || filteredIds.length === 0}
            onClick={() => handleExport('all')}
          >
            <Download className="mr-1.5 h-4 w-4" />
            {exporting === 'all' ? '导出中…' : `导出全部（${filteredIds.length}）`}
          </Button>
          <Button onClick={openCreate}>
            <Plus className="mr-1.5 h-4 w-4" />
            新建报销单
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex items-center gap-3 rounded-xl border bg-card p-4 shadow-sm">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-primary">
            <ReceiptText className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-muted-foreground">报销单</div>
            <div className="mt-0.5 text-2xl font-semibold leading-tight tabular-nums">
              {filtered.length}
              <span className="ml-1 text-xs font-normal text-muted-foreground">张</span>
            </div>
            <div className="mt-0.5 truncate text-xs text-muted-foreground">{monthHint}</div>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-xl border bg-card p-4 shadow-sm">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <Wallet className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-muted-foreground">
              {statusFilter === 'rejected' ? '驳回金额' : '有效金额'}
            </div>
            <div className="mt-0.5 text-2xl font-semibold leading-tight tabular-nums">
              {formatCny(statusFilter === 'rejected' ? summary.rejectedTotal : summary.validTotal)}
            </div>
            <div className="mt-0.5 truncate text-xs text-muted-foreground">
              {statusFilter === 'rejected'
                ? summary.rejectedCount > 0
                  ? `${summary.rejectedCount} 张已驳回`
                  : '当前没有已驳回单据'
                : '不含已驳回单'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-xl border bg-card p-4 shadow-sm">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600">
            <Clock3 className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-muted-foreground">待处理</div>
            <div className="mt-0.5 text-2xl font-semibold leading-tight tabular-nums">
              {formatCny(summary.pendingTotal)}
            </div>
            <div className="mt-0.5 truncate text-xs text-muted-foreground">
              {summary.pendingCount > 0 ? `${summary.pendingCount} 张待处理` : '暂无待处理'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-xl border bg-card p-4 shadow-sm">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600">
            <CircleCheckBig className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-muted-foreground">已报销</div>
            <div className="mt-0.5 text-2xl font-semibold leading-tight tabular-nums">
              {formatCny(summary.completedTotal)}
            </div>
            <div className="mt-0.5 truncate text-xs text-muted-foreground">
              已确认完成 {summary.completedCount} 张
            </div>
          </div>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
        <div className="flex flex-col gap-3 border-b px-4 py-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {STATUS_FILTERS.map((filter) => {
              const active = filter.value === statusFilter
              const count =
                filter.value === 'all' ? requests.length : counts.get(filter.value) ?? 0
              return (
                <button
                  key={filter.value}
                  type="button"
                  onClick={() => changeStatusFilter(filter.value)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors',
                    active
                      ? 'bg-primary/10 text-primary ring-1 ring-inset ring-primary/20'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
                  )}
                >
                  {filter.label}
                  <span
                    className={cn(
                      'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums',
                      active
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-slate-100 text-slate-500',
                    )}
                  >
                    {count}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-slate-300 accent-primary"
                checked={allFilteredSelected}
                ref={(element) => {
                  if (element) element.indeterminate = someFilteredSelected
                }}
                disabled={filteredIds.length === 0}
                onChange={(event) => toggleSelectAll(event.target.checked)}
              />
              全选当前筛选
            </label>
            <span className="text-xs text-muted-foreground">
              已选 <span className="font-semibold text-foreground">{selectedIds.size}</span> 张
            </span>
            <Button
              variant="outline"
              size="sm"
              className="h-8"
              disabled={exporting !== null || selectedIds.size === 0}
              onClick={() => handleExport('selected')}
            >
              <Download className="mr-1.5 h-3.5 w-3.5" />
              {exporting === 'selected' ? '导出中…' : `导出所选（${selectedIds.size}）`}
            </Button>
          </div>
        </div>

        <Table containerClassName="overflow-x-auto" className="min-w-[1120px]">
          <TableHeader>
            <TableRow className="bg-slate-50/80 hover:bg-slate-50/80">
              <TableHead className="h-11 w-10 px-3">
                <span className="sr-only">选择</span>
              </TableHead>
              <TableHead className="h-11 w-36 px-3 text-xs font-semibold text-slate-500">
                报销日期
              </TableHead>
              <TableHead className="h-11 w-28 px-3 text-xs font-semibold text-slate-500">
                报销人
              </TableHead>
              <TableHead className="h-11 px-3 text-xs font-semibold text-slate-500">
                项目名称
              </TableHead>
              <TableHead className="h-11 w-20 px-3 text-right text-xs font-semibold text-slate-500">
                明细数
              </TableHead>
              <TableHead className="h-11 w-32 px-3 text-right text-xs font-semibold text-slate-500">
                合计金额
              </TableHead>
              <TableHead className="h-11 w-24 px-3 text-xs font-semibold text-slate-500">
                状态
              </TableHead>
              <TableHead className="h-11 w-64 px-3 text-xs font-semibold text-slate-500">
                审批信息
              </TableHead>
              <TableHead className="h-11 w-32 px-3 text-right text-xs font-semibold text-slate-500">
                操作
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {monthGroups.map((group) => {
              const open = expandedMonths.has(group.month)
              const isCurrentMonth = group.month === today.slice(0, 7)
              return (
                <Fragment key={group.month}>
                  <TableRow
                    className={cn(
                      'cursor-pointer border-y bg-slate-50/70 hover:bg-slate-50',
                    )}
                    tabIndex={0}
                    aria-expanded={open}
                    onClick={() => toggleMonth(group.month)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        toggleMonth(group.month)
                      }
                    }}
                  >
                    <TableCell colSpan={9} className="p-0">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                        <div className="flex min-w-[180px] items-center gap-2">
                          <ChevronRight
                            className={cn(
                              'h-4 w-4 shrink-0 text-muted-foreground transition-transform',
                              open && 'rotate-90',
                            )}
                          />
                          <span className="text-sm font-semibold">{monthTitle(group.month)}</span>
                          {isCurrentMonth && (
                            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                              本月
                            </span>
                          )}
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {group.requests.length} 张报销单 · {group.itemCount} 条明细
                        </span>
                        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
                          <div className="text-right">
                            <div className="text-sm font-semibold tabular-nums">
                              {formatCny(
                                statusFilter === 'rejected'
                                  ? group.rejectedTotal
                                  : group.validTotal,
                              )}
                            </div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">
                              {statusFilter === 'rejected'
                                ? `共 ${group.requests.length} 张已驳回`
                                : `已报销 ${formatCny(group.completedTotal)} · 待处理 ${formatCny(group.pendingTotal)}`}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {STATUS_SUMMARY_ORDER.map((status) => {
                              const count = group.statusCounts[status]
                              if (!count) return null
                              return (
                                <span
                                  key={status}
                                  className={cn(
                                    'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold',
                                    STATUS_PILL_CLASSES[status],
                                  )}
                                >
                                  <span
                                    className={cn(
                                      'h-1.5 w-1.5 rounded-full',
                                      STATUS_DOT_CLASSES[status],
                                    )}
                                  />
                                  {STATUS_LABELS[status]} {count}
                                </span>
                              )
                            })}
                          </div>
                          <span className="text-xs font-medium text-primary">
                            {open ? '收起明细' : '展开明细'}
                          </span>
                        </div>
                      </div>
                    </TableCell>
                  </TableRow>

                  {open &&
                    group.requests.map((request) => {
                      const editable =
                        request.applicant_id === currentUserId &&
                        ['pending', 'rejected'].includes(request.status)
                      const itemsOpen = expandedRequests.has(request.id)
                      const applicantName = displayProfileName(request.applicant)
                      return (
                        <Fragment key={request.id}>
                          <TableRow className="hover:bg-slate-50/60">
                            <TableCell className="w-10 px-3">
                              <input
                                type="checkbox"
                                className="h-4 w-4 rounded border-slate-300 accent-primary"
                                checked={selectedIds.has(request.id)}
                                onChange={(event) =>
                                  toggleSelection(request.id, event.target.checked)
                                }
                                aria-label={`选择 ${applicantName} ${formatDate(request.expense_date)} 的报销单`}
                              />
                            </TableCell>
                            <TableCell className="px-3">
                              <div className="flex items-center gap-1.5">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 shrink-0 text-slate-400 hover:text-slate-700"
                                  disabled={pending}
                                  onClick={() => toggleRequest(request.id)}
                                  aria-label={itemsOpen ? '收起费用明细' : '展开费用明细'}
                                  aria-expanded={itemsOpen}
                                >
                                  <ChevronRight
                                    className={cn(
                                      'h-4 w-4 transition-transform',
                                      itemsOpen && 'rotate-90',
                                    )}
                                  />
                                </Button>
                                <span className="whitespace-nowrap tabular-nums">
                                  {formatDate(request.expense_date)}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell className="px-3">
                              <div className="flex items-center gap-2">
                                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-600">
                                  {applicantName.slice(0, 1) || '—'}
                                </span>
                                <span className="whitespace-nowrap font-medium">
                                  {applicantName}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell className="px-3">
                              {request.project_name ? (
                                <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                                  {request.project_name}
                                </span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )}
                            </TableCell>
                            <TableCell className="px-3 text-right tabular-nums">
                              {request.items?.length ?? 0}
                            </TableCell>
                            <TableCell className="px-3 text-right font-semibold tabular-nums">
                              {formatCny(requestTotal(request))}
                            </TableCell>
                            <TableCell className="px-3">
                              <StatusPill status={request.status} />
                            </TableCell>
                            <TableCell className="whitespace-normal break-words px-3 text-xs text-muted-foreground">
                              {request.status === 'rejected' && request.reject_reason
                                ? `驳回：${request.reject_reason}`
                                : request.status === 'completed' && request.completed_at
                                  ? `确认报销：${displayProfileName(request.completer)} · ${formatDate(request.completed_at, true)}`
                                  : request.reviewed_at
                                    ? `审批：${displayProfileName(request.reviewer)} · ${formatDate(request.reviewed_at, true)}`
                                    : '—'}
                            </TableCell>
                            <TableCell className="px-3">
                              <div className="flex items-center justify-end gap-0.5">
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8"
                                  disabled={pending}
                                  onClick={() => setDetailTarget(request)}
                                  aria-label="查看详情与审批"
                                  title="查看详情与审批"
                                >
                                  <Eye className="h-4 w-4" />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-8 w-8"
                                  disabled={pending}
                                  onClick={() =>
                                    window.open(
                                      `/api/reimbursement/export?request_id=${request.id}`,
                                      '_blank',
                                    )
                                  }
                                  aria-label="下载报销单"
                                  title="下载报销单"
                                >
                                  <Download className="h-4 w-4" />
                                </Button>
                                {editable && (
                                  <>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="h-8 w-8"
                                      disabled={pending}
                                      onClick={() => openEdit(request)}
                                      aria-label="编辑报销单"
                                      title="编辑报销单"
                                    >
                                      <Pencil className="h-4 w-4" />
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      className="h-8 w-8"
                                      disabled={pending}
                                      onClick={() => handleDelete(request)}
                                      aria-label="删除报销单"
                                      title="删除报销单"
                                    >
                                      <Trash2 className="h-4 w-4 text-destructive" />
                                    </Button>
                                  </>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                          {itemsOpen && (
                            <TableRow className="bg-slate-50/60 hover:bg-slate-50/60">
                              <TableCell colSpan={9} className="px-4 py-3">
                                <ReimbursementItemsTable items={request.items ?? []} />
                              </TableCell>
                            </TableRow>
                          )}
                        </Fragment>
                      )
                    })}
                </Fragment>
              )
            })}
            {monthGroups.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={9} className="py-14 text-center">
                  <div className="flex flex-col items-center">
                    <div className="flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                      <ReceiptText className="h-5 w-5" />
                    </div>
                    <p className="mt-3 text-sm font-medium text-slate-700">暂无报销单</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {emptyFilterLabel
                        ? `当前筛选（${emptyFilterLabel}）下没有报销单。`
                        : '点击右上角「新建报销单」提交第一张申请。'}
                    </p>
                  </div>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>

        <div className="flex items-start gap-2 border-t bg-slate-50/50 px-4 py-3 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            月份按「报销日期」归集；有效金额不含已驳回单。导出 Excel 会按明细逐行展开，每张凭证单独占一个单元格（每条明细最多嵌入 8 张）。
          </span>
        </div>
      </div>

      <ReimbursementFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        editing={editing}
        today={today}
        currentUserId={currentUserId}
        pending={pending}
        onSubmit={handleSubmit}
      />

      <ReimbursementDetailDialog
        request={detailRequest}
        onClose={() => setDetailTarget(null)}
        canReview={canReview}
        pending={pending}
        onApprove={handleApprove}
        onReject={(request) => {
          setRejectReason('')
          setRejectTarget(request)
        }}
        onComplete={handleComplete}
      />

      <Dialog open={!!rejectTarget} onOpenChange={(open) => !open && setRejectTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>驳回报销单</DialogTitle>
            <DialogDescription>
              {rejectTarget
                ? `${displayProfileName(rejectTarget.applicant)} · ${formatDate(rejectTarget.expense_date)}`
                : ''}
              ，请填写驳回原因，申请人修改后可重新提交。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="reject_reason">驳回原因</Label>
            <Input
              id="reject_reason"
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
              placeholder="例如：缺少发票凭证"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectTarget(null)} disabled={pending}>
              取消
            </Button>
            <Button variant="destructive" onClick={handleConfirmReject} disabled={pending || !rejectReason.trim()}>
              确认驳回
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ---------------------------------------------------------------------------
// 新建 / 编辑报销单
// ---------------------------------------------------------------------------

interface ReimbursementFormPayload {
  expense_date: string
  project_name: string
  items: Array<{ summary: string; unit_price: number; quantity: number; receipt_paths: string[] }>
}

interface FormItem {
  key: string
  summary: string
  unitPrice: string
  quantity: string
  receiptPaths: string[]
  receiptUrls: Record<string, string>
}

function randomHexNibble() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buffer = new Uint8Array(1)
    crypto.getRandomValues(buffer)
    return buffer[0] % 16
  }
  return Math.floor(Math.random() * 16)
}

/**
 * 局域网 http 访问属于非安全上下文，crypto.randomUUID 不可用；
 * 凭证对象路径还要通过 Storage RLS 的 UUID 正则，回退必须仍是合法 v4 UUID。
 */
function newUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (token) => {
    const random = randomHexNibble()
    const value = token === 'x' ? random : (random & 0x3) | 0x8
    return value.toString(16)
  })
}

function emptyFormItem(): FormItem {
  return {
    key: newUuid(),
    summary: '',
    unitPrice: '',
    quantity: '1',
    receiptPaths: [],
    receiptUrls: {},
  }
}

interface ReimbursementFormDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  editing: FinanceReimbursementRequest | null
  today: string
  currentUserId: string
  pending: boolean
  onSubmit: (payload: ReimbursementFormPayload) => Promise<void>
}

function ReimbursementFormDialog({
  open,
  onOpenChange,
  editing,
  today,
  currentUserId,
  pending,
  onSubmit,
}: ReimbursementFormDialogProps) {
  const [expenseDate, setExpenseDate] = useState(today)
  const [projectName, setProjectName] = useState('')
  const [items, setItems] = useState<FormItem[]>([emptyFormItem()])

  useEffect(() => {
    if (!open) return
    if (editing) {
      setExpenseDate(editing.expense_date)
      setProjectName(editing.project_name ?? '')
      setItems(
        (editing.items ?? []).map((item) => ({
          key: item.id,
          summary: item.summary,
          unitPrice: String(item.unit_price),
          quantity: String(item.quantity),
          receiptPaths: item.receipt_paths ?? [],
          receiptUrls: {},
        })),
      )
    } else {
      setExpenseDate(today)
      setProjectName('')
      setItems([emptyFormItem()])
    }
  }, [open, editing, today])

  // 编辑已有报销单时，为已上传的凭证批量签发临时链接用于预览
  useEffect(() => {
    if (!open || !editing) return
    const paths = (editing.items ?? []).flatMap((item) => item.receipt_paths ?? [])
    if (paths.length === 0) return
    let cancelled = false
    const supabase = createClient()
    supabase.storage
      .from(RECEIPT_BUCKET)
      .createSignedUrls(paths, 60 * 60)
      .then(({ data }) => {
        if (cancelled || !data) return
        const map: Record<string, string> = {}
        for (const entry of data) {
          if (entry.path && entry.signedUrl) map[entry.path] = entry.signedUrl
        }
        setItems((rows) =>
          rows.map((row) => {
            if (row.receiptPaths.length === 0) return row
            const nextUrls = { ...row.receiptUrls }
            for (const path of row.receiptPaths) {
              if (map[path]) nextUrls[path] = map[path]
            }
            return { ...row, receiptUrls: nextUrls }
          }),
        )
      })
    return () => {
      cancelled = true
    }
  }, [open, editing])

  function patchItem(key: string, patch: Partial<FormItem>) {
    setItems((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  function handleSubmit() {
    const filled = items.filter((row) => row.summary.trim())
    if (!expenseDate) {
      toast.error('请选择报销日期')
      return
    }
    if (filled.length === 0) {
      toast.error('至少填写一条报销明细')
      return
    }
    const payload: ReimbursementFormPayload = {
      expense_date: expenseDate,
      project_name: projectName.trim(),
      items: filled.map((row) => ({
        summary: row.summary.trim(),
        unit_price: Number(row.unitPrice),
        quantity: Number(row.quantity),
        receipt_paths: row.receiptPaths,
      })),
    }
    void onSubmit(payload)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{editing ? '编辑报销单' : '新建报销单'}</DialogTitle>
          <DialogDescription>
            按行填写报销明细（摘要 / 单价 / 数量），每行可附最多 9 张凭证图片；提交后由管理员审批。
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="expense_date">报销日期</Label>
            <Input
              id="expense_date"
              type="date"
              value={expenseDate}
              onChange={(event) => setExpenseDate(event.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="project_name">项目名称（可选）</Label>
            <Input
              id="project_name"
              value={projectName}
              onChange={(event) => setProjectName(event.target.value)}
              placeholder="如：国际站 / 1688 / 办公室"
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label>报销明细</Label>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[36%]">摘要</TableHead>
                  <TableHead className="w-28 text-right">单价（CNY）</TableHead>
                  <TableHead className="w-24 text-right">数量</TableHead>
                  <TableHead className="w-28 text-right">金额</TableHead>
                  <TableHead className="w-52">凭证图片</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((row) => (
                  <FormItemRow
                    key={row.key}
                    row={row}
                    currentUserId={currentUserId}
                    disabled={pending}
                    onPatch={(patch) => patchItem(row.key, patch)}
                    onRemove={() => setItems((rows) => rows.filter((item) => item.key !== row.key))}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setItems((rows) => [...rows, emptyFormItem()])}
            disabled={pending || items.length >= 100}
          >
            <Plus className="mr-2 h-4 w-4" />
            添加明细行
          </Button>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={pending}>
            {editing ? (editing.status === 'rejected' ? '保存并重新提交' : '保存') : '提交审批'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function FormItemRow({
  row,
  currentUserId,
  disabled,
  onPatch,
  onRemove,
}: {
  row: FormItem
  currentUserId: string
  disabled: boolean
  onPatch: (patch: Partial<FormItem>) => void
  onRemove: () => void
}) {
  const unitPrice = Number(row.unitPrice)
  const quantity = Number(row.quantity)
  const amount = Number.isFinite(unitPrice) && Number.isFinite(quantity) ? unitPrice * quantity : null

  return (
    <TableRow>
      <TableCell>
        <Input
          value={row.summary}
          onChange={(event) => onPatch({ summary: event.target.value })}
          placeholder="如：吉宇物流运费"
          disabled={disabled}
        />
      </TableCell>
      <TableCell>
        <Input
          type="number"
          min="0"
          step="0.0001"
          className="text-right"
          value={row.unitPrice}
          onChange={(event) => onPatch({ unitPrice: event.target.value })}
          disabled={disabled}
        />
      </TableCell>
      <TableCell>
        <Input
          type="number"
          min="0"
          step="0.0001"
          className="text-right"
          value={row.quantity}
          onChange={(event) => onPatch({ quantity: event.target.value })}
          disabled={disabled}
        />
      </TableCell>
      <TableCell className="text-right font-medium">
        {amount !== null && amount > 0 ? formatCny(amount) : '—'}
      </TableCell>
      <TableCell>
        <ReceiptUploader
          paths={row.receiptPaths}
          urls={row.receiptUrls}
          currentUserId={currentUserId}
          disabled={disabled}
          onChange={(paths, urls) => onPatch({ receiptPaths: paths, receiptUrls: urls })}
        />
      </TableCell>
      <TableCell>
        <Button variant="ghost" size="icon" onClick={onRemove} disabled={disabled} aria-label="删除明细行">
          <X className="h-4 w-4 text-destructive" />
        </Button>
      </TableCell>
    </TableRow>
  )
}

const MAX_RECEIPTS_PER_ITEM = 9

function ReceiptUploader({
  paths,
  urls,
  currentUserId,
  disabled,
  onChange,
}: {
  paths: string[]
  urls: Record<string, string>
  currentUserId: string
  disabled: boolean
  onChange: (paths: string[], urls: Record<string, string>) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)

  const { dragging, dropProps } = useFileDrop({
    disabled: disabled || uploading,
    onFile: (file) => void handleFiles([file]),
  })

  const { pasteRef } = useFilePaste({
    disabled: disabled || uploading,
    onFiles: (files) => void handleFiles(files),
  })

  async function handleFiles(files: File[]) {
    const room = MAX_RECEIPTS_PER_ITEM - paths.length
    if (room <= 0) {
      toast.error(`每行凭证最多 ${MAX_RECEIPTS_PER_ITEM} 张`)
      return
    }
    if (files.length > room) toast.error(`超出上限，仅上传前 ${room} 张`)
    const supabase = createClient()
    setUploading(true)
    const nextPaths = [...paths]
    const nextUrls = { ...urls }
    let failed = 0
    try {
      for (const file of files.slice(0, room)) {
        const invalid = validateImageFile(file, ['image/jpeg', 'image/png'])
        if (invalid) {
          failed += 1
          continue
        }
        const extension = file.name.split('.').pop()?.toLowerCase() ?? 'png'
        const path = `${currentUserId}/${newUuid()}.${extension}`
        const { error: uploadError } = await supabase.storage
          .from(RECEIPT_BUCKET)
          .upload(path, file, { contentType: file.type })
        if (uploadError) {
          failed += 1
          continue
        }
        const { data, error: urlError } = await supabase.storage
          .from(RECEIPT_BUCKET)
          .createSignedUrl(path, 60 * 60)
        if (urlError) {
          failed += 1
          continue
        }
        nextPaths.push(path)
        nextUrls[path] = data.signedUrl
      }
      if (nextPaths.length > paths.length) onChange(nextPaths, nextUrls)
      if (failed > 0) toast.error(`${failed} 张凭证上传失败，请重试`)
    } finally {
      setUploading(false)
    }
  }

  function handleRemove(path: string) {
    const nextUrls = { ...urls }
    delete nextUrls[path]
    onChange(
      paths.filter((p) => p !== path),
      nextUrls,
    )
  }

  return (
    <div
      ref={pasteRef}
      {...dropProps}
      className={cn(
        'rounded-md border border-dashed p-1 text-xs transition-colors',
        dragging ? 'border-primary bg-primary/5' : 'border-input',
        disabled && 'opacity-50',
      )}
    >
      {paths.length > 0 && (
        <div className="mb-1 flex flex-wrap gap-1.5">
          {paths.map((path) => (
            <div key={path} className="relative">
              <ImagePreview src={urls[path] ?? null} alt="凭证预览" size="h-11 w-11" sizes="44px" rawSrc />
              {!disabled && (
                <button
                  type="button"
                  onClick={() => handleRemove(path)}
                  className="absolute -right-1 -top-1 rounded-full bg-background/90 p-0.5 shadow"
                  aria-label="移除凭证"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {paths.length < MAX_RECEIPTS_PER_ITEM && (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={disabled || uploading}
          className="flex h-8 w-full flex-col items-center justify-center gap-0.5 text-muted-foreground"
        >
          <Upload className="h-4 w-4" />
          {uploading ? '上传中…' : paths.length > 0 ? '继续添加（点击或拖入）' : '点击或拖入'}
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png"
        multiple
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? [])
          if (files.length > 0) void handleFiles(files)
          event.target.value = ''
        }}
      />
    </div>
  )
}

// ---------------------------------------------------------------------------
// 明细查看（含凭证图、审批操作）
// ---------------------------------------------------------------------------

function ReimbursementItemsTable({ items }: { items: FinanceReimbursementItem[] }) {
  const [receiptUrls, setReceiptUrls] = useState<Record<string, string>>({})
  const receiptPathsKey = useMemo(
    () => [...new Set(items.flatMap((item) => item.receipt_paths ?? []))].join('\n'),
    [items],
  )

  useEffect(() => {
    const paths = receiptPathsKey ? receiptPathsKey.split('\n') : []
    if (paths.length === 0) {
      setReceiptUrls({})
      return
    }
    let cancelled = false
    createClient()
      .storage.from(RECEIPT_BUCKET)
      .createSignedUrls(paths, 60 * 60)
      .then(({ data }) => {
        if (cancelled || !data) return
        const map: Record<string, string> = {}
        for (const entry of data) {
          if (entry.path && entry.signedUrl) map[entry.path] = entry.signedUrl
        }
        setReceiptUrls(map)
      })
    return () => {
      cancelled = true
    }
  }, [receiptPathsKey])

  const total = items.reduce((sum, item) => sum + Number(item.amount), 0)

  return (
    <div className="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>摘要</TableHead>
            <TableHead className="w-24 text-right">单价</TableHead>
            <TableHead className="w-20 text-right">数量</TableHead>
            <TableHead className="w-24 text-right">金额</TableHead>
            <TableHead className="w-44">凭证</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((item) => (
            <TableRow key={item.id}>
              <TableCell className="whitespace-pre-wrap break-words font-medium">
                {item.summary}
              </TableCell>
              <TableCell className="text-right">{formatCny(Number(item.unit_price))}</TableCell>
              <TableCell className="text-right">{Number(item.quantity)}</TableCell>
              <TableCell className="text-right font-medium">
                {formatCny(Number(item.amount))}
              </TableCell>
              <TableCell>
                {(item.receipt_paths ?? []).length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {(item.receipt_paths ?? []).map((path) =>
                      receiptUrls[path] ? (
                        <ImagePreview
                          key={path}
                          src={receiptUrls[path]}
                          alt="报销凭证"
                          size="h-14 w-20"
                          sizes="80px"
                          rawSrc
                        />
                      ) : (
                        <span key={path} className="text-xs text-muted-foreground">
                          凭证加载中…
                        </span>
                      ),
                    )}
                  </div>
                ) : (
                  <span className="text-xs text-muted-foreground">无凭证</span>
                )}
              </TableCell>
            </TableRow>
          ))}
          {items.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                暂无费用明细
              </TableCell>
            </TableRow>
          )}
          {items.length > 0 && (
            <TableRow>
              <TableCell colSpan={3} className="font-medium">
                合计
              </TableCell>
              <TableCell className="text-right font-semibold">{formatCny(total)}</TableCell>
              <TableCell />
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  )
}

function ReimbursementDetailDialog({
  request,
  onClose,
  canReview,
  pending,
  onApprove,
  onReject,
  onComplete,
}: {
  request: FinanceReimbursementRequest | null
  onClose: () => void
  canReview: boolean
  pending: boolean
  onApprove: (request: FinanceReimbursementRequest) => void
  onReject: (request: FinanceReimbursementRequest) => void
  onComplete: (request: FinanceReimbursementRequest) => void
}) {
  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            费用报销单 · {request ? displayProfileName(request.applicant) : ''}
          </DialogTitle>
          <DialogDescription>
            {request ? `报销日期：${formatDate(request.expense_date)}` : ''}
            {request?.project_name ? ` · 项目名称：${request.project_name}` : ''}
          </DialogDescription>
        </DialogHeader>
        {request && (
          <div className="space-y-4">
            <ReimbursementItemsTable items={request.items ?? []} />

            <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-muted-foreground">
              <span>
                状态：<Badge variant={STATUS_VARIANTS[request.status]}>{STATUS_LABELS[request.status]}</Badge>
              </span>
              {request.reviewed_at && (
                <span>
                  审批人:{displayProfileName(request.reviewer)} · {formatDate(request.reviewed_at, true)}
                </span>
              )}
              {request.status === 'rejected' && request.reject_reason && (
                <span className="text-destructive">驳回原因：{request.reject_reason}</span>
              )}
            </div>

            {canReview && (
              <DialogFooter className="gap-2 sm:gap-2">
                {request.status === 'pending' && (
                  <>
                    <Button variant="outline" onClick={() => onReject(request)} disabled={pending}>
                      <Ban className="mr-2 h-4 w-4" />
                      驳回
                    </Button>
                    <Button onClick={() => onApprove(request)} disabled={pending}>
                      <Check className="mr-2 h-4 w-4" />
                      通过
                    </Button>
                  </>
                )}
                {request.status === 'approved' && (
                  <Button onClick={() => onComplete(request)} disabled={pending}>
                    <CircleCheckBig className="mr-2 h-4 w-4" />
                    确认报销完成
                  </Button>
                )}
              </DialogFooter>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
