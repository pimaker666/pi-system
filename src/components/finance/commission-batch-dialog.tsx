'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Layers, RotateCcw } from 'lucide-react'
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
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
  createCommissionBatch,
  listCommissionBatches,
  previewCommissionBatch,
  revokeCommissionBatch,
  type CommissionBatchListRow,
  type CommissionBatchPreviewResult,
} from '@/lib/actions/commission-batch'
import {
  businessOrderCommissionFilterQuery,
  formatCommissionAmount,
  type BusinessOrderCommissionFilters,
} from '@/lib/business-order-commission'
import { cn } from '@/lib/utils'

type ScopeMode = 'filters' | 'selection'
type AllocationBase = 'order_total' | 'product_received'

interface Props {
  filters: BusinessOrderCommissionFilters
  selectedItemIds: string[]
  /** 界面上已勾选的合并产品行数；一张合并行可能对应多条明细 item_id，不能用 itemIds 长度直接展示。 */
  selectedRowCount: number
}

function excludedText(result: CommissionBatchPreviewResult | null) {
  if (!result?.excluded) return null
  const parts: string[] = []
  if (result.excluded.notBatchMode > 0) parts.push(`非整批提成 ${result.excluded.notBatchMode} 行`)
  if (result.excluded.notCalculable > 0) parts.push(`未关联客户（非整批）${result.excluded.notCalculable} 行`)
  if (result.excluded.nonCny > 0) parts.push(`非人民币 ${result.excluded.nonCny} 行`)
  if (result.excluded.settled > 0) parts.push(`已结清/待确认 ${result.excluded.settled} 行`)
  if (result.excluded.alreadyBatched > 0) parts.push(`已在其它批次 ${result.excluded.alreadyBatched} 行`)
  return parts.length > 0 ? `已排除：${parts.join('、')}` : null
}

