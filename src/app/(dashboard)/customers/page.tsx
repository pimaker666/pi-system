import Link from 'next/link'
import { redirect } from 'next/navigation'
import { unstable_cache } from 'next/cache'
import { UsersRound } from 'lucide-react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { getCurrentProfile } from '@/lib/auth'
import { cn, displayProfileName } from '@/lib/utils'
import { customerTenureMonths, customerDaysSinceLastOrder } from '@/lib/customer-tenure'
import { getBusinessDateKey } from '@/lib/business-orders'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NewCustomerButton } from '@/components/customers/new-customer-button'
import { CustomerListClient } from '@/components/customers/customer-list-client'
import { CustomerRecycleBin } from '@/components/customers/customer-recycle-bin'
import { PublicCustomerPool } from '@/components/customers/public-customer-pool'
import { CustomerDuplicateCheck } from '@/components/customers/customer-duplicate-check'
import type {
  CustomerCollaboratorMap,
  CustomerOrderStatsMap,
  CustomerRow,
  CustomerSortField,
} from '@/components/customers/customer-table'
import type { OwnerOption } from '@/components/shared/owner-filter'
import type { CustomerAcquisitionShop, CustomerCommissionTag, CustomerGroup, Profile } from '@/types'

const customerSortFields: CustomerSortField[] = [
  'amount',
  'lastOrder',
  'createdAt',
  'tenure',
  'customOrderCount',
  'dealOrderCount',
  'yearOrderCount',
  'daysSinceLastOrder',
]

const CUSTOMER_STATS_TTL_SECONDS = 30

