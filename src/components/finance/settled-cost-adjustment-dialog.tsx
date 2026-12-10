'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { History } from 'lucide-react'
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
import { Textarea } from '@/components/ui/textarea'
import { adjustSettledOrderItemCost, getSettledOrderCostAdjustments } from '@/lib/actions/finance'
import { formatCostValue } from '@/lib/business-order-cost'
import type { SettledCostAdjustment, SettledOrderRow } from '@/types'

export interface SettledCostAdjustmentDialogProps {
  /** 为 null 时关闭对话框。 */
  row: SettledOrderRow | null
  onOpenChange: (open: boolean) => void
}

function formatAdjustedAt(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function SettledCostAdjustmentDialog({ row, onOpenChange }: SettledCostAdjustmentDialogProps) {
  const router = useRouter()
  const [history, setHistory] = useState<SettledCostAdjustment[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [unitCost, setUnitCost] = useState('')
  const [reason, setReason] = useState('')
  const [pending, startTransition] = useTransition()
  const itemId = row?.business_order_item_id ?? null

  useEffect(() => {
    if (!itemId) {
      setHistory([])
      setUnitCost('')
      setReason('')
      return
    }
    let cancelled = false
    setUnitCost(row?.unit_cost == null ? '' : String(row.unit_cost))
    setReason('')
    setHistoryLoading(true)
    getSettledOrderCostAdjustments({ business_order_item_ids: [itemId] })
      .then((result) => {
        if (cancelled) return
        if (!result.ok) {
          toast.error(result.error ?? '读取成本调整记录失败')
          return
        }
        setHistory(result.rows ?? [])
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [itemId, row?.unit_cost])

  if (!row) return null

  const currentCost = row.unit_cost
  const totalCost =
    row.unit_cost == null ? null : Math.round(row.unit_cost * row.quantity * 10000) / 10000

  function submit() {
    if (!row) return
    const parsed = Number(unitCost)
    if (unitCost.trim() === '' || !Number.isFinite(parsed)) {
      toast.error('请输入有效的新单位成本')
      return
    }
    if (parsed < 0) {
      toast.error('成本不能为负')
      return
    }
    if (parsed !== Math.round(parsed * 10000) / 10000) {
      toast.error('成本最多保留 4 位小数')
      return
    }
    if (currentCost != null && parsed === currentCost) {
      toast.error('新成本与原成本相同，无需调整')
      return
    }
    const trimmedReason = reason.trim()
    if (!trimmedReason) {
      toast.error('请填写调整原因')
      return
    }
    if (trimmedReason.length > 500) {
      toast.error('调整原因最多 500 个字符')
      return
    }

    startTransition(async () => {
      const result = await adjustSettledOrderItemCost({
        business_order_item_ids: [row.business_order_item_id],
        unit_cost: parsed,
        reason: trimmedReason,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '成本调整失败')
        return
      }
      toast.success('结算成本已调整，并已写入审计记录')
      setReason('')
      setUnitCost(String(parsed))
      const historyResult = await getSettledOrderCostAdjustments({
        business_order_item_ids: [row.business_order_item_id],
      })
      if (historyResult.ok) setHistory(historyResult.rows ?? [])
      router.refresh()
    })
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>调整已结算成本</DialogTitle>
          <DialogDescription>
            直接修正该产品行的结算归档成本，不撤销结算、不改结清月份；利润与绩效按新成本重新计算，
            每次调整都会追加审计记录且不可删改。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border bg-muted/30 p-3 text-sm">
            <div className="font-medium">{row.product_name}</div>
            <div className="mt-1 grid gap-1 text-muted-foreground sm:grid-cols-2">
              <div>
                订单号：
                <span className="text-foreground">{row.external_order_number || row.order_number}</span>
              </div>
              <div>
                结算年月：<span className="text-foreground">{row.period}</span>
              </div>
              <div>
                数量：
                <span className="text-foreground">
                  {new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 }).format(row.quantity)}
                </span>
              </div>
              <div>
                当前单位成本：<span className="text-foreground">{formatCostValue(currentCost)}</span>
              </div>
              <div>
                当前总成本：<span className="text-foreground">{formatCostValue(totalCost)}</span>
              </div>
              <div>
                结算人：<span className="text-foreground">{row.settled_by_name ?? '—'}</span>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="settled-cost-new">新单位成本</Label>
            <Input
              id="settled-cost-new"
              type="number"
              inputMode="decimal"
              min={0}
              step="0.0001"
              value={unitCost}
              onChange={(event) => setUnitCost(event.target.value)}
              disabled={pending}
            />
            <p className="text-xs text-muted-foreground">
              支持最多 4 位小数。总成本 = 新单位成本 × 数量，将同步到已结算汇总与利润核算。
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="settled-cost-reason">调整原因</Label>
            <Textarea
              id="settled-cost-reason"
              rows={3}
              maxLength={500}
              placeholder="例如：供应商调价、原结算成本录入错误等"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              disabled={pending}
            />
            <p className="text-right text-xs text-muted-foreground">{reason.trim().length}/500</p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-sm font-medium">
              <History className="h-4 w-4" />
              调整记录
            </div>
            <div className="max-h-56 overflow-y-auto rounded-md border">
              {historyLoading ? (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">读取中…</div>
              ) : history.length === 0 ? (
                <div className="px-3 py-6 text-center text-sm text-muted-foreground">
                  暂无调整记录
                </div>
              ) : (
                <ul className="divide-y">
                  {history.map((record) => (
                    <li key={record.id} className="space-y-1 px-3 py-2 text-sm">
                      <div className="flex flex-wrap items-center gap-x-2">
                        <span className="font-medium tabular-nums">
                          {formatCostValue(record.old_unit_cost)} →{' '}
                          {formatCostValue(record.new_unit_cost)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {formatAdjustedAt(record.adjusted_at)}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {record.adjusted_by_name ?? '未知操作人'}
                        </span>
                      </div>
                      <div className="text-muted-foreground">{record.reason}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button type="button" disabled={pending} onClick={submit}>
            {pending ? '保存中…' : '确认调整'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
