'use client'

import Link from 'next/link'
import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Check, ChevronDown, Save, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Card, CardContent } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  approveUser,
  deleteUser,
  setUserManager,
  setUserRole,
  setUserShopGroups,
  updateUserChineseName,
} from '@/lib/actions/users'
import { ResetPasswordDialog } from './reset-password-dialog'
import {
  CreateCustomerPortalAccountDialog,
  RebindCustomerPortalDialog,
  type PortalCustomerOption,
} from './customer-portal-account-dialog'
import { AccountLifecycleActions } from './account-lifecycle-actions'
import { formatDate } from '@/lib/utils'
import type { Profile, UserRole } from '@/types'

export interface UserTableShopGroup {
  id: string
  name: string
}

interface UserTableProps {
  users: (Pick<
    Profile,
    'id' | 'email' | 'full_name' | 'chinese_name' | 'role' | 'status' | 'supervisor_id' | 'created_at'
  > & { shop_group_ids: string[] })[]
  shopGroups: UserTableShopGroup[]
  currentUserId: string
  currentUserRole: UserRole
  portalBindings?: Record<string, { customerId: string; customerName: string }>
  portalCustomers?: PortalCustomerOption[]
}

function ShopGroupEditor({
  userId,
  shopGroups,
  selectedIds,
  disabled,
}: {
  userId: string
  shopGroups: UserTableShopGroup[]
  selectedIds: string[]
  disabled: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<string[]>(selectedIds)
  const [saving, startSaving] = useTransition()
  const selectedKey = selectedIds.join('\u0000')

  // 仅当已选分组实际发生变化时同步草稿，避免父组件刷新重置未保存的选择。
  useEffect(() => {
    setDraft(selectedKey ? selectedKey.split('\u0000') : [])
  }, [selectedKey])

  const selectedGroups = shopGroups.filter((group) => selectedIds.includes(group.id))
  const draftSet = new Set(draft)
  const changed =
    draft.length !== selectedIds.length || draft.some((id) => !selectedIds.includes(id))

  function toggle(groupId: string) {
    setDraft((current) =>
      current.includes(groupId)
        ? current.filter((id) => id !== groupId)
        : [...current, groupId],
    )
  }

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) setDraft(selectedIds)
    setOpen(nextOpen)
  }

  function handleSave() {
    startSaving(async () => {
      const result = await setUserShopGroups(userId, draft)
      if (result.ok) {
        toast.success(draft.length > 0 ? '店铺分组已更新' : '已清空店铺分组')
        setOpen(false)
        router.refresh()
      } else {
        toast.error(result.error ?? '保存失败')
      }
    })
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled || saving || shopGroups.length === 0}
          title={
            shopGroups.length === 0
              ? '请先在每日订单设置中创建店铺分组'
              : selectedGroups.map((group) => group.name).join('、') || '选择店铺分组'
          }
          className="flex h-9 w-44 items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-1 text-left text-sm shadow-sm disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span className="truncate">
            {selectedGroups.length === 0
              ? shopGroups.length === 0
                ? '暂无店铺分组'
                : '未设置店铺分组'
              : selectedGroups.map((group) => group.name).join('、')}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60 p-1.5" sideOffset={4}>
        <div className="flex items-center justify-between gap-2 border-b px-2 pb-1.5 text-xs">
          <span className="text-muted-foreground">可多选，工作台按所属分组统计</span>
          <button
            type="button"
            className="shrink-0 text-muted-foreground hover:underline"
            onClick={() => setDraft([])}
          >
            清空
          </button>
        </div>
        <div className="max-h-64 space-y-0.5 overflow-y-auto pt-1">
          {shopGroups.map((group) => (
            <label
              key={group.id}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted"
            >
              <input
                type="checkbox"
                checked={draftSet.has(group.id)}
                onChange={() => toggle(group.id)}
                className="h-4 w-4 shrink-0 accent-primary"
              />
              <span className="truncate">{group.name}</span>
            </label>
          ))}
        </div>
        <div className="mt-1 flex items-center justify-end gap-2 border-t px-2 pt-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={saving}
            onClick={() => setOpen(false)}
          >
            取消
          </Button>
          <Button type="button" size="sm" disabled={saving || !changed} onClick={handleSave}>
            {saving ? '保存中…' : '保存'}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function ChineseNameEditor({ userId, initialValue }: { userId: string; initialValue: string | null }) {
  const router = useRouter()
  const [value, setValue] = useState(initialValue ?? '')
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    setValue(initialValue ?? '')
  }, [initialValue])

  const normalizedValue = value.trim()
  const unchanged = normalizedValue === (initialValue ?? '')

  function handleSave() {
    startTransition(async () => {
      const result = await updateUserChineseName(userId, normalizedValue)
      if (result.ok) {
        setValue(normalizedValue)
        toast.success(normalizedValue ? '中文名已更新' : '中文名已清空')
        router.refresh()
      } else {
        toast.error(result.error ?? '保存失败')
      }
    })
  }

  return (
    <div className="flex min-w-44 items-center gap-2">
      <Input
        value={value}
        maxLength={50}
        placeholder="请输入中文名"
        disabled={pending}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !unchanged && !pending) handleSave()
        }}
      />
      <Button
        type="button"
        size="icon"
        variant="outline"
        disabled={pending || unchanged}
        aria-label="保存中文名"
        title="保存中文名"
        onClick={handleSave}
      >
        <Save className="h-4 w-4" />
      </Button>
    </div>
  )
}

