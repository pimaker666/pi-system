'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, RefreshCw, Target, X } from 'lucide-react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { buttonVariants } from '@/components/ui/button'
import {
  getBusinessPerformanceTargets,
  getBusinessPerformanceTargetSuggestion,
  saveBusinessPerformanceTargets,
} from '@/lib/actions/performance-targets'
import {
  calculateTargetCompletion,
  formatTargetPercent,
  parseBusinessTargetPeriodKey,
} from '@/lib/business-performance-targets'
import { cn } from '@/lib/utils'
import type { BusinessPerformanceTargetRow, BusinessTargetPeriodType } from '@/types'

interface PerformanceTargetSettingsProps {
  /** 仅管理员 / 财务渲染设置入口；其他角色只读。 */
  canEdit: boolean
  /** 服务端提供的当前月份键，避免服务端 / 客户端时区差异。 */
  defaultPeriodKey: string
  /** 从链接 ?targetMonth=YYYY-MM 进入时自动打开并定位到该月。 */
  initialMonthKey?: string
  autoOpen?: boolean
}

const PERIOD_TABS: Array<{ type: BusinessTargetPeriodType; label: string }> = [
  { type: 'month', label: '月度目标' },
  { type: 'quarter', label: '季度目标' },
  { type: 'year', label: '年度目标' },
]

const ROLE_LABELS: Record<string, string> = {
  admin: '管理员',
  supervisor: '业务主管',
  sales: '业务员',
  finance: '财务',
  operations: '运营',
}

const AVATAR_TONES = [
  { background: '#e8efff', color: '#1d4ed8' },
  { background: '#e6f7ee', color: '#15803d' },
  { background: '#f3e8ff', color: '#7e22ce' },
  { background: '#fff1e6', color: '#c2410c' },
  { background: '#e6f6fb', color: '#0e7490' },
]

const PERIOD_COPY: Record<
  BusinessTargetPeriodType,
  {
    title: string
    description: string
    hint: string
    selectorLabel: string
    actualLabel: string
    targetLabel: string
    helperLabel: string
    helperMode: 'copyPrevious' | 'sumSubperiods'
    totalLabel: string
    rateLabel: string
    noteSuffix: string
  }
> = {
  month: {
    title: '设置月度业绩目标',
    description: '按自然月维护每位业务员的目标；公司目标 = 全部业务员目标合计',
    hint: '当前：按自然月设置',
    selectorLabel: '目标月份',
    actualLabel: '本月订单额',
    targetLabel: '月度目标（¥）',
    helperLabel: '沿用上月目标',
    helperMode: 'copyPrevious',
    totalLabel: '目标合计',
    rateLabel: '团队当前完成率',
    noteSuffix: '业务员端只读',
  },
  quarter: {
    title: '设置季度业绩目标',
    description: '按自然季度维护每位业务员的目标；季度目标与月度、年度目标独立保存',
    hint: '当前：按自然季度设置',
    selectorLabel: '目标季度',
    actualLabel: '季度累计订单额',
    targetLabel: '季度目标（¥）',
    helperLabel: '按季度内月度目标合计填入',
    helperMode: 'sumSubperiods',
    totalLabel: '季度目标合计',
    rateLabel: '团队季度完成率',
    noteSuffix: '季度累计口径',
  },
  year: {
    title: '设置年度业绩目标',
    description: '按自然年维护每位业务员的目标；年度目标与月度、季度目标独立保存',
    hint: '当前：按自然年设置',
    selectorLabel: '目标年份',
    actualLabel: '年度累计订单额',
    targetLabel: '年度目标（¥）',
    helperLabel: '按月度目标合计填入',
    helperMode: 'sumSubperiods',
    totalLabel: '年度目标合计',
    rateLabel: '团队年度完成率',
    noteSuffix: '年度累计口径',
  },
}

interface SelectionState {
  year: number
  month: number
  quarter: number
}

function buildPeriodKey(type: BusinessTargetPeriodType, selection: SelectionState) {
  if (type === 'month') {
    return `${selection.year}-${String(selection.month).padStart(2, '0')}`
  }
  if (type === 'quarter') return `${selection.year}-Q${selection.quarter}`
  return String(selection.year)
}

