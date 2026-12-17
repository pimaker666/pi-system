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
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Truck,
  Upload,
  X,
} from 'lucide-react'
import { CountryFlag } from '@/components/shared/country-flag'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ImagePreview } from '@/components/ui/image-preview'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
  getShipmentOrderContext,
  refreshShipmentTracks,
  saveShipmentTrackNote,
  setShipmentTrackFreightCost,
  setShipmentTrackFreightReceived,
  setShipmentTrackOrder,
  setShipmentTrackOwner,
  updateShipmentTrackNumber,
} from '@/lib/actions/logistics'
import {
  LogisticsShipmentDialog,
  type LogisticsShipmentTarget,
} from '@/components/logistics/logistics-shipment-dialog'
import { formatCommissionAmount } from '@/lib/business-order-commission'
import {
  buildShipmentItemRows,
  canManageShipmentContext,
} from '@/lib/logistics/shipment-context'
import { formatCountryName } from '@/lib/country-flags'
import { formatDailyMoney } from '@/lib/daily-orders'
import { detectCarrier } from '@/lib/logistics/status'
import { decodeTrackingNumbersFromImage } from '@/lib/logistics/decode'
import { useFileDrop, validateImageFile } from '@/lib/hooks/use-file-drop'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import type {
  CurrencyCode,
  ShipmentOrderOption,
  ShipmentOwnerOption,
  ShipmentTrackImage,
  ShipmentTrackView,
} from '@/types'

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

const FREIGHT_RECEIVED_CURRENCIES = new Set(['USD', 'EUR', 'CNY', 'GBP', 'JPY'])

function formatFreightReceived(
  amount: number | null | undefined,
  currency?: string | null,
) {
  const value = amount == null ? null : Number(amount)
  if (value == null || !Number.isFinite(value)) return '—'
  if (currency && FREIGHT_RECEIVED_CURRENCIES.has(currency)) {
    return formatDailyMoney(value, currency as CurrencyCode)
  }
  return value.toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })
}

function creatorName(track: ShipmentTrackView) {
  return (
    track.creator?.chinese_name ||
    track.creator?.full_name ||
    track.creator?.email ||
    null
  )
}

function ownerName(track: ShipmentTrackView) {
  return (
    track.owner?.chinese_name ||
    track.owner?.full_name ||
    track.owner?.email ||
    creatorName(track)
  )
}

function matches(track: ShipmentTrackView, query: string) {
  const q = query.trim().toUpperCase()
  if (!q) return true
  return [
    track.tracking_number,
    track.customer_name,
    track.recipient,
    track.destination_country,
    track.destination_country ? formatCountryName(track.destination_country) : null,
    ownerName(track),
  ]
    .filter(Boolean)
    .some((field) => String(field).toUpperCase().includes(q))
}

const AUTO_REFRESH_MS = 60_000
const LABEL_IMAGE_BUCKET = 'shipment-label-images'
const MAX_LABEL_IMAGES = 20

interface LabelDraft {
  id: string
  file: File
  previewUrl: string
  fileName: string
  numbersText: string
}

/** 局域网 http 访问属于非安全上下文，crypto.randomUUID 不可用；回退仍须是合法 v4 UUID。 */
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

