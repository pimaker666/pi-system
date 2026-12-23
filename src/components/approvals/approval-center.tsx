'use client'

import { useState, useTransition, type ReactNode } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Check,
  ClipboardCheck,
  Inbox,
  ReceiptText,
  RotateCcw,
  Users,
  X,
} from 'lucide-react'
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
import { Textarea } from '@/components/ui/textarea'
import { cancelApproval, decideApproval, retryApproval } from '@/lib/actions/approvals'
import { formatCny } from '@/lib/finance'
import { cn, formatDate } from '@/lib/utils'
import type {
  ApprovalCustomerCreationDetail,
  ApprovalInboxItem,
  ApprovalInboxScope,
  ApprovalRequestStatus,
  ApprovalSideTodo,
} from '@/types'

const SCOPES: { value: ApprovalInboxScope; label: string }[] = [
  { value: 'pending', label: '待我审批' },
  { value: 'mine', label: '我发起的' },
  { value: 'done', label: '已处理' },
]

const STATUS_LABELS: Record<ApprovalRequestStatus, string> = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已驳回',
  cancelled: '已撤回',
  applied: '已执行',
  apply_failed: '执行失败',
}

const STATUS_PILL_CLASSES: Record<ApprovalRequestStatus, string> = {
  pending: 'bg-amber-50 text-amber-700',
  approved: 'bg-blue-50 text-blue-700',
  rejected: 'bg-red-50 text-red-700',
  cancelled: 'bg-slate-100 text-slate-600',
  applied: 'bg-emerald-50 text-emerald-700',
  apply_failed: 'bg-red-50 text-red-700',
}

const STATUS_DOT_CLASSES: Record<ApprovalRequestStatus, string> = {
  pending: 'bg-amber-500',
  approved: 'bg-blue-500',
  rejected: 'bg-red-500',
  cancelled: 'bg-slate-400',
  applied: 'bg-emerald-500',
  apply_failed: 'bg-red-500',
}

function StatusPill({ status }: { status: ApprovalRequestStatus }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold',
        STATUS_PILL_CLASSES[status] ?? 'bg-slate-100 text-slate-600',
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', STATUS_DOT_CLASSES[status] ?? 'bg-slate-400')} />
      {STATUS_LABELS[status] ?? status}
    </span>
  )
}

function orderHref(item: ApprovalInboxItem) {
  if (item.entity_type !== 'business_order') return null
  return `/finance/daily-orders/${item.entity_id}`
}

const MATCH_LABELS: Record<string, string> = {
  name: '名称相近',
  email: '邮箱相同',
  phone: '电话相同',
}