export function UserTable({
  users,
  shopGroups,
  currentUserId,
  currentUserRole,
  portalBindings = {},
  portalCustomers = [],
}: UserTableProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const canAdministerUsers = currentUserRole === 'admin'
  const adminCount = users.filter((u) => u.role === 'admin' && u.status === 'approved').length
  const shopGroupNameById = new Map(shopGroups.map((group) => [group.id, group.name]))
  const roleLabels: Record<UserRole, string> = {
    admin: '管理员',
    finance: '财务',
    sales: '业务员',
    supervisor: '业务主管',
    operations: '运营',
    customer: '外部客户',
  }

  const NO_MANAGER = '__none__'
  // Approved admins and supervisors are the only valid superiors.
  const managerCandidates = users.filter(
    (u) => u.status === 'approved' && (u.role === 'admin' || u.role === 'supervisor'),
  )
  const displayName = (u: (typeof users)[number]) =>
    u.chinese_name?.trim() || u.full_name?.trim() || u.email
  const nameById = new Map(users.map((u) => [u.id, displayName(u)]))

  function handleRoleChange(id: string, nextRole: UserRole) {
    startTransition(async () => {
      const result = await setUserRole(id, nextRole)
      if (result.ok) {
        toast.success('用户角色已更新')
        router.refresh()
      } else {
        toast.error(result.error ?? '操作失败')
      }
    })
  }

  function handleManagerChange(id: string, value: string) {
    const managerId = value === NO_MANAGER ? null : value
    startTransition(async () => {
      const result = await setUserManager(id, managerId)
      if (result.ok) {
        toast.success(managerId ? '上级已更新' : '已清除上级')
        router.refresh()
      } else {
        toast.error(result.error ?? '操作失败')
      }
    })
  }

  function handleApprove(id: string) {
    startTransition(async () => {
      const result = await approveUser(id)
      if (result.ok) {
        toast.success('已通过审核，该用户现在可以登录使用')
        router.refresh()
      } else {
        toast.error(result.error ?? '操作失败')
      }
    })
  }

  function handleDelete(id: string, email: string) {
    if (!window.confirm(`确定删除待审核误建账号「${email}」吗？仅无任何业务引用时允许删除。`)) {
      return
    }
    startTransition(async () => {
      const result = await deleteUser(id)
      if (result.ok) {
        toast.success('用户已删除')
        router.refresh()
      } else {
        toast.error(result.error ?? '删除失败')
      }
    })
  }

  return (
    <div className="space-y-3">
      {canAdministerUsers && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            外部客户账号仅可访问客户门户，须绑定一个有效私海客户；同一客户可建多个账号。
          </p>
          <CreateCustomerPortalAccountDialog customers={portalCustomers} />
        </div>
      )}
      <Card>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>邮箱</TableHead>
              <TableHead>姓名</TableHead>
              <TableHead>中文名</TableHead>
              <TableHead>角色</TableHead>
              <TableHead>上级</TableHead>
              <TableHead>店铺分组</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>注册时间</TableHead>
              {canAdministerUsers && <TableHead>绑定客户</TableHead>}
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((u) => {
              const isSelf = u.id === currentUserId
              const isAdmin = u.role === 'admin'
              const isPending = u.status === 'pending'
              const isDisabled = u.status === 'disabled'
              // Sales、supervisor 及 admin 均可被指派汇报上级（管理员挂上级后，
              // 其上级主管可只读查看该管理员个人名下的订单/业绩/客户）。
              const canHaveManager =
                !isDisabled &&
                (u.role === 'sales' || u.role === 'supervisor' || u.role === 'admin')
              // Prevent demoting/disabling the last remaining approved admin.
              const lastAdmin = isAdmin && u.status === 'approved' && adminCount <= 1
              return (
                <TableRow key={u.id}>
                  <TableCell className="font-medium">{u.email}</TableCell>
                  <TableCell>{u.full_name ?? '—'}</TableCell>
                  <TableCell>
                    <ChineseNameEditor userId={u.id} initialValue={u.chinese_name} />
                  </TableCell>
                  <TableCell>
                    {canAdministerUsers ? (
                      <Select
                        value={u.role}
                        disabled={pending || isSelf || lastAdmin || isDisabled}
                        onValueChange={(value) => handleRoleChange(u.id, value as UserRole)}
                      >
                        <SelectTrigger className="w-28">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="admin">管理员</SelectItem>
                          <SelectItem value="finance">财务</SelectItem>
                          <SelectItem value="sales">业务员</SelectItem>
                          <SelectItem value="supervisor">业务主管</SelectItem>
                          <SelectItem value="operations">运营</SelectItem>
                          {u.role === 'customer' && (
                            <SelectItem value="customer">外部客户</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                    ) : (
                      <Badge variant="outline">{roleLabels[u.role]}</Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {canAdministerUsers ? (
                      <Select
                        value={u.supervisor_id ?? NO_MANAGER}
                        disabled={pending || !canHaveManager}
                        onValueChange={(value) => handleManagerChange(u.id, value)}
                      >
                        <SelectTrigger className="w-36">
                          <SelectValue placeholder={canHaveManager ? '选择上级' : '不适用'} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NO_MANAGER}>无上级</SelectItem>
                          {managerCandidates
                            .filter((m) => m.id !== u.id)
                            .map((m) => (
                              <SelectItem key={m.id} value={m.id}>
                                {displayName(m)}
                                {m.role === 'admin' ? '（管理员）' : '（主管）'}
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <span className="text-muted-foreground">
                        {u.supervisor_id ? (nameById.get(u.supervisor_id) ?? '—') : '—'}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {canAdministerUsers ? (
                      <ShopGroupEditor
                        userId={u.id}
                        shopGroups={shopGroups}
                        selectedIds={u.shop_group_ids}
                        disabled={pending || isPending || u.role === 'customer'}
                      />
                    ) : u.shop_group_ids.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {u.shop_group_ids.map((groupId) => (
                          <Badge key={groupId} variant="outline">
                            {shopGroupNameById.get(groupId) ?? groupId}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {isPending ? (
                      <Badge variant="destructive">待审核</Badge>
                    ) : isDisabled ? (
                      <Badge variant="secondary">已停用</Badge>
                    ) : (
                      <Badge variant="outline">已通过</Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {formatDate(u.created_at)}
                  </TableCell>
                  {canAdministerUsers && (
                    <TableCell>
                      {u.role === 'customer' ? (
                        <div className="flex flex-col items-start gap-1">
                          <span className="text-sm">
                            {portalBindings[u.id]?.customerName ?? (
                              <span className="text-destructive">未绑定有效客户</span>
                            )}
                          </span>
                          <RebindCustomerPortalDialog
                            userId={u.id}
                            customerName={portalBindings[u.id]?.customerName ?? '未绑定'}
                            customers={portalCustomers}
                          />
                        </div>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  )}
                  <TableCell className="text-right">
                    {canAdministerUsers ? (
                      <div className="flex items-center justify-end gap-2">
                        {isPending && (
                          <Button
                            size="sm"
                            disabled={pending}
                            onClick={() => handleApprove(u.id)}
                          >
                            <Check className="h-3.5 w-3.5" />
                            通过审核
                          </Button>
                        )}

                        {(u.status === 'approved' || isDisabled) && !isSelf && (
                          <AccountLifecycleActions
                            user={u}
                            users={users}
                            disabled={isDisabled}
                            canDisable={!lastAdmin}
                          />
                        )}

                        {canAdministerUsers && u.role !== 'customer' && (
                          <Button asChild size="sm" variant="outline">
                            <Link href={`/users/${u.id}/permissions`}>权限详情</Link>
                          </Button>
                        )}

                        <ResetPasswordDialog userId={u.id} email={u.email} />

                        {isPending && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="text-destructive"
                            disabled={pending || isSelf}
                            title="仅可删除无任何业务引用的待审核误建账号"
                            onClick={() => handleDelete(u.id, u.email)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            删除误建账号
                          </Button>
                        )}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
            {users.length === 0 && (
              <TableRow>
                <TableCell colSpan={canAdministerUsers ? 10 : 9} className="py-10 text-center text-muted-foreground">
                  暂无注册用户
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
      </Card>
    </div>
  )
}
