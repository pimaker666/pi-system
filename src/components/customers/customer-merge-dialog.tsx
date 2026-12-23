'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, GitMerge, Loader2, Search, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { mergeCustomers } from '@/lib/actions/customers'
import { cn } from '@/lib/utils'

export interface MergeCandidate {
  id: string
  name: string
  company: string | null
  email: string | null
  phone: string | null
  country: string | null
  ownerId: string | null
  ownerName: string
  collaboratorNames: string[]
  orderCount: number
  amounts: Array<{ currency: string; amount: number }>
}

const AMOUNT_FORMAT = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })

function formatAmounts(amounts: Array<{ currency: string; amount: number }>) {
  if (amounts.length === 0) return '暂无订单'
  return amounts.map((item) => `${item.currency} ${AMOUNT_FORMAT.format(item.amount)}`).join(' / ')
}

function sumAmounts(candidates: MergeCandidate[]) {
  const byCurrency = new Map<string, number>()
  for (const candidate of candidates) {
    for (const item of candidate.amounts) {
      byCurrency.set(item.currency, (byCurrency.get(item.currency) ?? 0) + item.amount)
    }
  }
  return Array.from(byCurrency.entries())
    .map(([currency, amount]) => ({ currency, amount }))
    .sort((left, right) => right.amount - left.amount)
}

