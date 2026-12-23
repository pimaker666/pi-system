'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Search, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import {
  bindCustomerPortalAccount,
  createCustomerPortalAccount,
} from '@/lib/actions/customer-portal-admin'

export interface PortalCustomerOption {
  id: string
  name: string
  company: string | null
  email: string | null
}

function CustomerPicker({
  customers,
  value,
  onChange,
}: {
  customers: PortalCustomerOption[]
  value: string
  onChange: (id: string) => void
}) {
  const [keyword, setKeyword] = useState('')
  const normalized = keyword.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!normalized) return customers
    return customers.filter((customer) =>
      [customer.name, customer.company, customer.email].some((field) =>
        field?.toLowerCase().includes(normalized),
      ),
    )
  }, [customers, normalized])

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="搜索客户名称、公司或邮箱…"
          aria-label="搜索绑定客户"
          className="pl-8"
        />
      </div>
      <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-1.5">
        {filtered.length === 0 ? (
          <p className="px-2 py-5 text-center text-xs text-muted-foreground">
            没有匹配的私海客户
          </p>
        ) : (
          filtered.map((customer) => {
            const active = value === customer.id
            return (
              <button
                key={customer.id}
                type="button"
                onClick={() => onChange(customer.id)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-md border px-2.5 py-2 text-left text-sm transition',
                  active ? 'border-primary bg-primary/5' : 'border-transparent hover:bg-muted/50',
                )}
              >
                <span
                  className={cn(
                    'mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                    active ? 'border-primary bg-primary' : 'border-slate-300',
                  )}
                >
                  {active && <span className="h-1.5 w-1.5 rounded-full bg-white" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{customer.name}</span>
                  <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                    {customer.company && <span>{customer.company}</span>}
                    {customer.email && <span>{customer.email}</span>}
                  </span>
                </span>
              </button>
            )
          })
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        仅可选择未删除、未合并的私海客户；同一客户可创建多个门户账号。
      </p>
    </div>
  )
}

export function CreateCustomerPortalAccountDialog({
  customers,
}: {
  customers: PortalCustomerOption[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [pending, startTransition] = useTransition()

  function reset() {
    setEmail('')
    setPassword('')
    setFullName('')
    setCustomerId('')
  }

  function submit() {
    if (!email.trim() || !password || !fullName.trim() || !customerId) {
      toast.error('请填写邮箱、初始密码、姓名并选择绑定客户')
      return
    }
    startTransition(async () => {
      const result = await createCustomerPortalAccount({
        email: email.trim(),
        password,
        full_name: fullName.trim(),
        customer_id: customerId,
      })
      if (!result.ok) {
        toast.error(result.error ?? '创建失败')
        return
      }
      toast.success('外部客户账号已创建并绑定')
      setOpen(false)
      reset()
      router.refresh()
    })
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          reset()
          setOpen(true)
        }}
      >
        <UserPlus className="h-4 w-4" />
        新建外部客户账号
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) reset()
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>新建外部客户账号</DialogTitle>
            <DialogDescription>
              外部客户只能访问客户门户（开具 PI、PI 历史、计算重量、报价计算、产品库、产品品类），且只能使用已开放的产品。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="portal-email">登录邮箱</Label>
                <Input
                  id="portal-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="customer@example.com"
                  disabled={pending}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="portal-password">初始密码</Label>
                <Input
                  id="portal-password"
                  type="text"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="至少 6 位"
                  disabled={pending}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="portal-name">客户姓名 / 登录人</Label>
              <Input
                id="portal-name"
                value={fullName}
                onChange={(event) => setFullName(event.target.value)}
                placeholder="例如 John Smith"
                disabled={pending}
                maxLength={100}
              />
            </div>
            <div className="space-y-1.5">
              <Label>绑定 CRM 客户</Label>
              <CustomerPicker
                customers={customers}
                value={customerId}
                onChange={setCustomerId}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              取消
            </Button>
            <Button onClick={submit} disabled={pending}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              {pending ? '创建中…' : '创建并绑定'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export function RebindCustomerPortalDialog({
  userId,
  customerName,
  customers,
}: {
  userId: string
  customerName: string
  customers: PortalCustomerOption[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [customerId, setCustomerId] = useState('')
  const [pending, startTransition] = useTransition()

  function submit() {
    if (!customerId) {
      toast.error('请选择要绑定的客户')
      return
    }
    startTransition(async () => {
      const result = await bindCustomerPortalAccount({ user_id: userId, customer_id: customerId })
      if (!result.ok) {
        toast.error(result.error ?? '绑定失败')
        return
      }
      toast.success('绑定客户已更新')
      setOpen(false)
      router.refresh()
    })
  }

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => {
          setCustomerId('')
          setOpen(true)
        }}
      >
        更换绑定
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>更换绑定客户</DialogTitle>
            <DialogDescription>
              当前绑定：{customerName}。更换后该账号可查看新客户名下的 PI 与产品口径。
            </DialogDescription>
          </DialogHeader>
          <CustomerPicker customers={customers} value={customerId} onChange={setCustomerId} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              取消
            </Button>
            <Button onClick={submit} disabled={pending || !customerId}>
              {pending && <Loader2 className="h-4 w-4 animate-spin" />}
              {pending ? '保存中…' : '确认更换'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
