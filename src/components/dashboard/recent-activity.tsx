'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import { BUSINESS_ORDER_STATUS_LABELS } from '@/lib/business-orders'
import { formatCny } from '@/lib/finance'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { BusinessOrderStatus } from '@/types'
import styles from './dashboard.module.css'

export interface RecentPiItem {
  id: string
  reference: string
  customer: string
  customerMissing: boolean
  currency: string
  total: number
  createdAt: string
  voided: boolean
}

export interface RecentOrderItem {
  id: string
  reference: string
  customer: string
  customerMissing: boolean
  salesperson: string
  currency: string
  originalAmount: number
  amountCny: number | null
  status: BusinessOrderStatus
  orderDate: string
}

type TabKey = 'orders' | 'pi'

const TABS: { key: TabKey; label: string; href: string; empty: string }[] = [
  { key: 'orders', label: '最近订单', href: '/finance/daily-orders', empty: '还没有业务订单' },
  { key: 'pi', label: '最近 PI', href: '/pi/history', empty: '还没有 PI' },
]

function orderStatusBadgeClass(status: BusinessOrderStatus) {
  if (status === 'approved' || status === 'completed') return styles.badgeApproved
  if (status === 'rejected') return styles.badgeRejected
  return styles.badge
}

export function RecentActivityTabs({
  orders,
  pis,
  title = '最近动态',
  description = '最近订单与 PI，点击单号直达详情',
  showSalesperson = true,
  footNote = '最近 8 条 · 点击单号直达详情',
}: {
  orders: RecentOrderItem[]
  pis: RecentPiItem[]
  title?: string
  description?: string
  showSalesperson?: boolean
  footNote?: string
}) {
  const [tab, setTab] = useState<TabKey>('orders')
  const active = TABS.find((item) => item.key === tab) ?? TABS[0]

  return (
    <section className={styles.card} aria-label={title}>
      <div className={styles.recentHead}>
        <div>
          <h2 className={styles.cardTitle}>{title}</h2>
          <p className={styles.cardDesc}>{description}</p>
        </div>
        <div className={styles.inlineLinks}>
          <div className={styles.tabs} role="tablist" aria-label="最近动态类型">
            {TABS.map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={item.key === tab}
                onClick={() => setTab(item.key)}
                className={`${styles.tab} ${item.key === tab ? styles.tabActive : ''}`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <Link href={active.href} className={styles.btnSoft}>
            查看全部
            <ChevronRight size={13} />
          </Link>
        </div>
      </div>
      <div className={styles.tableWrap}>
        {tab === 'orders' ? (
          <table className={`${styles.table} ${showSalesperson ? '' : styles.tableCompact}`}>
            <thead>
              <tr>
                <th>订单号</th>
                <th>客户</th>
                {showSalesperson ? <th>业务员</th> : null}
                <th>状态</th>
                <th className={styles.r}>原币金额 / 折合人民币</th>
                <th>日期</th>
              </tr>
            </thead>
            <tbody>
              {orders.length === 0 ? (
                <tr>
                  <td className={styles.emptyCell} colSpan={showSalesperson ? 6 : 5}>
                    {active.empty}
                  </td>
                </tr>
              ) : (
                orders.map((order) => (
                  <tr key={order.id}>
                    <td>
                      <Link
                        href={`/finance/daily-orders/${order.id}`}
                        className={styles.orderRef}
                      >
                        {order.reference}
                      </Link>
                    </td>
                    <td>
                      {order.customerMissing ? (
                        <span className={styles.missing}>
                          客户待补 <em>待补</em>
                        </span>
                      ) : (
                        order.customer
                      )}
                    </td>
                    {showSalesperson ? <td>{order.salesperson}</td> : null}
                    <td>
                      <span className={orderStatusBadgeClass(order.status)}>
                        {BUSINESS_ORDER_STATUS_LABELS[order.status]}
                      </span>
                    </td>
                    <td className={styles.r}>
                      <span className={styles.amount}>
                        {formatCurrency(order.originalAmount, order.currency)}
                        {order.amountCny === null ? null : (
                          <small>折合 {formatCny(order.amountCny)}</small>
                        )}
                      </span>
                    </td>
                    <td className={styles.date}>{formatDate(order.orderDate)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>PI 编号</th>
                <th>客户</th>
                <th className={styles.r}>原币金额</th>
                <th>状态</th>
                <th>日期</th>
              </tr>
            </thead>
            <tbody>
              {pis.length === 0 ? (
                <tr>
                  <td className={styles.emptyCell} colSpan={5}>
                    {active.empty}
                  </td>
                </tr>
              ) : (
                pis.map((pi) => (
                  <tr key={pi.id}>
                    <td>
                      <Link href={`/pi/${pi.id}`} className={styles.orderRef}>
                        {pi.reference}
                      </Link>
                    </td>
                    <td>
                      {pi.customerMissing ? (
                        <span className={styles.missing}>
                          客户待补 <em>待补</em>
                        </span>
                      ) : (
                        pi.customer
                      )}
                    </td>
                    <td className={styles.r}>
                      <span className={styles.amount}>
                        {formatCurrency(pi.total, pi.currency)}
                      </span>
                    </td>
                    <td>
                      <span className={pi.voided ? styles.badgeRejected : styles.badgeApproved}>
                        {pi.voided ? '已作废' : '有效'}
                      </span>
                    </td>
                    <td className={styles.date}>{formatDate(pi.createdAt)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>
      <div className={styles.recentFoot}>
        <span>{footNote}</span>
        <Link href={active.href}>
          查看全部{tab === 'orders' ? '订单' : ' PI'}
          <ChevronRight size={13} />
        </Link>
      </div>
    </section>
  )
}
