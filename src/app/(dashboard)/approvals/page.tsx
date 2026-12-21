import { requireApproved } from '@/lib/auth'
import {
  fetchApprovalInbox,
  fetchApprovalPendingCount,
  fetchApprovalSideTodos,
} from '@/lib/approvals-server'
import { ApprovalCenter } from '@/components/approvals/approval-center'
import type { ApprovalInboxScope } from '@/types'

const SCOPES: ApprovalInboxScope[] = ['pending', 'mine', 'done']

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ scope?: string }>
}) {
  await requireApproved()
  const { scope: rawScope } = await searchParams
  const scope = SCOPES.includes(rawScope as ApprovalInboxScope)
    ? (rawScope as ApprovalInboxScope)
    : 'pending'
  const [items, pendingCount, sideTodos] = await Promise.all([
    fetchApprovalInbox(scope),
    fetchApprovalPendingCount(),
    scope === 'pending' ? fetchApprovalSideTodos() : Promise.resolve([]),
  ])

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium tracking-wide text-muted-foreground">工作台 / 审批中心</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">审批中心</h1>
          <p className="mt-1.5 max-w-3xl text-sm text-muted-foreground">
            查看待你审批、你发起的申请，以及历史处理记录；通过后业务动作会自动执行。
          </p>
        </div>
        <div className="inline-flex items-center gap-1.5 rounded-full border bg-card px-3 py-1.5 text-xs font-medium text-slate-600 shadow-sm">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          审批通过后自动执行
        </div>
      </div>
      <ApprovalCenter
        scope={scope}
        items={items}
        pendingCount={pendingCount}
        sideTodos={sideTodos}
      />
    </div>
  )
}
