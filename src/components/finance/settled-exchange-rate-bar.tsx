'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { saveSettledOrderExchangeRate } from '@/lib/actions/finance'
import { cn } from '@/lib/utils'
import type { SettledRatePlan } from '@/lib/settled-order-summary'

export interface SettledExchangeRateBarProps {
  plan: SettledRatePlan
  canManage: boolean
}

/**
 * 已结算订单汇率条：与提成页一致，输入 USD→CNY 汇率后应用到「当前筛选」的全部美元订单。
 * 保存前弹出确认，列明覆盖、跳过与冻结的订单数；冻结订单指已特别关闭、数据库禁止改字段的订单。
 */
export function SettledExchangeRateBar({ plan, canManage }: SettledExchangeRateBarProps) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [value, setValue] = useState(
    plan.suggestedRate != null ? String(plan.suggestedRate) : '',
  )
  const [confirming, setConfirming] = useState(false)

  const editableOrderIds = plan.editableUsdOrderIds
  const rate = Number(value)
  const rateValid = Number.isFinite(rate) && rate > 0 && rate <= 1000000
  const missingCount = plan.editableMissingRateOrderIds.length
  const overwriteCount = plan.editableRatedUsdOrderCount

  function requestSave() {
    if (!rateValid) {
      toast.error('请填写大于 0 的美元兑人民币汇率')
      return
    }
    if (plan.usdOrders === 0) {
      toast.error('当前筛选没有美元订单，无需设置汇率')
      return
    }
    if (editableOrderIds.length === 0) {
      toast.error('当前筛选的美元订单都已特别关闭，无法修改汇率')
      return
    }
    setConfirming(true)
  }

  function confirmSave() {
    startTransition(async () => {
      const result = await saveSettledOrderExchangeRate({
        business_order_ids: editableOrderIds,
        exchange_rate_to_cny: rate,
      })
      if (!result.ok) {
        const firstFieldError = Object.values(result.fieldErrors ?? {}).flat()[0]
        toast.error(firstFieldError ?? result.error ?? '保存汇率失败')
        return
      }
      const applied = result.appliedCount ?? 0
      const unchanged = result.unchangedCount ?? 0
      const skipped = result.skippedCount ?? 0
      const parts = [`已更新 ${applied} 笔订单汇率`]
      if (unchanged > 0) parts.push(`${unchanged} 笔汇率未变化`)
      if (skipped > 0) parts.push(`${skipped} 笔跳过`)
      toast.success(parts.join('，'))
      setConfirming(false)
      router.refresh()
    })
  }

  return (
    <section className="rounded-xl border bg-card p-4 shadow-[0_2px_8px_rgb(15_23_42/0.04)]">
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm font-semibold text-foreground" htmlFor="settled-exchange-rate">
          USD→CNY 汇率
        </label>
        <Input
          id="settled-exchange-rate"
          className="h-9 w-36 tabular-nums"
          inputMode="decimal"
          placeholder="例如 7.1000"
          value={value}
          disabled={!canManage || pending}
          onChange={(event) => setValue(event.target.value)}
        />
        {canManage ? (
          <Button type="button" size="sm" disabled={pending} onClick={requestSave}>
            {pending ? '保存中…' : '保存并应用当前筛选'}
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">
            当前账号没有维护订单汇率权限
          </span>
        )}
        <span
          className={cn(
            'inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium',
            plan.totalOrders === 0
              ? 'border-slate-200 bg-slate-50 text-slate-500'
              : missingCount > 0 || plan.lockedMissingRateOrderCount > 0
                ? 'border-amber-200 bg-amber-50 text-amber-700'
                : 'border-emerald-200 bg-emerald-50 text-emerald-700',
          )}
        >
          {plan.totalOrders === 0
            ? '当前筛选无订单'
            : missingCount > 0
              ? `${missingCount} 笔美元订单待补汇率`
              : plan.lockedMissingRateOrderCount > 0
                ? `${plan.lockedMissingRateOrderCount} 笔冻结订单缺汇率`
                : '美元订单汇率已齐全'}
        </span>
        <span className="ml-auto text-xs text-muted-foreground">
          当前筛选：{plan.totalOrders} 笔订单 · {plan.usdOrders} 笔美元 · {plan.cnyOrders} 笔人民币
        </span>
      </div>
      <p className="mt-2 text-xs leading-5 text-muted-foreground">
        美元订单的产品实收按此汇率折算人民币，人民币订单固定为 1；保存后立即重算当前筛选的产品毛利率。
        覆盖已有汇率会同步影响业务业绩、财务总览的人民币折算（利润核算仍用提成结算时锁定的汇率）。
        {plan.lockedMissingRateOrderCount > 0 && (
          <> 另有 {plan.lockedMissingRateOrderCount} 笔已特别关闭的美元订单缺汇率，字段被冻结，无法在此补录。</>
        )}
      </p>

      <AlertDialog open={confirming} onOpenChange={(open) => !pending && setConfirming(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>保存并应用汇率？</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                <p>
                  将把 <b>USD→CNY {rateValid ? rate : '—'}</b> 应用到当前筛选内的{' '}
                  <b>{editableOrderIds.length} 笔美元订单</b>
                  {overwriteCount > 0 && (
                    <>
                      （其中 {overwriteCount} 笔已有汇率，保存后会覆盖
                      {missingCount > 0 ? `；${missingCount} 笔待补` : ''}）
                    </>
                  )}
                  {overwriteCount === 0 && missingCount > 0 && <>（当前都缺汇率）</>}
                  {plan.cnyOrders > 0 && <>；{plan.cnyOrders} 笔人民币订单固定为 1，无需设置</>}。
                </p>
                {plan.lockedUsdOrderIds.length > 0 && (
                  <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    有 <b>{plan.lockedUsdOrderIds.length} 笔美元订单已特别关闭</b>
                    ，字段被数据库冻结，本次不会修改；其中缺汇率的订单会继续标记「待补汇率」。
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  订单汇率同时用于订单人民币总额，保存后业务业绩与财务总览的折算金额会一起变化。
                </p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
            <AlertDialogAction disabled={pending} onClick={confirmSave}>
              {pending ? '保存中…' : '仍然保存'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
