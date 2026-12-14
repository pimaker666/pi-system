'use client'

import Link from 'next/link'
import { useMemo, useState, useTransition } from 'react'
import { CheckCheck, ListChecks, Trash2 } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CountryFlag } from '@/components/shared/country-flag'
import { formatCommissionAmount } from '@/lib/business-order-commission'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  confirmOperatorCommissionClearance,
  resetOperatorCommissionClearance,
} from '@/lib/actions/operator-commission'
import type { CommissionClearanceStatus, OperatorCommissionClearanceDetail } from '@/types'

function statusLabel(status: CommissionClearanceStatus) {
  if (status === 'pending') return '待确认'
  if (status === 'confirmed') return '已确认'
  return '已驳回'
}

function statusVariant(status: CommissionClearanceStatus) {
  if (status === 'pending') return 'default'
  if (status === 'confirmed') return 'success'
  return 'destructive'
}

function formatTimestamp(value: string | null) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    hour12: false,
  }).format(new Date(value))
}

export function OperatorCommissionClearanceDetails({
  rows,
}: {
  rows: OperatorCommissionClearanceDetail[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<CommissionClearanceStatus | 'all'>('pending')
  const [operator, setOperator] = useState('all')
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set())
  const [confirmingKeys, setConfirmingKeys] = useState<string[] | null>(null)
  const [withdrawingKeys, setWithdrawingKeys] = useState<string[] | null>(null)
  const [pending, startTransition] = useTransition()
  const keyOf = (row: OperatorCommissionClearanceDetail) => `${row.business_order_id}\u0000${row.operator_id}`
  const pendingCount = useMemo(() => rows.filter((row) => row.status === 'pending').length, [rows])
  const rejectedCount = useMemo(() => rows.filter((row) => row.status === 'rejected').length, [rows])
  const operators = useMemo(
    () => [...new Set(rows.map((row) => row.operator_name))].sort((left, right) => left.localeCompare(right, 'zh-CN')),
    [rows],
  )
  const visibleRows = useMemo(
    () => rows.filter((row) =>
      (status === 'all' || row.status === status) &&
      (operator === 'all' || row.operator_name === operator)),
    [rows, operator, status],
  )
  const selectableRows = useMemo(
    () => visibleRows.filter((row) => row.status === 'pending'),
    [visibleRows],
  )
  const allSelected =
    selectableRows.length > 0 && selectableRows.every((row) => selectedKeys.has(keyOf(row)))

  function toggleRow(row: OperatorCommissionClearanceDetail, checked: boolean) {
    const key = keyOf(row)
    setSelectedKeys((previous) => {
      const next = new Set(previous)
      if (checked) next.add(key)
      else next.delete(key)
      return next
    })
  }

  function toggleSelectAll(checked: boolean) {
    setSelectedKeys((previous) => {
      const next = new Set(previous)
      for (const row of selectableRows) {
        const key = keyOf(row)
        if (checked) next.add(key)
        else next.delete(key)
      }
      return next
    })
  }

  /** 服务端单次最多处理 500 条，勾选超过上限时分批操作。 */
  const MAX_CLEARANCE_ITEMS = 500

  function itemsFromKeys(keys: string[]) {
    return keys.map((key) => {
      const [businessOrderId, operatorId] = key.split('\u0000')
      return { business_order_id: businessOrderId, operator_id: operatorId }
    })
  }

  function confirmClearances() {
    if (!confirmingKeys || confirmingKeys.length === 0) return
    if (confirmingKeys.length > MAX_CLEARANCE_ITEMS) {
      toast.error(
        `单次最多处理 ${MAX_CLEARANCE_ITEMS} 条，当前已选 ${confirmingKeys.length} 条，请分批确认`,
      )
      return
    }
    const items = itemsFromKeys(confirmingKeys)
    startTransition(async () => {
      const result = await confirmOperatorCommissionClearance({ items })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '确认结清失败')
        return
      }
      toast.success(`已确认 ${items.length} 条运营提成结清`)
      setSelectedKeys(new Set())
      setConfirmingKeys(null)
      router.refresh()
    })
  }

  function withdraw() {
    if (!withdrawingKeys || withdrawingKeys.length === 0) return
    const items = itemsFromKeys(withdrawingKeys)
    startTransition(async () => {
      const result = await resetOperatorCommissionClearance({ items })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '撤回结清失败')
        return
      }
      toast.success(`已撤回 ${items.length} 条待确认结清`)
      setSelectedKeys(new Set())
      setWithdrawingKeys(null)
      router.refresh()
    })
  }

  function selectStatus(nextStatus: CommissionClearanceStatus | 'all') {
    setStatus(nextStatus)
    setSelectedKeys(new Set())
  }

  function statusButtonLabel(value: CommissionClearanceStatus | 'all', label: string) {
    if (value === 'pending') return `${label} ${pendingCount}`
    if (value === 'rejected') return `${label} ${rejectedCount}`
    return label
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" className="relative">
            <ListChecks className="mr-1.5 h-4 w-4" />
            结清确认明细
            {pendingCount > 0 && (
              <span className="absolute -right-2 -top-2 inline-flex min-w-5 items-center justify-center rounded-full bg-destructive px-1 text-xs font-semibold leading-5 text-destructive-foreground">
                {pendingCount > 99 ? '99+' : pendingCount}
              </span>
            )}
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-[calc(100vw-2rem)] lg:max-w-7xl">
          <DialogHeader>
            <DialogTitle>结清确认运营提成明细</DialogTitle>
            <p className="text-sm text-muted-foreground">
              按运营查看已推送结清的订单提成，以及本人确认或驳回的结果。
            </p>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {([
                ['pending', '待确认'],
                ['confirmed', '已确认'],
                ['rejected', '已驳回'],
                ['all', '全部'],
              ] as const).map(([value, label]) => (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={status === value ? 'default' : 'outline'}
                  onClick={() => selectStatus(value)}
                >
                  {statusButtonLabel(value, label)}
                </Button>
              ))}
            </div>
            <select
              value={operator}
              onChange={(event) => {
                setOperator(event.target.value)
                setSelectedKeys(new Set())
              }}
              className="h-9 rounded-md border bg-background px-3 text-sm"
              aria-label="按运营筛选"
            >
              <option value="all">全部运营</option>
              {operators.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/30 px-3 py-2">
            <span className="text-sm text-muted-foreground">已选 {selectedKeys.size} 条待确认记录</span>
            <Button
              type="button"
              size="sm"
              disabled={selectedKeys.size === 0 || pending}
              onClick={() => setConfirmingKeys([...selectedKeys])}
            >
              <CheckCheck className="mr-1.5 h-4 w-4" />
              批量确认结清
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={selectedKeys.size === 0 || pending}
              onClick={() => setWithdrawingKeys([...selectedKeys])}
            >
              <Trash2 className="mr-1.5 h-4 w-4" />
              批量撤回
            </Button>
          </div>

          <Table className="min-w-[1190px]">
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">
                  {selectableRows.length > 0 && (
                    <input
                      type="checkbox"
                      aria-label="全选待确认记录"
                      checked={allSelected}
                      onChange={(event) => toggleSelectAll(event.target.checked)}
                    />
                  )}
                </TableHead>
                <TableHead>运营</TableHead>
                <TableHead>订单号</TableHead>
                <TableHead>国家</TableHead>
                <TableHead>店铺</TableHead>
                <TableHead>业务员</TableHead>
                <TableHead>结清月份</TableHead>
                <TableHead className="text-right">产品实收金额</TableHead>
                <TableHead className="text-right">运营提成</TableHead>
                <TableHead>推送人 / 时间</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>确认 / 驳回结果</TableHead>
                <TableHead className="w-36">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visibleRows.map((row) => {
                const displayOrderNumber = row.external_order_number || row.order_number
                const isPending = row.status === 'pending'
                const key = keyOf(row)
                return (
                  <TableRow key={key}>
                    <TableCell>
                      {isPending && (
                        <input
                          type="checkbox"
                          aria-label={`选择 ${row.operator_name} 的订单 ${displayOrderNumber}`}
                          checked={selectedKeys.has(key)}
                          onChange={(event) => toggleRow(row, event.target.checked)}
                        />
                      )}
                    </TableCell>
                    <TableCell>{row.operator_name}</TableCell>
                    <TableCell className="font-medium">
                      <Link href={`/finance/daily-orders/${row.business_order_id}`} className="hover:underline">
                        {displayOrderNumber}
                      </Link>
                      {row.external_order_number && (
                        <div className="text-xs font-normal text-muted-foreground">{row.order_number}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-1.5 whitespace-nowrap">
                        <CountryFlag country={row.country} />
                        <span>{row.country || '—'}</span>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-40 truncate">{row.shop_name || '—'}</TableCell>
                    <TableCell className="whitespace-nowrap">{row.salesperson_name || '—'}</TableCell>
                    <TableCell className="tabular-nums">{row.period}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatCommissionAmount(row.product_received_amount_cny)}
                    </TableCell>
                    <TableCell className="text-right font-medium tabular-nums">
                      {formatCommissionAmount(row.commission_amount_cny)}
                    </TableCell>
                    <TableCell>
                      <div>{row.submitted_by_name ?? '—'}</div>
                      <div className="text-xs text-muted-foreground">{formatTimestamp(row.submitted_at)}</div>
                    </TableCell>
                    <TableCell><Badge variant={statusVariant(row.status)}>{statusLabel(row.status)}</Badge></TableCell>
                    <TableCell>
                      {isPending ? (
                        <span className="text-sm text-muted-foreground">等待运营确认</span>
                      ) : row.status === 'confirmed' ? (
                        <>
                          <div>{row.confirmed_by_name ?? '—'}</div>
                          <div className="text-xs text-muted-foreground">{formatTimestamp(row.confirmed_at)}</div>
                        </>
                      ) : (
                        <div className="max-w-64 text-sm">{row.rejected_reason || '—'}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      {isPending && (
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={pending}
                            onClick={() => setConfirmingKeys([key])}
                          >
                            <CheckCheck className="mr-1 h-3.5 w-3.5" />
                            确认
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={pending}
                            onClick={() => setWithdrawingKeys([key])}
                          >
                            <Trash2 className="mr-1 h-3.5 w-3.5" />
                            撤回
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
              {visibleRows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={13} className="h-24 text-center text-muted-foreground">暂无对应结清记录</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmingKeys !== null} onOpenChange={(isOpen) => !isOpen && setConfirmingKeys(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认运营提成结清</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            将把所选 {confirmingKeys?.length ?? 0} 条待确认记录标记为已确认结清，确认后计入已结清归档且不可撤回。
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={() => setConfirmingKeys(null)}>取消</Button>
            <Button type="button" disabled={pending} onClick={confirmClearances}>确认结清</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={withdrawingKeys !== null} onOpenChange={(isOpen) => !isOpen && setWithdrawingKeys(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>撤回待确认结清</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            撤回后，运营将无法再确认所选订单提成；这些记录会恢复为可重新提交结清。
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={() => setWithdrawingKeys(null)}>取消</Button>
            <Button type="button" variant="destructive" disabled={pending} onClick={withdraw}>确认撤回</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