function readSelectionFromMonthKey(monthKey: string): SelectionState {
  const parsed = parseBusinessTargetPeriodKey('month', monthKey)
  if (!parsed || !parsed.month) {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() + 1, quarter: 1 }
  }
  return {
    year: parsed.year,
    month: parsed.month,
    quarter: Math.ceil(parsed.month / 3),
  }
}

function formatWholeCny(value: number) {
  const safe = Number.isFinite(value) ? Math.round(value) : 0
  return `¥${safe.toLocaleString('en-US')}`
}

function draftsFromRows(rows: BusinessPerformanceTargetRow[]) {
  const drafts: Record<string, string> = {}
  for (const row of rows) {
    drafts[row.salesperson_id] =
      row.target_amount_cny > 0 ? String(Math.round(row.target_amount_cny * 100) / 100) : ''
  }
  return drafts
}

function normalizeDraftForStorage(raw: string | undefined) {
  const text = (raw ?? '').trim()
  if (!text) return '0'
  const value = Number(text)
  if (!Number.isFinite(value)) return `invalid:${text}`
  return value.toFixed(2)
}

function draftsSignature(rows: BusinessPerformanceTargetRow[], drafts: Record<string, string>) {
  return rows
    .map((row) => `${row.salesperson_id}:${normalizeDraftForStorage(drafts[row.salesperson_id])}`)
    .join('|')
}

function parseDraftAmount(raw: string): { value: number; error?: string } {
  const text = (raw ?? '').trim()
  if (!text) return { value: 0 }
  if (!/^\d+(\.\d{0,2})?$/.test(text)) {
    return { value: Number.NaN, error: '金额格式无效（最多两位小数）' }
  }
  const value = Number(text)
  if (!Number.isFinite(value)) return { value: Number.NaN, error: '金额格式无效' }
  if (value < 0) return { value: Number.NaN, error: '目标金额不能为负数' }
  if (value > 999999999999) return { value: Number.NaN, error: '目标金额超出允许范围' }
  return { value }
}

function sanitizeDraftInput(raw: string) {
  let cleaned = raw.replace(/[^\d.]/g, '')
  if (cleaned.startsWith('.')) cleaned = `0${cleaned}`
  const firstDot = cleaned.indexOf('.')
  if (firstDot >= 0) {
    cleaned =
      cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '')
  }
  const [rawInt, rawDec] = cleaned.split('.')
  const normalizedInt = (rawInt ?? '').replace(/^0+(?=\d)/, '').slice(0, 12)
  if (cleaned.includes('.')) {
    return `${normalizedInt}.${(rawDec ?? '').slice(0, 2)}`
  }
  return rawInt ? normalizedInt : ''
}

function formatDraftForDisplay(raw: string) {
  if (!raw) return ''
  const [intPartRaw, decPart] = raw.split('.')
  const intPart = intPartRaw ?? ''
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (raw.includes('.')) return `${grouped}.${decPart ?? ''}`
  return grouped
}