export function CustomerMergeDialog({
  customerId,
  canManage,
  candidates,
  isAdmin,
}: {
  customerId: string
  canManage: boolean
  candidates: MergeCandidate[]
  isAdmin: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [masterId, setMasterId] = useState(customerId)
  const [sourceIds, setSourceIds] = useState<Set<string>>(new Set())
  const [pending, startTransition] = useTransition()
  const normalizedKeyword = keyword.trim().toLowerCase()

  const master = useMemo(
    () => candidates.find((candidate) => candidate.id === masterId) ?? null,
    [candidates, masterId],
  )
  const sourceList = useMemo(
    () => candidates.filter((candidate) => sourceIds.has(candidate.id)),
    [candidates, sourceIds],
  )
  const filteredCandidates = useMemo(() => {
    if (!normalizedKeyword) return candidates
    return candidates.filter((candidate) =>
      [
        candidate.name,
        candidate.company,
        candidate.email,
        candidate.phone,
        candidate.country,
        candidate.ownerName,
        ...candidate.collaboratorNames,
      ].some((value) => value?.toLowerCase().includes(normalizedKeyword)),
    )
  }, [candidates, normalizedKeyword])
  const masterVisible = filteredCandidates.some((candidate) => candidate.id === masterId)

  if (!canManage) return null

  function reset() {
    setMasterId(customerId)
    setSourceIds(new Set())
    setKeyword('')
  }

  function toggleSource(id: string) {
    setSourceIds((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function chooseMaster(id: string) {
    setMasterId(id)
    setSourceIds((current) => {
      if (!current.has(id)) return current
      const next = new Set(current)
      next.delete(id)
      return next
    })
  }

  function submit() {
    if (!masterId) {
      toast.error('请选择要保留的主客户')
      return
    }
    if (sourceIds.size === 0) {
      toast.error('请至少勾选 1 条要合并进来的重复记录')
      return
    }
    startTransition(async () => {
      const result = await mergeCustomers(masterId, Array.from(sourceIds))
      if (!result.ok) {
        toast.error(result.error ?? '合并失败')
        return
      }
      toast.success(`已合并 ${sourceIds.size} 条重复记录到「${master?.name ?? '主客户'}」`)
      setOpen(false)
      reset()
      if (masterId !== customerId) {
        router.push(`/customers/${masterId}`)
      } else {
        router.refresh()
      }
    })
  }

  const crossOwnerSources = sourceList.filter(
    (source) => source.ownerId !== master?.ownerId && source.ownerId,
  )
  const totalOrders = sourceList.reduce((sum, candidate) => sum + candidate.orderCount, 0)
  const beforeOrders = master?.orderCount ?? 0
  const afterAmounts = sumAmounts([...(master ? [master] : []), ...sourceList])

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          reset()
          setOpen(true)
        }}
      >
        <GitMerge className="h-4 w-4" />
        合并重复客户
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) reset()
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>合并重复客户</DialogTitle>
            <DialogDescription>
              选择 1 个主客户保留，把重复记录的订单与相关资料并入主客户；合并不可撤销，请核对下方影响预览。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                placeholder="搜索客户名称、公司、邮箱、电话、国家或负责人…"
                aria-label="搜索客户"
                className="pl-8 pr-8"
              />
              {keyword && (
                <button
                  type="button"
                  onClick={() => setKeyword('')}
                  aria-label="清除搜索"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {normalizedKeyword
                ? `共 ${candidates.length} 个候选客户，匹配 ${filteredCandidates.length} 个`
                : `共 ${candidates.length} 个候选客户，输入关键字可快速筛选`}
            </p>
          </div>

          <div className="max-h-[46vh] space-y-4 overflow-y-auto pr-1">
            {filteredCandidates.length === 0 && normalizedKeyword ? (
              <p className="rounded-md border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
                没有找到匹配「{keyword.trim()}」的客户，请尝试客户名称、公司、邮箱、电话、国家或负责人。
              </p>
            ) : (
            <>
            <section className="space-y-2">
              <h4 className="text-sm font-semibold">选择主客户（保留）</h4>
              {master && !masterVisible && (
                <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-xs">
                  <span className="text-muted-foreground">当前主客户：</span>
                  <b className="font-medium">{master.name}</b>
                  <span className="text-muted-foreground">不在搜索结果中，仍保留为主客户。</span>
                </div>
              )}
              <div className="grid gap-2 sm:grid-cols-2">
                {filteredCandidates.map((candidate) => {
                  const active = masterId === candidate.id
                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      onClick={() => chooseMaster(candidate.id)}
                      className={cn(
                        'rounded-lg border-2 p-3 text-left transition',
                        active
                          ? 'border-primary bg-primary/5'
                          : 'border-slate-200 hover:border-slate-300',
                      )}
                    >
                      <span className="flex items-start gap-2">
                        <span
                          className={cn(
                            'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                            active ? 'border-primary bg-primary' : 'border-slate-300',
                          )}
                        >
                          {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold">
                            {candidate.name}
                          </span>
                          <span className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            {candidate.company && <span>{candidate.company}</span>}
                            {candidate.country && <span>{candidate.country}</span>}
                            <span>归属：{candidate.ownerName}</span>
                          </span>
                          <span className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            <span>{candidate.orderCount} 笔订单</span>
                            <span>{formatAmounts(candidate.amounts)}</span>
                            {candidate.collaboratorNames.length > 0 && (
                              <span>共同跟进：{candidate.collaboratorNames.join('、')}</span>
                            )}
                          </span>
                        </span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </section>

            <section className="space-y-2">
              <h4 className="text-sm font-semibold">选择要合并进来的重复记录</h4>
              {candidates.length <= 1 ? (
                <p className="rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">
                  当前没有可合并的其他私海客户记录。
                </p>
              ) : filteredCandidates.filter((candidate) => candidate.id !== masterId).length === 0 ? (
                <p className="rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">
                  {normalizedKeyword
                    ? '当前搜索条件下没有其他可合并的客户记录，可调整或清除搜索关键字。'
                    : '当前没有可合并的其他私海客户记录。'}
                </p>
              ) : (
                <div className="space-y-2">
                  {filteredCandidates
                    .filter((candidate) => candidate.id !== masterId)
                    .map((candidate) => {
                      const checked = sourceIds.has(candidate.id)
                      return (
                        <label
                          key={candidate.id}
                          className={cn(
                            'flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition',
                            checked ? 'border-primary/60 bg-primary/5' : 'hover:bg-muted/30',
                          )}
                        >
                          <input
                            type="checkbox"
                            className="mt-1 h-4 w-4"
                            checked={checked}
                            onChange={() => toggleSource(candidate.id)}
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-medium">{candidate.name}</span>
                              {candidate.ownerId !== master?.ownerId && (
                                <Badge
                                  variant="outline"
                                  className="border-amber-200 bg-amber-50 font-normal text-amber-800"
                                >
                                  跨负责人
                                </Badge>
                              )}
                            </span>
                            <span className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
                              {candidate.company && <span>{candidate.company}</span>}
                              {candidate.country && <span>{candidate.country}</span>}
                              {candidate.email && <span>{candidate.email}</span>}
                              <span>归属：{candidate.ownerName}</span>
                            </span>
                            <span className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-muted-foreground">
                              <span>{candidate.orderCount} 笔订单</span>
                              <span>{formatAmounts(candidate.amounts)}</span>
                              {candidate.collaboratorNames.length > 0 && (
                                <span>共同跟进：{candidate.collaboratorNames.join('、')}</span>
                              )}
                            </span>
                          </span>
                        </label>
                      )
                    })}
                </div>
              )}
              {sourceList.length > 0 && crossOwnerSources.length > 0 && (
                <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    {isAdmin
                      ? '存在跨负责人合并：合并后原负责人会转为新主客户的共同跟进人，仍可继续查看与跟进；历史订单的业绩与提成归属不变。'
                      : '待合并记录与主客户归属人不同，跨负责人合并仅管理员可以发起。'}
                  </span>
                </div>
              )}
            </section>
            </>
            )}

            <section className="space-y-2 rounded-lg border bg-slate-50/70 p-3.5">
              <h4 className="text-sm font-semibold">合并后影响预览</h4>
              {sourceList.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  勾选要合并的重复记录后，这里会显示合并后的订单数、金额与人员变化。
                </p>
              ) : (
                <div className="space-y-2 text-xs">
                  <div className="grid gap-2 sm:grid-cols-3">
                    <div className="rounded-md border bg-white px-3 py-2">
                      <div className="text-muted-foreground">订单数</div>
                      <div className="mt-1 font-semibold">
                        {beforeOrders} 笔 → {beforeOrders + totalOrders} 笔
                      </div>
                    </div>
                    <div className="rounded-md border bg-white px-3 py-2">
                      <div className="text-muted-foreground">有效订单金额（原币）</div>
                      <div className="mt-1 font-semibold">{formatAmounts(afterAmounts)}</div>
                    </div>
                    <div className="rounded-md border bg-white px-3 py-2">
                      <div className="text-muted-foreground">合并后归属</div>
                      <div className="mt-1 font-semibold">
                        主负责人：{master?.ownerName ?? '—'}
                      </div>
                    </div>
                  </div>
                  <ul className="list-disc space-y-1 pl-5 leading-relaxed text-muted-foreground">
                    <li>
                      被合并的 {sourceList.length} 条记录（
                      {sourceList.map((source) => source.name).join('、')}）的订单、PI、定制产品与收款转账关联统一改挂主客户。
                    </li>
                    <li>
                      每笔订单的 salesperson、业绩与提成归属保持不变；共同跟进人合并保留。
                    </li>
                    {crossOwnerSources.length > 0 && (
                      <li>
                        源负责人 {crossOwnerSources.map((source) => source.ownerName).join('、')}{' '}
                        将转为新主客户的共同跟进人。
                      </li>
                    )}
                    <li>
                      <b className="font-medium text-foreground">源记录处理：</b>
                      不删除，标记为已合并并从常规列表隐藏；访问旧链接自动跳转到主客户。
                    </li>
                  </ul>
                </div>
              )}
            </section>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              取消
            </Button>
            <Button onClick={submit} disabled={pending || sourceIds.size === 0}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitMerge className="h-4 w-4" />}
              {pending ? '合并中…' : `确认合并${sourceIds.size ? `（${sourceIds.size} 条）` : ''}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
