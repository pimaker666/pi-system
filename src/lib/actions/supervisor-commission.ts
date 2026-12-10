'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { requireFinanceAccess } from '@/lib/auth'
import { displayProfileName } from '@/lib/utils'
import type { Profile, SupervisorCommissionMode } from '@/types'
import type { ActionResult } from './products'

const rateSchema = z
  .number({ invalid_type_error: '分成比例必须是数字' })
  .min(0, '分成比例不能为负')
  .max(100, '分成比例不能超过 100')
  .refine(
    (value) => value === Math.round(value * 10000) / 10000,
    '分成比例最多保留 4 位小数',
  )

const saveSchema = z.object({
  id: z.string().uuid().optional(),
  supervisor_id: z.string().uuid('请选择主管'),
  salesperson_id: z.string().uuid('请选择业务员'),
  mode: z.enum(['split', 'extra'], { errorMap: () => ({ message: '分成方式无效' }) }),
  rate: rateSchema,
  enabled: z.boolean().default(true),
  note: z.string().trim().max(200).optional(),
})

export interface SupervisorCommissionSettingsRow {
  id: string
  supervisor_id: string
  salesperson_id: string
  supervisor_name: string
  salesperson_name: string
  mode: SupervisorCommissionMode
  rate: number
  enabled: boolean
  note: string | null
}

export interface SupervisorCommissionSettingsResult extends ActionResult {
  rates?: SupervisorCommissionSettingsRow[]
  supervisors?: Array<{ id: string; name: string }>
  salespeople?: Array<{ id: string; name: string }>
}

type PersonRow = Pick<Profile, 'id' | 'full_name' | 'chinese_name' | 'email'>

export async function getSupervisorCommissionSettings(): Promise<SupervisorCommissionSettingsResult> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const [ratesResult, peopleResult] = await Promise.all([
    supabase
      .from('finance_supervisor_commission_rates')
      .select(
        'id, supervisor_id, salesperson_id, mode, rate, enabled, note, supervisor:profiles!supervisor_id(chinese_name, full_name, email), salesperson:profiles!salesperson_id(chinese_name, full_name, email)',
      )
      .order('created_at', { ascending: true }),
    supabase
      .from('profiles')
      .select('id, chinese_name, full_name, email, role')
      .eq('status', 'approved')
      .in('role', ['admin', 'supervisor', 'sales'])
      .order('chinese_name', { ascending: true }),
  ])
  if (ratesResult.error) return { ok: false, error: `主管分成配置读取失败：${ratesResult.error.message}` }
  if (peopleResult.error) return { ok: false, error: `人员列表读取失败：${peopleResult.error.message}` }

  const rates = ((ratesResult.data ?? []) as unknown as Array<{
    id: string
    supervisor_id: string
    salesperson_id: string
    mode: SupervisorCommissionMode
    rate: number | string
    enabled: boolean
    note: string | null
    supervisor: PersonRow | null
    salesperson: PersonRow | null
  }>).map((row) => ({
    id: row.id,
    supervisor_id: row.supervisor_id,
    salesperson_id: row.salesperson_id,
    supervisor_name: displayProfileName(row.supervisor),
    salesperson_name: displayProfileName(row.salesperson),
    mode: row.mode,
    rate: Number(row.rate),
    enabled: row.enabled,
    note: row.note,
  }))

  const people = (peopleResult.data ?? []) as Array<PersonRow & { role: string }>
  return {
    ok: true,
    rates,
    supervisors: people
      .filter((person) => person.role === 'supervisor' || person.role === 'admin')
      .map((person) => ({ id: person.id, name: displayProfileName(person) })),
    salespeople: people
      .filter((person) => person.role === 'sales' || person.role === 'supervisor' || person.role === 'admin')
      .map((person) => ({ id: person.id, name: displayProfileName(person) })),
  }
}

