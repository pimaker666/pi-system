'use client'

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
} from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  Link2,
  PackageCheck,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Truck,
  Upload,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import {
  addShipmentTracks,
  deleteShipmentTrack,
  refreshShipmentTracks,
  saveShipmentTrackNote,
  setShipmentTrackOrder,
} from '@/lib/actions/logistics'
import { detectCarrier } from '@/lib/logistics/status'
import { extractTrackingNumbers } from '@/lib/logistics/label'
import { useFileDrop, validateImageFile } from '@/lib/hooks/use-file-drop'
import { cn } from '@/lib/utils'
import type { ShipmentOrderOption, ShipmentTrackView } from '@/types'

type TabKey = 'all' | 'transit' | 'delivered' | 'attention'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'transit', label: '在途' },
  { key: 'delivered', label: '已签收' },
  { key: 'attention', label: '需关注' },
]

const STATUS_LABEL: Record<ShipmentTrackView['status'], string> = {
  transit: '在途',
  delivered: '已签收',
  exception: '异常',
  unknown: '待抓取',
}

function statusVariant(status: ShipmentTrackView['status']) {
  if (status === 'delivered') return 'success' as const
  if (status === 'exception') return 'destructive' as const
  if (status === 'transit') return 'default' as const
  return 'muted' as const
}

function formatWhen(iso: string | null) {
  if (!iso) return '—'
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return '—'
  return new Date(time).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Shanghai',
  })
}

function matches(track: ShipmentTrackView, query: string) {
  const q = query.trim().toUpperCase()
  if (!q) return true
  return [track.tracking_number, track.customer_name, track.recipient, track.destination_country]
    .filter(Boolean)
    .some((field) => String(field).toUpperCase().includes(q))
}

const AUTO_REFRESH_MS = 60_000