function splitNumbers(value: string) {
  return value
    .split(/[\s,;，；]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function normalizeNumber(value: string) {
  return value.replace(/[\s-]/g, '').toUpperCase()
}

function imageExtension(type: string) {
  if (type === 'image/png') return 'png'
  if (type === 'image/webp') return 'webp'
  return 'jpg'
}

async function uploadLabelImage(
  supabase: ReturnType<typeof createClient>,
  userId: string,
  draft: LabelDraft,
) {
  const extension = imageExtension(draft.file.type)
  const fileName = `${draft.id}.${extension}`
  const path = `${userId}/${fileName}`
  const { error } = await supabase.storage
    .from(LABEL_IMAGE_BUCKET)
    .upload(path, draft.file, { contentType: draft.file.type, upsert: false })
  if (error) {
    // 上次录入失败但图片已上传：同一草稿沿用同一路径，存在即视为成功。
    const { data: existing } = await supabase.storage
      .from(LABEL_IMAGE_BUCKET)
      .list(userId, { limit: 100, search: fileName })
    if (!existing?.some((item) => item.name === fileName)) {
      throw new Error(`「${draft.fileName}」原图保存失败：${error.message}`)
    }
  }
  return path
}

export function ShipmentBoard({
  tracks,
  orders,
  owners,
  currentUserId,
  canAssignOwner,
  canEditFreight,
  scopeLabel,
}: {
  tracks: ShipmentTrackView[]
  orders: ShipmentOrderOption[]
  owners: ShipmentOwnerOption[]
  currentUserId: string
  canAssignOwner: boolean
  canEditFreight: boolean
  scopeLabel: string
}) {
  const router = useRouter()
  const lastRefreshRef = useRef(Date.now())
  const [tab, setTab] = useState<TabKey>('all')
  const [query, setQuery] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [linkTrack, setLinkTrack] = useState<ShipmentTrackView | null>(null)
  const [numberTrack, setNumberTrack] = useState<ShipmentTrackView | null>(null)
  const [freightTracks, setFreightTracks] = useState<ShipmentTrackView[] | null>(null)
  const [freightReceivedGroup, setFreightReceivedGroup] = useState<{
    tracks: ShipmentTrackView[]
    order: ShipmentOrderOption | null
  } | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [addText, setAddText] = useState('')
  const [addNote, setAddNote] = useState('')
  const [addOrderId, setAddOrderId] = useState('')
  const [addOrderQuery, setAddOrderQuery] = useState('')
  const [shipmentTarget, setShipmentTarget] = useState<LogisticsShipmentTarget | null>(null)
  const [adding, setAdding] = useState(false)
  const [recognizing, setRecognizing] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [labelDrafts, setLabelDrafts] = useState<LabelDraft[]>([])
  const labelDraftsRef = useRef<LabelDraft[]>([])
  const imageInputRef = useRef<HTMLInputElement>(null)
  const { dragging: imageDragging, dropProps: imageDropProps } = useFileDrop({
    onFiles: (files) => {
      if (!recognizing) void handleImageFiles(files)
    },
    disabled: recognizing,
  })

  useEffect(() => {
    labelDraftsRef.current = labelDrafts
  }, [labelDrafts])

  useEffect(
    () => () => {
      for (const draft of labelDraftsRef.current) {
        URL.revokeObjectURL(draft.previewUrl)
      }
    },
    [],
  )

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

  // 同一订单的多票合并为一个展示组：客户/订单与运费成本只渲染一次，行数仍按票保留。
  const trackGroups = useMemo(() => {
    const groups: {
      key: string
      tracks: ShipmentTrackView[]
      freightTotal: number
    }[] = []
    const indexByKey = new Map<string, number>()
    for (const track of visible) {
      const key = track.order_id ? `order:${track.order_id}` : `track:${track.id}`
      const existingIndex = indexByKey.get(key)
      if (existingIndex === undefined) {
        indexByKey.set(key, groups.length)
        groups.push({
          key,
          tracks: [track],
          freightTotal: Number(track.freight_cost ?? 0),
        })
      } else {
        const group = groups[existingIndex]
        group.tracks.push(track)
        group.freightTotal += Number(track.freight_cost ?? 0)
      }
    }
    return groups
  }, [visible])

  const addSelectedOrder = useMemo(
    () => (addOrderId ? orders.find((order) => order.id === addOrderId) ?? null : null),
    [orders, addOrderId],
  )
  const addOrderMatches = useMemo(() => {
    const keyword = addOrderQuery.trim().toUpperCase()
    if (!keyword) return []
    const matched = orders.filter((order) =>
      [order.order_number, order.customer_name]
        .filter(Boolean)
        .some((field) => String(field).toUpperCase().includes(keyword)),
    )
    const own: ShipmentOrderOption[] = []
    const others: ShipmentOrderOption[] = []
    for (const order of matched) {
      if (order.salesperson_id === currentUserId) own.push(order)
      else others.push(order)
    }
    return [...own, ...others]
  }, [orders, addOrderQuery, currentUserId])

  function openAddDialog() {
    setAddOrderId('')
    setAddOrderQuery('')
    setAddOpen(true)
  }

  async function handleManualOrderLinked(track: ShipmentTrackView, orderId: string) {
    const order = orders.find((candidate) => candidate.id === orderId)
    try {
      const result = await getShipmentOrderContext(orderId)
      if (!result.ok || !result.context) return
      const ctx = result.context
      if (!canManageShipmentContext(ctx)) return
      const hasRemaining = buildShipmentItemRows(ctx).some((row) => row.remaining > 0)
      if (!hasRemaining) return
      setShipmentTarget({
        orderId,
        orderNumber: order?.order_number ?? orderId,
        trackingNumbers: [track.tracking_number],
        uploadedAtIso: track.created_at,
        salespersonName: order?.salesperson_name ?? null,
      })
    } catch {
      // 订单已关联成功；读取发货上下文失败时不阻塞额外弹窗。
    }
  }

  async function handleAdd() {
    const emptyIndex = labelDrafts.findIndex(
      (draft) => splitNumbers(draft.numbersText).length === 0,
    )
    if (emptyIndex >= 0) {
      toast.error(`第 ${emptyIndex + 1} 张面单还没有运单号，请补填或移除该图片`)
      return
    }

    const manualNumbers = splitNumbers(addText).map(normalizeNumber)
    const draftEntries = labelDrafts.map((draft) => ({
      draft,
      numbers: [...new Set(splitNumbers(draft.numbersText).map(normalizeNumber))].filter(
        Boolean,
      ),
    }))
    const numbers = [
      ...new Set([...manualNumbers, ...draftEntries.flatMap((entry) => entry.numbers)]),
    ].filter(Boolean)

    if (numbers.length === 0) {
      toast.error('请先上传面单图片或粘贴运单号')
      return
    }
    if (numbers.length > 50) {
      toast.error('一次最多录入 50 个单号')
      return
    }
    const invalid = numbers.find((number) => !/^[A-Z0-9]{6,64}$/.test(number))
    if (invalid) {
      toast.error(`单号「${invalid}」格式不对，只能包含字母和数字，长度 6-64 位`)
      return
    }

    setAdding(true)
    try {
      const supabase = createClient()
      const {
        data: { user },
      } = await supabase.auth.getUser()
      if (!user) throw new Error('登录状态已失效，请刷新后重试')

      const labelImages: {
        number: string
        path: string
        file_name: string
        mime_type: string
        size_bytes: number
      }[] = []
      const attachedKeys = new Set<string>()
      for (const entry of draftEntries) {
        const path = await uploadLabelImage(supabase, user.id, entry.draft)
        for (const number of entry.numbers) {
          const key = `${number}\n${path}`
          if (attachedKeys.has(key)) continue
          attachedKeys.add(key)
          labelImages.push({
            number,
            path,
            file_name: entry.draft.fileName,
            mime_type: entry.draft.file.type,
            size_bytes: entry.draft.file.size,
          })
        }
      }

      const formData = new FormData()
      formData.set('tracking_numbers', numbers.join('\n'))
      formData.set('note', addNote.trim())
      formData.set('label_images', JSON.stringify(labelImages))
      if (addOrderId) formData.set('order_id', addOrderId)
      const result = await addShipmentTracks(formData)
      if (!result.ok) {
        const fieldError = result.fieldErrors
          ? Object.values(result.fieldErrors).flat()[0]
          : undefined
        toast.error(result.error ?? fieldError ?? '录入失败')
        return
      }
      if (result.imageWarning) {
        // 单号已入库但原图绑定失败：保留图片草稿，便于直接重试。
        setAddText('')
        toast.warning(`${result.imageWarning}，请再点一次「录入并抓取」重试`)
        return
      }
      if (result.bindWarning) {
        toast.warning(result.bindWarning)
      } else if (addOrderId) {
        toast.success(`已录入 ${result.added?.length ?? 0} 票并绑定订单，请登记发货`)
      } else {
        toast.success(`已录入 ${result.added?.length ?? 0} 票，正在抓取货代轨迹`)
      }
      const addedTracks = result.addedTracks ?? []
      const boundOrderId = addOrderId
      const boundOrder = addSelectedOrder
      for (const draft of labelDrafts) URL.revokeObjectURL(draft.previewUrl)
      setLabelDrafts([])
      setAddText('')
      setAddNote('')
      setAddOrderId('')
      setAddOrderQuery('')
      setAddOpen(false)
      router.refresh()
      if (boundOrderId && !result.bindWarning && addedTracks.length > 0) {
        const uploadedAtIso = [...addedTracks]
          .map((track) => track.created_at)
          .sort()[0]
        setShipmentTarget({
          orderId: boundOrderId,
          orderNumber: boundOrder?.order_number ?? boundOrderId,
          trackingNumbers: addedTracks.map((track) => track.tracking_number),
          uploadedAtIso: uploadedAtIso ?? new Date().toISOString(),
          salespersonName: boundOrder?.salesperson_name ?? null,
        })
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '录入失败')
    } finally {
      setAdding(false)
    }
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

    const room = Math.max(0, MAX_LABEL_IMAGES - labelDrafts.length)
    if (room === 0) {
      toast.error(`一次最多添加 ${MAX_LABEL_IMAGES} 张面单图片`)
      return
    }
    if (files.length > 10) {
      toast.info('一次最多识别 10 张，已处理前 10 张')
    }
    const accepted = files.slice(0, Math.min(10, room))
    if (accepted.length < files.length) {
      toast.info(`最多还能添加 ${accepted.length} 张面单图片`)
    }

    setRecognizing(true)
    const created: LabelDraft[] = []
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

      let unmatched = 0
      for (const file of accepted) {
        let numbers: string[] = []
        try {
          numbers = [...new Set(await decodeTrackingNumbersFromImage(reader, file))]
        } catch {
          // 图片读取/解码失败时仍保留该图，允许人工补填单号并保存原图。
        }
        if (numbers.length === 0) unmatched += 1
        created.push({
          id: newUuid(),
          file,
          previewUrl: URL.createObjectURL(file),
          fileName: file.name || '面单图片',
          numbersText: numbers.join(' '),
        })
      }

      setLabelDrafts((current) => [...current, ...created].slice(0, MAX_LABEL_IMAGES))
      if (unmatched === accepted.length) {
        toast.info(`这 ${accepted.length} 张图片都没识别到单号，请在下方手动填写`)
      } else if (unmatched > 0) {
        toast.warning(`已识别其中 ${accepted.length - unmatched} 张，${unmatched} 张需要手动填写单号`)
      } else {
        toast.success(`已识别 ${accepted.length} 张面单，请核对单号后录入`)
      }
    } catch (err) {
      for (const draft of created) URL.revokeObjectURL(draft.previewUrl)
      toast.error(err instanceof Error ? err.message : '图片识别失败')
    } finally {
      setRecognizing(false)
    }
  }

  function removeLabelDraft(id: string) {
    setLabelDrafts((current) => {
      const target = current.find((draft) => draft.id === id)
      if (target) URL.revokeObjectURL(target.previewUrl)
      return current.filter((draft) => draft.id !== id)
    })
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
      router.refresh()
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
          <Button onClick={openAddDialog}>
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
              placeholder="搜单号 / 客户 / 收件人 / 业务"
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
            <Table containerClassName="overflow-visible">
              <TableHeader className="[&_th]:sticky [&_th]:top-0 [&_th]:z-20 [&_th]:bg-slate-100/95 [&_th]:font-semibold [&_th]:text-slate-700 [&_th]:shadow-[inset_0_-1px_0_hsl(var(--border))] [&_th]:backdrop-blur">
                <TableRow>
                  <TableHead className="w-[22%]">运单号</TableHead>
                  <TableHead>客户 / 订单</TableHead>
                  <TableHead className="w-[9%]">归属业务</TableHead>
                  <TableHead className="w-[9%]">目的地</TableHead>
                  <TableHead className="w-[11%]">运费收款</TableHead>
                  <TableHead className="w-[10%]">运费成本</TableHead>
                  <TableHead className="w-[9%]">最新状态</TableHead>
                  <TableHead>最近动态</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {trackGroups.map((group) => {
                  const lead = group.tracks.find((track) => track.customer_name) ?? group.tracks[0]
                  const leadOrder = lead.order_id
                    ? orders.find((order) => order.id === lead.order_id) ?? null
                    : null
                  const freightReceivedOverride =
                    group.tracks.find((track) => track.freight_received_override != null)
                      ?.freight_received_override ?? null
                  const orderFreightReceived =
                    leadOrder?.total_shipping_received_amount ?? null
                  const freightReceivedValue =
                    freightReceivedOverride ?? (leadOrder ? orderFreightReceived : null)
                  const expandedTrack =
                    group.tracks.find((track) => track.id === expandedId) ?? null
                  return (
                    <Fragment key={group.key}>
                      {group.tracks.map((track, index) => {
                        const expanded = expandedId === track.id
                        const carrier = track.carrier ?? detectCarrier(track.tracking_number)
                        const firstInGroup = index === 0
                        return (
                          <TableRow
                            key={track.id}
                            className="cursor-pointer"
                            onClick={() => setExpandedId(expanded ? null : track.id)}
                          >
                            <TableCell>
                              <div className="flex items-center gap-2">
                                <span className="font-medium">{track.tracking_number}</span>
                                <button
                                  type="button"
                                  aria-label="调整运单号"
                                  title="调整运单号"
                                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    setNumberTrack(track)
                                  }}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <Badge variant="outline">{carrier}</Badge>
                              </div>
                              {track.local_note ? (
                                <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                                  备注：{track.local_note}
                                </p>
                              ) : null}
                            </TableCell>
                            {firstInGroup ? (
                              <TableCell
                                rowSpan={group.tracks.length}
                                className="align-top"
                                title={
                                  group.tracks.length > 1
                                    ? `同一订单共 ${group.tracks.length} 票`
                                    : undefined
                                }
                              >
                                {lead.customer_name ? (
                                  <div className="flex items-center gap-2">
                                    <span
                                      className="h-2 w-2 rounded-full"
                                      style={{
                                        backgroundColor: lead.customer_tag_color ?? '#94a3b8',
                                      }}
                                    />
                                    {lead.customer_id ? (
                                      <Link
                                        href={`/customers/${lead.customer_id}`}
                                        className="hover:underline"
                                        onClick={(event) => event.stopPropagation()}
                                      >
                                        {lead.customer_name}
                                      </Link>
                                    ) : (
                                      <span>{lead.customer_name}</span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-muted-foreground">未关联</span>
                                )}
                                {lead.order_id ? (
                                  <Link
                                    href={`/finance/daily-orders/${lead.order_id}`}
                                    className="mt-1 block text-xs text-muted-foreground hover:underline"
                                    title="查看订单"
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    {leadOrder?.order_number ?? '查看订单'}
                                  </Link>
                                ) : null}
                                {group.tracks.length > 1 ? (
                                  <div className="mt-1 text-xs text-muted-foreground">
                                    共 {group.tracks.length} 票
                                  </div>
                                ) : null}
                              </TableCell>
                            ) : null}
                            <TableCell>
                              <div className="flex items-center gap-1.5">
                                {ownerName(track) ? (
                                  <span
                                    className="text-sm"
                                    title={track.owner?.email ?? track.creator?.email ?? undefined}
                                  >
                                    {ownerName(track)}
                                  </span>
                                ) : (
                                  <span className="text-muted-foreground">—</span>
                                )}
                                {canAssignOwner ? (
                                  <button
                                    type="button"
                                    aria-label="编辑归属业务"
                                    title="编辑归属业务"
                                    className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                    onClick={(event) => {
                                      event.stopPropagation()
                                      setExpandedId(track.id)
                                    }}
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell>
                              {track.destination_country ? (
                                <div className="flex items-center gap-1.5">
                                  <CountryFlag country={track.destination_country} />
                                  <span>{formatCountryName(track.destination_country)}</span>
                                </div>
                              ) : (
                                '—'
                              )}
                              {track.pieces ? (
                                <div className="text-xs text-muted-foreground">
                                  {track.pieces} 件
                                </div>
                              ) : null}
                            </TableCell>
                            {firstInGroup ? (
                              <TableCell
                                rowSpan={group.tracks.length}
                                className="align-top tabular-nums"
                                title={
                                  leadOrder
                                    ? freightReceivedOverride !== null
                                      ? `手动修改；订单总运费实收：${formatFreightReceived(orderFreightReceived, leadOrder.currency)}`
                                      : `自动取订单总运费实收（${leadOrder.order_number}）`
                                    : freightReceivedOverride !== null
                                      ? '未关联订单，手动填写'
                                      : undefined
                                }
                              >
                                <div className="flex items-center gap-1">
                                  <span className="font-medium">
                                    {formatFreightReceived(
                                      freightReceivedValue,
                                      leadOrder?.currency,
                                    )}
                                  </span>
                                  {canEditFreight ? (
                                    <button
                                      type="button"
                                      aria-label="修改运费收款"
                                      title="修改运费收款"
                                      className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        setFreightReceivedGroup({
                                          tracks: group.tracks,
                                          order: leadOrder,
                                        })
                                      }}
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                  ) : null}
                                </div>
                                {freightReceivedOverride !== null ? (
                                  <div className="text-xs text-muted-foreground">手动</div>
                                ) : leadOrder ? (
                                  <div className="text-xs text-muted-foreground">自动取订单</div>
                                ) : null}
                              </TableCell>
                            ) : null}
                            {firstInGroup ? (
                              <TableCell
                                rowSpan={group.tracks.length}
                                className="align-top tabular-nums"
                                title={
                                  group.tracks.length > 1
                                    ? group.tracks
                                        .map(
                                          (item) =>
                                            `${item.tracking_number}：${formatCommissionAmount(item.freight_cost)}`,
                                        )
                                        .join('\n')
                                    : undefined
                                }
                              >
                                <div className="flex items-center gap-1">
                                  <span className="font-medium">
                                    {group.freightTotal > 0
                                      ? formatCommissionAmount(group.freightTotal)
                                      : '—'}
                                  </span>
                                  {canEditFreight ? (
                                    <button
                                      type="button"
                                      aria-label="录入运费成本"
                                      title="录入运费成本"
                                      className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                      onClick={(event) => {
                                        event.stopPropagation()
                                        setFreightTracks(group.tracks)
                                      }}
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                  ) : null}
                                </div>
                                {group.tracks.length > 1 ? (
                                  <div className="text-xs text-muted-foreground">
                                    {group.tracks.length} 票合计
                                  </div>
                                ) : null}
                              </TableCell>
                            ) : null}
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
                        )
                      })}
                      {expandedTrack ? (
                        <TableRow className="bg-muted/40 hover:bg-muted/40">
                          <TableCell colSpan={9}>
                            <TrackDetail
                              track={expandedTrack}
                              orders={orders}
                              owners={owners}
                              canAssignOwner={canAssignOwner}
                              onOpenOrderPicker={() => setLinkTrack(expandedTrack)}
                            />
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
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>添加运单</DialogTitle>
            <DialogDescription>
              粘贴或拖拽面单图片（⌘V / Ctrl+V，支持多张）自动识别单号。识别结果可以逐张修改；原图会随运单一起保存。也可以手动粘贴单号。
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
                支持拖放或选择 JPG/PNG/WebP 图片，最大 20MB；原图会保存到运单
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
            {labelDrafts.length > 0 ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">
                    识别结果（可修改）
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {labelDrafts.length} 张面单
                  </span>
                </div>
                <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                  {labelDrafts.map((draft, index) => (
                    <div
                      key={draft.id}
                      className="flex items-start gap-3 rounded-md border bg-muted/20 p-2"
                    >
                      <a
                        href={draft.previewUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="查看原图"
                        className="h-16 w-16 shrink-0 overflow-hidden rounded border bg-muted"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={draft.previewUrl}
                          alt={draft.fileName}
                          className="h-full w-full object-cover"
                        />
                      </a>
                      <div className="min-w-0 flex-1 space-y-1">
                        <Input
                          value={draft.numbersText}
                          aria-label={`第 ${index + 1} 张面单的运单号`}
                          placeholder="未识别到，请手动填写运单号"
                          className={cn(
                            splitNumbers(draft.numbersText).length === 0 &&
                              'border-destructive/60',
                          )}
                          onChange={(event) => {
                            const value = event.target.value
                            setLabelDrafts((current) =>
                              current.map((item) =>
                                item.id === draft.id
                                  ? { ...item, numbersText: value }
                                  : item,
                              ),
                            )
                          }}
                        />
                        <div className="truncate text-xs text-muted-foreground">
                          {draft.fileName} · 多个单号可用空格分隔
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="移除这张面单"
                        title="移除这张面单"
                        disabled={adding}
                        onClick={() => removeLabelDraft(draft.id)}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="space-y-1">
              <label className="text-sm font-medium" htmlFor="shipment-add-numbers">
                手动粘贴单号（可选）
              </label>
              <Textarea
                id="shipment-add-numbers"
                value={addText}
                onChange={(event) => setAddText(event.target.value)}
                placeholder={'9214490411389210886174\n3850 4068 2589\nEGNZ50003278'}
                rows={4}
              />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-sm font-medium" htmlFor="shipment-add-order-query">
                  绑定订单（可选）
                </label>
                {addSelectedOrder ? (
                  <button
                    type="button"
                    className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                    disabled={adding}
                    onClick={() => {
                      setAddOrderId('')
                      setAddOrderQuery('')
                    }}
                  >
                    取消绑定
                  </button>
                ) : null}
              </div>
              {addSelectedOrder ? (
                <div className="flex items-start justify-between gap-2 rounded-md border bg-muted/30 p-2">
                  <div className="min-w-0 text-sm">
                    <div className="flex flex-wrap items-center gap-x-2">
                      <span className="font-medium">{addSelectedOrder.order_number}</span>
                      <span className="text-muted-foreground">
                        {addSelectedOrder.customer_name ?? '—'}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      归属业务将默认设为：
                      <span className="font-medium text-foreground">
                        {addSelectedOrder.salesperson_name ?? '订单业务员（未设置时保留当前归属）'}
                      </span>
                      ，录入后弹出发货界面
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <Input
                    id="shipment-add-order-query"
                    value={addOrderQuery}
                    onChange={(event) => setAddOrderQuery(event.target.value)}
                    placeholder="搜索订单号 / 客户名称"
                    disabled={adding}
                  />
                  {addOrderQuery.trim() ? (
                    <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border p-1">
                      {addOrderMatches.length === 0 ? (
                        <p className="py-4 text-center text-xs text-muted-foreground">
                          没有匹配的订单
                        </p>
                      ) : (
                        addOrderMatches.slice(0, 50).map((order) => (
                          <button
                            key={order.id}
                            type="button"
                            disabled={adding}
                            onClick={() => {
                              setAddOrderId(order.id)
                              setAddOrderQuery('')
                            }}
                            className="flex w-full items-start justify-between gap-3 rounded px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-60"
                          >
                            <span className="min-w-0">
                              <span className="flex flex-wrap items-center gap-x-2">
                                <span className="font-medium">{order.order_number}</span>
                                <span className="text-muted-foreground">
                                  {order.customer_name ?? '—'}
                                </span>
                              </span>
                              <span className="mt-0.5 block text-xs text-muted-foreground">
                                业务员：{order.salesperson_name ?? '—'}
                                {order.order_date ? ` · ${order.order_date}` : ''}
                              </span>
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      绑定订单后，归属业务默认设为该订单业务员，并在录入后弹出发货界面（全部发货 / 部分产品发货）。
                    </p>
                  )}
                </>
              )}
            </div>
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

      <OrderPickerDialog
        track={linkTrack}
        orders={orders}
        currentUserId={currentUserId}
        onClose={() => setLinkTrack(null)}
        onLinked={(track, orderId) => {
          void handleManualOrderLinked(track, orderId)
        }}
      />

      <TrackingNumberDialog
        track={numberTrack}
        onClose={() => setNumberTrack(null)}
      />

      <FreightCostDialog
        tracks={freightTracks}
        onClose={() => setFreightTracks(null)}
      />

      <FreightReceivedDialog
        group={freightReceivedGroup}
        onClose={() => setFreightReceivedGroup(null)}
      />

      <LogisticsShipmentDialog
        target={shipmentTarget}
        profileId={currentUserId}
        onClose={() => setShipmentTarget(null)}
      />
    </div>
  )
}

function TrackingNumberDialog({
  track,
  onClose,
}: {
  track: ShipmentTrackView | null
  onClose: () => void
}) {
  const router = useRouter()
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const trackId = track?.id
  const trackNumber = track?.tracking_number

  useEffect(() => {
    if (trackId) setValue(trackNumber ?? '')
  }, [trackId, trackNumber])

  const normalized = normalizeNumber(value)
  const unchanged = !track || normalized === track.tracking_number

  async function handleSave() {
    if (!track || saving) return
    if (!normalized) {
      toast.error('请输入运单号')
      return
    }
    if (!/^[A-Z0-9]{6,64}$/.test(normalized)) {
      toast.error('单号只能包含字母和数字，长度 6-64 位')
      return
    }
    if (unchanged) return

    setSaving(true)
    try {
      const result = await updateShipmentTrackNumber({
        id: track.id,
        tracking_number: normalized,
        expected_updated_at: track.updated_at,
      })
      if (!result.ok) {
        if (result.conflict) {
          toast.warning(result.error ?? '这票刚被别人修改过')
          onClose()
          router.refresh()
          return
        }
        if (result.missing) {
          toast.error(result.error ?? '这票已被删除')
          onClose()
          router.refresh()
          return
        }
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '运单号保存失败')
        return
      }
      toast.success('运单号已更新，正在按新单号重新抓取轨迹')
      onClose()
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '运单号保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={Boolean(track)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void handleSave()
          }}
        >
          <DialogHeader>
            <DialogTitle>调整运单号</DialogTitle>
            <DialogDescription>
              修改后会按新单号重新抓取轨迹；备注、面单原图、运费成本、归属业务和手动关联的订单保持不变。自动匹配的订单会按新单号重新匹配。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <label className="text-sm font-medium" htmlFor="shipment-number-edit">
              运单号
            </label>
            <Input
              id="shipment-number-edit"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder="请输入运单号"
              maxLength={80}
              autoFocus
              disabled={saving}
            />
            <p className="text-xs text-muted-foreground">
              只能包含字母和数字，长度 6-64 位；空格和短横线会自动去除并转为大写。
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              取消
            </Button>
            <Button type="submit" disabled={saving || unchanged}>
              {saving ? '保存中…' : '保存并重新抓取'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function FreightReceivedDialog({
  group,
  onClose,
}: {
  group: { tracks: ShipmentTrackView[]; order: ShipmentOrderOption | null } | null
  onClose: () => void
}) {
  const router = useRouter()
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const order = group?.order ?? null
  const override =
    group?.tracks.find((track) => track.freight_received_override != null)
      ?.freight_received_override ?? null
  const autoValue = order?.total_shipping_received_amount ?? null
  const effectiveValue = override ?? (order ? autoValue : null)
  const groupKey = group ? group.tracks.map((track) => track.id).join(',') : ''

  useEffect(() => {
    if (!group) {
      setDraft('')
      return
    }
    setDraft(effectiveValue == null ? '' : String(effectiveValue))
    // 只在打开的分组变化时重置草稿，避免保存后父组件刷新覆盖输入。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupKey])

  const parsedValue = (() => {
    const raw = draft.trim()
    if (raw === '') return 0
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  })()
  const changed =
    parsedValue != null &&
    (effectiveValue == null
      ? parsedValue !== 0
      : Math.abs(parsedValue - effectiveValue) >= 0.005)

  async function saveAmount(value: number | null, successMessage: string) {
    if (!group || group.tracks.length === 0) return
    const result = await setShipmentTrackFreightReceived(group.tracks[0].id, value)
    if (!result.ok) {
      const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
      toast.error(firstFieldError ?? result.error ?? '运费收款保存失败')
      return false
    }
    toast.success(successMessage)
    onClose()
    router.refresh()
    return true
  }

  async function handleSave() {
    if (parsedValue == null || parsedValue < 0) {
      toast.error('运费收款必须是非负数字')
      return
    }
    setSaving(true)
    try {
      // 与订单自动值一致时不保留手动覆盖，后续订单修改会继续自动同步。
      const resetToAuto =
        order != null &&
        autoValue != null &&
        Math.abs(parsedValue - autoValue) < 0.005
      await saveAmount(
        resetToAuto ? null : parsedValue,
        order
          ? resetToAuto
            ? '已恢复按订单自动取值'
            : '运费收款已保存'
          : '运费收款已保存到物流看板',
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '运费收款保存失败')
    } finally {
      setSaving(false)
    }
  }

  async function handleReset() {
    setSaving(true)
    try {
      await saveAmount(null, '已恢复按订单自动取值')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '运费收款保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={Boolean(group && group.tracks.length > 0)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>修改运费收款</DialogTitle>
          <DialogDescription>
            {order
              ? `已关联订单 ${order.order_number}，默认自动抓取该订单的总运费实收（${formatFreightReceived(autoValue, order.currency)}）。手动修改后将固定为填写值，可随时恢复自动取值。`
              : '该运单尚未关联订单，填写后仅保存在物流看板；匹配订单后可自动抓取订单里的总运费实收。'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="font-medium">
                {group?.tracks.map((track) => track.tracking_number).join(' / ')}
              </span>
              <span className="text-xs text-muted-foreground">
                {order?.order_number ?? group?.tracks[0]?.customer_name ?? '未关联订单'}
              </span>
            </div>
            <Input
              type="number"
              min={0}
              step="0.01"
              inputMode="decimal"
              value={draft}
              placeholder="未填写"
              disabled={saving}
              onChange={(event) => setDraft(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {order
                ? `订单总运费实收（${order.currency ?? '订单币种'}）：${formatFreightReceived(autoValue, order.currency)}`
                : '未关联订单时不会自动抓取；可先手动填写，匹配订单后按订单自动取值。'}
            </p>
          </div>
        </div>
        <DialogFooter>
          {override !== null && order ? (
            <Button
              variant="ghost"
              onClick={handleReset}
              disabled={saving}
              className="mr-auto"
            >
              恢复自动取值
            </Button>
          ) : null}
          <Button variant="outline" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={saving || !changed}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function FreightCostDialog({
  tracks,
  onClose,
}: {
  tracks: ShipmentTrackView[] | null
  onClose: () => void
}) {
  const router = useRouter()
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const next: Record<string, string> = {}
    for (const track of tracks ?? []) {
      next[track.id] = Number(track.freight_cost) > 0 ? String(track.freight_cost) : ''
    }
    setDrafts(next)
  }, [tracks])

  const total = (tracks ?? []).reduce((sum, track) => {
    const value = Number(drafts[track.id] || 0)
    return sum + (Number.isFinite(value) ? value : 0)
  }, 0)
  const changed = (tracks ?? []).some((track) => {
    const raw = (drafts[track.id] ?? '').trim()
    const value = raw === '' ? 0 : Number(raw)
    return Number.isFinite(value) && Math.abs(value - Number(track.freight_cost)) >= 0.005
  })

  async function handleSave() {
    if (!tracks || tracks.length === 0) return
    const rows = tracks.map((track) => {
      const raw = (drafts[track.id] ?? '').trim()
      const value = raw === '' ? 0 : Number(raw)
      return { track, value }
    })
    const invalid = rows.find(
      (row) => !Number.isFinite(row.value) || row.value < 0,
    )
    if (invalid) {
      toast.error('运费成本必须是非负数字')
      return
    }

    setSaving(true)
    try {
      for (const row of rows) {
        if (Math.abs(row.value - Number(row.track.freight_cost)) < 0.005) continue
        const result = await setShipmentTrackFreightCost(row.track.id, row.value)
        if (!result.ok) {
          const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
          toast.error(firstFieldError ?? result.error ?? '运费成本保存失败')
          return
        }
      }
      toast.success('运费成本已保存，已同步到订单提成')
      onClose()
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '运费成本保存失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={Boolean(tracks && tracks.length > 0)}
      onOpenChange={(open) => {
        if (!open && !saving) onClose()
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>录入运费成本</DialogTitle>
          <DialogDescription>
            按票填写人民币运费成本；同一订单的多票会自动合计，并写入该订单的提成运费成本。未关联订单的运单只保存在物流看板。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {(tracks ?? []).map((track) => (
            <div key={track.id} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-sm">
                <span className="font-medium">{track.tracking_number}</span>
                <span className="text-xs text-muted-foreground">
                  {track.customer_name ?? '未关联客户'}
                  {track.order_id ? '' : ' · 未关联订单'}
                </span>
              </div>
              <Input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                value={drafts[track.id] ?? ''}
                placeholder="未填写"
                disabled={saving}
                onChange={(event) => {
                  const value = event.target.value
                  setDrafts((current) => ({ ...current, [track.id]: value }))
                }}
              />
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between rounded-md bg-muted px-3 py-2 text-sm">
          <span className="text-muted-foreground">合计</span>
          <span className="font-semibold tabular-nums">
            {formatCommissionAmount(total)}
          </span>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={saving || !changed}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function TrackDetail({
  track,
  orders,
  owners,
  canAssignOwner,
  onOpenOrderPicker,
}: {
  track: ShipmentTrackView
  orders: ShipmentOrderOption[]
  owners: ShipmentOwnerOption[]
  canAssignOwner: boolean
  onOpenOrderPicker: () => void
}) {
  const router = useRouter()
  const [note, setNote] = useState(track.local_note ?? '')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [linking, setLinking] = useState(false)
  const [ownerId, setOwnerId] = useState(track.owner_id ?? track.created_by ?? '')
  const [ownerDirty, setOwnerDirty] = useState(false)
  const [ownerSaving, setOwnerSaving] = useState(false)
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({})
  const delivered = track.status === 'delivered'
  const linkedOrder = orders.find((order) => order.id === track.order_id) ?? null
  const images = useMemo<ShipmentTrackImage[]>(
    () =>
      [...(track.images ?? [])].sort((a, b) =>
        a.created_at.localeCompare(b.created_at),
      ),
    [track.images],
  )
  const imagePathsKey = images.map((image) => image.storage_path).join('\n')
  const ownerOptions = useMemo(() => {
    if (!track.owner || owners.some((owner) => owner.id === track.owner?.id)) {
      return owners
    }
    return [track.owner, ...owners]
  }, [owners, track.owner])

  useEffect(() => {
    if (!imagePathsKey) {
      setImageUrls({})
      return
    }
    let cancelled = false
    createClient()
      .storage.from(LABEL_IMAGE_BUCKET)
      .createSignedUrls(imagePathsKey.split('\n'), 60 * 60)
      .then(({ data }) => {
        if (cancelled || !data) return
        const next: Record<string, string> = {}
        for (const entry of data) {
          if (entry.path && entry.signedUrl) next[entry.path] = entry.signedUrl
        }
        setImageUrls(next)
      })
    return () => {
      cancelled = true
    }
  }, [imagePathsKey])
  async function handleRestoreAuto() {
    setLinking(true)
    try {
      const result = await setShipmentTrackOrder(track.id, null)
      if (!result.ok) {
        toast.error(result.error ?? '恢复自动匹配失败')
        return
      }
      toast.success('已恢复自动匹配')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '恢复自动匹配失败')
    } finally {
      setLinking(false)
    }
  }

  useEffect(() => {
    if (!dirty) setNote(track.local_note ?? '')
  }, [track.local_note, dirty])

  useEffect(() => {
    if (!ownerDirty) setOwnerId(track.owner_id ?? track.created_by ?? '')
  }, [track.owner_id, track.created_by, ownerDirty])

  async function handleSaveOwner() {
    if (!ownerId || ownerId === (track.owner_id ?? track.created_by ?? '')) return
    setOwnerSaving(true)
    try {
      const result = await setShipmentTrackOwner(track.id, ownerId)
      if (!result.ok) {
        toast.error(result.error ?? '转派失败')
        return
      }
      setOwnerDirty(false)
      toast.success('归属业务已更新')
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '转派失败')
    } finally {
      setOwnerSaving(false)
    }
  }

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
      router.refresh()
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
      router.refresh()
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
          <div className="text-sm font-medium">归属业务</div>
          {canAssignOwner ? (
            <div className="flex items-center gap-2">
              <Select
                value={ownerId || undefined}
                onValueChange={(value) => {
                  setOwnerId(value)
                  setOwnerDirty(true)
                }}
                disabled={ownerSaving}
              >
                <SelectTrigger className="h-9 flex-1">
                  <SelectValue placeholder="请选择归属业务" />
                </SelectTrigger>
                <SelectContent>
                  {ownerOptions.map((owner) => (
                    <SelectItem key={owner.id} value={owner.id}>
                      {owner.chinese_name || owner.full_name || owner.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                onClick={handleSaveOwner}
                disabled={
                  ownerSaving ||
                  !ownerDirty ||
                  !ownerId ||
                  ownerId === (track.owner_id ?? track.created_by ?? '')
                }
              >
                {ownerSaving ? '保存中…' : '保存'}
              </Button>
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">
              {ownerName(track) ?? '未指定'}
            </div>
          )}
          {creatorName(track) && creatorName(track) !== ownerName(track) ? (
            <div className="text-xs text-muted-foreground">
              录入人：{creatorName(track)}
            </div>
          ) : null}
        </div>
        {images.length > 0 ? (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium">面单原图</div>
              <span className="text-xs text-muted-foreground">
                {images.length} 张
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {images.map((image) => (
                <div key={image.id} className="w-20">
                  <ImagePreview
                    src={imageUrls[image.storage_path] ?? null}
                    rawSrc
                    alt={image.file_name ?? '面单原图'}
                    size="h-20 w-20"
                    sizes="80px"
                    fallback={
                      <span className="text-[10px] text-muted-foreground">
                        加载中
                      </span>
                    }
                  />
                  <div
                    className="mt-1 truncate text-[11px] text-muted-foreground"
                    title={image.file_name ?? '面单原图'}
                  >
                    {image.file_name ?? '面单原图'}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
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
              type="button"
              size="sm"
              variant="outline"
              onClick={onOpenOrderPicker}
              disabled={linking}
            >
              <Link2 className="h-4 w-4" />
              {track.order_id ? '改关联订单' : '手动关联订单'}
            </Button>
            {track.link_source === 'manual' ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={handleRestoreAuto}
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

      </div>
    </div>
  )
}

/**
 * 订单选择器提到看板根节点渲染，避免嵌在展开行/表格内部时弹层被行点击或
 * 布局裁切吞掉；选定后显式 router.refresh()，让关联结果立刻反映到详情。
 */
function OrderPickerDialog({
  track,
  orders,
  currentUserId,
  onClose,
  onLinked,
}: {
  track: ShipmentTrackView | null
  orders: ShipmentOrderOption[]
  currentUserId: string
  onClose: () => void
  onLinked?: (track: ShipmentTrackView, orderId: string) => void
}) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [linking, setLinking] = useState(false)

  useEffect(() => {
    setQuery('')
  }, [track?.id])

  const options = useMemo(() => {
    const keyword = query.trim().toUpperCase()
    const filtered = keyword
      ? orders.filter((order) =>
          [order.order_number, order.customer_name]
            .filter(Boolean)
            .some((field) => String(field).toUpperCase().includes(keyword)),
        )
      : orders
    const own: ShipmentOrderOption[] = []
    const others: ShipmentOrderOption[] = []
    for (const order of filtered) {
      if (order.salesperson_id === currentUserId) own.push(order)
      else others.push(order)
    }
    return [...own, ...others]
  }, [orders, query, currentUserId])

  async function handleLink(orderId: string) {
    if (!track) return
    setLinking(true)
    try {
      const result = await setShipmentTrackOrder(track.id, orderId)
      if (!result.ok) {
        toast.error(result.error ?? '关联失败')
        return
      }
      toast.success('已手动关联订单，归属业务已默认设为该订单业务员')
      onLinked?.(track, orderId)
      onClose()
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '关联失败')
    } finally {
      setLinking(false)
    }
  }

  return (
    <Dialog
      open={Boolean(track)}
      onOpenChange={(open) => {
        if (!open && !linking) onClose()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>选择关联订单</DialogTitle>
          <DialogDescription>
            自己的订单优先显示。选定后这一票固定关联该订单，不再参与自动匹配，随时可以恢复。
            {track ? ` 当前运单：${track.tracking_number}` : ''}
          </DialogDescription>
        </DialogHeader>
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索订单号 / 客户"
          autoFocus
        />
        <div className="max-h-80 space-y-1 overflow-y-auto">
          {options.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              没有匹配的订单
            </p>
          ) : (
            options.slice(0, 100).map((order) => (
              <button
                key={order.id}
                type="button"
                disabled={linking}
                onClick={() => handleLink(order.id)}
                className="flex w-full items-start justify-between gap-3 rounded-md border px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-60"
              >
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-x-2">
                    <span className="font-medium">{order.order_number}</span>
                    {order.salesperson_id === currentUserId ? (
                      <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                        我的
                      </span>
                    ) : null}
                    <span className="text-muted-foreground">
                      {order.customer_name ?? '—'}
                    </span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CountryFlag country={order.country} />
                    <span className="truncate">{formatCountryName(order.country)}</span>
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-medium tabular-nums">
                    {order.total_amount != null
                      ? formatDailyMoney(order.total_amount, (order.currency ?? 'USD') as CurrencyCode)
                      : '—'}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {linking ? '关联中…' : order.order_date ?? ''}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
