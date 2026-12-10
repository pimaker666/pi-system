'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Pencil, Trash2, UserCog } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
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
  deleteSupervisorCommissionRate,
  getSupervisorCommissionSettings,
  saveSupervisorCommissionRate,
  toggleSupervisorCommissionRate,
  type SupervisorCommissionSettingsRow,
} from '@/lib/actions/supervisor-commission'
import type { SupervisorCommissionMode } from '@/types'
import type { ActionResult } from '@/lib/actions/products'

interface PersonOption {
  id: string
  name: string
}

interface FormState {
  id?: string
  supervisor_id: string
  salesperson_id: string
  mode: SupervisorCommissionMode
  rate: string
  enabled: boolean
  note: string
}

const EMPTY_FORM: FormState = {
  supervisor_id: '',
  salesperson_id: '',
  mode: 'split',
  rate: '0',
  enabled: true,
  note: '',
}

function firstError(result: ActionResult) {
  return Object.values(result.fieldErrors ?? {}).flat()[0]
}

export function SupervisorCommissionDialog() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [rates, setRates] = useState<SupervisorCommissionSettingsRow[]>([])
  const [supervisors, setSupervisors] = useState<PersonOption[]>([])
  const [salespeople, setSalespeople] = useState<PersonOption[]>([])
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [savePending, startSave] = useTransition()
  const [deletePending, startDelete] = useTransition()

  async function load() {
    setLoading(true)
    try {
      const result = await getSupervisorCommissionSettings()
      if (!result.ok) {
        toast.error(result.error ?? '主管分成配置读取失败')
        return
      }
      setRates(result.rates ?? [])
      setSupervisors(result.supervisors ?? [])
      setSalespeople(result.salespeople ?? [])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!open) return
    void load()
  }, [open])

  function edit(row: SupervisorCommissionSettingsRow) {
    setForm({
      id: row.id,
      supervisor_id: row.supervisor_id,
      salesperson_id: row.salesperson_id,
      mode: row.mode,
      rate: String(row.rate),
      enabled: row.enabled,
      note: row.note ?? '',
    })
  }

  function submit() {
    if (!form.supervisor_id || !form.salesperson_id) {
      toast.error('请选择主管和业务员')
      return
    }
    const rate = Number(form.rate)
    if (!Number.isFinite(rate) || rate < 0 || rate > 100) {
      toast.error('分成比例必须是 0~100 的数字')
      return
    }
    startSave(async () => {
      const result = await saveSupervisorCommissionRate({
        id: form.id,
        supervisor_id: form.supervisor_id,
        salesperson_id: form.salesperson_id,
        mode: form.mode,
        rate,
        enabled: form.enabled,
        note: form.note.trim() || undefined,
      })
      if (!result.ok) {
        toast.error(firstError(result) ?? result.error ?? '主管分成保存失败')
        return
      }
      toast.success(form.id ? '主管分成已更新' : '主管分成已新增')
      setForm(EMPTY_FORM)
      await load()
      router.refresh()
    })
  }

  function remove(row: SupervisorCommissionSettingsRow) {
    if (!window.confirm(`确定删除「${row.supervisor_name} → ${row.salesperson_name}」的主管分成配置吗？`)) {
      return
    }
    startDelete(async () => {
      const result = await deleteSupervisorCommissionRate(row.id)
      if (!result.ok) {
        toast.error(result.error ?? '删除失败')
        return
      }
      toast.success('主管分成配置已删除')
      if (form.id === row.id) setForm(EMPTY_FORM)
      await load()
      router.refresh()
    })
  }

  function toggle(row: SupervisorCommissionSettingsRow, enabled: boolean) {
    startDelete(async () => {
      const result = await toggleSupervisorCommissionRate(row.id, enabled)
      if (!result.ok) {
        toast.error(result.error ?? '状态更新失败')
        return
      }
      await load()
      router.refresh()
    })
  }

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>
        <UserCog className="mr-1.5 h-4 w-4" />
        主管分成
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>主管分成设置</DialogTitle>
            <DialogDescription>
              「划出」从业务员提成里扣除同样金额给主管，可划出 100%；「额外计提」由公司另付，业务员提成不变。
              提交结清时比例会写入快照，之后调整比例不影响已结清记录。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid gap-3 rounded-lg border p-3 md:grid-cols-2 xl:grid-cols-4">
              <div className="space-y-2">
                <Label>主管</Label>
                <Select
                  value={form.supervisor_id || 'none'}
                  onValueChange={(value) => setForm((prev) => ({ ...prev, supervisor_id: value === 'none' ? '' : value }))}
                >
                  <SelectTrigger><SelectValue placeholder="选择主管" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">选择主管</SelectItem>
                    {supervisors.map((person) => (
                      <SelectItem key={person.id} value={person.id}>{person.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>业务员（下属）</Label>
                <Select
                  value={form.salesperson_id || 'none'}
                  onValueChange={(value) => setForm((prev) => ({ ...prev, salesperson_id: value === 'none' ? '' : value }))}
                >
                  <SelectTrigger><SelectValue placeholder="选择业务员" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">选择业务员</SelectItem>
                    {salespeople
                      .filter((person) => person.id !== form.supervisor_id)
                      .map((person) => (
                        <SelectItem key={person.id} value={person.id}>{person.name}</SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>分成方式</Label>
                <Select
                  value={form.mode}
                  onValueChange={(value) => setForm((prev) => ({ ...prev, mode: value as SupervisorCommissionMode }))}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="split">从业务员提成划出</SelectItem>
                    <SelectItem value="extra">公司额外计提</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>比例 %</Label>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step="0.0001"
                  value={form.rate}
                  onChange={(event) => setForm((prev) => ({ ...prev, rate: event.target.value }))}
                />
              </div>
              <div className="space-y-2 md:col-span-2 xl:col-span-3">
                <Label>备注（可选）</Label>
                <Input
                  maxLength={200}
                  placeholder="例如 陈宇恒带陈泽彬"
                  value={form.note}
                  onChange={(event) => setForm((prev) => ({ ...prev, note: event.target.value }))}
                />
              </div>
              <div className="flex items-end gap-3">
                <label className="flex h-10 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.enabled}
                    onChange={(event) => setForm((prev) => ({ ...prev, enabled: event.target.checked }))}
                  />
                  启用
                </label>
                <Button type="button" disabled={savePending} onClick={submit}>
                  {form.id ? '保存修改' : '新增配置'}
                </Button>
                {form.id && (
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
                    <TableHead>主管</TableHead>
                    <TableHead>业务员</TableHead>
                    <TableHead>方式</TableHead>
                    <TableHead className="text-right">比例</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>备注</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rates.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap">{row.supervisor_name}</TableCell>
                      <TableCell className="whitespace-nowrap">{row.salesperson_name}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {row.mode === 'split' ? '从提成划出' : '额外计提'}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{row.rate}%</TableCell>
                      <TableCell>
                        <button
                          type="button"
                          className="text-xs underline-offset-2 hover:underline"
                          disabled={deletePending}
                          onClick={() => toggle(row, !row.enabled)}
                        >
                          <Badge variant={row.enabled ? 'default' : 'secondary'}>
                            {row.enabled ? '启用' : '停用'}
                          </Badge>
                        </button>
                      </TableCell>
                      <TableCell className="max-w-[180px] truncate text-xs" title={row.note ?? ''}>
                        {row.note ?? '—'}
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
                  {rates.length === 0 && !loading && (
                    <TableRow>
                      <TableCell colSpan={7} className="py-8 text-center text-sm text-muted-foreground">
                        还没有主管分成配置。先建 0%，需要时再调整比例。
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>

            <p className="text-xs text-muted-foreground">
              一个业务员只能配置一个主管。调整比例只影响未结清订单；已提交结清按快照锁定，如需修改请先取消结清。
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