// 近一年统计 RPC 按月表全量聚合，是筛选点击重渲染的最大开销；
// 按查看者缓存 30s（RPC 是 security invoker，结果随 RLS 可见范围变化，
// admin/finance 全量一致共享一键，其余按用户 ID 分键），筛选点击不再重复聚合。
async function fetchCustomerOrderStats(
  supabase: SupabaseClient,
  viewerId: string,
  privileged: boolean,
): Promise<CustomerOrderStatsMap> {
  return unstable_cache(
    async () => {
      const { data: customerRows } = await supabase
        .from('customers')
        .select('id')
        .is('deleted_at', null)
        .is('merged_into_id', null)
      const ids = ((customerRows ?? []) as Array<{ id: string }>).map((row) => row.id)
      if (ids.length === 0) return {} as CustomerOrderStatsMap
      const { data } = await supabase.rpc('get_customer_order_stats', { p_customer_ids: ids })
      const map: CustomerOrderStatsMap = {}
      for (const s of (data ?? []) as {
        customer_id: string
        last_year_amounts: Record<string, number | string> | null
        last_order_date: string | null
        custom_order_count: number | null
        first_order_date: string | null
        deal_order_count: number | null
        last_year_order_count: number | null
        avg_order_interval_days: number | null
      }[]) {
        const rawAmounts =
          s.last_year_amounts && typeof s.last_year_amounts === 'object' && !Array.isArray(s.last_year_amounts)
            ? s.last_year_amounts
            : {}
        const lastYearAmounts = Object.entries(rawAmounts)
          .map(([currency, value]) => ({ currency, amount: Number(value ?? 0) }))
          .filter((item) => Number.isFinite(item.amount) && item.amount > 0)
          .sort((left, right) =>
            right.amount - left.amount || left.currency.localeCompare(right.currency))
        map[s.customer_id] = {
          lastYearAmounts,
          lastOrderDate: s.last_order_date,
          customOrderCount: Number(s.custom_order_count ?? 0),
          firstOrderDate: s.first_order_date,
          dealOrderCount: Number(s.deal_order_count ?? 0),
          lastYearOrderCount: Number(s.last_year_order_count ?? 0),
          avgOrderIntervalDays:
            s.avg_order_interval_days == null ? null : Number(s.avg_order_interval_days),
        }
      }
      return map
    },
    ['customer-order-stats', privileged ? 'privileged' : viewerId],
    { revalidate: CUSTOMER_STATS_TTL_SECONDS },
  )()
}

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; group?: string; country?: string; owner?: string; amountMin?: string; amountMax?: string; lastOrderFrom?: string; lastOrderTo?: string; sortBy?: string; sortDirection?: string; view?: string; pool?: string; mine?: string }>
}) {
  const rawParams = await searchParams
  const { q, group, country, owner, amountMin, amountMax, lastOrderFrom, lastOrderTo, sortBy: rawSortBy, sortDirection: rawSortDirection, view, pool } = rawParams
  // 分组/国家/账号支持多选（逗号分隔），空数组 = 全部
  const splitParam = (value: string | undefined) => value?.split(',').filter(Boolean) ?? []
  const groupValues = splitParam(group)
  const countryValues = splitParam(country)
  const ownerValues = splitParam(owner)
  const sortBy = customerSortFields.includes(rawSortBy as CustomerSortField)
    ? rawSortBy as CustomerSortField
    : 'amount'
  const sortDirection = rawSortDirection === 'asc' ? 'asc' : 'desc'
  const isTrash = view === 'trash'
  const isPublicPool = !isTrash && pool === 'public'
  const mine = !isTrash && !isPublicPool && (rawParams.mine === 'owned' || rawParams.mine === 'collab')
    ? rawParams.mine
    : null
  const profile = await getCurrentProfile()
  const isAdmin = profile?.role === 'admin'
  // 回收站仅管理员可见：入口隐藏 + 直链访问弹回列表。
  if (isTrash && !isAdmin) redirect('/customers')
  const supabase = await createClient()

  let customerQuery = supabase
    .from('customers')
    .select('*, customer_groups(name)')
    .is('merged_into_id', null)
    .order(isTrash ? 'deleted_at' : isPublicPool ? 'public_released_at' : 'created_at', { ascending: false })

  customerQuery = isTrash
    ? customerQuery.not('deleted_at', 'is', null)
    : customerQuery.is('deleted_at', null).eq('pool_status', isPublicPool ? 'public' : 'private')

  if (q?.trim()) {
    const term = q.trim()
    customerQuery = customerQuery.or(
      `name.ilike.%${term}%,company.ilike.%${term}%,email.ilike.%${term}%,phone.ilike.%${term}%`,
    )
  }
  if (!isTrash) {
    const noneSelected = groupValues.includes('__none__')
    const groupIds = groupValues.filter((value) => value !== '__none__')
    if (noneSelected && groupIds.length > 0) {
      customerQuery = customerQuery.or(`group_id.is.null,group_id.in.(${groupIds.join(',')})`)
    } else if (noneSelected) {
      customerQuery = customerQuery.is('group_id', null)
    } else if (groupIds.length > 0) {
      customerQuery = customerQuery.in('group_id', groupIds)
    }
    if (countryValues.length > 0) customerQuery = customerQuery.in('country', countryValues)
  }
  if (isAdmin && !isTrash && !isPublicPool && ownerValues.length > 0 && !mine) {
    customerQuery = customerQuery.in('created_by', ownerValues)
  }
  if (mine && profile) {
    if (mine === 'owned') {
      customerQuery = customerQuery.eq('created_by', profile.id)
    } else {
      const { data: collabRows } = await supabase
        .from('customer_collaborators')
        .select('customer_id')
        .eq('user_id', profile.id)
      const collabIds = (collabRows ?? []).map((row: { customer_id: string }) => row.customer_id)
      customerQuery = collabIds.length
        ? customerQuery.in('id', collabIds)
        : customerQuery.eq('id', '00000000-0000-0000-0000-000000000000')
    }
  }

  const [
    { data: customerData },
    { data: groupData },
    { data: profileData },
    { data: countryData },
    { data: tagData },
    { count: privateCount },
    { count: publicCount },
    shopResult,
  ] = await Promise.all([
    customerQuery,
    supabase.from('customer_groups').select('*').order('name'),
    supabase
      .from('profiles')
      .select('id, full_name, email, chinese_name, role, status')
      .order('full_name'),
    supabase
      .from('customers')
      .select('country')
      .is('deleted_at', null)
      .is('merged_into_id', null)
      .eq('pool_status', isPublicPool ? 'public' : 'private'),
    supabase
      .from('finance_customer_commission_tags')
      .select('tag_color, label, product_commission_rate, sort_order')
      .order('sort_order', { ascending: true })
      .order('label', { ascending: true }),
    supabase
      .from('customers')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
      .is('merged_into_id', null)
      .eq('pool_status', 'private'),
    supabase
      .from('customers')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
      .is('merged_into_id', null)
      .eq('pool_status', 'public'),
    isTrash || isPublicPool ? null : supabase.rpc('list_customer_acquisition_shops'),
  ])

  const shopNames = new Map(
    ((shopResult?.data ?? []) as CustomerAcquisitionShop[]).map(({ id, name }) => [id, name]),
  )
  let customers = ((customerData ?? []) as CustomerRow[]).map((customer) => ({
    ...customer,
    acquisition_shop_name: customer.acquisition_shop_id
      ? shopNames.get(customer.acquisition_shop_id) ?? null
      : null,
  }))
  const groups = (groupData ?? []) as CustomerGroup[]
  const customerTags: CustomerCommissionTag[] = (
    (tagData ?? []) as Array<{
      tag_color: string
      label: string
      product_commission_rate: number | string
      sort_order: number | string
    }>
  ).map((row) => ({
    tag_color: row.tag_color,
    label: row.label,
    product_commission_rate: Number(row.product_commission_rate),
    sort_order: Number(row.sort_order),
  }))
  const profiles = (profileData ?? []) as Pick<
    Profile,
    'id' | 'full_name' | 'email' | 'chinese_name' | 'role' | 'status'
  >[]
  const profileNameMap = new Map(profiles.map((item) => [item.id, displayProfileName(item)]))

  // 列表归属列展示共同跟进人（仅当前可见客户）
  const collaboratorsByCustomer: CustomerCollaboratorMap = {}
  if (!isTrash && customers.length > 0) {
    const visibleIds = customers.map((customer) => customer.id)
    const chunks: string[][] = []
    for (let index = 0; index < visibleIds.length; index += 100) {
      chunks.push(visibleIds.slice(index, index + 100))
    }
    const results = await Promise.all(
      chunks.map((chunk) =>
        supabase
          .from('customer_collaborators')
          .select('customer_id, user_id')
          .in('customer_id', chunk),
      ),
    )
    for (const result of results) {
      for (const row of (result.data ?? []) as Array<{ customer_id: string; user_id: string }>) {
        const list = collaboratorsByCustomer[row.customer_id] ?? []
        list.push({
          userId: row.user_id,
          name: profileNameMap.get(row.user_id) ?? '未知账号',
        })
        collaboratorsByCustomer[row.customer_id] = list
      }
    }
  }

  const statsMap: CustomerOrderStatsMap =
    !isTrash && customers.length > 0 && profile
      ? await fetchCustomerOrderStats(supabase, profile.id, isAdmin || profile.role === 'finance')
      : {}

  const minAmount = Number(amountMin)
  const maxAmount = Number(amountMax)
  const amountTotal = (stats: CustomerOrderStatsMap[string] | undefined) =>
    stats?.lastYearAmounts.reduce((sum, item) => sum + item.amount, 0) ?? 0
  // 排序时逐对比较，今天基准与天数先按客户算一次，避免反复构建 Intl 格式化器
  const daysSinceLastOrder = new Map<string, number | undefined>()
  if (!isTrash && !isPublicPool) {
    const todayKey = getBusinessDateKey()
    for (const customer of customers) {
      daysSinceLastOrder.set(
        customer.id,
        customerDaysSinceLastOrder(statsMap[customer.id]?.lastOrderDate, todayKey),
      )
    }
  }
  if (!isTrash && !isPublicPool) {
    customers = customers.filter((customer) => {
      const stats = statsMap[customer.id]
      if (Number.isFinite(minAmount) && minAmount > 0 && amountTotal(stats) < minAmount) return false
      if (Number.isFinite(maxAmount) && maxAmount > 0 && amountTotal(stats) > maxAmount) return false
      if (lastOrderFrom && (!stats?.lastOrderDate || stats.lastOrderDate < lastOrderFrom)) return false
      if (lastOrderTo && (!stats?.lastOrderDate || stats.lastOrderDate > lastOrderTo)) return false
      return true
    })
    customers.sort((left, right) => {
      const sortValue = (customer: CustomerRow): number | string | undefined => {
        const stats = statsMap[customer.id]
        if (sortBy === 'amount') return amountTotal(stats)
        if (sortBy === 'lastOrder') return stats?.lastOrderDate ?? undefined
        if (sortBy === 'createdAt') return customer.created_at
        if (sortBy === 'tenure') return customerTenureMonths(stats?.firstOrderDate)
        if (sortBy === 'dealOrderCount') return stats?.dealOrderCount ?? 0
        if (sortBy === 'yearOrderCount') return stats?.lastYearOrderCount ?? 0
        if (sortBy === 'daysSinceLastOrder') return daysSinceLastOrder.get(customer.id)
        return stats?.customOrderCount ?? 0
      }
      const leftValue = sortValue(left)
      const rightValue = sortValue(right)
      if (leftValue === undefined || rightValue === undefined) {
        if (leftValue === rightValue) return 0
        return leftValue === undefined ? 1 : -1
      }
      const difference = typeof leftValue === 'number' && typeof rightValue === 'number'
        ? leftValue - rightValue
        : String(leftValue).localeCompare(String(rightValue))
      return sortDirection === 'asc' ? difference : -difference
    })
  }

  const staffProfiles = profiles.filter((p) => p.role !== 'customer')
  const owners: OwnerOption[] = staffProfiles.map((p) => ({
    id: p.id,
    label: displayProfileName(p),
  }))
  const transferOwners: OwnerOption[] = staffProfiles
    .filter((p) => p.status === 'approved' && p.role !== 'finance')
    .map((p) => ({ id: p.id, label: displayProfileName(p) }))

  const countries = Array.from(
    new Set(
      (countryData ?? [])
        .map((r: { country: string | null }) => r.country)
        .filter(Boolean) as string[],
    ),
  ).sort()

  const publicLastOrderMap: Record<string, string | null> = {}
  if (isPublicPool) {
    for (const customer of customers) {
      publicLastOrderMap[customer.id] = statsMap[customer.id]?.lastOrderDate ?? null
    }
  }

  const mineHref = (value: 'owned' | 'collab' | null) => {
    const params = new URLSearchParams()
    for (const [key, raw] of Object.entries(rawParams)) {
      if (!raw || key === 'view' || key === 'pool' || key === 'mine' || key === 'owner') continue
      params.set(key, raw)
    }
    if (value) params.set('mine', value)
    const qs = params.toString()
    return qs ? `/customers?${qs}` : '/customers'
  }

  const viewTab = (href: string, active: boolean, label: string) => (
    <Link
      href={href}
      className={cn(
        'rounded px-3 py-1 text-sm',
        active ? 'bg-primary text-primary-foreground' : 'text-muted-foreground',
      )}
    >
      {label}
    </Link>
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">{isTrash ? '客户回收站' : '客户'}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-md border p-0.5">
            {viewTab('/customers', !isTrash && !isPublicPool, `私海客户 ${privateCount ?? 0}`)}
            {viewTab('/customers?pool=public', isPublicPool, `公海客户 ${publicCount ?? 0}`)}
            {isAdmin && viewTab('/customers?view=trash', isTrash, '回收站')}
          </div>
          {!isTrash && (
            <>
              <CustomerDuplicateCheck />
              <Button asChild variant="outline">
                <Link href="/customers/groups">
                  <UsersRound className="h-4 w-4" />
                  管理分组
                </Link>
              </Button>
              <NewCustomerButton groups={groups} />
            </>
          )}
        </div>
      </div>

      {isTrash ? (
        <>
          <form className="flex gap-2" action="/customers">
            <input type="hidden" name="view" value="trash" />
            <Input name="q" defaultValue={q ?? ''} placeholder="按客户名称/公司搜索…" className="max-w-xs" />
            <Button type="submit" variant="outline">
              搜索
            </Button>
          </form>
          <CustomerRecycleBin customers={customers} owners={owners} isAdmin={isAdmin} />
        </>
      ) : isPublicPool ? (
        <>
          <PublicCustomerPool
            customers={customers}
            groups={groups}
            countries={countries}
            q={q ?? ''}
            group={groupValues}
            country={countryValues}
            lastOrderMap={publicLastOrderMap}
          />
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-1 rounded-md border p-0.5 w-fit">
            {viewTab(mineHref(null), !mine, '全部私海')}
            {viewTab(mineHref('owned'), mine === 'owned', '我负责的')}
            {viewTab(mineHref('collab'), mine === 'collab', '我共同跟进的')}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground">
            <span>
              <b className="font-medium text-foreground">私海客户</b>：主负责人、共同跟进人、上级主管与管理员可见
            </span>
            <span className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <i className="inline-block h-1.5 w-1.5 rounded-full bg-blue-600" />
                归属人可见
              </span>
              <span>点「移入公海」后全员可见</span>
            </span>
          </div>
          {shopResult?.error && (
            <p role="status" className="text-sm text-muted-foreground">
              暂时无法读取获客渠道，其他客户信息不受影响。
            </p>
          )}
          <CustomerListClient
            customers={customers}
            groups={groups}
            countries={countries}
            owners={owners}
            transferOwners={transferOwners}
            isAdmin={isAdmin}
            q={q ?? ''}
            group={groupValues}
            country={countryValues}
            owner={ownerValues}
            amountMin={amountMin ?? ''}
            amountMax={amountMax ?? ''}
            lastOrderFrom={lastOrderFrom ?? ''}
            lastOrderTo={lastOrderTo ?? ''}
            stats={statsMap}
            customerTags={customerTags}
            sortBy={sortBy}
            sortDirection={sortDirection}
            currentUserId={profile?.id}
            collaboratorsByCustomer={collaboratorsByCustomer}
          />
        </>
      )}
    </div>
  )
}
