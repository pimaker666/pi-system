import Image from 'next/image'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { GitMerge } from 'lucide-react'
import { CustomerDetailEditButton } from '@/components/customers/customer-detail-edit-button'
import { CustomerOrdersTable, type CustomerOrderRow } from '@/components/customers/customer-orders-table'
import { CustomerTeamCard, type CustomerTeamMember } from '@/components/customers/customer-team-card'
import {
  CustomerMergeDialog,
  type MergeCandidate,
} from '@/components/customers/customer-merge-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { getCurrentProfile } from '@/lib/auth'
import { formatCountryName } from '@/lib/country-flags'
import { toImageSrc } from '@/lib/supabase/image'
import { createClient } from '@/lib/supabase/server'
import { displayProfileName, formatDate } from '@/lib/utils'
import type { Customer, CustomerCollaborator, CustomerGroup, Profile } from '@/types'

interface CandidateOrderRow {
  customer_id: string | null
  currency: string | null
  total_amount: number | string | null
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size))
  }
  return result
}

export default async function CustomerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ mergedFrom?: string }>
}) {
  const [{ id }, { mergedFrom }] = await Promise.all([params, searchParams])
  const supabase = await createClient()
  const profile = await getCurrentProfile()
  const [{ data: customer }, { data: groups }] = await Promise.all([
    supabase
      .from('customers')
      .select('*, customer_groups(name)')
      .eq('id', id)
      .maybeSingle(),
    supabase.from('customer_groups').select('*').order('name'),
  ])
  if (!customer) notFound()
  const customerRecord = customer as Customer
  // 旧合并链接跳转到主客户
  if (customerRecord.merged_into_id) {
    redirect(`/customers/${customerRecord.merged_into_id}${mergedFrom ? `?mergedFrom=${encodeURIComponent(mergedFrom)}` : '?mergedFrom=' + encodeURIComponent(id)}`)
  }

  const [
    { data: orders },
    { data: collaboratorRows },
    { data: profileData },
    { data: mergedChildren },
  ] = await Promise.all([
    supabase
      .from('business_orders')
      .select('id, order_number, external_order_number, order_date, currency, total_amount, shipping_fee, status, salesperson_id, salesperson_name_snapshot')
      .eq('customer_id', id)
      .is('voided_at', null)
      .order('order_date', { ascending: false }),
    supabase
      .from('customer_collaborators')
      .select('id, customer_id, user_id, added_by, created_at')
      .eq('customer_id', id)
      .order('created_at', { ascending: true }),
    supabase
      .from('profiles')
      .select('id, full_name, email, chinese_name, role, status')
      .order('full_name'),
    supabase
      .from('customers')
      .select('id, name, merged_at')
      .eq('merged_into_id', id)
      .order('merged_at', { ascending: false }),
  ])

  const orderIds = (orders ?? []).map((order) => order.id)
  const { data: orderItems } = orderIds.length
    ? await supabase
        .from('business_order_items')
        .select('id, order_id, name_snapshot, quantity, unit_price, sales_total_amount, line_amount, logistics_fee_amount, sort_order')
        .in('order_id', orderIds)
        .order('sort_order')
    : { data: [] as never[] }
  const itemsByOrder = new Map<string, typeof orderItems>()
  for (const item of orderItems ?? []) {
    const list = itemsByOrder.get(item.order_id) ?? []
    list.push(item)
    itemsByOrder.set(item.order_id, list)
  }
  const orderRows: CustomerOrderRow[] = (orders ?? []).map((order) => ({
    ...order,
    items: itemsByOrder.get(order.id) ?? [],
  }))

  const profiles = (profileData ?? []) as Pick<
    Profile,
    'id' | 'full_name' | 'email' | 'chinese_name' | 'role' | 'status'
  >[]
  const profileMap = new Map(profiles.map((item) => [item.id, item]))
  const profileLabel = (userId: string | null | undefined) => {
    if (!userId) return '未分配'
    const found = profileMap.get(userId)
    return found ? displayProfileName(found) : '未知账号'
  }

  const isAdmin = profile?.role === 'admin'
  const isOwner = !!profile && customerRecord.created_by === profile.id
  const collaborators = (collaboratorRows ?? []) as CustomerCollaborator[]
  const isCollaborator = !!profile && collaborators.some((row) => row.user_id === profile.id)
  const canManage = isAdmin || isOwner
  const canEdit = canManage || isCollaborator
  const canManageTeam = canManage && customerRecord.pool_status === 'private'

  const teamOwner: CustomerTeamMember | null = customerRecord.created_by
    ? {
        userId: customerRecord.created_by,
        name: profileLabel(customerRecord.created_by),
      }
    : null
  const teamCollaborators: CustomerTeamMember[] = collaborators.map((row) => ({
    userId: row.user_id,
    name: profileLabel(row.user_id),
    createdAt: row.created_at,
  }))
  const addableUsers = profiles
    .filter(
      (item) =>
        item.status === 'approved' &&
        item.id !== customerRecord.created_by &&
        !collaborators.some((row) => row.user_id === item.id),
    )
    .map((item) => ({ id: item.id, label: displayProfileName(item) }))

  // 合并候选：仅主负责人/管理员可见；管理员可选全部私海客户，其他人只选自己名下的私海客户
  let mergeCandidates: MergeCandidate[] = []
  if (canManage && customerRecord.pool_status === 'private') {
    let candidateQuery = supabase
      .from('customers')
      .select('id, name, company, email, phone, country, created_by')
      .is('deleted_at', null)
      .is('merged_into_id', null)
      .eq('pool_status', 'private')
    if (!isAdmin && profile) {
      candidateQuery = candidateQuery.eq('created_by', profile.id)
    }
    const { data: candidateData } = await candidateQuery.order('name')
    const candidateRows = (candidateData ?? []) as Array<
      Pick<Customer, 'id' | 'name' | 'company' | 'email' | 'phone' | 'country' | 'created_by'>
    >
    const candidateIds = candidateRows.map((item) => item.id)

    const orderRowsByCustomer = new Map<string, CandidateOrderRow[]>()
    if (candidateIds.length > 0) {
      const chunks = chunk(candidateIds, 100)
      const results = await Promise.all(
        chunks.map((ids) =>
          supabase
            .from('business_orders')
            .select('customer_id, currency, total_amount')
            .in('customer_id', ids)
            .is('voided_at', null),
        ),
      )
      for (const result of results) {
        for (const order of (result.data ?? []) as CandidateOrderRow[]) {
          if (!order.customer_id) continue
          const list = orderRowsByCustomer.get(order.customer_id) ?? []
          list.push(order)
          orderRowsByCustomer.set(order.customer_id, list)
        }
      }
    }

    const collaboratorsByCustomer = new Map<string, string[]>()
    if (candidateIds.length > 0) {
      const chunks = chunk(candidateIds, 100)
      const results = await Promise.all(
        chunks.map((ids) =>
          supabase
            .from('customer_collaborators')
            .select('customer_id, user_id')
            .in('customer_id', ids),
        ),
      )
      for (const result of results) {
        for (const row of (result.data ?? []) as Array<{ customer_id: string; user_id: string }>) {
          const list = collaboratorsByCustomer.get(row.customer_id) ?? []
          list.push(profileLabel(row.user_id))
          collaboratorsByCustomer.set(row.customer_id, list)
        }
      }
    }

    mergeCandidates = candidateRows.map((item) => {
      const candidateOrders = orderRowsByCustomer.get(item.id) ?? []
      const amountByCurrency = new Map<string, number>()
      for (const order of candidateOrders) {
        const amount = Number(order.total_amount ?? 0)
        if (!Number.isFinite(amount)) continue
        const currency = order.currency || 'CNY'
        amountByCurrency.set(currency, (amountByCurrency.get(currency) ?? 0) + amount)
      }
      return {
        id: item.id,
        name: item.name,
        company: item.company,
        email: item.email,
        phone: item.phone,
        country: formatCountryName(item.country),
        ownerId: item.created_by,
        ownerName: profileLabel(item.created_by),
        collaboratorNames: (collaboratorsByCustomer.get(item.id) ?? []).filter(Boolean),
        orderCount: candidateOrders.length,
        amounts: Array.from(amountByCurrency.entries())
          .map(([currency, amount]) => ({ currency, amount }))
          .sort((left, right) => right.amount - left.amount),
      }
    })
  }

  const logoUrls = customerRecord.logo_urls.length
    ? customerRecord.logo_urls
    : customerRecord.logo_url
      ? [customerRecord.logo_url]
      : []
  const address = [customerRecord.address, customerRecord.city, customerRecord.state, customerRecord.postal_code]
    .filter(Boolean)
    .join(' · ')
  const details = [
    ['客户名称', customerRecord.name],
    ['公司', customerRecord.company],
    ['品牌名字', customerRecord.brand_name],
    ['联系人', customerRecord.contact_person],
    ['国家', formatCountryName(customerRecord.country)],
    ['邮箱', customerRecord.email],
    ['电话', customerRecord.phone],
    ['地址', address || null],
    ['备注', customerRecord.remarks],
  ]
  const mergedList = (mergedChildren ?? []) as Array<{ id: string; name: string; merged_at: string | null }>

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold">{customerRecord.name}</h1>
            {customerRecord.pool_status === 'public' && (
              <Badge variant="outline" className="border-sky-200 bg-sky-50 font-normal text-sky-700">
                公海客户
              </Badge>
            )}
            {collaborators.length > 0 && (
              <Badge className="border-blue-200 bg-blue-50 font-normal text-blue-700 hover:bg-blue-50">
                共同跟进中
              </Badge>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            客户下单明细
            {teamOwner && (
              <span className="ml-2 text-muted-foreground/80">
                归属：{teamOwner.name}
                {collaborators.length > 0 ? ` · 共同跟进 ${collaborators.length} 人` : ''}
              </span>
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManage && customerRecord.pool_status === 'private' && (
            <CustomerMergeDialog
              customerId={id}
              canManage={canManage}
              candidates={mergeCandidates}
              isAdmin={isAdmin}
            />
          )}
          <Button asChild variant="outline">
            <Link href="/customers">返回客户列表</Link>
          </Button>
        </div>
      </div>

      {mergedFrom && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <GitMerge className="mt-0.5 h-4 w-4 shrink-0" />
          <span>原重复客户记录已合并到本客户，其订单与资料已统一归集到当前客户。</span>
        </div>
      )}

      {mergedList.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
          <GitMerge className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            <b className="font-medium text-foreground">已合并的重复记录（{mergedList.length}）：</b>
            {mergedList
              .map(
                (item) =>
                  `${item.name}${item.merged_at ? `（${formatDate(item.merged_at)}）` : ''}`,
              )
              .join('、')}
            。源记录不删除、不参与常规列表与查重，访问原链接会自动跳转到本客户。
          </span>
        </div>
      )}

      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0">
          <CardTitle>客户信息</CardTitle>
          {canEdit && (
            <CustomerDetailEditButton customer={customerRecord} groups={(groups ?? []) as CustomerGroup[]} />
          )}
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-5 sm:flex-row">
            {logoUrls.length > 0 && (
              <div className="grid shrink-0 grid-cols-2 gap-2 sm:grid-cols-3">
                {logoUrls.map((url, index) => (
                  <div key={url} className="relative h-20 w-20 overflow-hidden rounded-md border bg-muted">
                    <Image src={toImageSrc(url)} alt={`${customerRecord.name} Logo ${index + 1}`} fill className="object-contain p-2" sizes="80px" />
                  </div>
                ))}
              </div>
            )}
            <dl className="grid flex-1 gap-x-8 gap-y-5 sm:grid-cols-2 lg:grid-cols-4">
              {details.map(([label, value]) => (
                <div key={label} className={label === '备注' ? 'sm:col-span-2 lg:col-span-4' : ''}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="mt-1 whitespace-pre-wrap break-words font-medium">{value || '—'}</dd>
                </div>
              ))}
            </dl>
          </div>
        </CardContent>
      </Card>

      <CustomerTeamCard
        customerId={id}
        owner={teamOwner}
        collaborators={teamCollaborators}
        canManage={canManageTeam}
        addableUsers={addableUsers}
      />

      <Card>
        <CardHeader><CardTitle>订单明细</CardTitle></CardHeader>
        <CardContent className="p-0">
          <CustomerOrdersTable orders={orderRows} fromCustomerId={id} />
        </CardContent>
      </Card>
    </div>
  )
}
