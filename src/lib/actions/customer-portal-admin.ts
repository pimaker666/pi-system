'use server'

import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import {
  adminBindPortalAccountSchema,
  adminCreatePortalAccountSchema,
} from '@/schemas/portal'
import type { ActionResult } from './products'

function mapPortalAdminError(message: string): string {
  if (message.includes('Invalid login credentials')) return '邮箱或密码错误'
  if (message.includes('already been registered') || message.includes('already registered')) {
    return '该邮箱已注册，请直接绑定已有待审核账号'
  }
  if (message.includes('Customer must be an active private customer')) {
    return '只能绑定有效的私海客户（未删除、未合并）'
  }
  if (message.includes('Only pending or existing customer accounts')) {
    return '该账号不是待审核或外部客户账号，无法绑定为客户门户账号'
  }
  if (message.includes('Disabled accounts')) return '停用账号需先恢复后才能操作'
  if (message.includes('Only approved administrators')) {
    return '只有已通过审核的管理员可以管理外部客户账号'
  }
  if (message.includes('own account')) return '不能将自己的账号绑定为客户门户账号'
  if (message.includes('User does not exist')) return '用户不存在'
  return message
}

/** 管理员新建外部客户账号并绑定到一个有效私海客户。 */
export async function createCustomerPortalAccount(input: unknown): Promise<ActionResult> {
  await requireAdmin()
  const parsed = adminCreatePortalAccountSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? '参数不合法' }
  }
  const { email, password, full_name, customer_id } = parsed.data

  const admin = createAdminClient()
  let createdUserId: string | null = null
  try {
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name },
    })
    if (createError || !created?.user) {
      const detail = createError?.message || '创建账号失败'
      return { ok: false, error: mapPortalAdminError(detail) }
    }
    createdUserId = created.user.id

    const supabase = await createClient()
    const { error: linkError } = await supabase.rpc('admin_link_customer_portal_account', {
      p_user_id: createdUserId,
      p_customer_id: customer_id,
      p_full_name: full_name,
    })
    if (linkError) {
      // 绑定失败时清理刚创建的登录账号，避免留下无法使用的孤儿账号。
      await admin.auth.admin.deleteUser(createdUserId).catch(() => undefined)
      return { ok: false, error: mapPortalAdminError(linkError.message) }
    }
  } catch (error) {
    if (createdUserId) {
      await admin.auth.admin.deleteUser(createdUserId).catch(() => undefined)
    }
    return {
      ok: false,
      error: error instanceof Error ? `创建失败：${error.message}` : '创建外部客户账号失败',
    }
  }

  revalidatePath('/users')
  return { ok: true }
}

/** 管理员调整已有外部客户账号绑定的 CRM 客户。 */
export async function bindCustomerPortalAccount(input: unknown): Promise<ActionResult> {
  await requireAdmin()
  const parsed = adminBindPortalAccountSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? '参数不合法' }
  }

  const supabase = await createClient()
  const { error } = await supabase.rpc('admin_link_customer_portal_account', {
    p_user_id: parsed.data.user_id,
    p_customer_id: parsed.data.customer_id,
    p_full_name: parsed.data.full_name ?? null,
  })
  if (error) return { ok: false, error: mapPortalAdminError(error.message) }

  revalidatePath('/users')
  revalidatePath('/customers')
  return { ok: true }
}