export function PerformanceTargetSettings({
  canEdit,
  defaultPeriodKey,
  initialMonthKey,
  autoOpen = false,
}: PerformanceTargetSettingsProps) {
  const router = useRouter()
  const fallbackMonthKey = parseBusinessTargetPeriodKey('month', defaultPeriodKey)
    ? defaultPeriodKey
    : `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
  const targetMonthKey =
    initialMonthKey && parseBusinessTargetPeriodKey('month', initialMonthKey)
      ? initialMonthKey
      : fallbackMonthKey

  const initialSelection = useMemo(() => readSelectionFromMonthKey(targetMonthKey), [targetMonthKey])

  const [open, setOpen] = useState(autoOpen && canEdit)
  const [periodType, setPeriodType] = useState<BusinessTargetPeriodType>('month')
  const [selection, setSelection] = useState<SelectionState>(initialSelection)
  const [rows, setRows] = useState<BusinessPerformanceTargetRow[]>([])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [baselineSignature, setBaselineSignature] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [attemptedSave, setAttemptedSave] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const requestIdRef = useRef(0)
  const pendingActionRef = useRef<(() => void) | null>(null)

  const periodKey = buildPeriodKey(periodType, selection)
  const copy = PERIOD_COPY[periodType]
  const currentSignature = useMemo(() => draftsSignature(rows, drafts), [rows, drafts])
  const dirty = !loading && currentSignature !== baselineSignature

  const yearOptions = useMemo(() => {
    const now = new Date().getFullYear()
    const years = new Set<number>()
    for (let year = now - 5; year <= now + 2; year += 1) years.add(year)
    years.add(selection.year)
    return [...years].sort((a, b) => b - a)
  }, [selection.year])

  const loadTargets = useCallback(
    async (type: BusinessTargetPeriodType, key: string) => {
      const requestId = requestIdRef.current + 1
      requestIdRef.current = requestId
      setLoading(true)
      setError(null)
      setSaveError(null)
      setRows([])
      setDrafts({})
      setBaselineSignature('')
      setFocusedId(null)
      setAttemptedSave(false)
      try {
        const result = await getBusinessPerformanceTargets({
          periodType: type,
          periodKey: key,
        })
        if (requestIdRef.current !== requestId) return
        if (!result.ok || !result.rows) {
          setError(result.error || '读取业绩目标失败')
          setLoading(false)
          return
        }
        setRows(result.rows)
        const nextDrafts = draftsFromRows(result.rows)
        setDrafts(nextDrafts)
        setBaselineSignature(draftsSignature(result.rows, nextDrafts))
        setLoading(false)
      } catch (loadError) {
        if (requestIdRef.current !== requestId) return
        setError(loadError instanceof Error ? loadError.message : '读取业绩目标失败')
        setLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    if (!open) return
    void loadTargets(periodType, periodKey)
  }, [open, periodType, periodKey, loadTargets])

  const requestClose = useCallback(() => {
    if (loading) {
      setOpen(false)
      return
    }
    if (!dirty) {
      setOpen(false)
      return
    }
    pendingActionRef.current = () => setOpen(false)
    setConfirmOpen(true)
  }, [dirty, loading])

  const guardDirty = useCallback(
    (action: () => void) => {
      if (!dirty || loading) {
        action()
        return
      }
      pendingActionRef.current = action
      setConfirmOpen(true)
    },
    [dirty, loading],
  )

  const handleTabChange = (nextType: BusinessTargetPeriodType) => {
    if (nextType === periodType) return
    guardDirty(() => {
      setPeriodType(nextType)
    })
  }

  const handleSelectionChange = (patch: Partial<SelectionState>) => {
    guardDirty(() => {
      setSelection((previous) => ({ ...previous, ...patch }))
    })
  }

  const handleDraftChange = (salespersonId: string, raw: string) => {
    setDrafts((previous) => ({
      ...previous,
      [salespersonId]: sanitizeDraftInput(raw),
    }))
    if (attemptedSave) setSaveError(null)
  }

  const handleDraftBlur = (salespersonId: string) => {
    setFocusedId((current) => (current === salespersonId ? null : current))
    setDrafts((previous) => {
      const raw = previous[salespersonId] ?? ''
      const parsed = parseDraftAmount(raw)
      if (parsed.error) return previous
      const nextRaw =
        parsed.value > 0 ? String(Math.round(parsed.value * 100) / 100) : ''
      if (nextRaw === raw) return previous
      return { ...previous, [salespersonId]: nextRaw }
    })
  }

  const handleSuggestion = async () => {
    if (suggesting || saving || loading) return
    setSuggesting(true)
    try {
      const result = await getBusinessPerformanceTargetSuggestion({
        periodType,
        periodKey,
        mode: copy.helperMode,
      })
      if (!result.ok) {
        toast.error(result.error || '读取建议目标失败')
        return
      }
      const suggestionRows = result.rows ?? []
      if (suggestionRows.length === 0) {
        toast.info(
          periodType === 'month'
            ? '上月没有可沿用的目标'
            : '所选周期内尚未设置月度目标',
        )
        return
      }
      const suggestionMap = new Map(
        suggestionRows.map((row) => [row.salesperson_id, row.target_amount_cny]),
      )
      setDrafts((previous) => {
        const next = { ...previous }
        for (const row of rows) {
          const suggested = suggestionMap.get(row.salesperson_id) ?? 0
          next[row.salesperson_id] =
            suggested > 0 ? String(Math.round(suggested * 100) / 100) : ''
        }
        return next
      })
      setAttemptedSave(false)
      setSaveError(null)
      toast.success(`已填入建议目标，点击「保存目标」后生效`)
    } catch (suggestionError) {
      toast.error(suggestionError instanceof Error ? suggestionError.message : '读取建议目标失败')
    } finally {
      setSuggesting(false)
    }
  }

  const parsedDrafts = useMemo(() => {
    const map: Record<string, { value: number; error?: string }> = {}
    for (const row of rows) {
      map[row.salesperson_id] = parseDraftAmount(drafts[row.salesperson_id] ?? '')
    }
    return map
  }, [drafts, rows])

  const totals = useMemo(() => {
    let target = 0
    let actual = 0
    let configured = 0
    let achieved = 0
    for (const row of rows) {
      const parsed = parsedDrafts[row.salesperson_id]
      const draftTarget = parsed && !parsed.error ? parsed.value : 0
      target += draftTarget
      actual += row.actual_amount_cny
      if (draftTarget > 0) {
        configured += 1
        if (row.actual_amount_cny >= draftTarget) achieved += 1
      }
    }
    const completion =
      target > 0
        ? { percent: (actual / target) * 100, achieved, configured }
        : { percent: null, achieved: 0, configured }
    return { target, actual, configured, completion }
  }, [parsedDrafts, rows])

  const handleSave = async () => {
    if (saving || loading || suggesting) return
    setAttemptedSave(true)
    setSaveError(null)
    if (rows.length === 0) {
      toast.info('当前没有可设置目标的业务员')
      return
    }
    const invalidRow = rows.find((row) => parsedDrafts[row.salesperson_id]?.error)
    if (invalidRow) {
      const message = parsedDrafts[invalidRow.salesperson_id]?.error || '目标金额格式无效'
      setSaveError(`${invalidRow.salesperson_name}：${message}`)
      toast.error(`${invalidRow.salesperson_name}：${message}`)
      return
    }
    const entries = rows.map((row) => ({
      salespersonId: row.salesperson_id,
      targetAmountCny: parsedDrafts[row.salesperson_id]?.value ?? 0,
    }))
    setSaving(true)
    try {
      const result = await saveBusinessPerformanceTargets({
        periodType,
        periodKey,
        entries,
      })
      if (!result.ok) {
        const message = result.error || '保存业绩目标失败'
        setSaveError(message)
        toast.error(message)
        return
      }
      const saved = result.saved ?? 0
      const deleted = result.deleted ?? 0
      toast.success(
        deleted > 0
          ? `已保存 ${saved} 条目标，清除 ${deleted} 条目标`
          : `已保存 ${saved} 条目标`,
      )
      setBaselineSignature(currentSignature)
      setOpen(false)
      router.refresh()
    } catch (saveException) {
      const message = saveException instanceof Error ? saveException.message : '保存业绩目标失败'
      setSaveError(message)
      toast.error(message)
    } finally {
      setSaving(false)
    }
  }

  if (!canEdit) return null

  const columnCount = 5

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-foreground shadow-[0_4px_12px_rgb(29_78_216/0.22)] transition-colors hover:bg-primary/90"
      >
        <Target className="h-4 w-4" />
        设置目标
      </button>

      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (nextOpen) setOpen(true)
          else requestClose()
        }}
      >
        <DialogContent className="w-[calc(100vw-24px)] max-w-[1120px] gap-0 overflow-hidden rounded-2xl border border-[#e3e9f2] bg-white p-0 shadow-2xl [&>button]:hidden max-h-[92vh]">
          <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-5 py-[18px] sm:px-[22px]">
            <div className="flex min-w-0 items-center gap-[11px]">
              <span className="inline-flex h-9 w-9 flex-none items-center justify-center rounded-[10px] bg-[#eff5ff] text-[#1d4ed8]">
                <Target className="h-[19px] w-[19px]" />
              </span>
              <div className="min-w-0">
                <DialogTitle className="text-base font-semibold leading-snug tracking-tight text-slate-900">
                  {copy.title}
                </DialogTitle>
                <DialogDescription className="mt-0.5 text-[11.5px] leading-snug text-slate-500">
                  {copy.description}
                </DialogDescription>
              </div>
            </div>
            <button
              type="button"
              onClick={requestClose}
              aria-label="关闭设置目标弹窗"
              className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border border-slate-100 bg-slate-50 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 sm:px-[22px]">
            <div className="my-[11px] inline-flex gap-0.5 rounded-[10px] bg-slate-100 p-[3px]">
              {PERIOD_TABS.map((tab) => {
                const active = tab.type === periodType
                return (
                  <button
                    key={tab.type}
                    type="button"
                    onClick={() => handleTabChange(tab.type)}
                    className={cn(
                      'whitespace-nowrap rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors',
                      active
                        ? 'bg-white text-[#1d4ed8] shadow-[0_1px_2px_rgb(15_23_42/0.08)]'
                        : 'text-slate-500 hover:text-slate-700',
                    )}
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>
            <span className="text-[11.5px] text-slate-400">{copy.hint}</span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-[#fbfcfe] px-5 py-3.5 sm:px-[22px]">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-xs font-semibold text-slate-600">{copy.selectorLabel}</span>
              <select
                aria-label="目标年份"
                value={selection.year}
                disabled={loading || saving}
                onChange={(event) =>
                  handleSelectionChange({ year: Number(event.target.value) })
                }
                className="h-[34px] rounded-lg border border-[#dbe3ee] bg-white px-3 text-xs font-semibold text-slate-900 outline-none focus:border-[#1d4ed8] disabled:opacity-60"
              >
                {yearOptions.map((year) => (
                  <option key={year} value={year}>
                    {year} 年
                  </option>
                ))}
              </select>
              {periodType === 'month' ? (
                <select
                  aria-label="目标月份"
                  value={selection.month}
                  disabled={loading || saving}
                  onChange={(event) =>
                    handleSelectionChange({ month: Number(event.target.value) })
                  }
                  className="h-[34px] rounded-lg border border-[#dbe3ee] bg-white px-3 text-xs font-semibold text-slate-900 outline-none focus:border-[#1d4ed8] disabled:opacity-60"
                >
                  {Array.from({ length: 12 }, (_, index) => index + 1).map((month) => (
                    <option key={month} value={month}>
                      {month} 月
                    </option>
                  ))}
                </select>
              ) : null}
              {periodType === 'quarter' ? (
                <select
                  aria-label="目标季度"
                  value={selection.quarter}
                  disabled={loading || saving}
                  onChange={(event) =>
                    handleSelectionChange({ quarter: Number(event.target.value) })
                  }
                  className="h-[34px] rounded-lg border border-[#dbe3ee] bg-white px-3 text-xs font-semibold text-slate-900 outline-none focus:border-[#1d4ed8] disabled:opacity-60"
                >
                  {[1, 2, 3, 4].map((quarter) => (
                    <option key={quarter} value={quarter}>
                      第 {quarter} 季度
                    </option>
                  ))}
                </select>
              ) : null}
              <button
                type="button"
                onClick={handleSuggestion}
                disabled={loading || saving || suggesting || rows.length === 0}
                className="inline-flex h-[34px] items-center gap-1.5 rounded-lg border border-[#dbe3ee] bg-[#f8fafc] px-3.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {suggesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {copy.helperLabel}
              </button>
            </div>
            <span className="text-[11.5px] text-slate-500">
              已设置 <b className="font-bold text-[#15803d]">{totals.configured} / {rows.length}</b>{' '}
              人 · {copy.noteSuffix}
            </span>
          </div>

          <div className="max-h-[52vh] overflow-auto px-5 pt-1 sm:px-[22px]">
            {error ? (
              <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
                <p className="text-sm text-destructive">{error}</p>
                <button
                  type="button"
                  onClick={() => void loadTargets(periodType, periodKey)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重新加载
                </button>
              </div>
            ) : (
              <table className="w-full min-w-[760px] table-fixed border-collapse">
                <colgroup>
                  <col className="w-[23%]" />
                  <col className="w-[17%]" />
                  <col className="w-[22%]" />
                  <col className="w-[24%]" />
                  <col className="w-[14%]" />
                </colgroup>
                <thead>
                  <tr>
                    <th className="whitespace-nowrap border-b border-slate-100 px-2 py-2.5 text-left text-[11px] font-semibold text-slate-400 first:pl-0">
                      业务员
                    </th>
                    <th className="whitespace-nowrap border-b border-slate-100 px-2 py-2.5 text-left text-[11px] font-semibold text-slate-400">
                      {copy.actualLabel}
                    </th>
                    <th className="whitespace-nowrap border-b border-slate-100 px-2 py-2.5 text-left text-[11px] font-semibold text-slate-400">
                      {copy.targetLabel}
                    </th>
                    <th className="whitespace-nowrap border-b border-slate-100 px-2 py-2.5 text-left text-[11px] font-semibold text-slate-400">
                      完成进度
                    </th>
                    <th className="whitespace-nowrap border-b border-slate-100 py-2.5 pl-2 pr-0 text-right text-[11px] font-semibold text-slate-400">
                      状态
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    Array.from({ length: 4 }, (_, index) => (
                      <tr key={`skeleton-${index}`}>
                        <td colSpan={columnCount} className="px-2 py-3 first:pl-0">
                          <div className="h-9 animate-pulse rounded-lg bg-slate-100" />
                        </td>
                      </tr>
                    ))
                  ) : rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={columnCount}
                        className="px-0 py-10 text-center text-sm text-slate-500"
                      >
                        当前范围内没有可设置目标的业务员
                      </td>
                    </tr>
                  ) : (
                    rows.map((row, index) => {
                      const draftRaw = drafts[row.salesperson_id] ?? ''
                      const parsed = parsedDrafts[row.salesperson_id] ?? { value: 0 }
                      const invalid = Boolean(parsed.error) && (attemptedSave || focusedId !== row.salesperson_id)
                      const targetValue = !parsed.error ? parsed.value : 0
                      const completion = calculateTargetCompletion(
                        row.actual_amount_cny,
                        targetValue,
                      )
                      const percentText = completion.hasTarget
                        ? formatTargetPercent(completion.percent)
                        : '—'
                      const avatarTone = AVATAR_TONES[index % AVATAR_TONES.length]
                      const roleLabel = ROLE_LABELS[row.salesperson_role] || '业务员'
                      return (
                        <tr key={row.salesperson_id} className="[&:last-child>td]:border-b-0">
                          <td className="border-b border-slate-50 px-2 py-2.5 align-middle first:pl-0">
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span
                                className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-full text-[11.5px] font-bold"
                                style={{
                                  backgroundColor: avatarTone.background,
                                  color: avatarTone.color,
                                }}
                              >
                                {row.salesperson_name.trim().charAt(0) || '?'}
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-[12.5px] font-semibold leading-tight text-slate-900">
                                  {row.salesperson_name || '未命名'}
                                </div>
                                <div className="mt-px text-[10.5px] text-slate-400">
                                  {roleLabel}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td
                            className="border-b border-slate-50 px-2 py-2.5 align-middle"
                            title={`¥${row.actual_amount_cny.toLocaleString('zh-CN', {
                              maximumFractionDigits: 2,
                            })} · ${row.order_count} 笔订单`}
                          >
                            <span className="whitespace-nowrap text-[12.5px] font-semibold tabular-nums text-slate-700">
                              {formatWholeCny(row.actual_amount_cny)}
                            </span>
                          </td>
                          <td className="border-b border-slate-50 px-2 py-2.5 align-middle">
                            <div
                              className={cn(
                                'flex h-[34px] max-w-[190px] items-center gap-1.5 rounded-lg border bg-white px-2.5 shadow-[0_1px_2px_rgb(15_23_42/0.03)]',
                                invalid
                                  ? 'border-destructive focus-within:ring-destructive/10'
                                  : 'border-[#cbd8ea] focus-within:border-[#1d4ed8] focus-within:ring-[3px] focus-within:ring-[#1d4ed8]/10',
                              )}
                            >
                              <span className="flex-none text-[11.5px] text-slate-400">¥</span>
                              <input
                                type="text"
                                inputMode="decimal"
                                autoComplete="off"
                                aria-label={`${row.salesperson_name} ${copy.targetLabel}`}
                                aria-invalid={invalid}
                                value={
                                  focusedId === row.salesperson_id
                                    ? draftRaw
                                    : formatDraftForDisplay(draftRaw)
                                }
                                placeholder="0"
                                onFocus={() => setFocusedId(row.salesperson_id)}
                                onChange={(event) =>
                                  handleDraftChange(row.salesperson_id, event.target.value)
                                }
                                onBlur={() => handleDraftBlur(row.salesperson_id)}
                                className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[12.5px] font-semibold tabular-nums text-slate-900 outline-none placeholder:text-slate-300"
                              />
                            </div>
                            {invalid && parsed.error ? (
                              <p className="mt-1 text-[10.5px] text-destructive">{parsed.error}</p>
                            ) : null}
                          </td>
                          <td className="border-b border-slate-50 px-2 py-2.5 align-middle">
                            <div className="flex items-center gap-2">
                              <span className="h-1.5 min-w-[52px] flex-1 overflow-hidden rounded-full bg-[#e8eef8]">
                                <span
                                  className={cn(
                                    'block h-full rounded-full',
                                    completion.achieved
                                      ? 'bg-gradient-to-r from-[#4ade80] to-[#16a34a]'
                                      : 'bg-gradient-to-r from-[#7aa2f2] to-[#1d4ed8]',
                                  )}
                                  style={{ width: `${completion.barPercent}%` }}
                                />
                              </span>
                              <b
                                className="w-[52px] flex-none text-right text-[11.5px] font-bold tabular-nums text-slate-700"
                                title={
                                  completion.hasTarget && completion.percent !== null
                                    ? `${completion.percent.toFixed(2)}%`
                                    : undefined
                                }
                              >
                                {percentText}
                              </b>
                            </div>
                          </td>
                          <td className="border-b border-slate-50 py-2.5 pl-2 pr-0 text-right align-middle">
                            {!completion.hasTarget ? (
                              <span className="inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full bg-slate-100 px-2 text-[10.5px] font-bold text-slate-500">
                                <i className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                                未设置
                              </span>
                            ) : completion.achieved ? (
                              <span className="inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full bg-[#eaf8ef] px-2 text-[10.5px] font-bold text-[#15803d]">
                                <i className="h-1.5 w-1.5 rounded-full bg-[#16a34a]" />
                                已达标
                              </span>
                            ) : (
                              <span className="inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full bg-[#eff5ff] px-2 text-[10.5px] font-bold text-[#1d4ed8]">
                                <i className="h-1.5 w-1.5 rounded-full bg-[#1d4ed8]" />
                                进行中
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 bg-[#fbfcfe] px-5 py-[15px] sm:px-[22px]">
            <div className="flex flex-wrap items-baseline gap-3">
              <span className="text-xs text-slate-500">
                {copy.totalLabel}
                <b className="mt-0.5 block text-[10.5px] font-medium text-slate-400">
                  {rows.length} 位业务员
                </b>
              </span>
              <span className="text-lg font-bold tracking-tight tabular-nums text-slate-900">
                {formatWholeCny(totals.target)}
              </span>
              <span className="border-l border-slate-200 pl-3 text-[11.5px] text-slate-500">
                {totals.target > 0 && totals.completion.percent !== null ? (
                  <>
                    {copy.rateLabel}{' '}
                    <b className="font-bold text-[#1d4ed8]">
                      {formatTargetPercent(totals.completion.percent)}
                    </b>
                    （{formatWholeCny(totals.actual)} / {formatWholeCny(totals.target)}）
                  </>
                ) : (
                  '尚未设置目标'
                )}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              {saveError ? (
                <span className="text-[11.5px] text-destructive">{saveError}</span>
              ) : null}
              <button
                type="button"
                onClick={requestClose}
                disabled={saving}
                className="inline-flex h-[34px] items-center justify-center rounded-lg border border-[#dbe3ee] bg-white px-3.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || loading || suggesting || rows.length === 0}
                className="inline-flex h-[34px] items-center justify-center gap-1.5 rounded-lg bg-[#1d4ed8] px-4 text-xs font-semibold text-white shadow-[0_4px_12px_rgb(29_78_216/0.22)] transition-colors hover:bg-[#1e40af] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                保存目标
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(nextOpen) => {
          setConfirmOpen(nextOpen)
          if (!nextOpen) pendingActionRef.current = null
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>放弃未保存的目标修改？</AlertDialogTitle>
            <AlertDialogDescription>
              当前周期有尚未保存的目标调整，继续操作将丢失这些修改。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                pendingActionRef.current = null
              }}
            >
              继续编辑
            </AlertDialogCancel>
            <AlertDialogAction
              className={buttonVariants({ variant: 'destructive' })}
              onClick={() => {
                const action = pendingActionRef.current
                pendingActionRef.current = null
                action?.()
              }}
            >
              放弃修改
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