export function CommissionBatchDialog({ filters, selectedItemIds, selectedRowCount }: Props) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [scopeMode, setScopeMode] = useState<ScopeMode>('filters')
  const [base, setBase] = useState<AllocationBase>('order_total')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState<CommissionBatchPreviewResult | null>(null)
  const [batches, setBatches] = useState<CommissionBatchListRow[]>([])
  const [loadingBatches, setLoadingBatches] = useState(false)
  const [previewPending, startPreview] = useTransition()
  const [createPending, startCreate] = useTransition()
  const [revokePending, startRevoke] = useTransition()

  const filterQuery = useMemo(
    () => businessOrderCommissionFilterQuery({ ...filters, page: 1 }),
    [filters],
  )
  const selectedItemCount = selectedItemIds.length
  const parsedAmount = Number(amount)
  const amountValid = Number.isFinite(parsedAmount) && parsedAmount > 0

  useEffect(() => {
    setPreview(null)
  }, [filterQuery])

  useEffect(() => {
    if (!open) return
    setLoadingBatches(true)
    listCommissionBatches()
      .then((rows) => setBatches(rows))
      .catch(() => toast.error('整批分摊记录读取失败'))
      .finally(() => setLoadingBatches(false))
  }, [open])

  function resetPreview() {
    setPreview(null)
  }

  function runPreview() {
    if (!amountValid) {
      toast.error('请输入大于 0 的提成总额')
      return
    }
    if (scopeMode === 'selection' && selectedItemCount === 0) {
      toast.error('请先在表格中勾选产品行')
      return
    }
    startPreview(async () => {
      const result = await previewCommissionBatch({
        scope:
          scopeMode === 'filters'
            ? { mode: 'filters', filterQuery }
            : { mode: 'selection', itemIds: selectedItemIds },
        base,
        totalAmount: parsedAmount,
      })
      if (!result.ok) {
        setPreview(result)
        toast.error(result.error ?? Object.values(result.fieldErrors ?? {}).flat()[0] ?? '预览失败')
        return
      }
      setPreview(result)
    })
  }

  function submit() {
    if (!preview?.ok || !amountValid) return
    startCreate(async () => {
      const result = await createCommissionBatch({
        scope:
          scopeMode === 'filters'
            ? { mode: 'filters', filterQuery }
            : { mode: 'selection', itemIds: selectedItemIds },
        base,
        totalAmount: parsedAmount,
        note: note.trim() || undefined,
      })
      if (!result.ok) {
        toast.error(result.error ?? Object.values(result.fieldErrors ?? {}).flat()[0] ?? '整批分摊失败')
        return
      }
      toast.success(
        `已把 ${formatCommissionAmount(result.totalAmount ?? parsedAmount)} 分摊到 ${result.orderCount ?? 0} 个订单、${result.rowCount ?? result.itemCount ?? 0} 个产品行`,
      )
      setAmount('')
      setNote('')
      setPreview(null)
      setOpen(false)
      router.refresh()
    })
  }

  function revoke(batch: CommissionBatchListRow) {
    if (!window.confirm(`确定撤销这批 ${formatCommissionAmount(batch.total_amount)} 的整批分摊吗？撤销后相关产品行提成归零。`)) {
      return
    }
    startRevoke(async () => {
      const result = await revokeCommissionBatch(batch.id)
      if (!result.ok) {
        toast.error(result.error ?? '撤销失败')
        return
      }
      toast.success('整批分摊已撤销')
      setBatches((rows) =>
        rows.map((row) => (row.id === batch.id ? { ...row, status: 'revoked' } : row)),
      )
      setPreview(null)
      router.refresh()
    })
  }

  const shownOrders = preview?.orders?.slice(0, 100) ?? []

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <Layers className="mr-1.5 h-4 w-4" />
        整批分摊提成
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>整批分摊提成</DialogTitle>
            <DialogDescription>
              输入一个总提成金额，系统按订单金额比例分摊到每个订单，再按产品实收拆到产品行。合计严格等于输入总额，尾差补到金额最大的一行。
              仅「整批分摊」提成方式的店铺（或跟随分组）或业务员、人民币订单、未结清的产品行参与；
              未关联客户也可分摊，提交结清前再为订单关联客户。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label>分摊范围</Label>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={scopeMode === 'filters' ? 'default' : 'outline'}
                    onClick={() => {
                      setScopeMode('filters')
                      resetPreview()
                    }}
                  >
                    当前筛选全部未结清
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={scopeMode === 'selection' ? 'default' : 'outline'}
                    disabled={selectedItemCount === 0}
                    onClick={() => {
                      setScopeMode('selection')
                      resetPreview()
                    }}
                  >
                    已勾选 {selectedRowCount} 个产品行
                  </Button>
                </div>
              </div>
              <div className="space-y-2">
                <Label>分摊基数</Label>
                <Select
                  value={base}
                  onValueChange={(value) => {
                    setBase(value as AllocationBase)
                    resetPreview()
                  }}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="order_total">按订单金额</SelectItem>
                    <SelectItem value="product_received">按产品实收</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-[minmax(0,220px)_minmax(0,1fr)]">
              <div className="space-y-2">
                <Label htmlFor="commission-batch-total">提成总额（CNY）</Label>
                <Input
                  id="commission-batch-total"
                  type="number"
                  min="0"
                  step="0.0001"
                  placeholder="例如 10000"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value)
                    resetPreview()
                  }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="commission-batch-note">备注（可选）</Label>
                <Textarea
                  id="commission-batch-note"
                  rows={2}
                  maxLength={200}
                  placeholder="例如 2026 年 11 月 1688 店铺提成"
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" disabled={previewPending || !amountValid} onClick={runPreview}>
                {previewPending ? '计算中…' : '预览分摊'}
              </Button>
              <Button type="button" disabled={createPending || !preview?.ok} onClick={submit}>
                {createPending ? '提交中…' : '确认分摊'}
              </Button>
              <span className="text-xs text-muted-foreground">
                确认后立即写入产品提成，提交结清时按写入金额锁定。
              </span>
            </div>

            {preview && (
              <div className="space-y-3 rounded-lg border p-3">
                {preview.ok ? (
                  <>
                    <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
                      <span>订单：<strong>{preview.orderCount ?? 0}</strong></span>
                      <span>产品行：<strong>{preview.rowCount ?? preview.itemCount ?? 0}</strong></span>
                      {(preview.rowCount != null && preview.itemCount != null && preview.rowCount !== preview.itemCount) && (
                        <span>产品明细：<strong>{preview.itemCount}</strong></span>
                      )}
                      <span>分摊总额：<strong>{formatCommissionAmount(preview.totalAmount ?? 0)}</strong></span>
                      <span>权重合计：<strong>{formatCommissionAmount(preview.totalWeight ?? 0)}</strong></span>
                    </div>
                    {excludedText(preview) && (
                      <p className="text-xs text-amber-600">{excludedText(preview)}</p>
                    )}
                    <div className="max-h-[320px] overflow-auto rounded border">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>订单号</TableHead>
                            <TableHead>客户</TableHead>
                            <TableHead>业务员</TableHead>
                            <TableHead>订单日期</TableHead>
                            <TableHead className="text-right">权重</TableHead>
                            <TableHead className="text-right">分摊提成</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {shownOrders.map((order) => (
                            <TableRow key={order.orderId}>
                              <TableCell className="whitespace-nowrap">{order.orderNumber}</TableCell>
                              <TableCell className="max-w-[180px] truncate" title={order.customerName}>{order.customerName}</TableCell>
                              <TableCell className="whitespace-nowrap">{order.salespersonName}</TableCell>
                              <TableCell className="whitespace-nowrap">{order.orderDate}</TableCell>
                              <TableCell className="text-right tabular-nums">{formatCommissionAmount(order.weight)}</TableCell>
                              <TableCell className="text-right font-semibold tabular-nums text-sky-950">
                                {formatCommissionAmount(order.allocated)}
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                    {(preview.orders?.length ?? 0) > shownOrders.length && (
                      <p className="text-xs text-muted-foreground">
                        仅展示前 {shownOrders.length} 个订单，其余订单同样按比例分摊。
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-destructive">{preview.error ?? '没有可分摊的数据'}</p>
                )}
              </div>
            )}

            <div className="space-y-2 border-t pt-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">最近整批分摊</h3>
                <span className="text-xs text-muted-foreground">
                  {loadingBatches ? '读取中…' : `共 ${batches.length} 批`}
                </span>
              </div>
              {batches.length === 0 && !loadingBatches ? (
                <p className="text-xs text-muted-foreground">还没有整批分摊记录。</p>
              ) : (
                <div className="max-h-[220px] overflow-auto rounded border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>创建时间</TableHead>
                        <TableHead className="text-right">总额</TableHead>
                        <TableHead className="text-right">订单/明细</TableHead>
                        <TableHead>基数</TableHead>
                        <TableHead>备注</TableHead>
                        <TableHead>创建人</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {batches.map((batch) => (
                        <TableRow key={batch.id} className={cn(batch.status === 'revoked' && 'text-muted-foreground')}>
                          <TableCell className="whitespace-nowrap text-xs">
                            {new Date(batch.created_at).toLocaleString('zh-CN', { hour12: false })}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{formatCommissionAmount(batch.total_amount)}</TableCell>
                          <TableCell className="text-right tabular-nums">{batch.order_count}/{batch.item_count}</TableCell>
                          <TableCell className="whitespace-nowrap text-xs">
                            {batch.base === 'order_total' ? '订单金额' : '产品实收'}
                          </TableCell>
                          <TableCell className="max-w-[160px] truncate text-xs" title={batch.note ?? ''}>
                            {batch.note ?? '—'}
                          </TableCell>
                          <TableCell className="whitespace-nowrap text-xs">{batch.creator_name}</TableCell>
                          <TableCell className="whitespace-nowrap text-xs">
                            {batch.status === 'revoked' ? '已撤销' : '生效中'}
                          </TableCell>
                          <TableCell>
                            {batch.status === 'active' && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-7 text-xs"
                                disabled={revokePending}
                                onClick={() => revoke(batch)}
                              >
                                <RotateCcw className="mr-1 h-3.5 w-3.5" />
                                撤销
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