export async function saveSupervisorCommissionRate(raw: unknown): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = saveSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  const data = parsed.data
  if (data.supervisor_id === data.salesperson_id) {
    return { ok: false, error: '主管和业务员不能是同一人' }
  }

  const supabase = await createClient()
  const { data: people, error: peopleError } = await supabase
    .from('profiles')
    .select('id, role, status')
    .in('id', [data.supervisor_id, data.salesperson_id])
  if (peopleError) return { ok: false, error: `人员读取失败：${peopleError.message}` }
  const byId = new Map(
    ((people ?? []) as Array<{ id: string; role: string; status: string }>).map((row) => [row.id, row]),
  )
  const supervisor = byId.get(data.supervisor_id)
  const salesperson = byId.get(data.salesperson_id)
  if (!supervisor || supervisor.status !== 'approved' || (supervisor.role !== 'supervisor' && supervisor.role !== 'admin')) {
    return { ok: false, error: '主管必须是已启用的主管或管理员账号' }
  }
  if (
    !salesperson ||
    salesperson.status !== 'approved' ||
    (salesperson.role !== 'sales' && salesperson.role !== 'supervisor' && salesperson.role !== 'admin')
  ) {
    return { ok: false, error: '业务员必须是已启用的业务、主管或管理员账号' }
  }

  // 一个业务员只能有一个主管；换成别的主管时要先删除原配置，避免同一笔提成被重复计算。
  const { data: existing, error: existingError } = await supabase
    .from('finance_supervisor_commission_rates')
    .select('id, supervisor_id')
    .eq('salesperson_id', data.salesperson_id)
  if (existingError) return { ok: false, error: `主管分成配置读取失败：${existingError.message}` }
  const conflict = ((existing ?? []) as Array<{ id: string; supervisor_id: string }>).find(
    (row) => row.id !== data.id && row.supervisor_id !== data.supervisor_id,
  )
  if (conflict) {
    return { ok: false, error: '该业务员已配置其他主管，请先删除原配置再新增' }
  }
  const samePair = ((existing ?? []) as Array<{ id: string; supervisor_id: string }>).find(
    (row) => row.id !== data.id && row.supervisor_id === data.supervisor_id,
  )

  const values = {
    supervisor_id: data.supervisor_id,
    salesperson_id: data.salesperson_id,
    mode: data.mode,
    rate: data.rate,
    enabled: data.enabled,
    note: data.note?.trim() || null,
  }
  const targetId = data.id ?? samePair?.id
  if (targetId) {
    const { error } = await supabase
      .from('finance_supervisor_commission_rates')
      .update(values)
      .eq('id', targetId)
    if (error) return { ok: false, error: `主管分成保存失败：${error.message}` }
  } else {
    const { error } = await supabase
      .from('finance_supervisor_commission_rates')
      .insert(values)
    if (error) return { ok: false, error: `主管分成保存失败：${error.message}` }
  }

  revalidateSupervisorCommission()
  return { ok: true }
}

export async function deleteSupervisorCommissionRate(id: string): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = z.string().uuid().safeParse(id)
  if (!parsed.success) return { ok: false, error: '配置 ID 无效' }
  const supabase = await createClient()
  const { error } = await supabase
    .from('finance_supervisor_commission_rates')
    .delete()
    .eq('id', parsed.data)
  if (error) return { ok: false, error: `主管分成删除失败：${error.message}` }
  revalidateSupervisorCommission()
  return { ok: true }
}

export async function toggleSupervisorCommissionRate(id: string, enabled: boolean): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = z.string().uuid().safeParse(id)
  if (!parsed.success) return { ok: false, error: '配置 ID 无效' }
  const supabase = await createClient()
  const { error } = await supabase
    .from('finance_supervisor_commission_rates')
    .update({ enabled })
    .eq('id', parsed.data)
  if (error) return { ok: false, error: `主管分成状态更新失败：${error.message}` }
  revalidateSupervisorCommission()
  return { ok: true }
}

function revalidateSupervisorCommission() {
  revalidatePath('/finance/commission')
  revalidatePath('/finance/my-commission')
  revalidatePath('/finance/payroll')
}