export function ShipmentBoard({
  tracks,
  orders,
  scopeLabel,
}: {
  tracks: ShipmentTrackView[]
  orders: ShipmentOrderOption[]
  scopeLabel: string
}) {
  const router = useRouter()
  const lastRefreshRef = useRef(Date.now())
  const [tab, setTab] = useState<TabKey>('all')
  const [query, setQuery] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addText, setAddText] = useState('')
  const [addNote, setAddNote] = useState('')
  const [adding, setAdding] = useState(false)
  const [recognizing, setRecognizing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const { dragging: imageDragging, dropProps: imageDropProps } = useFileDrop({
    onFiles: (files) => {
      if (!recognizing) void handleImageFiles(files)
    },
    disabled: recognizing,
  })

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      lastRefreshRef.current = Date.now()
      router.refresh()
    }
    const interval = window.setInterval(refresh, AUTO_REFRESH_MS)
    const onVisibilityChange = () => {
      if (Date.now() - lastRefreshRef.current >= AUTO_REFRESH_MS) refresh()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [router])

  const stats = useMemo(() => {
    const delivered = tracks.filter((t) => t.status === 'delivered').length
    const attention = tracks.filter((t) => t.needs_attention).length
    return {
      total: tracks.length,
      transit: tracks.length - delivered,
      delivered,
      attention,
    }
  }, [tracks])

  const visible = useMemo(() => {
    return tracks.filter((track) => {
      if (!matches(track, query)) return false
      if (tab === 'transit') return track.status !== 'delivered'
      if (tab === 'delivered') return track.status === 'delivered'
      if (tab === 'attention') return track.needs_attention
      return true
    })
  }, [tracks, tab, query])

  async function handleAdd() {
    const numbers = addText.trim()
    if (!numbers) {
      toast.error('请先粘贴运单号')
      return
    }
    setAdding(true)
    try {
      const formData = new FormData()
      formData.set('tracking_numbers', numbers)
      formData.set('note', addNote.trim())
      const result = await addShipmentTracks(formData)
      if (!result.ok) {
        const fieldError = result.fieldErrors
          ? Object.values(result.fieldErrors).flat()[0]
          : undefined
        toast.error(result.error ?? fieldError ?? '录入失败')
        return
      }
      toast.success(`已录入 ${result.added?.length ?? 0} 票，正在抓取货代轨迹`)
      setAddText('')
      setAddNote('')
      setAddOpen(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '录入失败')
    } finally {
      setAdding(false)
    }
  }

  function mergeRecognizedNumbers(numbers: string[]) {
    const normalize = (value: string) => value.replace(/[\s-]/g, '').toUpperCase()
    const existing = new Set(
      addText.split(/[\s,;，；]+/).map(normalize).filter(Boolean),
    )
    const room = Math.max(0, 50 - existing.size)
    const additions: string[] = []
    for (const number of numbers) {
      const value = normalize(number)
      if (!value || existing.has(value) || additions.includes(value)) continue
      if (additions.length >= room) break
      additions.push(value)
    }
    if (additions.length > 0) {
      setAddText([addText.trim(), ...additions].filter(Boolean).join('\n'))
    }
    return additions.length
  }

  async function handleImageFiles(rawFiles: File[]) {
    const images = rawFiles.filter((file) => file.type.startsWith('image/'))
    if (images.length === 0) {
      toast.error('请选择图片文件')
      return
    }

    const files: File[] = []
    let invalidCount = 0
    let firstInvalid = ''
    for (const file of images) {
      const reason = validateImageFile(file)
      if (reason) {
        invalidCount += 1
        if (!firstInvalid) firstInvalid = `${file.name || '图片'}：${reason}`
        continue
      }
      files.push(file)
    }
    if (invalidCount > 0) {
      toast.error(
        invalidCount === 1
          ? firstInvalid
          : `${firstInvalid}（另有 ${invalidCount - 1} 张已跳过）`,
      )
    }
    if (files.length === 0) return

    if (files.length > 10) {
      toast.info('一次最多识别 10 张，已处理前 10 张')
    }
    const accepted = files.slice(0, 10)

    setRecognizing(true)
    try {
      const { BrowserMultiFormatReader } = await import('@zxing/browser')
      const { BarcodeFormat, DecodeHintType } = await import('@zxing/library')
      const hints = new Map()
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.CODE_128,
        BarcodeFormat.ITF,
        BarcodeFormat.PDF_417,
        BarcodeFormat.QR_CODE,
        BarcodeFormat.DATA_MATRIX,
      ])
      hints.set(DecodeHintType.TRY_HARDER, true)
      const reader = new BrowserMultiFormatReader(hints)

      const numbers: string[] = []
      for (const file of accepted) {
        const url = URL.createObjectURL(file)
        try {
          const result = await reader.decodeFromImageUrl(url)
          numbers.push(...extractTrackingNumbers(result.getText()))
        } catch {
          // 这张图没有可解码的条码，继续下一张
        } finally {
          URL.revokeObjectURL(url)
        }
      }

      if (numbers.length === 0) {
        toast.error(`看完 ${accepted.length} 张图片，没识别到单号，请手动粘贴`)
        return
      }
      const added = mergeRecognizedNumbers(numbers)
      if (added === 0) {
        toast.info('识别到的单号已经在输入框里了')
        return
      }
      toast.success(`从 ${accepted.length} 张图片里识别到 ${added} 个单号，请核对后录入`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '图片识别失败')
    } finally {
      setRecognizing(false)
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLDivElement>) {
    const files = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null)
    if (files.length === 0) return
    event.preventDefault()
    void handleImageFiles(files)
  }

  async function handleRefresh() {
    setRefreshing(true)
    try {
      const result = await refreshShipmentTracks()
      if (!result.ok) {
        toast.error(result.error ?? '刷新失败')
        return
      }
      if (result.failed && result.failed > 0) {
        toast.warning(`已更新 ${result.updated ?? 0} 票，${result.failed} 票抓取失败`)
      } else {
        toast.success(`已更新 ${result.updated ?? 0} 票`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '刷新失败')
    } finally {
      setRefreshing(false)
    }
  }

  const cards = [
    { label: '总票数', value: stats.total, icon: Truck },
    { label: '在途', value: stats.transit, icon: Clock },
    { label: '已签收', value: stats.delivered, icon: PackageCheck },
    { label: '超 7 天无更新', value: stats.attention, icon: AlertTriangle },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">物流看板</h1>
          <Badge variant="outline">{scopeLabel}</Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={handleRefresh} disabled={refreshing}>
            <RefreshCw className={refreshing ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
            {refreshing ? '抓取中' : '立即刷新'}
          </Button>
          <Button onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" />
            添加运单
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => {
          const Icon = card.icon
          return (
            <Card key={card.label}>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  {card.label}
                </CardTitle>
                <Icon className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-bold">{card.value}</div>
              </CardContent>
            </Card>
          )
        })}
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-muted p-1">
            {TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={
                  tab === item.key
                    ? 'rounded bg-background px-3 py-1.5 text-sm font-medium shadow-sm'
                    : 'rounded px-3 py-1.5 text-sm font-medium text-muted-foreground hover:text-foreground'
                }
              >
                {item.label}
                {item.key === 'attention' && stats.attention > 0 ? (
                  <span className="ml-1 text-xs text-destructive">{stats.attention}</span>
                ) : null}
              </button>
            ))}
          </div>
          <div className="relative w-full max-w-xs">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜单号 / 客户 / 收件人"
              className="pl-8"
            />
          </div>
        </CardHeader>
        <CardContent>
          {visible.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              {tracks.length === 0
                ? '还没有运单，点击右上角「添加运单」粘贴单号'
                : '没有匹配的运单'}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[26%]">运单号</TableHead>
                  <TableHead>客户 / 订单</TableHead>
                  <TableHead>目的地</TableHead>
                  <TableHead>最新状态</TableHead>
                  <TableHead>最近动态</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((track) => {
                  const expanded = expandedId === track.id
                  const carrier = track.carrier ?? detectCarrier(track.tracking_number)
                  return (
                    <Fragment key={track.id}>
                      <TableRow
                        className="cursor-pointer"
                        onClick={() => setExpandedId(expanded ? null : track.id)}
                      >
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{track.tracking_number}</span>
                            <Badge variant="outline">{carrier}</Badge>
                          </div>
                          {track.local_note ? (
                            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                              备注：{track.local_note}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          {track.customer_name ? (
                            <div className="flex items-center gap-2">
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: track.customer_tag_color ?? '#94a3b8' }}
                              />
                              {track.customer_id ? (
                                <Link
                                  href={`/customers/${track.customer_id}`}
                                  className="hover:underline"
                                  onClick={(event) => event.stopPropagation()}
                                >
                                  {track.customer_name}
                                </Link>
                              ) : (
                                <span>{track.customer_name}</span>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">未关联</span>
                          )}
                          {track.order_id ? (
                            <Link
                              href={`/finance/daily-orders/${track.order_id}`}
                              className="mt-1 block text-xs text-muted-foreground hover:underline"
                              onClick={(event) => event.stopPropagation()}
                            >
                              查看订单
                            </Link>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          {track.destination_country ?? '—'}
                          {track.pieces ? (
                            <div className="text-xs text-muted-foreground">
                              {track.pieces} 件
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-1">
                            <Badge variant={statusVariant(track.status)}>
                              {STATUS_LABEL[track.status]}
                            </Badge>
                            {track.needs_attention ? (
                              <span className="text-xs text-destructive">
                                {track.stale_days} 天无更新
                              </span>
                            ) : null}
                            {track.fetch_error ? (
                              <span className="text-xs text-muted-foreground">
                                {track.fetch_error}
                              </span>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="text-sm">{track.latest_status ?? '—'}</div>
                          <div className="text-xs text-muted-foreground">
                            {formatWhen(track.latest_event_at)}
                          </div>
                        </TableCell>
                        <TableCell>
                          {expanded ? (
                            <ChevronUp className="h-4 w-4 text-muted-foreground" />
                          ) : (
                            <ChevronDown className="h-4 w-4 text-muted-foreground" />
                          )}
                        </TableCell>
                      </TableRow>
                      {expanded ? (
                        <TableRow className="bg-muted/40 hover:bg-muted/40">
                          <TableCell colSpan={6}>
                            <TrackDetail track={track} orders={orders} />
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>添加运单</DialogTitle>
            <DialogDescription>
              可以直接粘贴或拖拽图片（⌘V / Ctrl+V，支持多张）自动识别单号；也可以手动粘贴单号，一行一个。录入后会自动抓取货代轨迹。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3" onPaste={handlePaste}>
            <div
              {...imageDropProps}
              className={cn(
                'flex flex-col items-center gap-1 rounded-md border border-dashed px-4 py-3 text-center text-sm text-muted-foreground transition-colors',
                imageDragging && 'border-primary bg-primary/5 text-foreground',
              )}
            >
              <Upload className={cn('h-4 w-4', imageDragging && 'text-primary')} />
              <div>
                {imageDragging ? (
                  '松开鼠标即可识别图片'
                ) : recognizing ? (
                  '正在识别图片…'
                ) : (
                  <>
                    粘贴图片（⌘V / Ctrl+V）、拖拽图片到此处，或
                    <button
                      type="button"
                      className="mx-1 font-medium text-foreground underline underline-offset-2"
                      onClick={() => imageInputRef.current?.click()}
                    >
                      选择图片
                    </button>
                    ，支持多张
                  </>
                )}
              </div>
              <div className="text-xs">
                支持拖放或选择 JPG/PNG/WebP 图片，最大 20MB；从面单条码识别运单号
              </div>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                className="hidden"
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? [])
                  event.target.value = ''
                  if (files.length > 0) void handleImageFiles(files)
                }}
              />
            </div>
            <Textarea
              value={addText}
              onChange={(event) => setAddText(event.target.value)}
              placeholder={'9214490411389210886174\n3850 4068 2589\nEGNZ50003278'}
              rows={5}
            />
            <div className="space-y-1">
              <label className="text-sm font-medium" htmlFor="shipment-add-note">
                备注（可选）
              </label>
              <Input
                id="shipment-add-note"
                value={addNote}
                onChange={(event) => setAddNote(event.target.value)}
                placeholder="如：客户要求送货上门"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)} disabled={adding}>
              取消
            </Button>
            <Button onClick={handleAdd} disabled={adding}>
              {adding ? '录入中…' : '录入并抓取'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function TrackDetail({
  track,
  orders,
}: {
  track: ShipmentTrackView
  orders: ShipmentOrderOption[]
}) {
  const router = useRouter()
  const [note, setNote] = useState(track.local_note ?? '')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [orderQuery, setOrderQuery] = useState('')
  const [linking, setLinking] = useState(false)
  const delivered = track.status === 'delivered'
  const linkedOrder = orders.find((order) => order.id === track.order_id) ?? null
  const orderKeyword = orderQuery.trim().toUpperCase()
  const orderOptions = orderKeyword
    ? orders.filter((order) =>
        [order.order_number, order.customer_name]
          .filter(Boolean)
          .some((field) => String(field).toUpperCase().includes(orderKeyword)),
      )
    : orders

  async function handleLink(orderId: string | null) {
    setLinking(true)
    try {
      const result = await setShipmentTrackOrder(track.id, orderId)
      if (!result.ok) {
        toast.error(result.error ?? '关联失败')
        return
      }
      toast.success(orderId ? '已手动关联订单' : '已恢复自动匹配')
      setPickerOpen(false)
      setOrderQuery('')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '关联失败')
    } finally {
      setLinking(false)
    }
  }

  useEffect(() => {
    if (!dirty) setNote(track.local_note ?? '')
  }, [track.local_note, dirty])

  async function handleSave(nextStatus: '' | 'delivered') {
    setSaving(true)
    try {
      const result = await saveShipmentTrackNote({
        id: track.id,
        note,
        local_status: nextStatus,
        expected_updated_at: track.updated_at,
      })
      if (!result.ok) {
        if (result.conflict) {
          toast.warning(result.error ?? '这票刚被别人修改过')
          router.refresh()
          return
        }
        if (result.missing) {
          toast.error(result.error ?? '这票已被删除')
          router.refresh()
          return
        }
        toast.error(result.error ?? '保存失败')
        return
      }
      setDirty(false)
      toast.success(nextStatus === 'delivered' ? '已标记为签收' : '备注已保存')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete() {
    setDeleting(true)
    try {
      const result = await deleteShipmentTrack(track.id)
      if (!result.ok) {
        toast.error(result.error ?? '删除失败')
        return
      }
      toast.success('已删除该票')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败')
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="grid gap-6 py-2 lg:grid-cols-[1.4fr_1fr]">
      <div className="space-y-2">
        <div className="text-sm font-medium">全程轨迹</div>
        {track.events.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {track.fetch_error ?? '暂无轨迹，稍后点「立即刷新」再试'}
          </p>
        ) : (
          <ol className="relative space-y-3 border-l pl-4">
            {track.events.map((event, index) => (
              <li key={`${event.date}-${index}`} className="relative">
                <span
                  className={
                    index === 0
                      ? 'absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full bg-primary'
                      : 'absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full bg-muted-foreground/40'
                  }
                />
                <div className="text-xs text-muted-foreground">
                  {event.date}
                  {event.loc ? ` · ${event.loc}` : ''}
                </div>
                <div className="text-sm">{event.text}</div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
          <div>货代参考号：{track.forwarder_ref ?? '—'}</div>
          <div>收件人：{track.recipient ?? '—'}</div>
          <div>件数：{track.pieces ?? '—'}</div>
          <div>最近抓取：{formatWhen(track.last_fetched_at)}</div>
        </div>
        <div className="space-y-1">
          <div className="text-sm font-medium">关联订单</div>
          {track.order_id ? (
            <div className="text-xs text-muted-foreground">
              已关联 {linkedOrder ? linkedOrder.order_number : '订单'}
              {linkedOrder?.customer_name ? ` · ${linkedOrder.customer_name}` : ''}
              {track.link_source === 'manual' ? '（手动）' : '（自动匹配）'}
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">未关联订单</div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setPickerOpen(true)}
              disabled={linking}
            >
              <Link2 className="h-4 w-4" />
              {track.order_id ? '改关联订单' : '手动关联订单'}
            </Button>
            {track.link_source === 'manual' ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => handleLink(null)}
                disabled={linking}
              >
                恢复自动匹配
              </Button>
            ) : null}
          </div>
        </div>
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor={`shipment-note-${track.id}`}>
            末端备注
          </label>
          <Textarea
            id={`shipment-note-${track.id}`}
            value={note}
            onChange={(event) => {
              setNote(event.target.value)
              setDirty(true)
            }}
            placeholder="如：12-03 已签收在门口"
            rows={3}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => handleSave(delivered ? 'delivered' : '')} disabled={saving}>
            {saving ? '保存中…' : '保存备注'}
          </Button>
          {delivered ? null : (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => handleSave('delivered')}
              disabled={saving}
            >
              标记已签收
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button size="sm" variant="ghost" className="text-destructive" disabled={deleting}>
                <Trash2 className="h-4 w-4" />
                删除本票
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>删除这一票？</AlertDialogTitle>
                <AlertDialogDescription>
                  将删除 {track.tracking_number} 的轨迹和备注。再次查询需要重新录入。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction onClick={handleDelete}>删除</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>选择关联订单</DialogTitle>
              <DialogDescription>
                选定后这一票固定关联该订单，不再参与自动匹配，随时可以恢复。
              </DialogDescription>
            </DialogHeader>
            <Input
              value={orderQuery}
              onChange={(event) => setOrderQuery(event.target.value)}
              placeholder="搜索订单号 / 客户"
            />
            <div className="max-h-80 space-y-1 overflow-y-auto">
              {orderOptions.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">没有匹配的订单</p>
              ) : (
                orderOptions.slice(0, 100).map((order) => (
                  <button
                    key={order.id}
                    type="button"
                    disabled={linking}
                    onClick={() => handleLink(order.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-60"
                  >
                    <span className="min-w-0">
                      <span className="font-medium">{order.order_number}</span>
                      <span className="ml-2 text-muted-foreground">
                        {order.customer_name ?? '—'}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {order.order_date ?? ''}
                    </span>
                  </button>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  )
}
