'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Crown, UserPlus, Users, X } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { addCustomerCollaborator, removeCustomerCollaborator } from '@/lib/actions/customers'
import { formatDate } from '@/lib/utils'

export interface CustomerTeamMember {
  userId: string
  name: string
  roleLabel?: string
  createdAt?: string
}

export function CustomerTeamCard({
  customerId,
  owner,
  collaborators,
  canManage,
  addableUsers,
}: {
  customerId: string
  owner: CustomerTeamMember | null
  collaborators: CustomerTeamMember[]
  canManage: boolean
  addableUsers: Array<{ id: string; label: string }>
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [targetId, setTargetId] = useState('')
  const [pending, startTransition] = useTransition()

  function handleAdd() {
    if (!targetId) {
      toast.error('请选择要添加的共同跟进人')
      return
    }
    startTransition(async () => {
      const result = await addCustomerCollaborator(customerId, targetId)
      if (!result.ok) {
        toast.error(result.error ?? '添加失败')
        return
      }
      toast.success('已添加共同跟进人')
      setOpen(false)
      setTargetId('')
      router.refresh()
    })
  }

  function handleRemove(member: CustomerTeamMember) {
    startTransition(async () => {
      const result = await removeCustomerCollaborator(customerId, member.userId)
      if (!result.ok) {
        toast.error(result.error ?? '移除失败')
        return
      }
      toast.success(`已移除共同跟进人：${member.name}`)
      router.refresh()
    })
  }

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" />
            跟进团队
            {collaborators.length > 0 && (
              <Badge variant="secondary" className="font-normal">
                共同跟进 {collaborators.length} 人
              </Badge>
            )}
          </CardTitle>
          <p className="mt-1.5 text-xs text-muted-foreground">
            主负责人只有 1 位；共同跟进人可查看客户资料与全部订单、编辑资料、用该客户开单。
          </p>
        </div>
        {canManage && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setTargetId('')
              setOpen(true)
            }}
          >
            <UserPlus className="h-4 w-4" />
            添加共同跟进人
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2.5">
        {owner ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border bg-amber-50/50 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-100 text-sm font-semibold text-amber-800">
                {owner.name.slice(0, 1) || '—'}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-semibold">{owner.name}</span>
                  <Badge className="border-amber-200 bg-amber-100 font-normal text-amber-800 hover:bg-amber-100">
                    <Crown className="h-3 w-3" />
                    主负责人
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  可管理共同跟进人、转移客户、移入公海、删除与合并客户
                </p>
              </div>
            </div>
          </div>
        ) : (
          <p className="rounded-lg border border-dashed px-3.5 py-3 text-sm text-muted-foreground">
            当前客户暂无主负责人
          </p>
        )}

        {collaborators.map((member) => (
          <div
            key={member.userId}
            className="flex items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5"
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-blue-50 text-sm font-semibold text-blue-700">
                {member.name.slice(0, 1) || '—'}
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-sm font-medium">{member.name}</span>
                  <Badge className="border-blue-200 bg-blue-50 font-normal text-blue-700 hover:bg-blue-50">
                    共同跟进人
                  </Badge>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  可查看资料与全部订单、编辑资料、用该客户开单
                  {member.createdAt ? ` · ${formatDate(member.createdAt)} 加入` : ''}
                </p>
              </div>
            </div>
            {canManage && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                title={`移除共同跟进人：${member.name}`}
                aria-label={`移除共同跟进人：${member.name}`}
                disabled={pending}
                onClick={() => handleRemove(member)}
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
        ))}

        {collaborators.length === 0 && (
          <p className="rounded-lg border border-dashed px-3.5 py-3 text-xs text-muted-foreground">
            暂无共同跟进人。可将客户共享给其他业务共同跟进，订单与业绩提成仍按每笔订单的实际开单人归属。
          </p>
        )}

        <p className="rounded-md bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          <b className="font-medium text-foreground">权限边界：</b>
          共同跟进人不能转移负责人、移入公海、删除客户、合并客户或管理团队成员；主负责人离职时客户不会自动进入公海，而是交接给指定接手人或顺位第一的共同跟进人。
        </p>
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>添加共同跟进人</DialogTitle>
            <DialogDescription>
              添加后对方可查看该客户资料与全部订单、编辑资料、用该客户开单；不会改变历史订单的业绩与提成归属。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {addableUsers.length === 0 ? (
              <p className="rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">
                暂无可添加的已审核账号（已是共同跟进人、主负责人或账号未审核通过的不在此列）。
              </p>
            ) : (
              <Select value={targetId} onValueChange={setTargetId}>
                <SelectTrigger>
                  <SelectValue placeholder="选择共同跟进人" />
                </SelectTrigger>
                <SelectContent>
                  {addableUsers.map((user) => (
                    <SelectItem key={user.id} value={user.id}>
                      {user.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button onClick={handleAdd} disabled={pending || addableUsers.length === 0}>
              {pending ? '添加中…' : '确认添加'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
