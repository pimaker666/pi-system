import { cache } from 'react'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import type { Customer } from '@/types'

export interface PortalContext {
  userId: string
  email: string
  fullName: string | null
  customerId: string
  customer: Customer
  /** 会话客户端：用于调用校验 auth.uid() 的安全定义者 RPC。 */
  supabase: Awaited<ReturnType<typeof createClient>>
  /** 服务端客户端：仅在通过门户身份校验后用于读取绑定客户数据。 */
  admin: ReturnType<typeof createAdminClient>
}

type PortalLookup =
  | { kind: 'unauthenticated' }
  | { kind: 'internal' }
  | { kind: 'pending' }
  | { kind: 'unavailable' }
  | { kind: 'ok'; context: PortalContext }

export const getPortalLookup = cache(async (): Promise<PortalLookup> => {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { kind: 'unauthenticated' }

  const admin = createAdminClient()
  const { data: profile } = await admin
    .from('profiles')
    .select('id, email, full_name, role, status')
    .eq('id', user.id)
    .maybeSingle()

  if (!profile) return { kind: 'unavailable' }
  if (profile.role !== 'customer') return { kind: 'internal' }
  if (profile.status !== 'approved') return { kind: 'pending' }

  const { data: binding } = await admin
    .from('customer_portal_accounts')
    .select('customer_id')
    .eq('user_id', user.id)
    .maybeSingle()
  if (!binding) return { kind: 'unavailable' }

  const { data: customer } = await admin
    .from('customers')
    .select('*')
    .eq('id', binding.customer_id)
    .is('deleted_at', null)
    .is('merged_into_id', null)
    .eq('pool_status', 'private')
    .maybeSingle()
  if (!customer) return { kind: 'unavailable' }

  return {
    kind: 'ok',
    context: {
      userId: user.id,
      email: profile.email as string,
      fullName: (profile.full_name as string | null) ?? null,
      customerId: customer.id as string,
      customer: customer as Customer,
      supabase,
      admin,
    },
  }
})

/** 门户页面/动作统一门禁：必须是已批准的客户角色且绑定有效私海客户。 */
export async function requirePortalCustomer(): Promise<PortalContext> {
  const lookup = await getPortalLookup()
  if (lookup.kind === 'unauthenticated') redirect('/login')
  if (lookup.kind === 'internal') redirect('/dashboard')
  if (lookup.kind === 'pending') redirect('/pending')
  if (lookup.kind === 'unavailable') redirect('/portal-unavailable')
  return lookup.context
}
