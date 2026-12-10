'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Pencil, Percent, Trash2 } from 'lucide-react'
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
import {
  deleteSalespersonCommissionSetting,
  getSalespersonCommissionSettings,
  saveSalespersonCommissionSetting,
  type SalespersonCommissionSettingsRow,
} from '@/lib/actions/salesperson-commission'
import type { SalespersonCommissionMode } from '@/types'
import type { ActionResult } from '@/lib/actions/products'

interface PersonOption {
  id: string
  name: string
}

interface FormState {
  salesperson_id: string
  mode: SalespersonCommissionMode | ''
  fixed_rate: string
  note: string
}

const EMPTY_FORM: FormState = {
  salesperson_id: '',
  mode: '',
  fixed_rate: '0',
  note: '',
}

function firstError(result: ActionResult) {
  return Object.values(result.fieldErrors ?? {}).flat()[0]
}

function modeLabel(mode: SalespersonCommissionMode) {
  switch (mode) {
    case 'none':
      return '不提成'
    case 'fixed':
      return '固定提点'
    case 'batch':
      return '整批分摊'
    default:
      return '按提成规则'
  }
}

export function SalespersonCommissionDialog() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [settings, setSettings] = useState<SalespersonCommissionSettingsRow[]>([])
  const [salespeople, setSalespeople] = useState<PersonOption[]>([])
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [savePending, startSave] = useTransition()
  const [deletePending, startDelete] = useTransition()

  async function load() {
    setLoading(true)
    try {
      const result = await getSalespersonCommissionSettings()
      if (!result.ok) {
        toast.error(result.error ?? '业务员提成方式读取失败')
        return
      }
      setSettings(result.settings ?? [])
      setSalespeople(result.salespeople ?? [])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    void load()
  }, [open])

  function selectSalesperson(salespersonId: string) {
    const existing = settings.find((row) => row.salesperson_id === salespersonId)
    setForm(
      existing
        ? {
            salesperson_id: existing.salesperson_id,
            mode: existing.mode,
            fixed_rate: String(existing.fixed_rate ?? 0),
            note: existing.note ?? '',
          }
        : { ...EMPTY_FORM, salesperson_id: salespersonId },
    )
  }

  function edit(row: SalespersonCommissionSettingsRow) {
    setForm({
      salesperson_id: row.salesperson_id,
      mode: row.mode,
      fixed_rate: String(row.fixed_rate ?? 0),
      note: row.note ?? '',
    })
  }

  function submit() {
    if (!form.salesperson_id) {
      toast.error('请选择业务员')
      return
    }
    if (!form.mode) {
      toast.error('请选择提成方式')
      return
    }
    let fixedRate: number | null = null
    if (form.mode === 'fixed') {
      fixedRate = Number(form.fixed_rate)
      if (!Number.isFinite(fixedRate) || fixedRate < 0 || fixedRate > 100) {
        toast.error('固定提点必须是 0~100 的数字')
        return
      }
    }
    const mode = form.mode
    startSave(async () => {
      const result = await saveSalespersonCommissionSetting({
        salesperson_id: form.salesperson_id,
        mode,
        fixed_rate: fixedRate,
        note: form.note.trim() || undefined,
      })
      if (!result.ok) {
        toast.error(firstError(result) ?? result.error ?? '业务员提成方式保存失败')
        return
      }
      toast.success('业务员提成方式已保存')
      setForm(EMPTY_FORM)
      await load()
      router.refresh()
    })
  }

  function remove(row: SalespersonCommissionSettingsRow) {
    if (!window.confirm(`确定删除「${row.salesperson_name}」的提成方式设置吗？删除后该业务员会跟随店铺/分组设置。`)) {
      return
    }
    startDelete(async () => {
      const result = await deleteSalespersonCommissionSetting(row.salesperson_id)
      if (!result.ok) {
        toast.error(result.error ?? '删除失败')
        return
      }
      toast.success('业务员提成方式已删除')
      if (form.salesperson_id === row.salesperson_id) setForm(EMPTY_FORM)
      await load()
      router.refresh()
    })
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <Percent className="mr-1.5 h-4 w-4" />
        业务员提成方式
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>业务员提成方式</DialogTitle>
            <DialogDescription>
              按业务员覆盖店铺/分组设置：不提成（产品与运费提成统一为 0）、按提成规则、固定提点或整批分摊。
              业务员设置优先于店铺与分组；未设置时跟随店铺/分组。提交结清后按快照锁定，调整只影响未结清订单。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid gap-3 rounded-lg border p-3 md:grid-cols-2 xl:grid-cols-4">
              <div className="space-y-2">
                <Label>业务员</Label>
                <Select
                  value={form.salesperson_id || 'none'}
                  onValueChange={(value) => selectSalesperson(value === 'none' ? '' : value)}
                >
                  <SelectTrigger><SelectValue placeholder="选择业务员" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">选择业务员</SelectItem>
                    {salespeople.map((person) => (
                      <SelectItem key={person.id} value={person.id}>{person.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>提成方式</Label>
                <Select
                  value={form.mode || 'unset'}
                  onValueChange={(value) =>
                    setForm((prev) => ({
                      ...prev,
                      mode: value === 'unset' ? '' : (value as SalespersonCommissionMode),
                    }))
                  }
                >
                  <SelectTrigger><SelectValue placeholder="选择提成方式" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unset">选择提成方式</SelectItem>
                    <SelectItem value="none">不提成（统一 0）</SelectItem>
                    <SelectItem value="rule">按提成规则</SelectItem>
                    <SelectItem value="fixed">固定提点</SelectItem>
                    <SelectItem value="batch">整批分摊</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>固定提点 %</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="0.0001"
                  disabled={form.mode !== 'fixed'}
                  value={form.fixed_rate}
                  onChange={(event) => setForm((prev) => ({ ...prev, fixed_rate: event.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label>备注（可选）</Label>
                <Input
                  maxLength={200}
                  placeholder="例如 外贸组不参与提成"
                  value={form.note}
                  onChange={(event) => setForm((prev) => ({ ...prev, note: event.target.value }))}
                />
              </div>
              <div className="flex items-end gap-2 md:col-span-2 xl:col-span-4">
                <Button type="button" disabled={savePending || !form.salesperson_id} onClick={submit}>
                  {savePending ? '保存中…' : '保存设置'}
                </Button>
                {form.salesperson_id && (
                  <Button type="button" variant="ghost" onClick={() => setForm(EMPTY_FORM)}>
                    取消
                  </Button>
                )}
              </div>
            </div>

            <div className="rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>业务员</TableHead>
                    <TableHead>提成方式</TableHead>
                    <TableHead className="text-right">固定提点</TableHead>
                    <TableHead>备注</TableHead>
                    <TableHead>更新时间</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {settings.map((row) => (
                    <TableRow key={row.salesperson_id}>
                      <TableCell className="whitespace-nowrap">{row.salesperson_name}</TableCell>
                      <TableCell className="whitespace-nowrap">{modeLabel(row.mode)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {row.mode === 'fixed' ? `${row.fixed_rate ?? 0}%` : '—'}
                      </TableCell>
                      <TableCell className="max-w-[220px] truncate text-xs" title={row.note ?? ''}>
                        {row.note ?? '—'}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        {new Date(row.updated_at).toLocaleString('zh-CN', { hour12: false })}
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-7 w-7"
                            aria-label="编辑"
                            onClick={() => edit(row)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            className="h-7 w-7 text-destructive"
                            aria-label="删除"
                            disabled={deletePending}
                            onClick={() => remove(row)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                  {settings.length === 0 && !loading && (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                        还没有业务员单独设置，全部跟随店铺/分组。
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>

            <p className="text-xs text-muted-foreground">
              优先级：业务员设置 &gt; 店铺设置 &gt; 店铺分组。选择「不提成」后产品与运费提成均为 0，
              但仍可正常勾选并提交结清，结清金额为 0；需要恢复时删除设置即可。整批分摊只对人民币、未结清订单生效。
            </p>
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
