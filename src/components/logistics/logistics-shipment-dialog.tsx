'use client'

import { FormEvent, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Truck } from 'lucide-react'
import { toast } from 'sonner'
import { PendingImageRow } from '@/components/shared/image-attachment-items'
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
import { createBusinessOrderShipment } from '@/lib/actions/business-orders'
import { getShipmentOrderContext } from '@/lib/actions/logistics'
import { registerImageAssetMeta } from '@/lib/actions/image-assets'
import {
  businessDateTimeLocalToIso,
  getBusinessDateTimeLocal,
} from '@/lib/business-orders'
import { useFileDrop, useFilePaste, validateImageFile } from '@/lib/hooks/use-file-drop'
import { createClient } from '@/lib/supabase/client'
import { cn, formatAmount } from '@/lib/utils'
import type { ShipmentOrderContext } from '@/types'

export interface LogisticsShipmentTarget {
  orderId: string
  orderNumber: string
  trackingNumbers: string[]
  /** 上传面单时间（物流运单创建时间），未选择发货时间时作为默认值 */
  uploadedAtIso: string
  salespersonName?: string | null
}

type ShipmentMode = 'all' | 'partial'

function newUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (token) => {
    const random = Math.floor(Math.random() * 16)
    const value = token === 'x' ? random : (random & 0x3) | 0x8
    return value.toString(16)
  })
}

function formatQuantity(value: number) {
  return formatAmount(Number(value))
}

function formatShanghaiTime(iso: string) {
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return '—'
  return new Date(time).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  })
}

