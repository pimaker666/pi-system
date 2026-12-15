import { createClient } from '@/lib/supabase/server'
import { requireFinanceAccess } from '@/lib/auth'
import { UserTable } from '@/components/users/user-table'
import { PermissionPageNav } from '@/components/users/permission-page-nav'
import type { Profile, ProfileShopGroup } from '@/types'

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
      />
    </div>
  )
}
