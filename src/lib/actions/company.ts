'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import {
  getCurrentProfile,
  requireApproved,
  hasCurrentPermission,
  isMainAccount,
} from '@/lib/auth'
import { requirePortalCustomer } from '@/lib/portal/context'
import type { ActionResult } from './products'

// 校验 schema 为本文件私有（原 @/schemas/company 只有一个消费者，已并入）。
const companySchema = z.object({
  company_name: z.string().trim().min(1, '公司名称不能为空').max(200),
  address: z.string().trim().max(1000).optional().or(z.literal('')),
  phone: z.string().trim().max(64).optional().or(z.literal('')),
  email: z.string().trim().email('邮箱格式错误').optional().or(z.literal('')),
  website: z.string().trim().max(200).optional().or(z.literal('')),
  logo_url: z.string().url('Logo 地址无效').optional().or(z.literal('')),
  accent_color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, '品牌色需为 #RRGGBB 格式')
    .optional()
    .or(z.literal('')),
  bank_name: z.string().trim().max(200).optional().or(z.literal('')),
  bank_account: z.string().trim().max(100).optional().or(z.literal('')),
  bank_swift: z.string().trim().max(50).optional().or(z.literal('')),
  bank_address: z.string().trim().max(500).optional().or(z.literal('')),
  default_terms: z.string().trim().max(4000).optional().or(z.literal('')),
  pi_currency: z.enum(['USD', 'CNY']).default('USD'),
})

const companyProfileSchema = companySchema.extend({
  label: z.string().trim().min(1, '档案名不能为空').max(100),
})