function CustomerCreationDetailBlock({
  detail,
}: {
  detail: ApprovalCustomerCreationDetail
}) {
  const rows: Array<[string, string | null | undefined]> = [
    ['客户名称', detail.name],
    ['公司', detail.company],
    ['联系人', detail.contact_person],
    ['国家/地区', detail.country],
    ['邮箱', detail.email],
    ['电话', detail.phone],
    ['地址', [detail.state, detail.city, detail.address, detail.postal_code].filter(Boolean).join(' ')],
    ['品牌', detail.brand_name],
    ['备注', detail.remarks],
  ]
  const visibleRows = rows.filter(([, value]) => value)
  const matches = detail.duplicate_matches ?? []
  return (
    <div className="mt-3 space-y-3 rounded-lg border bg-slate-50/70 p-3.5 text-xs">
      <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
        {visibleRows.map(([label, value]) => (
          <div key={label} className="flex gap-2">
            <span className="shrink-0 text-muted-foreground">{label}：</span>
            <span className="break-all font-medium text-foreground">{value}</span>
          </div>
        ))}
      </div>
      {detail.target_customer_id && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-blue-200 bg-blue-50/70 px-2.5 py-2 text-blue-900">
          <span className="font-medium">共同跟进目标客户：</span>
          <Link
            href={`/customers/${detail.target_customer_id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold underline-offset-2 hover:underline"
          >
            {detail.target_customer_name || detail.name || '查看目标客户'}
            <ArrowUpRight className="ml-0.5 inline h-3 w-3" />
          </Link>
        </div>
      )}
      {detail.contact_exception_reason && (
        <div className="rounded border border-amber-200 bg-amber-50 px-2.5 py-2 text-amber-900">
          <span className="font-medium">联系方式例外原因：</span>
          {detail.contact_exception_reason}
        </div>
      )}
      {matches.length > 0 && (
        <div className="space-y-1.5 rounded-md border border-amber-200 bg-amber-50/60 px-3 py-2.5">
          <p className="font-semibold text-amber-800">查重命中已有客户</p>
          {matches.map((match, index) => (
            <div key={match.id ?? index} className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-foreground">{match.name ?? '未知客户'}</span>
              {(match.match_types ?? []).map((type) => (
                <span
                  key={type}
                  className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900"
                >
                  {MATCH_LABELS[type] ?? type}
                </span>
              ))}
              <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                {match.pool_status === 'public' ? '公海客户' : '私海客户'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function SectionHeader({
  icon,
  tone,
  title,
  count,
  countMuted,
  description,
}: {
  icon: ReactNode
  tone: string
  title: string
  count: number
  countMuted?: boolean
  description: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-4">
      <div className="flex items-start gap-3">
        <div
          className={cn(
            'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
            tone,
          )}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">{title}</h2>
            <span
              className={cn(
                'rounded-full px-2 py-0.5 text-[11px] font-semibold',
                countMuted ? 'bg-slate-100 text-slate-500' : 'bg-primary/10 text-primary',
              )}
            >
              {count} 项
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
    </div>
  )
}

export function ApprovalCenter({
  scope,
  items,
  pendingCount,
  sideTodos = [],
}: {
  scope: ApprovalInboxScope
  items: ApprovalInboxItem[]
  pendingCount: number
  sideTodos?: ApprovalSideTodo[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [decision, setDecision] = useState<{
    item: ApprovalInboxItem
    value: 'approve' | 'reject'
  } | null>(null)
  const [note, setNote] = useState('')
  const [approveMode, setApproveMode] = useState<'join' | 'independent'>('join')
  const [joinTargetId, setJoinTargetId] = useState('')

  const reimbursementTodos = sideTodos.filter((todo) => todo.label.includes('报销'))
  const leaveTodoCount = sideTodos.length - reimbursementTodos.length
  const reimbursementTodoTotal = reimbursementTodos.reduce((sum, todo) => {
    const match = todo.detail.match(/¥\s*([\d,]+(?:\.\d+)?)/)
    if (!match) return sum
    const amount = Number(match[1].replaceAll(',', ''))
    return Number.isFinite(amount) ? sum + amount : sum
  }, 0)
  const sideTodoSummary = [
    reimbursementTodos.length > 0
      ? `以下报销单等待你审批，合计 ${formatCny(reimbursementTodoTotal)}`
      : null,
    leaveTodoCount > 0 ? `另有 ${leaveTodoCount} 份请假待审批` : null,
  ]
    .filter(Boolean)
    .join('；')

  function openDecision(item: ApprovalInboxItem, value: 'approve' | 'reject') {
    setDecision({ item, value })
    setNote('')
    const privateMatches = (item.detail?.duplicate_matches ?? []).filter(
      (match) => match.pool_status === 'private' && match.id,
    )
    setJoinTargetId(privateMatches[0]?.id ?? '')
    setApproveMode(privateMatches.length > 0 || item.action_key !== 'customer.create_duplicate' ? 'join' : 'independent')
  }

  function submitDecision() {
    if (!decision) return
    if (decision.value === 'reject' && !note.trim()) {
      toast.error('驳回时必须填写原因')
      return
    }
    const isDuplicateCreation = decision.item.action_key === 'customer.create_duplicate'
    if (decision.value === 'approve' && isDuplicateCreation && approveMode === 'join' && !joinTargetId) {
      toast.error('通过并加入共同跟进时必须选择目标客户')
      return
    }
    const decisionPayload =
      decision.value === 'approve' && isDuplicateCreation
        ? approveMode === 'join'
          ? { mode: 'join' as const, target_customer_id: joinTargetId }
          : { mode: 'independent' as const }
        : null
    startTransition(async () => {
      const result = await decideApproval({
        request_id: decision.item.id,
        decision: decision.value,
        note: note.trim() || undefined,
        decision_payload: decisionPayload,
      })
      if (!result.ok) {
        toast.error(result.error ?? '审批失败')
        if (result.status === 'apply_failed') {
          setDecision(null)
          router.refresh()
        }
        return
      }
      toast.success(
        decision.value === 'reject'
          ? '已驳回'
          : result.status === 'pending'
            ? '已通过，等待下一级审核'
            : decisionPayload?.mode === 'join'
              ? '已通过，申请人已加入共同跟进'
              : '已通过，业务动作已自动执行',
      )
      setDecision(null)
      router.refresh()
    })
  }

  function run(
    action: () => Promise<{ ok: boolean; error?: string; status?: string }>,
    successText: string,
  ) {
    startTransition(async () => {
      const result = await action()
      if (!result.ok) {
        toast.error(result.error ?? '操作失败')
        if (result.status === 'apply_failed') router.refresh()
        return
      }
      toast.success(successText)
      router.refresh()
    })
  }

  const sectionTitle =
    scope === 'pending' ? '审批申请' : scope === 'mine' ? '我发起的申请' : '已处理记录'
  const sectionDescription =
    scope === 'pending'
      ? '审批申请通过后，系统会自动执行对应业务动作。'
      : scope === 'mine'
        ? '这里展示你发起的全部审批申请及当前处理进度。'
        : '通过、驳回或撤回的申请都会归档在这里，方便以后追溯。'

  const approvalsSection = (
    <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
      {(scope === 'pending' || items.length > 0) && (
        <SectionHeader
          icon={
            scope === 'pending' ? (
              <ClipboardCheck className="h-[17px] w-[17px]" />
            ) : scope === 'mine' ? (
              <ReceiptText className="h-[17px] w-[17px]" />
            ) : (
              <Check className="h-[17px] w-[17px]" />
            )
          }
          tone={
            scope === 'done' ? 'bg-emerald-50 text-emerald-600' : 'bg-blue-50 text-primary'
          }
          title={sectionTitle}
          count={items.length}
          countMuted={scope === 'pending' && items.length === 0}
          description={sectionDescription}
        />
      )}
      {items.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-slate-50 ring-1 ring-slate-100">
            <div className="flex h-11 w-11 items-center justify-center rounded-full bg-white text-slate-400 shadow-sm ring-1 ring-slate-100">
              {scope === 'pending' ? (
                <Inbox className="h-6 w-6" />
              ) : scope === 'mine' ? (
                <ReceiptText className="h-6 w-6" />
              ) : (
                <Check className="h-6 w-6" />
              )}
            </div>
          </div>
          <p className="mt-4 text-sm font-semibold text-slate-700">
            {scope === 'pending'
              ? '当前没有待你审批的申请'
              : scope === 'mine'
                ? '你还没有发起过审批'
                : '还没有处理过的审批记录'}
          </p>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted-foreground">
            {scope === 'pending'
              ? '新的审批申请会显示在这里；审批通过后业务动作会自动执行，失败时可在列表中重试。'
              : scope === 'mine'
                ? '在业务页面提交需要审批的操作后，可以在这里查看进度与处理结果。'
                : '通过、驳回或撤回的申请会归档到这里，方便以后追溯。'}
          </p>
          {scope === 'pending' && (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <Button asChild variant="outline" size="sm">
                <Link href="/approvals?scope=mine">查看我发起的申请</Link>
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3 p-4">
          {items.map((item) => {
            const href = orderHref(item)
            const DetailIcon = item.detail ? Users : ClipboardCheck
            return (
              <div
                key={item.id}
                className="rounded-xl border bg-card shadow-sm transition-shadow hover:shadow-md"
              >
                <div className="flex items-start gap-3 p-4 sm:p-5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-primary">
                    <DetailIcon className="h-[18px] w-[18px]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold sm:text-[15px]">{item.summary}</span>
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                        {item.action_name}
                      </span>
                      {item.order_number && (
                        <span className="font-mono text-xs text-muted-foreground">
                          {item.order_number}
                        </span>
                      )}
                      <StatusPill status={item.status} />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-slate-100 text-[10px] font-semibold text-slate-600">
                        {item.requester_name.slice(0, 1) || '—'}
                      </span>
                      <span>
                        提交人 {item.requester_name} · {formatDate(item.requested_at, true)}
                      </span>
                      {item.decided_at && (
                        <span>· 处理于 {formatDate(item.decided_at, true)}</span>
                      )}
                    </div>
                    {item.note && (
                      <p className="mt-2 rounded-md bg-slate-50 px-2.5 py-2 text-xs text-slate-600">
                        说明：{item.note}
                      </p>
                    )}
                    {item.apply_error && (
                      <p className="mt-2 rounded-md border border-red-100 bg-red-50 px-2.5 py-2 text-xs text-destructive">
                        自动执行失败：{item.apply_error}
                      </p>
                    )}
                    {item.detail && <CustomerCreationDetailBlock detail={item.detail} />}
                    {item.decision_payload && typeof item.decision_payload.mode === 'string' && (
                      <p className="mt-2 text-xs text-muted-foreground">
                        处理方式：
                        {item.decision_payload.mode === 'join'
                          ? '通过并加入共同跟进'
                          : '通过并新建独立客户'}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-slate-50/40 px-4 py-3 sm:px-5">
                  {href && (
                    <Button asChild variant="ghost" size="sm">
                      <Link href={href} target="_blank" rel="noopener noreferrer">
                        查看订单
                        <ArrowUpRight className="h-4 w-4" />
                      </Link>
                    </Button>
                  )}
                  {item.action_key === 'customer.join_collaborator' && item.entity_id && (
                    <Button asChild variant="ghost" size="sm">
                      <Link href={`/customers/${item.entity_id}`} target="_blank" rel="noopener noreferrer">
                        查看目标客户
                        <ArrowUpRight className="h-4 w-4" />
                      </Link>
                    </Button>
                  )}
                  {item.status === 'pending' && !item.can_decide && scope === 'mine' && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => run(() => cancelApproval(item.id), '已撤回审批申请')}
                    >
                      <RotateCcw className="h-4 w-4" />
                      撤回
                    </Button>
                  )}
                  {item.status === 'pending' && item.can_decide && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={pending}
                        onClick={() => openDecision(item, 'reject')}
                      >
                        <X className="h-4 w-4" />
                        驳回
                      </Button>
                      <Button
                        size="sm"
                        disabled={pending}
                        onClick={() => openDecision(item, 'approve')}
                      >
                        <Check className="h-4 w-4" />
                        通过
                      </Button>
                    </>
                  )}
                  {item.status === 'apply_failed' && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() => run(() => retryApproval(item.id), '已重新执行')}
                    >
                      <RotateCcw className="h-4 w-4" />
                      重试执行
                    </Button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-6 border-b px-1">
        {SCOPES.map((entry) => {
          const active = entry.value === scope
          return (
            <Link
              key={entry.value}
              href={`/approvals?scope=${entry.value}`}
              className={cn(
                'relative inline-flex items-center gap-1.5 pb-3 pt-1 text-sm font-medium transition-colors',
                active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {entry.label}
              {entry.value === 'pending' && (
                <span
                  className={cn(
                    'inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums',
                    active
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-slate-100 text-slate-500',
                  )}
                >
                  {pendingCount > 99 ? '99+' : pendingCount}
                </span>
              )}
              {active && (
                <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-primary" />
              )}
            </Link>
          )
        })}
      </div>

      {scope === 'pending' && (
        <div className="space-y-4">
          {sideTodos.length > 0 && (
            <section className="overflow-hidden rounded-xl border bg-card shadow-sm">
              <SectionHeader
                icon={<ReceiptText className="h-[17px] w-[17px]" />}
                tone="bg-amber-50 text-amber-600"
                title="其他待办"
                count={sideTodos.length}
                countMuted
                description={
                  <>
                    {sideTodoSummary || `以下 ${sideTodos.length} 项待办等待你处理`}
                    <span className="ml-0.5">，请及时处理。</span>
                  </>
                }
              />
              <div className="divide-y divide-slate-100">
                {sideTodos.map((todo) => {
                  const isReimbursement = todo.label.includes('报销')
                  return (
                    <Link
                      key={todo.id}
                      href={todo.href}
                      className="flex flex-wrap items-center gap-3 px-5 py-3 transition-colors hover:bg-slate-50"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                          {isReimbursement ? (
                            <ReceiptText className="h-[17px] w-[17px]" />
                          ) : (
                            <CalendarClock className="h-[17px] w-[17px]" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-medium">{todo.title}</span>
                            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">
                              {todo.label}
                            </span>
                          </div>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            {todo.detail}
                          </div>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700">
                        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                        待审批
                      </span>
                      <span className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md bg-primary/10 px-2.5 text-xs font-semibold text-primary transition-colors hover:bg-primary/15">
                        去审批
                        <ArrowRight className="h-3.5 w-3.5" />
                      </span>
                    </Link>
                  )
                })}
              </div>
            </section>
          )}
          {approvalsSection}
        </div>
      )}
      {scope !== 'pending' && approvalsSection}

      <Dialog open={decision !== null} onOpenChange={(open) => !open && setDecision(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{decision?.value === 'approve' ? '通过审批' : '驳回审批'}</DialogTitle>
            <DialogDescription>
              {decision?.value === 'approve'
                ? decision.item.action_key === 'customer.join_collaborator'
                  ? '通过后申请人将立即加入该客户的共同跟进，可查看客户资料与全部订单。'
                  : '通过后系统会立即自动执行业务动作；如执行失败可在列表中重试。'
                : '驳回后申请不会执行，发起人可修改后重新提交。'}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm font-medium">{decision?.item.summary}</p>
            {decision?.item.detail && <CustomerCreationDetailBlock detail={decision.item.detail} />}
            {decision?.value === 'approve' &&
              decision.item.action_key === 'customer.create_duplicate' && (
                <div className="space-y-2 rounded-lg border bg-slate-50/70 p-3">
                  <p className="text-sm font-semibold">选择通过方式</p>
                  {(() => {
                    const privateMatches = (decision.item.detail?.duplicate_matches ?? []).filter(
                      (match) => match.pool_status === 'private' && match.id,
                    )
                    const joinDisabled = privateMatches.length === 0
                    return (
                      <>
                        <button
                          type="button"
                          disabled={joinDisabled || pending}
                          onClick={() => setApproveMode('join')}
                          className={cn(
                            'flex w-full gap-3 rounded-md border-2 bg-card p-3 text-left transition',
                            approveMode === 'join'
                              ? 'border-primary/70 ring-1 ring-primary/20'
                              : 'border-transparent hover:border-slate-200',
                            joinDisabled && 'cursor-not-allowed opacity-60',
                          )}
                        >
                          <span
                            className={cn(
                              'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                              approveMode === 'join'
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-slate-300',
                            )}
                          >
                            {approveMode === 'join' && <Check className="h-3 w-3" />}
                          </span>
                          <span className="min-w-0 flex-1 space-y-1">
                            <span className="flex flex-wrap items-center gap-1.5 text-sm font-semibold">
                              通过并加入共同跟进
                              <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                                推荐 · 默认
                              </span>
                            </span>
                            <span className="block text-xs leading-relaxed text-muted-foreground">
                              把申请人加为所选客户的共同跟进人，不新建客户记录。申请里填写的资料仅用于补全主客户的空字段，不覆盖已有内容；订单与业绩提成归属不变。
                            </span>
                            {approveMode === 'join' && !joinDisabled && (
                              <span className="mt-2 block space-y-1.5">
                                <span className="block text-xs font-medium text-foreground">
                                  选择要加入的目标客户
                                </span>
                                {privateMatches.map((match) => {
                                  const selectedTarget = joinTargetId === match.id
                                  return (
                                    <span
                                      key={match.id}
                                      role="button"
                                      tabIndex={0}
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        setJoinTargetId(match.id ?? '')
                                      }}
                                      onKeyDown={(event) => {
                                        if (event.key === 'Enter' || event.key === ' ') {
                                          event.preventDefault()
                                          event.stopPropagation()
                                          setJoinTargetId(match.id ?? '')
                                        }
                                      }}
                                      className={cn(
                                        'flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs',
                                        selectedTarget
                                          ? 'border-primary bg-primary/5'
                                          : 'border-slate-200 bg-white hover:border-slate-300',
                                      )}
                                    >
                                      <span className="font-medium text-foreground">
                                        {match.name ?? '未知客户'}
                                      </span>
                                      <span
                                        className={cn(
                                          'flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border',
                                          selectedTarget
                                            ? 'border-primary bg-primary text-primary-foreground'
                                            : 'border-slate-300',
                                        )}
                                      >
                                        {selectedTarget && <Check className="h-2.5 w-2.5" />}
                                      </span>
                                    </span>
                                  )
                                })}
                              </span>
                            )}
                            {joinDisabled && (
                              <span className="block text-xs text-amber-700">
                                查重命中里没有可加入的私海客户，请改用「新建独立客户」。
                              </span>
                            )}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={pending}
                          onClick={() => setApproveMode('independent')}
                          className={cn(
                            'flex w-full gap-3 rounded-md border-2 bg-card p-3 text-left transition',
                            approveMode === 'independent'
                              ? 'border-primary/70 ring-1 ring-primary/20'
                              : 'border-transparent hover:border-slate-200',
                          )}
                        >
                          <span
                            className={cn(
                              'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                              approveMode === 'independent'
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-slate-300',
                            )}
                          >
                            {approveMode === 'independent' && <Check className="h-3 w-3" />}
                          </span>
                          <span className="min-w-0 flex-1 space-y-1">
                            <span className="text-sm font-semibold">通过并新建独立客户</span>
                            <span className="block text-xs leading-relaxed text-muted-foreground">
                              按原逻辑创建一条新的私海客户，归属申请人。仅在确认不是同一位客户时使用，可能继续产生重复记录与订单分散。
                            </span>
                          </span>
                        </button>
                      </>
                    )
                  })()}
                  {approveMode === 'join' && joinTargetId && (
                    <p className="text-xs text-muted-foreground">
                      当前选择：加入共同跟进 → 目标客户「
                      {(decision.item.detail?.duplicate_matches ?? []).find(
                        (match) => match.id === joinTargetId,
                      )?.name ?? '已选客户'}
                      」
                    </p>
                  )}
                </div>
              )}
            <Textarea
              value={note}
              disabled={pending}
              placeholder={decision?.value === 'approve' ? '审批说明（可选）' : '请填写驳回原因'}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={pending} onClick={() => setDecision(null)}>
              取消
            </Button>
            <Button disabled={pending} onClick={submitDecision}>
              {pending ? '处理中…' : decision?.value === 'approve' ? '确认通过' : '确认驳回'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
