import { createClient } from '@/lib/supabase/server'
import { requireFinanceAccess } from '@/lib/auth'
import { createAdminClient } from '@/lib/supabase/admin'
import { UserTable } from '@/components/users/user-table'
import { PermissionPageNav } from '@/components/users/permission-page-nav'
import type { Profile, ProfileShopGroup } from '@/types'
import type { PortalCustomerOption } from '@/components/users/customer-portal-account-dialog'

export default async function UsersPage() {
  const me = await requireFinanceAccess()
  const supabase = await createClient()

  const [{ data }, { data: shopGroupData }, { data: profileShopGroupData }] = await Promise.all([
    supabase
      .from('profiles')
      .select('id, email, full_name, chinese_name, role, status, supervisor_id, created_at')
      .order('created_at', { ascending: true }),
    supabase
      .from('finance_daily_order_shop_groups')
      .select('id, name')
      .order('name', { ascending: true }),
    supabase.from('profile_shop_groups').select('profile_id, shop_group_id'),
  ])

  const shopGroups = ((shopGroupData ?? []) as Array<{ id: string; name: string }>)
    .map((group) => ({ id: group.id, name: group.name.trim() }))
    .filter((group) => group.id.length > 0 && group.name.length > 0)
  const groupIdsByProfile = new Map<string, Set<string>>()
  for (const row of (profileShopGroupData ?? []) as Pick<
    ProfileShopGroup,
    'profile_id' | 'shop_group_id'
  >[]) {
    const set = groupIdsByProfile.get(row.profile_id) ?? new Set<string>()
    set.add(row.shop_group_id)
    groupIdsByProfile.set(row.profile_id, set)
  }

  const isAdmin = me.role === 'admin'
  const portalBindings: Record<string, { customerId: string; customerName: string }> = {}
  let portalCustomers: PortalCustomerOption[] = []
  if (isAdmin) {
    const admin = createAdminClient()
    const [{ data: bindingRows }, { data: customerRows }] = await Promise.all([
      admin.from('customer_portal_accounts').select('user_id, customer_id'),
      admin
        .from('customers')
        .select('id, name, company, email')
        .is('deleted_at', null)
        .is('merged_into_id', null)
        .eq('pool_status', 'private')
        .order('name', { ascending: true })
        .limit(2000),
    ])
    portalCustomers = ((customerRows ?? []) as PortalCustomerOption[]).map((customer) => ({
      id: customer.id,
      name: customer.name,
      company: customer.company,
      email: customer.email,
    }))
    const customerNameById = new Map(portalCustomers.map((customer) => [customer.id, customer.name]))
    for (const row of (bindingRows ?? []) as Array<{ user_id: string; customer_id: string }>) {
      portalBindings[row.user_id] = {
        customerId: row.customer_id,
        customerName: customerNameById.get(row.customer_id) ?? '未知客户',
      }
    }
  }

  const users = (
    (data ?? []) as Pick<
      Profile,
      'id' | 'email' | 'full_name' | 'chinese_name' | 'role' | 'status' | 'supervisor_id' | 'created_at'
    >[]
  ).map((user) => ({
    ...user,
    shop_group_ids: shopGroups
      .filter((group) => groupIdsByProfile.get(user.id)?.has(group.id))
      .map((group) => group.id),
  }))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">账号管理</h1>
        <p className="text-sm text-muted-foreground">
          管理账号状态、基础角色、组织上级、店铺分组和离职交接。账号例外权限与审批记录可从下方导航进入。
        </p>
      </div>

      <PermissionPageNav active="/users" showConfiguration={me.role === 'admin'} />
      <UserTable
        users={users}
        shopGroups={shopGroups}
        currentUserId={me.id}
        currentUserRole={me.role}
        portalBindings={portalBindings}
        portalCustomers={portalCustomers}
      />
    </div>
  )
}