export async function upsertCompanySettings(formData: FormData): Promise<ActionResult> {
  const profile = await requireApproved()
  if (!isMainAccount(profile)) {
    return { ok: false, error: '系统默认公司信息仅主账号可修改' }
  }
  if (!(await hasCurrentPermission('company.settings'))) {
    return { ok: false, error: '当前账号没有公司设置权限' }
  }

  const parsed = companySchema.safeParse({
    company_name: formData.get('company_name'),
    address: formData.get('address') || '',
    phone: formData.get('phone') || '',
    email: formData.get('email') || '',
    website: formData.get('website') || '',
    logo_url: formData.get('logo_url') || '',
    accent_color: formData.get('accent_color') || '',
    bank_name: formData.get('bank_name') || '',
    bank_account: formData.get('bank_account') || '',
    bank_swift: formData.get('bank_swift') || '',
    bank_address: formData.get('bank_address') || '',
    default_terms: formData.get('default_terms') || '',
    pi_currency: formData.get('pi_currency') || 'USD',
  })
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  // Single-row settings table keyed on id = 1.
  const { error } = await supabase.from('company_settings').upsert({
    id: 1,
    company_name: parsed.data.company_name,
    address: parsed.data.address || null,
    phone: parsed.data.phone || null,
    email: parsed.data.email || null,
    website: parsed.data.website || null,
    logo_url: parsed.data.logo_url || null,
    accent_color: parsed.data.accent_color || null,
    bank_name: parsed.data.bank_name || null,
    bank_account: parsed.data.bank_account || null,
    bank_swift: parsed.data.bank_swift || null,
    bank_address: parsed.data.bank_address || null,
    default_terms: parsed.data.default_terms || null,
    pi_currency: parsed.data.pi_currency,
    updated_at: new Date().toISOString(),
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/settings')
  return { ok: true }
}

// ---------------------------------------------------------------------------
// Per-account company profiles (each account manages its own; one is active).
// ---------------------------------------------------------------------------

function parseCompanyProfile(formData: FormData) {
  return companyProfileSchema.safeParse({
    label: formData.get('label'),
    company_name: formData.get('company_name'),
    address: formData.get('address') || '',
    phone: formData.get('phone') || '',
    email: formData.get('email') || '',
    website: formData.get('website') || '',
    logo_url: formData.get('logo_url') || '',
    accent_color: formData.get('accent_color') || '',
    bank_name: formData.get('bank_name') || '',
    bank_account: formData.get('bank_account') || '',
    bank_swift: formData.get('bank_swift') || '',
    bank_address: formData.get('bank_address') || '',
    default_terms: formData.get('default_terms') || '',
    pi_currency: formData.get('pi_currency') || 'USD',
  })
}

function profileValues(data: ReturnType<typeof companyProfileSchema.parse>) {
  return {
    label: data.label,
    company_name: data.company_name,
    address: data.address || null,
    phone: data.phone || null,
    email: data.email || null,
    website: data.website || null,
    logo_url: data.logo_url || null,
    accent_color: data.accent_color || null,
    bank_name: data.bank_name || null,
    bank_account: data.bank_account || null,
    bank_swift: data.bank_swift || null,
    bank_address: data.bank_address || null,
    default_terms: data.default_terms || null,
    pi_currency: data.pi_currency,
  }
}

/**
 * 公司档案允许内部账号与客户门户账号管理各自（created_by）的档案。
 * 全局系统默认公司信息仍仅主账号可改（见 upsertCompanySettings）。
 */
async function requireCompanyProfileOwnerId(): Promise<string> {
  const profile = await getCurrentProfile()
  if (!profile) redirect('/login')
  if (profile.role === 'customer') {
    const portal = await requirePortalCustomer()
    return portal.userId
  }
  return profile.id
}

function revalidateCompanyProfilePaths() {
  revalidatePath('/settings')
  revalidatePath('/portal/settings')
  revalidatePath('/portal/pi/create')
  revalidatePath('/portal/pi/history')
}

export async function createCompanyProfile(formData: FormData): Promise<ActionResult> {
  const ownerId = await requireCompanyProfileOwnerId()
  const parsed = parseCompanyProfile(formData)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  // First profile for this account becomes active automatically.
  const { count } = await supabase
    .from('company_profiles')
    .select('id', { count: 'exact', head: true })
    .eq('created_by', ownerId)

  const { error } = await supabase.from('company_profiles').insert({
    ...profileValues(parsed.data),
    created_by: ownerId,
    is_active: (count ?? 0) === 0,
  })
  if (error) return { ok: false, error: error.message }

  revalidateCompanyProfilePaths()
  return { ok: true }
}

export async function updateCompanyProfile(
  id: string,
  formData: FormData,
): Promise<ActionResult> {
  const ownerId = await requireCompanyProfileOwnerId()
  const parsed = parseCompanyProfile(formData)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('company_profiles')
    .update({ ...profileValues(parsed.data), updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('created_by', ownerId)
    .select('id')
  if (error) return { ok: false, error: error.message }
  if (!data || data.length === 0) return { ok: false, error: '公司信息不存在或无权修改' }

  revalidateCompanyProfilePaths()
  return { ok: true }
}

export async function deleteCompanyProfile(id: string): Promise<ActionResult> {
  const ownerId = await requireCompanyProfileOwnerId()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('company_profiles')
    .delete()
    .eq('id', id)
    .eq('created_by', ownerId)
    .select('id')
  if (error) return { ok: false, error: error.message }
  if (!data || data.length === 0) return { ok: false, error: '公司信息不存在或无权删除' }

  revalidateCompanyProfilePaths()
  return { ok: true }
}

export async function setActiveCompanyProfile(id: string): Promise<ActionResult> {
  const ownerId = await requireCompanyProfileOwnerId()
  const supabase = await createClient()

  const { data: target, error: targetError } = await supabase
    .from('company_profiles')
    .select('id')
    .eq('id', id)
    .eq('created_by', ownerId)
    .maybeSingle()
  if (targetError) return { ok: false, error: targetError.message }
  if (!target) return { ok: false, error: '公司信息不存在或无权操作' }

  // Only one active profile per account: clear the rest, then set the chosen one.
  const { error: clearError } = await supabase
    .from('company_profiles')
    .update({ is_active: false })
    .eq('created_by', ownerId)
    .neq('id', id)
  if (clearError) return { ok: false, error: clearError.message }

  const { error } = await supabase
    .from('company_profiles')
    .update({ is_active: true })
    .eq('id', id)
    .eq('created_by', ownerId)
  if (error) return { ok: false, error: error.message }

  revalidateCompanyProfilePaths()
  return { ok: true }
}