export function LogisticsShipmentDialog({
  target,
  profileId,
  onClose,
}: {
  target: LogisticsShipmentTarget | null
  profileId: string
  onClose: () => void
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [context, setContext] = useState<ShipmentOrderContext | null>(null)
  const [mode, setMode] = useState<ShipmentMode>('all')
  const [shippedAt, setShippedAt] = useState('')
  const [trackingNumber, setTrackingNumber] = useState('')
  const [notes, setNotes] = useState('')
  const [quantities, setQuantities] = useState<Record<string, string>>({})
  const [idempotencyKey, setIdempotencyKey] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [screenshotItems, setScreenshotItems] = useState<
    Array<{ id: string; file: File; name: string }>
  >([])

  const { dragging: screenshotDragging, dropProps: screenshotDropProps } = useFileDrop({
    onFiles: (files) => addScreenshotFiles(files),
  })
  const { pasteRef: screenshotPasteRef } = useFilePaste({
    onFiles: (files) => addScreenshotFiles(files),
  })

  const targetOrderId = target?.orderId ?? ''

  useEffect(() => {
    if (!target) {
      setContext(null)
      setLoadError('')
      setLoading(false)
      return
    }
    // 每次打开新的订单都重置表单；幂等键在这里生成一次，失败重试沿用。
    setMode('all')
    setShippedAt('')
    setNotes('')
    setQuantities({})
    setScreenshotItems([])
    setTrackingNumber(target.trackingNumbers.join(', ').slice(0, 200))
    setLoadError('')
    setContext(null)
    setLoading(true)
    setIdempotencyKey(newUuid())

    let cancelled = false
    getShipmentOrderContext(target.orderId)
      .then((result) => {
        if (cancelled) return
        if (!result.ok || !result.context) {
          setLoadError(result.error ?? '读取订单失败')
          return
        }
        setContext(result.context)
      })
      .catch((err) => {
        if (cancelled) return
        setLoadError(err instanceof Error ? err.message : '读取订单失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [target, targetOrderId])

  const itemRows = useMemo(() => {
    if (!context) return []
    const activeShipmentIds = new Set(
      context.shipments.filter((shipment) => !shipment.voided_at).map((shipment) => shipment.id),
    )
    const shippedByOrderItem = context.shipment_items.reduce<Record<string, number>>(
      (totals, item) => {
        if (activeShipmentIds.has(item.shipment_id)) {
          totals[item.order_item_id] = (totals[item.order_item_id] ?? 0) + Number(item.quantity)
        }
        return totals
      },
      {},
    )
    const activeReturnIds = new Set(
      context.returns.filter((record) => !record.voided_at).map((record) => record.id),
    )
    const returnedByOrderItem = context.return_items.reduce<Record<string, number>>(
      (totals, item) => {
        if (activeReturnIds.has(item.return_id)) {
          totals[item.order_item_id] = (totals[item.order_item_id] ?? 0) + Number(item.quantity)
        }
        return totals
      },
      {},
    )
    return context.items.map((item) => {
      const total = Number(item.quantity)
      const shipped = shippedByOrderItem[item.id] ?? 0
      const returned = returnedByOrderItem[item.id] ?? 0
      const netShipped = Math.max(0, shipped - returned)
      return {
        item,
        total,
        shipped,
        returned,
        netShipped,
        remaining: Math.max(0, total - netShipped),
      }
    })
  }, [context])

  const hasRemaining = itemRows.some((row) => row.remaining > 0)
  const canManage = Boolean(
    context &&
      context.can_ship &&
      !context.order.closed_at &&
      !context.order.voided_at &&
      context.order.status === 'approved' &&
      context.order.approval_status === 'approved',
  )

  function addScreenshotFiles(files: File[]) {
    setScreenshotItems((current) => {
      const next = [...current]
      for (const file of files) {
        if (next.length >= 10) {
          toast.error('发货截图最多 10 张')
          break
        }
        const invalid = validateImageFile(file, ['image/jpeg', 'image/png'])
        if (invalid) {
          toast.error(`「${file.name}」${invalid}（仅支持 JPG/PNG，单张不超过 20MB）`)
          continue
        }
        next.push({ id: newUuid(), file, name: file.name })
      }
      return next
    })
  }

  function removeScreenshotItem(index: number) {
    setScreenshotItems((current) => current.filter((_, itemIndex) => itemIndex !== index))
  }

  async function uploadScreenshotFiles(orderId: string): Promise<string[]> {
    if (screenshotItems.length === 0) return []
    const bucket = createClient().storage.from('business-shipment-screenshots')
    const paths: string[] = []
    for (let index = 0; index < screenshotItems.length; index += 1) {
      const screenshotFile = screenshotItems[index].file
      const extension = screenshotFile.name.split('.').pop()?.toLowerCase() ?? 'png'
      const fileName =
        index === 0 ? `${idempotencyKey}.${extension}` : `${newUuid()}.${extension}`
      const path = `${profileId}/${orderId}/${fileName}`
      const { error } = await bucket.upload(path, screenshotFile, {
        contentType: screenshotFile.type,
        upsert: false,
      })
      if (error) {
        const { data: existing, error: listError } = await bucket.list(
          `${profileId}/${orderId}`,
          { limit: 100, search: fileName },
        )
        if (listError || !existing?.some((item) => item.name === fileName)) {
          throw new Error(error.message)
        }
      }
      paths.push(path)
    }
    return paths
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!target || !context) return

    let selectedItems: Array<{ order_item_id: string; quantity: number }>
    if (mode === 'all') {
      selectedItems = itemRows
        .filter((row) => row.remaining > 0)
        .map((row) => ({ order_item_id: row.item.id, quantity: row.remaining }))
      if (selectedItems.length === 0) {
        toast.error('该订单没有剩余可发数量')
        return
      }
    } else {
      const candidates = itemRows.flatMap(({ item, remaining }) => {
        const raw = quantities[item.id]?.trim()
        if (!raw) return []
        const quantity = Number(raw)
        return quantity > 0 ? [{ order_item_id: item.id, quantity, remaining }] : []
      })
      if (candidates.length === 0) {
        toast.error('请至少填写一项本次发货数量')
        return
      }
      const invalid = candidates.find(
        ({ quantity, remaining }) => !Number.isFinite(quantity) || quantity > remaining,
      )
      if (invalid) {
        toast.error('本次发货数量不能超过对应产品的剩余数量')
        return
      }
      selectedItems = candidates.map(({ order_item_id, quantity }) => ({ order_item_id, quantity }))
    }

    let shippedAtIso: string
    try {
      shippedAtIso = shippedAt.trim()
        ? businessDateTimeLocalToIso(shippedAt)
        : target.uploadedAtIso
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '请选择有效发货时间')
      return
    }
    if (!idempotencyKey) {
      toast.error('发货请求标识已失效，请关闭后重新打开')
      return
    }

    setSubmitting(true)
    try {
      let screenshotPaths: string[] = []
      if (screenshotItems.length > 0) {
        try {
          screenshotPaths = await uploadScreenshotFiles(context.order.id)
        } catch (error) {
          toast.error(error instanceof Error ? error.message : '发货截图上传失败，请重试')
          return
        }
        const metaItems = screenshotPaths
          .map((path, index) => ({
            path,
            name: screenshotItems[index]?.name.trim() || screenshotItems[index]?.file.name || '',
          }))
          .filter((item) => item.name.length > 0)
        if (metaItems.length > 0) {
          await registerImageAssetMeta({
            bucket: 'business-shipment-screenshots',
            items: metaItems,
          })
        }
      }

      const result = await createBusinessOrderShipment(context.order.id, {
        shipped_at: shippedAtIso,
        tracking_number: trackingNumber,
        notes,
        items: selectedItems,
        idempotency_key: idempotencyKey,
        screenshot_path: screenshotPaths[0] ?? null,
        extra_screenshot_paths: screenshotPaths.slice(1),
      })
      if (!result.ok) {
        toast.error(result.error ?? '创建发货批次失败')
        return
      }
      toast.success('发货批次已创建')
      onClose()
      router.refresh()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '创建发货批次失败')
    } finally {
      setSubmitting(false)
    }
  }

  const blockedReason = !context
    ? ''
    : !context.can_ship
      ? '当前账号没有登记发货权限，无法创建发货批次。'
      : !canManage
        ? '该订单当前不可发货（未审核通过、已关闭或已作废）。'
        : !hasRemaining
          ? '该订单所有产品均已发完，无需再登记发货。'
          : ''

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose()
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {context ? `登记发货 · ${context.order.order_number}` : '登记发货'}
          </DialogTitle>
          <DialogDescription>
            {target
              ? `运单已绑定订单 ${target.orderNumber}，归属业务已默认为该订单业务员${
                  context?.order.salesperson_name || target.salespersonName
                    ? `（${context?.order.salesperson_name || target.salespersonName}）`
                    : ''
                }。发货时间不选时默认使用上传面单时间（${formatShanghaiTime(target.uploadedAtIso)}）。`
              : ''}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">正在读取订单发货信息…</p>
        ) : loadError ? (
          <div className="rounded-md border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
            {loadError}
          </div>
        ) : context ? (
          blockedReason ? (
            <div className="space-y-4">
              <div className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
                {blockedReason}
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={onClose}>
                  关闭
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={handleSubmit}>
              <div className="space-y-2">
                <Label>发货方式</Label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setMode('all')}
                    className={cn(
                      'rounded-md border px-3 py-2 text-sm font-medium transition-colors',
                      mode === 'all'
                        ? 'border-primary bg-primary/5 text-foreground'
                        : 'text-muted-foreground hover:bg-muted',
                    )}
                  >
                    全部发货
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setMode('partial')}
                    className={cn(
                      'rounded-md border px-3 py-2 text-sm font-medium transition-colors',
                      mode === 'partial'
                        ? 'border-primary bg-primary/5 text-foreground'
                        : 'text-muted-foreground hover:bg-muted',
                    )}
                  >
                    部分产品发货
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {mode === 'all'
                    ? '按每个产品的剩余数量全部发出。'
                    : '只提交填写数量大于 0 的产品，且本次数量不能超过剩余数量。'}
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="logistics_shipment_shipped_at">发货时间（可选）</Label>
                  <Input
                    id="logistics_shipment_shipped_at"
                    type="datetime-local"
                    value={shippedAt}
                    max={getBusinessDateTimeLocal()}
                    onChange={(event) => setShippedAt(event.target.value)}
                    disabled={submitting}
                  />
                  <p className="text-xs text-muted-foreground">
                    不选默认：{target ? formatShanghaiTime(target.uploadedAtIso) : '—'}
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="logistics_shipment_tracking_number">发货单号</Label>
                  <Input
                    id="logistics_shipment_tracking_number"
                    value={trackingNumber}
                    onChange={(event) => setTrackingNumber(event.target.value)}
                    maxLength={200}
                    disabled={submitting}
                  />
                </div>
              </div>

              <div className="space-y-2">
                <Label>本次发货数量</Label>
                <div className="max-h-72 space-y-2 overflow-y-auto rounded-md border p-2">
                  {itemRows.map(({ item, remaining }) => (
                    <div
                      key={item.id}
                      className={cn(
                        'rounded-md bg-muted/40 p-2',
                        mode === 'partial' &&
                          'grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px] sm:items-center',
                      )}
                    >
                      <div className="min-w-0 text-sm">
                        <div className="truncate font-medium">{item.display_name}</div>
                        <div className="truncate text-xs text-muted-foreground">
                          {item.display_sku}
                          {item.specification ? ` · ${item.specification}` : ''} · 剩余{' '}
                          {formatQuantity(remaining)} {item.unit}
                        </div>
                      </div>
                      {mode === 'all' ? (
                        <div className="mt-1 flex justify-end text-sm tabular-nums sm:mt-0">
                          {remaining > 0 ? (
                            <span className="font-medium">
                              <Truck className="mr-1 inline h-3.5 w-3.5 text-muted-foreground" />
                              本次发 {formatQuantity(remaining)} {item.unit}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">已发完</span>
                          )}
                        </div>
                      ) : (
                        <Input
                          aria-label={`${item.display_name}本次发货数量`}
                          type="number"
                          min="0.0001"
                          max={remaining}
                          step="0.0001"
                          inputMode="decimal"
                          value={quantities[item.id] ?? ''}
                          onChange={(event) =>
                            setQuantities((current) => ({
                              ...current,
                              [item.id]: event.target.value,
                            }))
                          }
                          disabled={remaining <= 0 || submitting}
                          placeholder={remaining > 0 ? '0' : '已发完'}
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="logistics_shipment_screenshot">
                  发货截图（可选，最多 10 张）
                </Label>
                <div
                  ref={screenshotPasteRef}
                  className={`rounded-md border border-dashed p-3 transition-colors ${
                    screenshotDragging ? 'border-primary bg-primary/5' : 'border-input'
                  }`}
                  {...screenshotDropProps}
                >
                  <Input
                    id="logistics_shipment_screenshot"
                    type="file"
                    accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                    multiple
                    disabled={submitting}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? [])
                      event.target.value = ''
                      addScreenshotFiles(files)
                    }}
                  />
                  <p className="mt-2 text-xs text-muted-foreground">
                    支持拖放、粘贴或选择多张 JPG/PNG 截图，单张最大 20MB，可不传。
                  </p>
                </div>
                {screenshotItems.length > 0 && (
                  <div className="space-y-2">
                    {screenshotItems.map((item, index) => (
                      <PendingImageRow
                        key={item.id}
                        file={item.file}
                        name={item.name}
                        disabled={submitting}
                        onRename={(nextName) =>
                          setScreenshotItems((current) =>
                            current.map((candidate) =>
                              candidate.id === item.id ? { ...candidate, name: nextName } : candidate,
                            ),
                          )
                        }
                        onRemove={() => removeScreenshotItem(index)}
                      />
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="logistics_shipment_notes">备注</Label>
                <Textarea
                  id="logistics_shipment_notes"
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  maxLength={1000}
                  disabled={submitting}
                />
              </div>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
                  取消
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? '创建中…' : mode === 'all' ? '全部发货' : '创建发货批次'}
                </Button>
              </DialogFooter>
            </form>
          )
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
