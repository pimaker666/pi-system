'use client'

import { useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { CheckCircle2, Loader2, Search, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { checkCustomerDuplicates, requestJoinCustomer } from '@/lib/actions/customers'
import {
  duplicateMatchLabels,
  hasStrongDuplicateMatch,
  requiresDuplicateCreationApproval,
  type DuplicateCustomerMatch,
} from '@/lib/customer-duplicates'

export function CustomerDuplicateCheck() {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [country, setCountry] = useState('')
  const [matches, setMatches] = useState<DuplicateCustomerMatch[] | null>(null)
  const [requestedIds, setRequestedIds] = useState<Set<string>>(new Set())
  const [pending, startTransition] = useTransition()
  const checkVersion = useRef(0)

  function invalidateMatches() {
    checkVersion.current += 1
    setMatches(null)
  }

  function updateField(setValue: (value: string) => void, value: string) {
    invalidateMatches()
    setValue(value)
  }

  function runCheck(event: React.FormEvent) {
    event.preventDefault()
    const trimmedName = name.trim()
    const trimmedEmail = email.trim()
    const trimmedPhone = phone.trim()
    if (!trimmedName && !trimmedEmail && trimmedPhone.replace(/\D/g, '').length < 7) {
      toast.error('请输入客户名称、完整邮箱或完整电话后再查重')
      return
    }
    const version = ++checkVersion.current
    setMatches(null)
    startTransition(async () => {
      const result = await checkCustomerDuplicates({
        name: trimmedName,
        email: trimmedEmail,
        phone: trimmedPhone,
        country,
      })
      if (version !== checkVersion.current) return
      if (!result.ok) {
        toast.error(result.error ?? '查重失败')
        return
      }
      setMatches(result.duplicates ?? [])
    })
  }

  function clearAll() {
    invalidateMatches()
    setName('')
    setEmail('')
    setPhone('')
    setCountry('')
    setRequestedIds(new Set())
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) invalidateMatches()
    setOpen(nextOpen)
  }

  function requestJoin(match: DuplicateCustomerMatch) {
    if (!hasStrongDuplicateMatch(match)) return
    startTransition(async () => {
      const result = await requestJoinCustomer({
        customerId: match.id,
        name: name.trim() || undefined,
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
        country: country.trim() || undefined,
      })
      if (!result.ok) {
        toast.error(result.error ?? '提交申请失败')
        return
      }
      setRequestedIds((current) => new Set(current).add(match.id))
      toast.success('已提交共同跟进申请，等待管理员审批')
    })
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <Search className="h-4 w-4" />
          客户查重
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-4xl gap-0 p-0">
        <DialogHeader className="border-b px-5 py-3 pr-12">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <DialogTitle className="text-sm font-medium">客户查重</DialogTitle>
            <Badge variant="outline">名称 / 国家 / 联系方式</Badge>
          </div>
          <DialogDescription className="sr-only">
            输入客户名称、邮箱或电话查询是否已存在重复客户
          </DialogDescription>
        </DialogHeader>
        <div className="grid lg:grid-cols-[minmax(0,0.86fr)_minmax(0,1.14fr)]">
          <form onSubmit={runCheck} className="space-y-3 border-b p-4 lg:border-b-0 lg:border-r">
            <div className="space-y-1.5">
              <label htmlFor="duplicate-check-name" className="text-xs text-muted-foreground">
                客户名称
              </label>
              <Input
                id="duplicate-check-name"
                value={name}
                onChange={(event) => updateField(setName, event.target.value)}
                placeholder="输入客户名称"
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="duplicate-check-email" className="text-xs text-muted-foreground">
                邮箱
              </label>
              <Input
                id="duplicate-check-email"
                type="email"
                value={email}
                onChange={(event) => updateField(setEmail, event.target.value)}
                placeholder="输入客户邮箱"
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="duplicate-check-phone" className="text-xs text-muted-foreground">
                电话
              </label>
              <Input
                id="duplicate-check-phone"
                value={phone}
                onChange={(event) => updateField(setPhone, event.target.value)}
                placeholder="输入客户电话"
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="duplicate-check-country" className="text-xs text-muted-foreground">
                国家/地区（可选）
              </label>
              <Input
                id="duplicate-check-country"
                value={country}
                onChange={(event) => updateField(setCountry, event.target.value)}
                placeholder="用于核对同国同名"
                autoComplete="off"
              />
            </div>
            <div className="flex items-center justify-between gap-2 pt-1">
              <button
                type="button"
                className="px-1 text-xs font-medium text-primary hover:underline"
                onClick={clearAll}
              >
                清空重填
              </button>
              <Button type="submit" size="sm" disabled={pending}>
                {pending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                {pending ? '查重中…' : '开始查重'}
              </Button>
            </div>
          </form>

          <div className="space-y-3 bg-muted/20 p-4">
            {matches === null ? (
              <p className="text-sm text-muted-foreground">
                输入客户名称、邮箱或电话后点击「开始查重」；新建客户提交前系统也会自动执行同一套查重。
              </p>
            ) : matches.length === 0 ? (
              <div className="flex items-center gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm font-medium text-emerald-800">
                <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
                未发现重复客户，可直接新建。
              </div>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">
                  <b className="font-semibold text-foreground">{matches.filter(hasStrongDuplicateMatch).length}</b> 条联系方式强匹配，
                  {matches.filter((match) => requiresDuplicateCreationApproval(match) && !hasStrongDuplicateMatch(match)).length} 条仅同国同名，
                  {matches.filter((match) => !requiresDuplicateCreationApproval(match)).length} 条名称提示（仅供人工核对）。
                </p>
                <div className="space-y-2">
                  {matches.map((match) => (
                    <div key={match.id} className="rounded-lg border bg-card p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={`/customers/${match.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm font-semibold hover:underline"
                          >
                            {match.name}
                          </Link>
                          {match.pool_status === 'public' ? (
                            <Badge
                              variant="outline"
                              className="border-amber-200 bg-amber-50 text-amber-800"
                            >
                              公海客户
                            </Badge>
                          ) : (
                            <Badge variant="secondary">私海客户</Badge>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          {match.can_claim && hasStrongDuplicateMatch(match) && (
                            <Button asChild size="sm" variant="outline">
                              <Link
                                href={`/customers?pool=public&q=${encodeURIComponent(match.name)}`}
                              >
                                去公海捡入
                              </Link>
                            </Button>
                          )}
                          {match.pool_status === 'private' && match.is_owner && (
                            <Badge variant="secondary">我是主负责人</Badge>
                          )}
                          {match.pool_status === 'private' && match.is_collaborator && (
                            <Badge variant="secondary">已在共同跟进</Badge>
                          )}
                          {match.pool_status === 'private' &&
                            hasStrongDuplicateMatch(match) &&
                            !match.is_owner &&
                            !match.is_collaborator && (
                              <Button
                                size="sm"
                                variant={requestedIds.has(match.id) ? 'secondary' : 'default'}
                                disabled={pending || requestedIds.has(match.id)}
                                onClick={() => requestJoin(match)}
                              >
                                {requestedIds.has(match.id) ? (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                ) : (
                                  <UserPlus className="h-3.5 w-3.5" />
                                )}
                                {requestedIds.has(match.id) ? '已申请，待审批' : '申请共同跟进'}
                              </Button>
                            )}
                        </div>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {duplicateMatchLabels(match.match_types).map((label) => (
                          <span
                            key={label}
                            className="inline-flex items-center rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900"
                          >
                            {label}
                          </span>
                        ))}
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {match.company && <span>{match.company}</span>}
                        {match.country && <span>{match.country}</span>}
                        {match.pool_status === 'private' && (
                          <span>归属：{match.owner_name ?? '未分配'}</span>
                        )}
                        {match.pool_status === 'public' && (
                          <span>
                            {match.released_from_name
                              ? `原归属 ${match.released_from_name}`
                              : '公海未分配'}
                          </span>
                        )}
                        {match.email && <span>{match.email}</span>}
                        {match.phone && <span>{match.phone}</span>}
                        {!match.can_view_contact && <span>联系方式已脱敏</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
        <div className="border-t bg-muted/10 px-5 py-3 text-xs leading-relaxed text-muted-foreground">
          <b className="font-medium text-foreground">匹配规则：</b>
          同国同名或完整电话、邮箱相同，确认继续新建后需审批；只有完整联系方式相同才能申请共同跟进。
          仅国家相同不触发审批；短英文单名在较长姓名中作为完整单词出现时只作提示。他人私海客户的联系方式仍按权限脱敏。
        </div>
      </DialogContent>
    </Dialog>
  )
}
