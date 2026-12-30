'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { requireAdmin, requireProfile } from '@/lib/auth'
import { formatCountryName } from '@/lib/country-flags'
import { checkCustomerEmail, checkCustomerPhone } from '@/lib/customer-contact-validation'
import { customerSchema, newCustomerSchema } from '@/schemas/customer'
import { requiresDuplicateCreationApproval, type DuplicateCustomerMatch } from '@/lib/customer-duplicates'
import type { Customer, CustomerAcquisitionShop } from '@/types'
import type { ActionResult } from './products'

function parseLogoUrls(value: FormDataEntryValue | null): unknown {
  if (typeof value !== 'string') return []
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

function customerFormValues(formData: FormData) {
  return {
    name: formData.get('name'),
    company: formData.get('company') || '',
    email: formData.get('email') || '',
    phone: formData.get('phone') || '',
    address: formData.get('address') || '',
    city: formData.get('city') || '',
    state: formData.get('state') || '',
    postal_code: formData.get('postal_code') || '',
    country: formData.get('country') || '',
    contact_person: formData.get('contact_person') || '',
    brand_name: formData.get('brand_name') || '',
    logo_urls: parseLogoUrls(formData.get('logo_urls')),
    remarks: formData.get('remarks') || '',
    group_id: formData.get('group_id') || '',
    acquisition_shop_id: formData.get('acquisition_shop_id') ?? undefined,
  }
}

function parseCustomer(formData: FormData) {
  return customerSchema.safeParse(customerFormValues(formData))
}

function parseNewCustomer(formData: FormData) {
  return newCustomerSchema.safeParse(customerFormValues(formData))
}

const CUSTOMER_ASSET_PREFIX = '/storage/v1/object/public/customer-assets/'

function customerLogoObjectPath(url: string) {
  const index = url.indexOf(CUSTOMER_ASSET_PREFIX)
  if (index < 0) return null
  try {
    return url
      .slice(index + CUSTOMER_ASSET_PREFIX.length)
      .split(/[?#]/, 1)[0]
      .split('/')
      .map(decodeURIComponent)
      .join('/')
  } catch {
    return null
  }
}

function normalizeCountry(country: string) {
  const value = country.trim()
  return value ? formatCountryName(value) : null
}

function normalize(
  data: ReturnType<typeof customerSchema.parse>,
  normalizeContacts = true,
) {
  const country = normalizeCountry(data.country ?? '')
  const email = normalizeContacts
    ? checkCustomerEmail(data.email).normalized || null
    : data.email || null
  const phone = normalizeContacts
    ? checkCustomerPhone(data.phone, country ?? data.country).normalized || null
    : data.phone || null
  return {
    name: data.name,
    company: data.company || null,
    email,
    phone,
    address: data.address || null,
    city: data.city || null,
    state: data.state || null,
    postal_code: data.postal_code || null,
    country,
    contact_person: data.contact_person || null,
    brand_name: data.brand_name || null,
    logo_urls: data.logo_urls,
    logo_url: data.logo_urls[0] ?? null,
    remarks: data.remarks || null,
    group_id: data.group_id ? data.group_id : null,
    ...(data.acquisition_shop_id !== undefined && {
      acquisition_shop_id: data.acquisition_shop_id || null,
    }),
  }
}

export async function listCustomerAcquisitionShops(): Promise<
  { ok: true; shops: CustomerAcquisitionShop[] } | { ok: false }
> {
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('list_customer_acquisition_shops')
  if (error) return { ok: false }
  return { ok: true, shops: (data ?? []) as CustomerAcquisitionShop[] }
}

export interface CheckCustomerDuplicatesInput {
  name?: string
  email?: string
  phone?: string
  country?: string | null
  excludeId?: string | null
}

/** 同国同名或完整联系方式相同需确认；单纯姓名相似只作提示。 */
export async function checkCustomerDuplicates(
  input: CheckCustomerDuplicatesInput,
): Promise<ActionResult & { duplicates?: DuplicateCustomerMatch[] }> {
  await requireProfile()
  const supabase = await createClient()
  const phone = checkCustomerPhone(input.phone, input.country)
  const { data, error } = await supabase.rpc('check_customer_duplicates_v2', {
    p_name: input.name ?? '',
    p_email: input.email ?? '',
    p_phone: phone.error ? '' : phone.normalized,
    p_country: normalizeCountry(input.country ?? ''),
    p_exclude_id: input.excludeId || null,
  })
  if (error) return { ok: false, error: error.message }
  return { ok: true, duplicates: (data ?? []) as DuplicateCustomerMatch[] }
}

export type CreateCustomerResult = Omit<ActionResult, 'pendingApproval'> & {
  id?: string
  customer?: Customer
  /** 查重命中且尚未确认继续新建时返回，客户端展示提醒后可再次提交。 */
  requiresDuplicateConfirm?: boolean
  duplicates?: DuplicateCustomerMatch[]
  /** 查重命中并确认后已提交管理员审批，客户尚未正式创建。 */
  pendingApproval?: boolean
  requestId?: string
  message?: string
}

export async function createCustomer(
  formData: FormData,
): Promise<CreateCustomerResult> {
  const profile = await requireProfile()
  const parsed = parseNewCustomer(formData)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  if (parsed.data.logo_urls.some((url) => !customerLogoObjectPath(url))) {
    return { ok: false, error: 'Logo 必须通过客户资料上传' }
  }

  const supabase = await createClient()
  const normalized = normalize(parsed.data)
  const { data: duplicateData, error: duplicateError } = await supabase.rpc(
    'check_customer_duplicates_v2',
    {
      p_name: normalized.name,
      p_email: normalized.email ?? '',
      p_phone: normalized.phone ?? '',
      p_country: normalized.country,
      p_exclude_id: null,
    },
  )
  if (duplicateError) return { ok: false, error: duplicateError.message }
  const duplicates = (duplicateData ?? []) as DuplicateCustomerMatch[]
  const approvalMatches = duplicates.filter(requiresDuplicateCreationApproval)
  const duplicateConfirmed = formData.get('duplicate_confirmed') === '1'

  const buildApprovalPayload = () => ({
    name: normalized.name,
    company: normalized.company,
    email: normalized.email,
    phone: normalized.phone,
    address: normalized.address,
    city: normalized.city,
    state: normalized.state,
    postal_code: normalized.postal_code,
    country: normalized.country,
    contact_person: normalized.contact_person,
    brand_name: normalized.brand_name,
    logo_urls: normalized.logo_urls,
    remarks: normalized.remarks,
    group_id: normalized.group_id,
    acquisition_shop_id: normalized.acquisition_shop_id ?? null,
    duplicate_matches: duplicates.map((match) => ({
      id: match.id,
      name: match.name,
      pool_status: match.pool_status,
      match_types: match.match_types,
    })),
  })

  if (approvalMatches.length > 0) {
    if (!duplicateConfirmed) {
      return {
        ok: false,
        requiresDuplicateConfirm: true,
        duplicates,
        error: '发现重复客户，请确认后继续新建（需管理员审批）',
      }
    }

    const entityId = randomUUID()
    const summaryParts = [
      normalized.name,
      normalized.email || normalized.phone,
      normalized.country,
      `命中 ${approvalMatches.length} 条需审批的查重结果`,
    ].filter(Boolean)
    const { data: requestId, error: approvalError } = await supabase.rpc(
      'approval_request_create',
      {
        p_action_key: 'customer.create_duplicate',
        p_entity_type: 'customer_creation',
        p_entity_id: entityId,
        p_payload: buildApprovalPayload(),
        p_summary: `新建重复客户：${summaryParts.join(' · ')}`,
        p_amount: null,
      },
    )
    if (approvalError) return { ok: false, error: approvalError.message }

    revalidatePath('/approvals')
    revalidatePath('/customers')
    return {
      ok: true,
      pendingApproval: true,
      requestId: String(requestId),
      duplicates,
      message: '查重命中，已提交管理员审批；审批通过后客户才会正式创建',
    }
  }

  const { data, error } = await supabase
    .from('customers')
    .insert({ ...normalized, created_by: profile.id })
    .select('*')
    .single()
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  return { ok: true, id: data.id, customer: data }
}

export interface RequestJoinCustomerInput {
  customerId: string
  name?: string
  company?: string
  contactPerson?: string
  country?: string
  email?: string
  phone?: string
  remarks?: string
}

/** 提交「共同跟进客户」审批申请；通过后申请人即可查看该客户资料与全部订单。 */
export async function requestJoinCustomer(
  input: RequestJoinCustomerInput,
): Promise<ActionResult & { requestId?: string }> {
  await requireProfile()
  if (!input.customerId) return { ok: false, error: '请选择要共同跟进的客户' }
  const email = checkCustomerEmail(input.email)
  const phone = checkCustomerPhone(input.phone, input.country)
  const normalizedEmail = email.error ? null : email.normalized || null
  const normalizedPhone = phone.error ? null : phone.normalized || null
  if (!normalizedEmail && !normalizedPhone) return { ok: false, error: '申请共同跟进需要可核对的完整电话或邮箱' }
  const supabase = await createClient()
  const summaryParts = [
    input.name || '未填写客户名称',
    normalizedEmail || normalizedPhone || '',
    '申请共同跟进',
  ].filter(Boolean)
  const { data: requestId, error } = await supabase.rpc('approval_request_create', {
    p_action_key: 'customer.join_collaborator',
    p_entity_type: 'customer_join',
    p_entity_id: input.customerId,
    p_payload: {
      name: input.name || null,
      company: input.company || null,
      contact_person: input.contactPerson || null,
      country: input.country || null,
      email: normalizedEmail,
      phone: normalizedPhone,
      remarks: input.remarks || null,
      target_customer_id: input.customerId,
    },
    p_summary: summaryParts.join(' · '),
    p_amount: null,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/approvals')
  revalidatePath('/customers')
  return { ok: true, requestId: String(requestId) }
}

/** 主负责人或管理员添加共同跟进人。 */
export async function addCustomerCollaborator(
  customerId: string,
  userId: string,
): Promise<ActionResult & { id?: string }> {
  await requireProfile()
  if (!customerId || !userId) return { ok: false, error: '请选择要添加的共同跟进人' }
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('add_customer_collaborator', {
    p_customer_id: customerId,
    p_user_id: userId,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/customers')
  revalidatePath(`/customers/${customerId}`)
  return { ok: true, id: data ? String(data) : undefined }
}

/** 主负责人或管理员移除共同跟进人。 */
export async function removeCustomerCollaborator(
  customerId: string,
  userId: string,
): Promise<ActionResult> {
  await requireProfile()
  if (!customerId || !userId) return { ok: false, error: '参数无效' }
  const supabase = await createClient()
  const { error } = await supabase.rpc('remove_customer_collaborator', {
    p_customer_id: customerId,
    p_user_id: userId,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/customers')
  revalidatePath(`/customers/${customerId}`)
  return { ok: true }
}

/** 合并重复客户：把 sourceIds 对应的记录并入 masterId，源记录隐藏保留。 */
export async function mergeCustomers(
  masterId: string,
  sourceIds: string[],
): Promise<ActionResult & { masterId?: string }> {
  await requireProfile()
  if (!masterId) return { ok: false, error: '请选择要保留的主客户' }
  const sources = Array.from(new Set(sourceIds.filter((id) => id && id !== masterId)))
  if (sources.length === 0) return { ok: false, error: '请选择要合并进来的重复记录' }
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('merge_customers', {
    p_master_id: masterId,
    p_source_ids: sources,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/customers')
  revalidatePath(`/customers/${masterId}`)
  revalidatePath('/approvals')
  return { ok: true, masterId: data ? String(data) : masterId }
}

/** 将本人负责的客户（管理员可操作任意客户）手动移入公海。 */
export async function releaseCustomersToPublic(
  ids: string[],
): Promise<ActionResult & { count?: number }> {
  await requireProfile()
  if (!ids.length) return { ok: false, error: '请选择要移入公海的客户' }
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('release_customers_to_public', {
    p_customer_ids: ids,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/customers')
  revalidatePath('/approvals')
  return { ok: true, count: Number(data ?? 0) }
}

/** 从公海捡入私海，归当前账号负责；并发时只允许一人成功。 */
export async function claimPublicCustomer(
  id: string,
): Promise<ActionResult> {
  await requireProfile()
  if (!id) return { ok: false, error: '客户不存在' }
  const supabase = await createClient()
  const { error } = await supabase.rpc('claim_public_customer', {
    p_customer_id: id,
  })
  if (error) return { ok: false, error: error.message }
  revalidatePath('/customers')
  return { ok: true }
}

export async function updateCustomer(
  id: string,
  formData: FormData,
): Promise<ActionResult & { id?: string; customer?: Customer }> {
  await requireProfile()
  const parsed = parseCustomer(formData)
  if (!parsed.success) {
    return { ok: false, fieldErrors: parsed.error.flatten().fieldErrors }
  }
  if (parsed.data.logo_urls.some((url) => !customerLogoObjectPath(url))) {
    return { ok: false, error: 'Logo 必须通过客户资料上传' }
  }

  const supabase = await createClient()
  const { data: current, error: currentError } = await supabase
    .from('customers')
    .select('logo_urls, logo_url')
    .eq('id', id)
    .single()
  if (currentError) return { ok: false, error: currentError.message }

  const { error } = await supabase.from('customers').update(normalize(parsed.data, false)).eq('id', id)
  if (error) return { ok: false, error: error.message }

  const currentLogoUrls = current as { logo_urls: string[] | null; logo_url: string | null }
  const previousUrls: string[] = currentLogoUrls.logo_urls?.length
    ? currentLogoUrls.logo_urls
    : currentLogoUrls.logo_url
      ? [currentLogoUrls.logo_url]
      : []
  const removedPaths = previousUrls
    .filter((url) => !parsed.data.logo_urls.includes(url))
    .map(customerLogoObjectPath)
    .filter((path): path is string => path !== null)
  if (removedPaths.length) {
    await createAdminClient().storage.from('customer-assets').remove(removedPaths)
  }

  revalidatePath('/customers')
  revalidatePath(`/customers/${id}`)
  return { ok: true, id }
}

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/

/**
 * 指派客户标记。仅管理员可操作，且颜色必须来自预定义标记库
 * （finance_customer_commission_tags），传 null 表示清除标记。
 */
export async function updateCustomerTagColor(
  id: string,
  tagColor: string | null,
): Promise<ActionResult & { id?: string; customer?: Customer }> {
  await requireAdmin()
  if (tagColor !== null && !HEX_COLOR_RE.test(tagColor)) {
    return { ok: false, error: '颜色格式错误' }
  }

  const supabase = await createClient()

  if (tagColor !== null) {
    const { data: tag, error: tagError } = await supabase
      .from('finance_customer_commission_tags')
      .select('tag_color')
      .eq('tag_color', tagColor)
      .maybeSingle()
    if (tagError) return { ok: false, error: tagError.message }
    if (!tag) return { ok: false, error: '标记不存在，请从预定义标记中选择' }
  }

  const { data, error } = await supabase
    .from('customers')
    .update({ tag_color: tagColor })
    .eq('id', id)
    .select('*')
    .single()
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  return { ok: true, id, customer: data }
}

/**
 * 将客户移入回收站（软删除）。订单与 PI 的关联和快照全部保留，
 * 可在回收站恢复或彻底删除。数据库 RPC 会把写操作限定在本人客户或管理员。
 */
export async function deleteCustomer(
  id: string,
): Promise<ActionResult & { count?: number }> {
  await requireProfile()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('soft_delete_customers', {
    p_customer_ids: [id],
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  return { ok: true, count: data ?? 0 }
}

/**
 * 转移客户的当前负责人。历史 PI 创建人和姓名快照保持不变；
 * 新负责人通过客户归属继续访问该客户的历史资料。
 */
export async function transferCustomer(
  id: string,
  targetUserId: string,
): Promise<ActionResult> {
  await requireProfile()
  if (!targetUserId) return { ok: false, error: '请选择目标账号' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('transfer_customers', {
    p_customer_ids: [id],
    p_target_user_id: targetUserId,
    p_country: null,
    p_company: null,
    p_contact_person: null,
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  revalidatePath('/pi/history')
  return { ok: true }
}

/**
 * 将客户复制一份给另一账号（不复制 PI）。
 * 数据库 RPC 会原子校验全部源客户的存在性、所有权和目标账号状态。
 */
export async function copyCustomer(
  id: string,
  targetUserId: string,
): Promise<ActionResult> {
  await requireProfile()
  if (!targetUserId) return { ok: false, error: '请选择目标账号' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('copy_customers', {
    p_customer_ids: [id],
    p_target_user_id: targetUserId,
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  return { ok: true }
}

/** 批量转移客户的当前负责人；历史 PI 创建人和姓名快照保持不变。 */
export async function bulkTransferCustomers(
  ids: string[],
  targetUserId: string,
): Promise<ActionResult> {
  await requireProfile()
  if (!ids.length) return { ok: false, error: '未选择任何客户' }
  if (!targetUserId) return { ok: false, error: '请选择目标账号' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('transfer_customers', {
    p_customer_ids: ids,
    p_target_user_id: targetUserId,
    p_country: null,
    p_company: null,
    p_contact_person: null,
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  revalidatePath('/pi/history')
  return { ok: true }
}

/** 批量复制客户给另一账号（不复制 PI）。 */
export async function bulkCopyCustomers(
  ids: string[],
  targetUserId: string,
): Promise<ActionResult> {
  await requireProfile()
  if (!ids.length) return { ok: false, error: '未选择任何客户' }
  if (!targetUserId) return { ok: false, error: '请选择目标账号' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('copy_customers', {
    p_customer_ids: ids,
    p_target_user_id: targetUserId,
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  return { ok: true }
}

/**
 * 批量将客户移入回收站（软删除）。订单与 PI 的关联和快照全部保留。
 */
export async function bulkDeleteCustomers(
  ids: string[],
): Promise<ActionResult & { count?: number }> {
  await requireProfile()
  if (!ids.length) return { ok: false, error: '未选择任何客户' }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('soft_delete_customers', {
    p_customer_ids: ids,
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  return { ok: true, count: data ?? 0 }
}

/** 从回收站恢复客户；恢复后重新出现在客户列表与订单绑定选择中。仅管理员。 */
export async function restoreCustomers(
  ids: string[],
): Promise<ActionResult & { count?: number }> {
  await requireAdmin()
  if (!ids.length) return { ok: false, error: '未选择任何客户' }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('restore_customers', {
    p_customer_ids: ids,
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  return { ok: true, count: data ?? 0 }
}

/**
 * 从回收站彻底删除客户（不可恢复）。存在定制产品档案或收款转账记录时数据库会拒绝，
 * 相关订单与 PI 改为解绑并保留名称快照。仅管理员。
 */
export async function purgeCustomers(
  ids: string[],
): Promise<ActionResult & { count?: number }> {
  await requireAdmin()
  if (!ids.length) return { ok: false, error: '未选择任何客户' }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('purge_customers', {
    p_customer_ids: ids,
  })
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  revalidatePath('/pi/history')
  return { ok: true, count: data ?? 0 }
}

export interface BulkModifyPatch {
  country?: string
  company?: string
  contact_person?: string
  created_by?: string
}

/**
 * 批量修改选中客户的公共字段。仅更新填写了值的字段（留空即跳过）。
 * 归属账号（created_by）只表示客户当前负责人，历史 PI 创建人始终保持不变。
 */
export async function bulkModifyCustomers(
  ids: string[],
  patch: BulkModifyPatch,
): Promise<ActionResult> {
  await requireProfile()
  if (!ids.length) return { ok: false, error: '未选择任何客户' }

  const update: Record<string, string> = {}
  const country = patch.country ? normalizeCountry(patch.country) : null
  if (country) update.country = country
  if (patch.company && patch.company.trim()) update.company = patch.company.trim()
  if (patch.contact_person && patch.contact_person.trim())
    update.contact_person = patch.contact_person.trim()

  if (Object.keys(update).length === 0 && !patch.created_by) {
    return { ok: false, error: '请至少填写一个要修改的字段' }
  }

  const supabase = await createClient()

  if (patch.created_by) {
    const { error } = await supabase.rpc('transfer_customers', {
      p_customer_ids: ids,
      p_target_user_id: patch.created_by,
      p_country: update.country ?? null,
      p_company: update.company ?? null,
      p_contact_person: update.contact_person ?? null,
    })
    if (error) return { ok: false, error: error.message }
  } else {
    const { error } = await supabase.from('customers').update(update).in('id', ids)
    if (error) return { ok: false, error: error.message }
  }

  revalidatePath('/customers')
  if (patch.created_by) revalidatePath('/pi/history')
  return { ok: true }
}

/**
 * 批量调整选中客户的分组。groupId 传 null 表示改为「未分组」。
 */
export async function bulkUpdateGroupCustomers(
  ids: string[],
  groupId: string | null,
): Promise<ActionResult> {
  await requireProfile()
  if (!ids.length) return { ok: false, error: '未选择任何客户' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('customers')
    .update({ group_id: groupId })
    .in('id', ids)
  if (error) return { ok: false, error: error.message }

  revalidatePath('/customers')
  return { ok: true }
}
