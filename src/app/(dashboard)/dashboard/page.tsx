import { Suspense, cache } from 'react'
import Link from 'next/link'
import {
  BadgeDollarSign,
  BookOpen,
  Calculator,
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  FilePlus2,
  PackagePlus,
  ReceiptText,
  Truck,
  UserRound,
  Wallet,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { getFinancePageAccess, requireApproved } from '@/lib/auth'
import { getDashboardStats, type DashboardStats } from '@/lib/dashboard-stats'
import {
  currentMonthDateRange,
  fetchDashboardExtraTodoCounts,
  fetchDashboardMonthOrders,
  fetchDashboardPendingCommissionCount,
  fetchDashboardReceivables,
  type DashboardCurrencyTotal,
  type DashboardMonthOrderSummary,
} from '@/lib/dashboard-todos-server'
import {
  EMPTY_DASHBOARD_PERFORMANCE_SUMMARY,
  EMPTY_DASHBOARD_SHIPMENT_STATS,
  fetchDashboardMonthlyShopGroupOverview,
  fetchDashboardMonthlyReceived,
  fetchDashboardMonthlyReceivedAmounts,
  fetchDashboardPerformanceShopGroups,
  fetchDashboardPerformanceSummary,
  EMPTY_DASHBOARD_MONTHLY_RECEIVED,
  type DashboardMonthlyReceivedAmounts,
  fetchDashboardShipmentStats,
  fetchDashboardTargetSnapshot,
  fetchMyDashboardShopGroups,
  summarizeDashboardTargetRows,
  type DashboardPerformanceSummary,
  type DashboardShopGroupScope,
  type DashboardTargetProgress,
  type DashboardTargetSnapshot,
} from '@/lib/dashboard-performance-server'
import { getApprovalTodoCounts, type ApprovalTodoCounts } from '@/lib/approvals-server'
import { fetchOperatorCommissionAttentionCount } from '@/lib/operator-commission-server'
import {
  fetchBusinessOrderCostTodoSummary,
  type BusinessOrderCostTodoSummary,
} from '@/lib/business-order-costs-server'
import {
  queryBusinessOrderProfitRowsFiltered,
  type BusinessOrderProfitRow,
} from '@/lib/business-order-profit-query'
import {
  formatTargetPercent,
  getBusinessTargetPeriodBounds,
  getBusinessTargetPeriodKey,
  shiftBusinessTargetPeriodKey,
} from '@/lib/business-performance-targets'
import { formatCny } from '@/lib/finance'
import { displayProfileName, formatCurrency } from '@/lib/utils'
import {
  RecentActivityTabs,
  type RecentOrderItem,
  type RecentPiItem,
} from '@/components/dashboard/recent-activity'
import { ShopGroupYearCharts } from '@/components/finance/performance-shop-group-year-charts'
import styles from '@/components/dashboard/dashboard.module.css'
import type {
  BusinessOrderStatus,
  BusinessPerformanceMonthlyOverviewRow,
  BusinessPerformanceShopGroup,
  BusinessPerformanceTargetRow,
  CustomerSnapshot,
  UserRole,
} from '@/types'

const ROLE_LABELS: Record<UserRole, string> = {
  admin: '管理员',
  finance: '财务',
  supervisor: '业务主管',
  sales: '业务员',
  operations: '运营',
  customer: '外部客户',
}

type KpiTone = 'default' | 'amber' | 'red' | 'sky'
type TagTone = 'default' | 'amber' | 'red' | 'sky'

function kpiToneClass(tone: KpiTone) {
  if (tone === 'amber') return styles.isAmber
  if (tone === 'red') return styles.isRed
  if (tone === 'sky') return styles.isSky
  return ''
}

function tagToneClass(tone: TagTone) {
  if (tone === 'red') return styles.tagRed
  if (tone === 'amber') return styles.tagAmber
  if (tone === 'sky') return styles.tagSky
  return ''
}

function greetingForHour(hour: number) {
  if (hour < 6) return '凌晨好'
  if (hour < 12) return '上午好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

function formatWholeCny(value: number) {
  return `¥${Math.round(value).toLocaleString('en-US')}`
}

function formatMetricCurrency(value: number, currency: string) {
  if (!Number.isFinite(value)) return currency === 'CNY' ? '¥0' : '$0'
  if (currency === 'CNY') return formatWholeCny(value)
  const rounded = Math.round(value * 100) / 100
  return rounded % 1 === 0
    ? `$${rounded.toLocaleString('en-US')}`
    : `$${rounded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function formatAmountPair(cny: number, usd: number) {
  return `${formatCurrency(cny, 'CNY')} · ${formatCurrency(usd, 'USD')}`
}

function formatCurrencyTotals(totals: DashboardCurrencyTotal[]) {
  return totals.map((row) => formatCurrency(row.amount, row.currency)).join(' · ')
}

function formatPercentValue(value: number | null) {
  return value === null ? '—' : formatTargetPercent(value)
}

function targetGoalSubtitle(
  progress: DashboardTargetProgress,
  available: boolean,
  options: { team?: boolean; unitLabel?: string } = {},
) {
  if (!available) return '目标数据暂不可用，请确认已执行最新数据库迁移'
  if (!progress.hasTarget) return '尚未设置本月目标'
  const prefix = options.unitLabel ?? '目标'
  return `已完成 ${formatWholeCny(progress.actual)} / ${prefix} ${formatWholeCny(progress.target)} · ${
    progress.gap > 0 ? `还差 ${formatWholeCny(progress.gap)}` : options.team ? `${progress.achievedCount} 人已达标` : '已达标'
  }`
}

interface KpiCardProps {
  href: string
  label: string
  icon: LucideIcon
  tone?: KpiTone
  tag: string
  tagTone?: TagTone
  value: React.ReactNode
  unit: string
  amount: React.ReactNode
  amountMuted?: boolean
  foot: string
  linkLabel: string
}

function KpiCard({
  href,
  label,
  icon: Icon,
  tone = 'default',
  tag,
  tagTone = 'default',
  value,
  unit,
  amount,
  amountMuted = false,
  foot,
  linkLabel,
}: KpiCardProps) {
  return (
    <Link href={href} className={`${styles.kpi} ${kpiToneClass(tone)}`}>
      <div className={styles.kpiTop}>
        <span className={styles.kpiLabel}>
          <span className={styles.kpiIco}>
            <Icon size={16} />
          </span>
          {label}
        </span>
        <span className={`${styles.tag} ${tagToneClass(tagTone)}`}>{tag}</span>
      </div>
      <div className={styles.kpiValue}>
        {value}
        <small>{unit}</small>
      </div>
      <div className={`${styles.kpiAmount} ${amountMuted ? styles.kpiAmountMuted : ''}`}>
        {amount}
      </div>
      <div className={styles.kpiFoot}>
        <span>{foot}</span>
        <span className={styles.kpiLink}>
          {linkLabel}
          <ChevronRight size={13} />
        </span>
      </div>
    </Link>
  )
}

function KpiSkeleton({ tone = 'default' }: { tone?: KpiTone }) {
  return (
    <div className={`${styles.kpi} ${kpiToneClass(tone)}`}>
      <div className={styles.kpiTop}>
        <div className="h-5 w-24 animate-pulse rounded bg-[#eef2f7]" />
        <div className="h-4 w-10 animate-pulse rounded-full bg-[#eef2f7]" />
      </div>
      <div className="h-7 w-20 animate-pulse rounded bg-[#eef2f7]" />
      <div className="mt-2 h-3.5 w-40 animate-pulse rounded bg-[#eef2f7]" />
      <div className={styles.kpiFoot}>
        <div className="h-3 w-24 animate-pulse rounded bg-[#eef2f7]" />
        <div className="h-3 w-16 animate-pulse rounded bg-[#eef2f7]" />
      </div>
    </div>
  )
}

type IconTone = 'red' | 'blue' | 'amber' | 'muted'

function todoIconToneClass(tone: IconTone) {
  if (tone === 'red') return styles.todoIcoRed
  if (tone === 'blue') return styles.todoIcoBlue
  if (tone === 'amber') return styles.todoIcoAmber
  return styles.todoIcoMuted
}

interface TodoRowProps {
  icon: LucideIcon
  iconTone: IconTone
  title: string
  badge?: string
  badgeTone?: TagTone
  hint: string
  value: number
  unit: string
  valueRed?: boolean
  actionLabel: string
  href: string
  primary?: boolean
}

function TodoRow({
  icon: Icon,
  iconTone,
  title,
  badge,
  badgeTone = 'default',
  hint,
  value,
  unit,
  valueRed = false,
  actionLabel,
  href,
  primary = false,
}: TodoRowProps) {
  const clear = value <= 0
  return (
    <div className={`${styles.todo} ${clear ? styles.todoClear : ''}`}>
      <span className={`${styles.todoIco} ${todoIconToneClass(iconTone)}`}>
        <Icon size={18} />
      </span>
      <div className={styles.todoBody}>
        <div className={styles.todoTitleRow}>
          <span className={styles.todoTitle}>{title}</span>
          {badge ? (
            <span className={`${styles.tag} ${tagToneClass(badgeTone)}`}>{badge}</span>
          ) : null}
        </div>
        <p className={styles.todoHint} title={hint}>
          {hint}
        </p>
      </div>
      <div className={styles.todoNum}>
        <strong className={valueRed ? styles.isRed : ''}>{value}</strong>
        <span>{unit}</span>
      </div>
      <Link
        href={href}
        className={`${styles.todoBtn} ${primary ? styles.todoBtnPrimary : ''}`}
      >
        {actionLabel}
      </Link>
    </div>
  )
}

function TodoRowSkeleton() {
  return (
    <div className={styles.todo}>
      <div className="h-9 w-9 shrink-0 animate-pulse rounded-[10px] bg-[#eef2f7]" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="h-3.5 w-24 animate-pulse rounded bg-[#eef2f7]" />
        <div className="h-3 w-44 animate-pulse rounded bg-[#eef2f7]" />
      </div>
      <div className="h-5 w-10 shrink-0 animate-pulse rounded bg-[#eef2f7]" />
      <div className="h-[31px] w-16 shrink-0 animate-pulse rounded-lg bg-[#eef2f7]" />
    </div>
  )
}

interface QuickLinkData {
  href: string
  label: string
  sub: string
  icon: LucideIcon
  primary?: boolean
}

interface StatItemData {
  label: string
  value: React.ReactNode
  sub: string
}

function QuickAccessCard({
  description,
  links,
  stats,
}: {
  description: string
  links: QuickLinkData[]
  stats: StatItemData[]
}) {
  return (
    <div className={styles.card}>
      <div className={styles.cardHead}>
        <div>
          <h2 className={styles.cardTitle}>快捷入口</h2>
          <p className={styles.cardDesc}>{description}</p>
        </div>
      </div>
      <div className={styles.quickGrid}>
        {links.map((entry) => {
          const Icon = entry.icon
          return (
            <Link
              key={entry.href}
              href={entry.href}
              className={`${styles.quick} ${entry.primary ? styles.quickPrimary : ''}`}
            >
              <span className={styles.quickIco}>
                <Icon size={15} />
              </span>
              <span>{entry.label}</span>
              <small>{entry.sub}</small>
            </Link>
          )
        })}
      </div>
      <div className={styles.statStrip}>
        {stats.map((item) => (
          <div key={item.label} className={styles.statItem}>
            <span>{item.label}</span>
            <strong>{item.value}</strong>
            <small>{item.sub}</small>
          </div>
        ))}
      </div>
    </div>
  )
}

function PerfCurrencyBlock({
  currency,
  amount,
  count,
}: {
  currency: 'CNY' | 'USD'
  amount: number
  count?: number
}) {
  const isCny = currency === 'CNY'
  return (
    <div className={`${styles.perfCur} ${isCny ? styles.perfCurCny : styles.perfCurUsd}`}>
      <span className={styles.perfCurLabel}>
        <b />
        {isCny ? '1688 · 人民币' : '外贸 · 美元'}
      </span>
      <span className={styles.perfCurValue}>{formatMetricCurrency(amount, currency)}</span>
      {count !== undefined ? <span className={styles.perfCurMeta}>{count} 笔</span> : null}
    </div>
  )
}

function DualPerfMetric({
  label,
  cny,
  usd,
  cnyCount,
  usdCount,
  sub,
  warn = false,
  showCny = true,
  showUsd = true,
}: {
  label: React.ReactNode
  cny: number
  usd: number
  cnyCount?: number
  usdCount?: number
  sub: React.ReactNode
  warn?: boolean
  showCny?: boolean
  showUsd?: boolean
}) {
  const displayCny = showCny || !showUsd
  const displayUsd = showUsd || !showCny
  const showBoth = displayCny && displayUsd
  return (
    <div className={`${styles.perfMetric} ${warn ? styles.perfWarn : ''}`}>
      <div className={styles.perfMetricLabel}>
        <i />
        {label}
      </div>
      <div className={`${styles.perfDual} ${showBoth ? '' : styles.perfDualSingle}`}>
        {displayCny ? <PerfCurrencyBlock currency="CNY" amount={cny} count={cnyCount} /> : null}
        {showBoth ? <span className={styles.perfDualSep} aria-hidden="true" /> : null}
        {displayUsd ? <PerfCurrencyBlock currency="USD" amount={usd} count={usdCount} /> : null}
      </div>
      <div className={styles.perfMetricSub}>{sub}</div>
    </div>
  )
}

function GoalMetric({
  label,
  monthProgress,
  monthOk,
  quarterProgress,
  quarterOk,
  yearProgress,
  yearOk,
  team = false,
}: {
  label: string
  monthProgress: DashboardTargetProgress
  monthOk: boolean
  quarterProgress: DashboardTargetProgress
  quarterOk: boolean
  yearProgress: DashboardTargetProgress
  yearOk: boolean
  team?: boolean
}) {
  const quarterText = quarterOk ? formatTargetPercent(quarterProgress.percent) : '—'
  const yearText = yearOk ? formatTargetPercent(yearProgress.percent) : '—'
  const quarterTitle = quarterOk
    ? formatTargetPercent(quarterProgress.percent)
    : '数据暂不可用'
  const yearTitle = yearOk ? formatTargetPercent(yearProgress.percent) : '数据暂不可用'
  const hasGoal = monthOk && monthProgress.hasTarget
  const barWidth = hasGoal ? monthProgress.barPercent : 0
  const strong = monthOk && monthProgress.hasTarget ? (
    <>
      {formatTargetPercent(monthProgress.percent)}
      <small>完成率</small>
    </>
  ) : (
    <>
      —
      <small>{monthOk ? '未设置目标' : '目标数据暂不可用'}</small>
    </>
  )
  return (
    <div className={`${styles.perfMetric} ${styles.perfGoal}`}>
      <div className={styles.perfMetricLabel}>
        <i />
        {label}
        <span
          className={styles.goalYear}
          title={`季度目标完成率 ${quarterTitle}；年度目标完成率 ${yearTitle}`}
        >
          季 {quarterText} · 年 {yearText}
        </span>
      </div>
      <div className={styles.goalTop}>
        <div className={styles.perfMetricStrong}>{strong}</div>
        <span className={styles.goalBasis}>目标口径：人民币</span>
      </div>
      <div className={styles.goalTrack}>
        <i style={{ width: `${barWidth}%` }} />
      </div>
      <div className={styles.perfMetricSub}>
        {targetGoalSubtitle(monthProgress, monthOk, { team })}
      </div>
    </div>
  )
}

function RankBoard({
  title,
  tone,
  rows,
  emptyText,
  getValue,
}: {
  title: string
  tone: 'CNY' | 'USD'
  rows: BusinessPerformanceTargetRow[]
  emptyText: string
  getValue: (row: BusinessPerformanceTargetRow) => { amount: number; count: number }
}) {
  const isCny = tone === 'CNY'
  const maxValue = rows.reduce((max, row) => Math.max(max, getValue(row).amount), 0)
  return (
    <div className={`${styles.rankBoard} ${isCny ? styles.rankBoardCny : styles.rankBoardUsd}`}>
      <div className={styles.rankBoardHead}>
        <span className={`${styles.rankDept} ${isCny ? styles.rankDeptCny : styles.rankDeptUsd}`}>
          <i />
          {title}
        </span>
        <span className={styles.rankBoardUnit}>本月订单额</span>
      </div>
      {rows.length === 0 ? (
        <div className={styles.rankBoardEmpty}>{emptyText}</div>
      ) : (
        <div className={styles.rankRows}>
          {rows.map((row, index) => {
            const { amount, count } = getValue(row)
            const width = maxValue > 0
              ? Math.min(100, Math.max(4, (amount / maxValue) * 100))
              : 0
            return (
              <div key={row.salesperson_id} className={styles.rankRow}>
                <span className={styles.rankNo}>{index + 1}</span>
                <span className={styles.rankNameWrap}>
                  <span className={styles.rankName} title={row.salesperson_name || '—'}>
                    {row.salesperson_name || '—'}
                  </span>
                  <span className={styles.rankCount}>{count} 单</span>
                </span>
                <span className={styles.rankTrack}>
                  <i style={{ width: `${width}%` }} />
                </span>
                <span className={styles.rankAmt}>
                  {isCny ? formatWholeCny(amount) : formatCurrency(amount, 'USD')}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function MonthlyPerformanceCard({
  yearKey,
  rows,
  role,
  shopGroupNames,
  shopGroups,
}: {
  yearKey: string
  rows: BusinessPerformanceMonthlyOverviewRow[]
  role: UserRole
  shopGroupNames: string[]
  shopGroups: BusinessPerformanceShopGroup[]
}) {
  const isSales = role === 'sales'
  const isSupervisor = role === 'supervisor'
  const title = isSales ? '我的每月业绩' : isSupervisor ? '团队每月业绩' : '今年每月业绩'
  const scopeLabel = isSales ? '仅本人' : isSupervisor ? '团队合计' : '全部账号'
  const hasShopGroupScope = shopGroupNames.length > 0
  const groupLabel = hasShopGroupScope
    ? `店铺分组：${shopGroupNames.join('、')}`
    : '全部部门'
  const scopeDescription = hasShopGroupScope
    ? `仅统计账号所属店铺分组「${shopGroupNames.join('、')}」的业绩`
    : '账号未设置店铺分组，统计全部部门业绩'
  const groupNames = shopGroups.map((group) => group.shop_group_name).join(' 与 ')
  const description = `${groupNames || '各店铺分组'}各展示两张柱形图：每月订单总金额（按下单日期归月）与每月收款金额（按收款日期归月）；作废订单不计入，人民币与美元分开展示、各自独立刻度；${scopeDescription}`
  const footerNote = `统计口径：订单总金额按下单日期归属月份、收款金额按收款日期归属月份；作废订单不计入；各部门币种独立刻度，每个面板按自身全年最大月缩放。当前范围：${scopeLabel} · ${groupLabel}。`

  return (
    <ShopGroupYearCharts
      title={title}
      scopeLabel={scopeLabel}
      description={description}
      footerNote={footerNote}
      shopGroups={shopGroups}
      rows={rows}
      yearKey={yearKey}
      action={
        <Link href="/finance/performance" className={styles.kpiLink}>
          查看业务业绩
          <ChevronRight size={13} />
        </Link>
      }
    />
  )
}

function ManagerPerformanceCard({
  monthLabel,
  monthKey,
  summary,
  monthlyReceivedSummary,
  monthProgress,
  quarterProgress,
  yearProgress,
  monthTargetOk,
  quarterTargetOk,
  yearTargetOk,
  monthTargetRows,
  monthUnsettledCount,
  showProfit,
  profitRows,
}: {
  monthLabel: string
  monthKey: string
  summary: DashboardPerformanceSummary
  monthlyReceivedSummary: DashboardMonthlyReceivedAmounts
  monthProgress: DashboardTargetProgress
  quarterProgress: DashboardTargetProgress
  yearProgress: DashboardTargetProgress
  monthTargetOk: boolean
  quarterTargetOk: boolean
  yearTargetOk: boolean
  monthTargetRows: BusinessPerformanceTargetRow[]
  monthUnsettledCount: number
  showProfit: boolean
  profitRows: BusinessOrderProfitRow[] | null
}) {
  const receivedRatio =
    summary.orderTotalCny > 0 ? (summary.receivedCny / summary.orderTotalCny) * 100 : null
  const rankCnyRows = [...monthTargetRows]
    .filter((row) => (Number(row.actual_amount_cny_native) || 0) > 0)
    .sort((a, b) => (Number(b.actual_amount_cny_native) || 0) - (Number(a.actual_amount_cny_native) || 0))
    .slice(0, 5)
  const rankUsdRows = [...monthTargetRows]
    .filter((row) => (Number(row.actual_amount_usd) || 0) > 0)
    .sort((a, b) => (Number(b.actual_amount_usd) || 0) - (Number(a.actual_amount_usd) || 0))
    .slice(0, 5)

  let profitFooter: string | null = null
  if (showProfit) {
    if (!profitRows) {
      profitFooter = '毛利数据暂不可用'
    } else if (profitRows.length === 0) {
      profitFooter = '本月暂无已结算毛利数据'
    } else {
      const profit = profitRows.reduce((sum, row) => sum + row.profit_amount, 0)
      const received = profitRows.reduce((sum, row) => sum + row.received_amount, 0)
      const margin = received > 0 ? (profit / received) * 100 : null
      profitFooter = `本月已结算毛利 ${formatWholeCny(profit)}${
        margin === null ? '' : ` · 毛利率 ${margin.toFixed(1)}%`
      }`
    }
  }

  const unsettledSub =
    monthUnsettledCount > 0
      ? `本月 ${monthUnsettledCount} 单待收尾款${
          summary.overdueCount > 0 ? ` · 其中 ${summary.overdueCount} 单逾期` : ''
        }`
      : summary.outstandingCny > 0
        ? `本月订单尚有未收尾款${summary.overdueCount > 0 ? ` · ${summary.overdueCount} 单逾期` : ''}`
        : '本月订单暂无未收尾款'

  return (
    <section className={styles.card} aria-label="业绩概览">
      <div className={styles.recentHead}>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className={styles.cardTitle}>业绩概览</h2>
            <span className={styles.tag}>{monthLabel}</span>
          </div>
          <p className={styles.cardDesc}>
            当月业绩 · 人民币（1688）与美元（外贸）等权展示；排行按部门分榜、各自以原币金额比较；目标完成率按人民币订单金额统计
          </p>
        </div>
        <span className={styles.inlineLinks}>
          <Link
            href={`/finance/performance?targetMonth=${monthKey}`}
            className={styles.kpiLink}
          >
            设置目标
          </Link>
          <Link href="/finance/performance" className={styles.kpiLink}>
            查看业务业绩
            <ChevronRight size={13} />
          </Link>
        </span>
      </div>
      <div className={styles.perfBody}>
        <div className={styles.perfMetrics}>
          <DualPerfMetric
            label="本月订单额"
            cny={summary.orderTotalCny}
            usd={summary.orderTotalUsd}
            cnyCount={summary.orderCountCny}
            usdCount={summary.orderCountUsd}
            sub={`${summary.orderCount} 笔订单 · 已收占比 ${formatPercentValue(receivedRatio)}`}
          />
          <DualPerfMetric
            label="本月已收"
            cny={monthlyReceivedSummary.receivedCny}
            usd={monthlyReceivedSummary.receivedUsd}
            sub="本月实际到账 · 按到账日归集"
          />
          <DualPerfMetric
            label="本月未收"
            cny={summary.outstandingCny}
            usd={summary.outstandingUsd}
            warn
            sub={unsettledSub}
          />
          <GoalMetric
            label="团队本月目标进度"
            monthProgress={monthProgress}
            monthOk={monthTargetOk}
            quarterProgress={quarterProgress}
            quarterOk={quarterTargetOk}
            yearProgress={yearProgress}
            yearOk={yearTargetOk}
            team
          />
        </div>
        <div className={styles.rank}>
          <div className={styles.rankHead}>
            <span>本月业务员业绩排行</span>
            <span>按部门分榜 · 原币展示</span>
          </div>
          <div className={styles.rankBoards}>
            <RankBoard
              title="1688 部 · 人民币榜"
              tone="CNY"
              rows={rankCnyRows}
              emptyText="本月暂无人民币订单"
              getValue={(row) => ({
                amount: Number(row.actual_amount_cny_native) || 0,
                count: Number(row.order_count_cny) || 0,
              })}
            />
            <RankBoard
              title="外贸部 · 美元榜"
              tone="USD"
              rows={rankUsdRows}
              emptyText="本月暂无美元订单"
              getValue={(row) => ({
                amount: Number(row.actual_amount_usd) || 0,
                count: Number(row.order_count_usd) || 0,
              })}
            />
          </div>
          {profitFooter ? (
            <div className={styles.rankFoot} title="按利润结算周期（本月）汇总，仅含可结算订单">
              {profitFooter}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  )
}

interface TrendPoint {
  monthKey: string
  value: number
}

function SalesPerformanceCard({
  isSupervisor,
  monthLabel,
  summary,
  monthlyReceivedSummary,
  monthProgress,
  quarterProgress,
  yearProgress,
  monthTargetOk,
  quarterTargetOk,
  yearTargetOk,
  monthUnsettledCount,
  trend,
  currentMonthKey,
  showCny,
  showUsd,
}: {
  isSupervisor: boolean
  monthLabel: string
  summary: DashboardPerformanceSummary
  monthlyReceivedSummary: DashboardMonthlyReceivedAmounts
  monthProgress: DashboardTargetProgress
  quarterProgress: DashboardTargetProgress
  yearProgress: DashboardTargetProgress
  monthTargetOk: boolean
  quarterTargetOk: boolean
  yearTargetOk: boolean
  monthUnsettledCount: number
  trend: TrendPoint[]
  currentMonthKey: string
  showCny: boolean
  showUsd: boolean
}) {
  const maxTrend = trend.reduce((max, point) => Math.max(max, point.value), 0)
  const showBothCurrencies = showCny && showUsd
  const visibleOrderCount = showBothCurrencies
    ? summary.orderCount
    : showUsd
      ? summary.orderCountUsd
      : summary.orderCountCny
  const currencyScopeText = showBothCurrencies
    ? '人民币（1688）与美元（外贸）等权展示'
    : showUsd
      ? '仅展示美元（外贸）'
      : '仅展示人民币（1688）'
  const hasVisibleOutstanding = showBothCurrencies
    ? summary.outstandingCny > 0 || summary.outstandingUsd > 0
    : showUsd
      ? summary.outstandingUsd > 0
      : summary.outstandingCny > 0
  const unsettledSub =
    monthUnsettledCount > 0 || hasVisibleOutstanding
      ? `本月 ${monthUnsettledCount} 单待收尾款${
          summary.overdueCount > 0 ? ` · 其中 ${summary.overdueCount} 单逾期` : ''
        }`
      : '本月订单暂无未收尾款'

  return (
    <section className={styles.card} aria-label={isSupervisor ? '团队业绩' : '我的业绩'}>
      <div className={styles.recentHead}>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className={styles.cardTitle}>{isSupervisor ? '团队业绩' : '我的业绩'}</h2>
            <span className={styles.tag}>{monthLabel}</span>
          </div>
          <p className={styles.cardDesc}>
            当月业绩 · {isSupervisor ? '统计本人及下属订单' : '仅统计本人名下订单'}；{currencyScopeText}，目标完成率按人民币订单金额统计
          </p>
        </div>
        <span className={styles.inlineLinks}>
          <Link href="/finance/performance" className={styles.kpiLink}>
            查看业务业绩
            <ChevronRight size={13} />
          </Link>
        </span>
      </div>
      <div className={styles.perfBody}>
        <div className={styles.perfMetrics}>
          <DualPerfMetric
            label={isSupervisor ? '团队订单额' : '我的订单额'}
            cny={summary.orderTotalCny}
            usd={summary.orderTotalUsd}
            cnyCount={summary.orderCountCny}
            usdCount={summary.orderCountUsd}
            showCny={showCny}
            showUsd={showUsd}
            sub={`${visibleOrderCount} 笔订单 · 当月${isSupervisor ? '团队' : '个人'}业绩`}
          />
          <DualPerfMetric
            label="本月已收"
            cny={monthlyReceivedSummary.receivedCny}
            usd={monthlyReceivedSummary.receivedUsd}
            showCny={showCny}
            showUsd={showUsd}
            sub="本月实际到账 · 按到账日归集"
          />
          <DualPerfMetric
            label="未收金额"
            cny={summary.outstandingCny}
            usd={summary.outstandingUsd}
            warn
            showCny={showCny}
            showUsd={showUsd}
            sub={unsettledSub}
          />
          <GoalMetric
            label={isSupervisor ? '团队本月目标进度' : '本月目标进度'}
            monthProgress={monthProgress}
            monthOk={monthTargetOk}
            quarterProgress={quarterProgress}
            quarterOk={quarterTargetOk}
            yearProgress={yearProgress}
            yearOk={yearTargetOk}
            team={isSupervisor}
          />
        </div>
        <div className={styles.trend}>
          <div className={styles.trendHead}>
            <span>近 6 个月已收金额（折人民币）</span>
            <span>单位：万元</span>
          </div>
          <div className={styles.bars}>
            {trend.map((point) => {
              const isCurrent = point.monthKey === currentMonthKey
              const height =
                maxTrend > 0 && point.value > 0
                  ? Math.max(6, (point.value / maxTrend) * 100)
                  : 0
              const monthNumber = Number(point.monthKey.slice(5, 7))
              return (
                <div
                  key={point.monthKey}
                  className={`${styles.barCol} ${isCurrent ? styles.barColCurrent : ''}`}
                  title={`${point.monthKey} 已收 ${formatCny(point.value)}`}
                >
                  <span className={styles.barVal}>
                    {(point.value / 10000).toFixed(1)}
                  </span>
                  <div className={styles.barArea}>
                    <span
                      className={`${styles.bar} ${isCurrent ? styles.barCurrent : ''}`}
                      style={{ height: `${height}%` }}
                    />
                  </div>
                  <span className={styles.barLabel}>{monthNumber}月</span>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </section>
  )
}

const loadManagerCostSummary = cache(async (): Promise<BusinessOrderCostTodoSummary | null> => {
  const supabase = await createClient()
  const profile = await requireApproved()
  try {
    return await fetchBusinessOrderCostTodoSummary(supabase, profile.id)
  } catch {
    return null
  }
})

async function ManagerCostKpiCards() {
  const summary = await loadManagerCostSummary()
  if (!summary) return null
  const missing = summary.missingCostRowCount
  const pending = summary.pendingRowCount
  return (
    <>
      <KpiCard
        href="/finance/costs"
        tone="red"
        label="待填成本"
        icon={Calculator}
        tag={missing > 0 ? '紧急' : '已完成'}
        tagTone={missing > 0 ? 'red' : 'default'}
        value={missing}
        unit="行"
        amount={
          missing > 0
            ? `${summary.missingCostOrderCount} 笔订单缺少成本，影响毛利与提成`
            : '可结算成本已全部填写'
        }
        amountMuted={missing === 0}
        foot={missing > 0 ? '建议优先补齐' : '成本已填写完整'}
        linkLabel="去填写成本"
      />
      <KpiCard
        href="/finance/costs"
        tone="sky"
        label="待结算"
        icon={ReceiptText}
        tag={pending > 0 ? '可处理' : '已清空'}
        tagTone={pending > 0 ? 'sky' : 'default'}
        value={pending}
        unit="行"
        amount={
          pending > 0
            ? `${summary.pendingOrderCount} 笔订单有可结算产品行`
            : '暂无可结算产品行'
        }
        amountMuted={pending === 0}
        foot={pending > 0 ? '确认成本后即可结算' : '暂无待结算产品行'}
        linkLabel="去结算"
      />
    </>
  )
}

async function ManagerCostTodoRows() {
  const summary = await loadManagerCostSummary()
  if (!summary) return null
  const missing = summary.missingCostRowCount
  const pending = summary.pendingRowCount
  return (
    <>
      <TodoRow
        icon={Calculator}
        iconTone={missing > 0 ? 'red' : 'muted'}
        title="待填成本"
        badge={missing > 0 ? '紧急' : '已清空'}
        badgeTone={missing > 0 ? 'red' : 'default'}
        hint={
          missing > 0
            ? `${summary.missingCostOrderCount} 笔订单 · ${missing} 个产品行缺少成本，影响毛利与提成`
            : '可结算成本已全部填写'
        }
        value={missing}
        unit="行"
        valueRed={missing > 0}
        actionLabel="填写成本"
        href="/finance/costs"
        primary={missing > 0}
      />
      <TodoRow
        icon={ReceiptText}
        iconTone={pending > 0 ? 'blue' : 'muted'}
        title="待结算"
        badge={pending > 0 ? '建议处理' : '已清空'}
        badgeTone={pending > 0 ? 'sky' : 'default'}
        hint={
          pending > 0
            ? `${summary.pendingOrderCount} 笔订单 · ${pending} 个产品行可结算`
            : '暂无可结算产品行'
        }
        value={pending}
        unit="行"
        actionLabel="去结算"
        href="/finance/costs"
      />
    </>
  )
}

function todayLabel() {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  }).format(new Date())
}

interface RawBusinessOrder {
  id: string
  order_number: string
  status: BusinessOrderStatus
  order_date: string
  customer_snapshot: CustomerSnapshot | null
  salesperson_name_snapshot: string | null
  salesperson_display_name_snapshot: string | null
  currency: string
  total_amount: number
  total_cny: number | null
  salesperson?: Parameters<typeof displayProfileName>[0]
}

interface RawPi {
  id: string
  pi_number: string
  customer_snapshot: CustomerSnapshot | null
  currency: string
  total: number
  status: 'active' | 'void'
  created_at: string
}

const EMPTY_TARGET_SNAPSHOT: DashboardTargetSnapshot = { ok: false, rows: [] }

export default async function DashboardPage() {
  const supabase = await createClient()
  const [profile, financeAccess] = await Promise.all([
    requireApproved(),
    getFinancePageAccess(),
  ])
  const role = profile.role
  const isManager = role === 'admin' || role === 'finance'
  const isSales = role === 'sales'
  const isSupervisor = role === 'supervisor'
  const isSalesView = isSales || isSupervisor
  const isOperations = role === 'operations'
  const now = new Date()
  const monthRange = currentMonthDateRange(now)
  const monthKey = getBusinessTargetPeriodKey('month', now)
  const quarterKey = getBusinessTargetPeriodKey('quarter', now)
  const yearKey = getBusinessTargetPeriodKey('year', now)
  const yearFrom = `${yearKey}-01-01`
  const yearTo = `${yearKey}-12-31`
  const salespersonFilter = isSales ? [profile.id] : undefined
  // 店铺分组只影响年每月业绩的筛选，并入主批次并行取回，不再阻塞其他查询发起。
  const myShopGroupsPromise: Promise<DashboardShopGroupScope[]> =
    isManager || isSalesView
      ? fetchMyDashboardShopGroups(supabase)
      : Promise.resolve<DashboardShopGroupScope[]>([])
  // 工作台年度每月业绩：按店铺分组展示订单总金额与收款金额，口径与业务业绩页一致。
  const yearPerformancePromise: Promise<{
    shopGroups: BusinessPerformanceShopGroup[]
    rows: BusinessPerformanceMonthlyOverviewRow[]
  }> =
    isManager || isSalesView
      ? Promise.all([
          fetchDashboardPerformanceShopGroups(supabase).catch(
            () => [] as BusinessPerformanceShopGroup[],
          ),
          myShopGroupsPromise
            .then((groups) =>
              fetchDashboardMonthlyShopGroupOverview(supabase, {
                dateFrom: yearFrom,
                dateTo: yearTo,
                salespersonIds: salespersonFilter,
                shopGroupIds: groups.length > 0 ? groups.map((group) => group.id) : undefined,
              }),
            )
            .catch(() => [] as BusinessPerformanceMonthlyOverviewRow[]),
        ]).then(([shopGroups, rows]) => ({ shopGroups, rows }))
      : Promise.resolve({
          shopGroups: [] as BusinessPerformanceShopGroup[],
          rows: [] as BusinessPerformanceMonthlyOverviewRow[],
        })
  const monthLabel = `${monthRange.dateFrom.slice(0, 4)} 年 ${Number(
    monthRange.dateFrom.slice(5, 7),
  )} 月`
  const monthNumber = Number(monthRange.dateFrom.slice(5, 7))
  const targetScopeId = isSales ? profile.id : null

  const trendMonthKeys = Array.from({ length: 6 }, (_, index) =>
    shiftBusinessTargetPeriodKey('month', monthKey, index - 5),
  )
  const trendFrom = getBusinessTargetPeriodBounds('month', trendMonthKeys[0]).from
  const trendTo = getBusinessTargetPeriodBounds(
    'month',
    trendMonthKeys[trendMonthKeys.length - 1],
  ).to

  const orderSelect =
    'id, order_number, status, order_date, customer_snapshot, salesperson_name_snapshot, salesperson_display_name_snapshot, currency, total_amount, total_cny, salesperson:profiles!salesperson_id(id, chinese_name, full_name, email)'
  const piSelect =
    'id, pi_number, customer_snapshot, currency, total, status, created_at'

  const ordersQuery = isSales
    ? supabase
        .from('business_orders')
        .select(orderSelect)
        .is('voided_at', null)
        .eq('salesperson_id', profile.id)
        .order('order_date', { ascending: false })
        .limit(8)
    : supabase
        .from('business_orders')
        .select(orderSelect)
        .is('voided_at', null)
        .order('order_date', { ascending: false })
        .limit(8)
  const pisQuery = isSales
    ? supabase
        .from('proforma_invoices')
        .select(piSelect)
        .is('deleted_at', null)
        .eq('created_by', profile.id)
        .order('created_at', { ascending: false })
        .limit(8)
    : supabase
        .from('proforma_invoices')
        .select(piSelect)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(8)

  const results = await Promise.all([
    myShopGroupsPromise,
    getDashboardStats(),
    ordersQuery,
    pisQuery,
    getApprovalTodoCounts(),
    fetchDashboardReceivables(supabase, now),
    isSalesView
      ? fetchDashboardPendingCommissionCount(supabase).catch(() => 0)
      : isOperations
        ? fetchOperatorCommissionAttentionCount(supabase, profile.id).catch(() => 0)
        : Promise.resolve(0),
    isOperations
      ? fetchDashboardMonthOrders(supabase, now)
      : Promise.resolve<DashboardMonthOrderSummary | null>(null),
    isManager || isSalesView
      ? fetchDashboardExtraTodoCounts(supabase, now)
      : Promise.resolve({ monthUnsettledCount: 0, pendingCustomerCount: 0 }),
    isManager || isSalesView
      ? fetchDashboardPerformanceSummary(supabase, {
          dateFrom: monthRange.dateFrom,
          dateTo: monthRange.dateTo,
          salespersonIds: salespersonFilter,
        }).catch(() => null)
      : Promise.resolve<DashboardPerformanceSummary | null>(null),
    isManager || isSalesView
      ? fetchDashboardMonthlyReceivedAmounts(supabase, {
          dateFrom: monthRange.dateFrom,
          dateTo: monthRange.dateTo,
          salespersonIds: salespersonFilter,
        }).catch(() => null)
      : Promise.resolve<DashboardMonthlyReceivedAmounts | null>(null),
    yearPerformancePromise,
    isManager || isSalesView
      ? fetchDashboardTargetSnapshot(supabase, 'month', monthKey)
      : Promise.resolve(EMPTY_TARGET_SNAPSHOT),
    isManager || isSalesView
      ? fetchDashboardTargetSnapshot(supabase, 'quarter', quarterKey)
      : Promise.resolve(EMPTY_TARGET_SNAPSHOT),
    isManager || isSalesView
      ? fetchDashboardTargetSnapshot(supabase, 'year', yearKey)
      : Promise.resolve(EMPTY_TARGET_SNAPSHOT),
    isSalesView
      ? fetchDashboardMonthlyReceived(supabase, {
          receivedFrom: trendFrom,
          receivedTo: trendTo,
          salespersonIds: salespersonFilter,
        }).catch(() => ({} as Record<string, number>))
      : Promise.resolve({} as Record<string, number>),
    isSalesView
      ? fetchDashboardShipmentStats(supabase).catch(() => EMPTY_DASHBOARD_SHIPMENT_STATS)
      : Promise.resolve(EMPTY_DASHBOARD_SHIPMENT_STATS),
    isManager && financeAccess.profit
      ? queryBusinessOrderProfitRowsFiltered(supabase, {
          dateFrom: monthRange.dateFrom,
          dateTo: monthRange.dateTo,
        }).catch(() => null)
      : Promise.resolve<BusinessOrderProfitRow[] | null>(null),
  ])

  const [
    myShopGroups,
    stats,
    ordersResult,
    pisResult,
    approvals,
    receivables,
    commissionPending,
    monthOrders,
    extraCounts,
    summaryResult,
    monthlyReceivedSummaryResult,
    yearPerformance,
    monthTargetSnap,
    quarterTargetSnap,
    yearTargetSnap,
    monthlyReceivedRaw,
    shipmentStats,
    profitRows,
  ] = results

  const shopGroupNames = myShopGroups.map((group) => group.name)
  const summary = summaryResult ?? EMPTY_DASHBOARD_PERFORMANCE_SUMMARY
  const monthlyReceivedSummary =
    monthlyReceivedSummaryResult ?? EMPTY_DASHBOARD_MONTHLY_RECEIVED
  const shipment = shipmentStats ?? EMPTY_DASHBOARD_SHIPMENT_STATS
  const monthProgress = summarizeDashboardTargetRows(monthTargetSnap.rows, targetScopeId)
  const quarterProgress = summarizeDashboardTargetRows(quarterTargetSnap.rows, targetScopeId)
  const yearProgress = summarizeDashboardTargetRows(yearTargetSnap.rows, targetScopeId)
  const trend: TrendPoint[] = trendMonthKeys.map((key) => ({
    monthKey: key,
    value: Number(monthlyReceivedRaw[key] ?? 0),
  }))
  const yearShopGroups: BusinessPerformanceShopGroup[] =
    myShopGroups.length > 0
      ? myShopGroups.map((group) => {
          const matched = yearPerformance.shopGroups.find(
            (item) => item.shop_group_id === group.id,
          )
          if (matched) return matched
          const fallbackCurrency = yearPerformance.rows.find(
            (row) => row.shop_group_id === group.id,
          )?.currency
          return {
            shop_group_id: group.id,
            shop_group_name: group.name,
            currency: fallbackCurrency?.toUpperCase() === 'USD' ? 'USD' : 'CNY',
          }
        })
      : yearPerformance.shopGroups
  // 业务员只归属单一币种店铺分组时，工作台业绩卡片只展示对应币种，避免另一边空列干扰。
  const salesScopedCurrencies =
    isSales && myShopGroups.length > 0
      ? myShopGroups.map((group) => {
          const matched = yearPerformance.shopGroups.find(
            (item) => item.shop_group_id === group.id,
          )
          const currency = matched?.currency?.toUpperCase()
          if (currency === 'CNY' || currency === 'USD') return currency
          if (group.name.includes('外贸')) return 'USD'
          if (group.name.includes('1688')) return 'CNY'
          return null
        })
      : []
  const salesCurrencyScopeKnown =
    salesScopedCurrencies.length > 0 &&
    salesScopedCurrencies.every((currency) => currency !== null)
  const salesShowCny =
    !salesCurrencyScopeKnown || salesScopedCurrencies.includes('CNY')
  const salesShowUsd =
    !salesCurrencyScopeKnown || salesScopedCurrencies.includes('USD')

  const recentPis: RecentPiItem[] = (
    (pisResult.data ?? []) as unknown as RawPi[]
  ).map((pi) => {
    const customerLabel = pi.customer_snapshot?.company || pi.customer_snapshot?.name || ''
    return {
      id: pi.id,
      reference: pi.pi_number,
      customer: customerLabel || '客户待补',
      customerMissing: !customerLabel,
      currency: pi.currency,
      total: Number(pi.total),
      createdAt: pi.created_at,
      voided: pi.status === 'void',
    }
  })

  const recentOrders: RecentOrderItem[] = (
    (ordersResult.data ?? []) as unknown as RawBusinessOrder[]
  ).map((order) => {
    const customerLabel =
      order.customer_snapshot?.company || order.customer_snapshot?.name || ''
    return {
      id: order.id,
      reference: order.order_number,
      customer: customerLabel || '客户待补',
      customerMissing: !customerLabel,
      salesperson: displayProfileName(
        order.salesperson,
        order.salesperson_display_name_snapshot ?? order.salesperson_name_snapshot,
      ),
      currency: order.currency,
      originalAmount: Number(order.total_amount),
      amountCny: order.total_cny === null ? null : Number(order.total_cny),
      status: order.status,
      orderDate: order.order_date,
    }
  })

  const hour = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(new Date()),
  )
  const displayName =
    profile.chinese_name || profile.full_name || profile.email.split('@')[0] || '你好'
  const roleLabel = ROLE_LABELS[role] ?? role
  const dateLabel = todayLabel()
  const ordersHref = (params: Record<string, string>) =>
    `/finance/daily-orders?${new URLSearchParams(params).toString()}`
  const receivableHint = [
    ...receivables.totals.map((row) => formatCurrency(row.amount, row.currency)),
    receivables.overdueCount > 0 ? `其中逾期 ${receivables.overdueCount} 单` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const approvalHint = [
    approvals.reimbursement > 0 ? `报销 ${approvals.reimbursement}` : null,
    approvals.leave > 0 ? `请假 ${approvals.leave}` : null,
    approvals.engine > 0 ? `审批申请 ${approvals.engine}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const receivablesHref = ordersHref({
    balanceStatuses: 'unsettled',
    settlementStatuses: 'all',
  })
  const monthOrdersHref = ordersHref({
    dateFrom: monthRange.dateFrom,
    dateTo: monthRange.dateTo,
    settlementStatuses: 'all',
  })
  const pendingCustomerHref = ordersHref({
    customerBindingStatuses: 'unbound',
    settlementStatuses: 'all',
  })

  const pendingSalesTodoCount = [
    commissionPending > 0,
    receivables.orderCount > 0,
    extraCounts.pendingCustomerCount > 0,
    approvals.total > 0,
  ].filter(Boolean).length
  const pendingOperationsTodoCount = [
    receivables.orderCount > 0,
    commissionPending > 0,
    approvals.total > 0,
  ].filter(Boolean).length

  const headerSub = isManager
    ? `${dateLabel} · ${roleLabel} · 本月 ${summary.orderCount} 笔订单${
        monthTargetSnap.ok && monthProgress.hasTarget
          ? ` · 团队目标完成率 ${formatTargetPercent(monthProgress.percent)}`
          : monthTargetSnap.ok
            ? ' · 团队目标未设置'
            : ''
      }`
    : isSalesView
      ? `${dateLabel} · ${roleLabel} · ${isSupervisor ? '本月团队' : '本月'} ${summary.orderCount} 笔订单 · ${pendingSalesTodoCount} 项待处理`
      : `${dateLabel} · ${roleLabel} · 本月 ${monthOrders?.count ?? 0} 笔订单 · ${pendingOperationsTodoCount} 项待处理`

  const headerActions = isSalesView ? (
    <div className={styles.actions}>
      <Link href="/pi/create" className={`${styles.btn} ${styles.btnOutline}`}>
        <FilePlus2 size={17} />
        开具 PI
      </Link>
      <Link href="/finance/daily-orders/new" className={`${styles.btn} ${styles.btnPrimary}`}>
        <PackagePlus size={17} />
        新建订单
      </Link>
    </div>
  ) : (
    <div className={styles.actions}>
      <Link href="/finance/daily-orders/new" className={`${styles.btn} ${styles.btnOutline}`}>
        <PackagePlus size={17} />
        新建订单
      </Link>
      <Link href="/pi/create" className={`${styles.btn} ${styles.btnPrimary}`}>
        <FilePlus2 size={17} />
        开具 PI
      </Link>
    </div>
  )

  const monthOrdersAmount =
    monthOrders && monthOrders.totals.length > 0 ? formatCurrencyTotals(monthOrders.totals) : ''

  if (isSalesView) {
    const salesQuickLinks: QuickLinkData[] = [
      {
        href: '/finance/daily-orders/new',
        label: '新建订单',
        sub: '每日订单',
        icon: PackagePlus,
        primary: true,
      },
      { href: '/pi/create', label: '开具 PI', sub: '快速创建', icon: FilePlus2 },
      {
        href: '/finance/commission',
        label: '我的提成',
        sub: '确认与明细',
        icon: BadgeDollarSign,
      },
      {
        href: '/finance/daily-orders',
        label: '每日订单',
        sub: isSupervisor ? '团队订单' : '我的订单',
        icon: ClipboardList,
      },
      { href: '/logistics', label: '物流看板', sub: '运单与发货', icon: Truck },
      { href: '/reimbursement', label: '费用报销', sub: '提交与查看', icon: ReceiptText },
    ]
    const shipmentTag =
      shipment.exception > 0
        ? `${shipment.exception} 票异常`
        : shipment.needsAttention > 0
          ? `${shipment.needsAttention} 票需关注`
          : shipment.total === 0
            ? '暂无运单'
            : '状态正常'
    const shipmentTagTone: TagTone =
      shipment.exception > 0 || shipment.needsAttention > 0 ? 'amber' : 'default'
    const commissionTagTone: TagTone = commissionPending > 0 ? 'amber' : 'default'
    const receivablesTagTone: TagTone = receivables.overdueCount > 0 ? 'red' : 'amber'

    return (
      <div className={styles.shell}>
        <div className={styles.wrap}>
          <header className={styles.head}>
            <div className={styles.hello}>
              <div className={styles.titleRow}>
                <h1>
                  {greetingForHour(hour)}，{displayName}
                </h1>
                <span className={styles.rolePill}>
                  <i />
                  {roleLabel}
                </span>
              </div>
              <p className={styles.sub}>{headerSub}</p>
            </div>
            {headerActions}
          </header>

          <section className={styles.kpis} aria-label="本月关键指标">
            <KpiCard
              href={monthOrdersHref}
              label={isSupervisor ? '本月团队订单' : '本月我的订单'}
              icon={ClipboardList}
              tag={`${monthNumber} 月`}
              value={summary.orderCount}
              unit="笔"
              amount={formatAmountPair(summary.orderTotalCny, summary.orderTotalUsd)}
              foot={isSupervisor ? '本人及下属当月订单' : '本人名下当月订单'}
              linkLabel={isSupervisor ? '查看团队订单' : '查看我的订单'}
            />
            <KpiCard
              href={receivablesHref}
              tone="amber"
              label="未收尾款"
              icon={Wallet}
              tag={
                receivables.overdueCount > 0
                  ? `含 ${receivables.overdueCount} 单逾期`
                  : receivables.orderCount > 0
                    ? '需跟进'
                    : '已收齐'
              }
              tagTone={receivablesTagTone}
              value={receivables.orderCount}
              unit="单"
              amount={
                receivables.totals.length > 0
                  ? receivables.totals
                      .map((row) => formatCurrency(row.amount, row.currency))
                      .join(' · ')
                  : '所有订单已收齐'
              }
              amountMuted={receivables.totals.length === 0}
              foot={isSupervisor ? '本人及下属订单中待收尾款' : '本人订单中待收尾款'}
              linkLabel="立即跟进"
            />
            <KpiCard
              href="/finance/commission"
              tone={commissionPending > 0 ? 'amber' : 'default'}
              label="待确认提成"
              icon={BadgeDollarSign}
              tag={commissionPending > 0 ? '待确认' : '已确认'}
              tagTone={commissionTagTone}
              value={commissionPending}
              unit="行"
              amount={
                commissionPending > 0
                  ? `有 ${commissionPending} 行提成记录等待你确认`
                  : '提成记录已全部确认'
              }
              amountMuted={commissionPending === 0}
              foot={commissionPending > 0 ? '确认后进入提成结算' : '暂无待确认提成'}
              linkLabel="查看提成"
            />
            <KpiCard
              href="/logistics"
              tone="sky"
              label="物流运单"
              icon={Truck}
              tag={shipmentTag}
              tagTone={shipmentTagTone}
              value={shipment.inTransit}
              unit="票在途"
              amount={
                shipment.total > 0
                  ? `已签收 ${shipment.delivered} 票 · 共 ${shipment.total} 票${
                      isSupervisor ? '本人及下属' : '本人'
                    }运单`
                  : '暂无可见物流运单'
              }
              amountMuted={shipment.total === 0}
              foot={
                shipment.needsAttention > 0
                  ? `${shipment.needsAttention} 票超 7 天未更新`
                  : '物流状态实时同步'
              }
              linkLabel="查看物流看板"
            />
          </section>

          <SalesPerformanceCard
            isSupervisor={isSupervisor}
            monthLabel={monthLabel}
            summary={summary}
            monthlyReceivedSummary={monthlyReceivedSummary}
            monthProgress={monthProgress}
            quarterProgress={quarterProgress}
            yearProgress={yearProgress}
            monthTargetOk={monthTargetSnap.ok}
            quarterTargetOk={quarterTargetSnap.ok}
            yearTargetOk={yearTargetSnap.ok}
            monthUnsettledCount={extraCounts.monthUnsettledCount}
            trend={trend}
            currentMonthKey={monthKey}
            showCny={salesShowCny}
            showUsd={salesShowUsd}
          />

          <MonthlyPerformanceCard
            yearKey={yearKey}
            rows={yearPerformance.rows}
            role={role}
            shopGroupNames={shopGroupNames}
            shopGroups={yearShopGroups}
          />

          <div className={styles.main}>
            <section className={styles.card} aria-label="我的待办">
              <div className={styles.cardHead}>
                <div>
                  <h2 className={styles.cardTitle}>我的待办</h2>
                  <p className={styles.cardDesc}>
                    只展示与你相关的待处理事项，点击按钮直达处理页
                  </p>
                </div>
                <span className={styles.tag}>{pendingSalesTodoCount} 项待处理</span>
              </div>
              <div className={styles.todoList}>
                <TodoRow
                  icon={BadgeDollarSign}
                  iconTone={commissionPending > 0 ? 'amber' : 'muted'}
                  title="待确认提成"
                  badge={commissionPending > 0 ? '优先处理' : '已确认'}
                  badgeTone={commissionTagTone}
                  hint={
                    commissionPending > 0
                      ? `${commissionPending} 行提成记录等待确认，确认后进入提成结算`
                      : '提成记录已全部确认'
                  }
                  value={commissionPending}
                  unit="行"
                  actionLabel="查看提成"
                  href="/finance/commission"
                />
                <TodoRow
                  icon={Wallet}
                  iconTone={receivables.overdueCount > 0 ? 'red' : receivables.orderCount > 0 ? 'amber' : 'muted'}
                  title="未收尾款"
                  badge={
                    receivables.overdueCount > 0
                      ? `${receivables.overdueCount} 单逾期`
                      : receivables.orderCount > 0
                        ? '需跟进'
                        : '已收齐'
                  }
                  badgeTone={receivablesTagTone}
                  hint={
                    receivables.orderCount > 0
                      ? `${receivables.orderCount} 单尚未收齐尾款${
                          receivableHint ? ` · ${receivableHint}` : ''
                        }`
                      : '所有订单已收齐'
                  }
                  value={receivables.orderCount}
                  unit="单"
                  valueRed={receivables.overdueCount > 0}
                  actionLabel="跟进订单"
                  href={receivablesHref}
                />
                <TodoRow
                  icon={UserRound}
                  iconTone={extraCounts.pendingCustomerCount > 0 ? 'blue' : 'muted'}
                  title="客户待补"
                  badge={extraCounts.pendingCustomerCount > 0 ? '待完善' : '已完整'}
                  badgeTone={extraCounts.pendingCustomerCount > 0 ? 'sky' : 'default'}
                  hint={
                    extraCounts.pendingCustomerCount > 0
                      ? `${extraCounts.pendingCustomerCount} 单尚未绑定客户档案，补全后便于对账与回访`
                      : '订单客户信息已补全'
                  }
                  value={extraCounts.pendingCustomerCount}
                  unit="单"
                  actionLabel="去补客户"
                  href={pendingCustomerHref}
                />
                <TodoRow
                  icon={ClipboardCheck}
                  iconTone={approvals.total > 0 ? 'blue' : 'muted'}
                  title="待我审批"
                  badge={approvals.total > 0 ? '待处理' : '已清空'}
                  badgeTone={approvals.total > 0 ? 'sky' : 'default'}
                  hint={approvals.total > 0 ? approvalHint : '暂无待审批事项，报销 / 请假 / 审批申请均已处理'}
                  value={approvals.total}
                  unit="项"
                  actionLabel="查看审批"
                  href="/approvals"
                />
              </div>
            </section>
            <div className={styles.side}>
              <QuickAccessCard
                description={isSupervisor ? '业务常用操作与团队档案' : '业务常用操作与我的档案'}
                links={salesQuickLinks}
                stats={[
                  {
                    label: '物流运单',
                    value: shipment.total,
                    sub: `在途 ${shipment.inTransit} · 签收 ${shipment.delivered}`,
                  },
                  {
                    label: isSupervisor ? '客户档案' : '我的客户',
                    value: stats.customerCount,
                    sub: '已建档客户',
                  },
                  { label: '产品库', value: stats.productCount, sub: '可选用产品' },
                ]}
              />
            </div>
          </div>

          <RecentActivityTabs
            orders={recentOrders}
            pis={recentPis}
            title={isSupervisor ? '最近动态' : '我的最近动态'}
            description={
              isSupervisor
                ? '最近订单与 PI，展示本人及下属数据，点击单号直达详情'
                : '最近订单与 PI，仅展示本人数据，点击单号直达详情'
            }
            showSalesperson={isSupervisor}
            footNote={
              isSupervisor
                ? '最近 8 条 · 展示本人及下属数据'
                : '最近 8 条 · 仅展示本人数据'
            }
          />
        </div>
      </div>
    )
  }

  if (isManager) {
    const managerQuickLinks: QuickLinkData[] = [
      {
        href: '/pi/create',
        label: '开具 PI',
        sub: '快速创建',
        icon: FilePlus2,
        primary: true,
      },
      {
        href: '/finance/daily-orders/new',
        label: '新建订单',
        sub: '每日订单',
        icon: PackagePlus,
      },
      {
        href: '/reimbursement',
        label: '费用报销',
        sub: '提交与查看',
        icon: ReceiptText,
      },
      {
        href: '/finance/leave',
        label: '请假申请',
        sub: '考勤相关',
        icon: CalendarClock,
      },
      { href: '/approvals', label: '审批中心', sub: '待办审批', icon: ClipboardCheck },
      financeAccess.journal
        ? {
            href: '/finance/journal',
            label: '财务日记账',
            sub: '流水与余额',
            icon: BookOpen,
          }
        : {
            href: '/finance/daily-orders',
            label: '每日订单',
            sub: '订单台账',
            icon: ClipboardList,
          },
    ]
    const managerTodoCategoryCount = financeAccess.costs ? 4 : 2
    const costSkeleton = (
      <>
        <TodoRowSkeleton />
        <TodoRowSkeleton />
      </>
    )

    return (
      <div className={styles.shell}>
        <div className={styles.wrap}>
          <header className={styles.head}>
            <div className={styles.hello}>
              <div className={styles.titleRow}>
                <h1>
                  {greetingForHour(hour)}，{displayName}
                </h1>
                <span className={styles.rolePill}>
                  <i />
                  {roleLabel}
                </span>
              </div>
              <p className={styles.sub}>{headerSub}</p>
            </div>
            {headerActions}
          </header>

          <section className={styles.kpis} aria-label="本月关键指标">
            <KpiCard
              href={monthOrdersHref}
              label="本月订单"
              icon={ClipboardList}
              tag={`${monthNumber} 月`}
              value={summary.orderCount}
              unit="笔"
              amount={formatAmountPair(summary.orderTotalCny, summary.orderTotalUsd)}
              foot="截至今日的当月累计"
              linkLabel="查看订单明细"
            />
            <KpiCard
              href={receivablesHref}
              tone="amber"
              label="未收尾款"
              icon={Wallet}
              tag={
                receivables.overdueCount > 0
                  ? `含 ${receivables.overdueCount} 单逾期`
                  : receivables.orderCount > 0
                    ? '需跟进'
                    : '已收齐'
              }
              tagTone={receivables.overdueCount > 0 ? 'red' : 'amber'}
              value={receivables.orderCount}
              unit="单"
              amount={
                receivables.totals.length > 0
                  ? receivables.totals
                      .map((row) => formatCurrency(row.amount, row.currency))
                      .join(' · ')
                  : '所有订单已收齐'
              }
              amountMuted={receivables.totals.length === 0}
              foot="还有尾款未收齐的订单"
              linkLabel="查看未收尾款"
            />
            {financeAccess.costs ? (
              <Suspense
                fallback={
                  <>
                    <KpiSkeleton tone="red" />
                    <KpiSkeleton tone="sky" />
                  </>
                }
              >
                <ManagerCostKpiCards />
              </Suspense>
            ) : null}
          </section>

          <ManagerPerformanceCard
            monthLabel={monthLabel}
            monthKey={monthKey}
            summary={summary}
            monthlyReceivedSummary={monthlyReceivedSummary}
            monthProgress={monthProgress}
            quarterProgress={quarterProgress}
            yearProgress={yearProgress}
            monthTargetOk={monthTargetSnap.ok}
            quarterTargetOk={quarterTargetSnap.ok}
            yearTargetOk={yearTargetSnap.ok}
            monthTargetRows={monthTargetSnap.rows}
            monthUnsettledCount={extraCounts.monthUnsettledCount}
            showProfit={financeAccess.profit}
            profitRows={profitRows}
          />

          <MonthlyPerformanceCard
            yearKey={yearKey}
            rows={yearPerformance.rows}
            role={role}
            shopGroupNames={shopGroupNames}
            shopGroups={yearShopGroups}
          />

          <div className={styles.main}>
            <section className={styles.card} aria-label="待办事项">
              <div className={styles.cardHead}>
                <div>
                  <h2 className={styles.cardTitle}>待办事项</h2>
                  <p className={styles.cardDesc}>
                    按紧急程度排序，点击右侧按钮直达处理页
                  </p>
                </div>
                <span className={styles.tag}>共 {managerTodoCategoryCount} 项</span>
              </div>
              <div className={styles.todoList}>
                {financeAccess.costs ? (
                  <Suspense fallback={costSkeleton}>
                    <ManagerCostTodoRows />
                  </Suspense>
                ) : null}
                <TodoRow
                  icon={Wallet}
                  iconTone={receivables.overdueCount > 0 ? 'red' : receivables.orderCount > 0 ? 'amber' : 'muted'}
                  title="未收尾款"
                  badge={
                    receivables.overdueCount > 0
                      ? `${receivables.overdueCount} 单逾期`
                      : receivables.orderCount > 0
                        ? '需跟进'
                        : '已收齐'
                  }
                  badgeTone={receivables.overdueCount > 0 ? 'red' : 'amber'}
                  hint={
                    receivables.orderCount > 0
                      ? `${receivables.orderCount} 单尚未收齐尾款${
                          receivableHint ? ` · ${receivableHint}` : ''
                        }`
                      : '所有订单已收齐'
                  }
                  value={receivables.orderCount}
                  unit="单"
                  valueRed={receivables.overdueCount > 0}
                  actionLabel="查看订单"
                  href={receivablesHref}
                />
                <TodoRow
                  icon={ClipboardCheck}
                  iconTone={approvals.total > 0 ? 'blue' : 'muted'}
                  title="待我审批"
                  badge={approvals.total > 0 ? '待处理' : '已清空'}
                  badgeTone={approvals.total > 0 ? 'sky' : 'default'}
                  hint={approvals.total > 0 ? approvalHint : '暂无待审批事项，报销 / 请假 / 审批申请均已处理'}
                  value={approvals.total}
                  unit="项"
                  actionLabel="查看审批"
                  href="/approvals"
                />
              </div>
            </section>
            <div className={styles.side}>
              <QuickAccessCard
                description="常用操作与本月档案"
                links={managerQuickLinks}
                stats={[
                  {
                    label: '本月新增 PI',
                    value: stats.monthPiCount,
                    sub: `累计 ${stats.piCount} 张`,
                  },
                  { label: '产品', value: stats.productCount, sub: '在售与历史' },
                  { label: '客户', value: stats.customerCount, sub: '已建档客户' },
                ]}
              />
            </div>
          </div>

          <RecentActivityTabs
            orders={recentOrders}
            pis={recentPis}
            showSalesperson
            footNote="最近 8 条 · 点击单号直达详情"
          />
        </div>
      </div>
    )
  }

  // 运营等其他角色：沿用看板风格，仅展示其可见范围的数据，不访问无权限的物流与目标接口。
  const operationsQuickLinks: QuickLinkData[] = [
    {
      href: '/finance/daily-orders/new',
      label: '新建订单',
      sub: '每日订单',
      icon: PackagePlus,
      primary: true,
    },
    { href: '/pi/create', label: '开具 PI', sub: '快速创建', icon: FilePlus2 },
    {
      href: '/finance/my-commission',
      label: '我的提成',
      sub: '确认与明细',
      icon: BadgeDollarSign,
    },
    {
      href: '/finance/daily-orders',
      label: '每日订单',
      sub: '订单台账',
      icon: ClipboardList,
    },
    { href: '/reimbursement', label: '费用报销', sub: '提交与查看', icon: ReceiptText },
    {
      href: '/finance/leave',
      label: '请假申请',
      sub: '考勤相关',
      icon: CalendarClock,
    },
  ]

  return (
    <div className={styles.shell}>
      <div className={styles.wrap}>
        <header className={styles.head}>
          <div className={styles.hello}>
            <div className={styles.titleRow}>
              <h1>
                {greetingForHour(hour)}，{displayName}
              </h1>
              <span className={styles.rolePill}>
                <i />
                {roleLabel}
              </span>
            </div>
            <p className={styles.sub}>{headerSub}</p>
          </div>
          {headerActions}
        </header>

        <section className={styles.kpis} aria-label="本月关键指标">
          <KpiCard
            href={monthOrdersHref}
            label="本月订单"
            icon={ClipboardList}
            tag={`${monthNumber} 月`}
            value={monthOrders?.count ?? 0}
            unit="笔"
            amount={monthOrdersAmount || '本月暂无订单'}
            amountMuted={!monthOrdersAmount}
            foot="截至今日的当月累计"
            linkLabel="查看订单明细"
          />
          <KpiCard
            href={receivablesHref}
            tone="amber"
            label="未收尾款"
            icon={Wallet}
            tag={
              receivables.overdueCount > 0
                ? `含 ${receivables.overdueCount} 单逾期`
                : receivables.orderCount > 0
                  ? '需跟进'
                  : '已收齐'
            }
            tagTone={receivables.overdueCount > 0 ? 'red' : 'amber'}
            value={receivables.orderCount}
            unit="单"
            amount={
              receivables.totals.length > 0
                ? receivables.totals
                    .map((row) => formatCurrency(row.amount, row.currency))
                    .join(' · ')
                : '所有订单已收齐'
            }
            amountMuted={receivables.totals.length === 0}
            foot="还有尾款未收齐的订单"
            linkLabel="查看未收尾款"
          />
          <KpiCard
            href="/finance/my-commission"
            tone={commissionPending > 0 ? 'amber' : 'default'}
            label="待确认提成"
            icon={BadgeDollarSign}
            tag={commissionPending > 0 ? '待确认' : '已确认'}
            tagTone={commissionPending > 0 ? 'amber' : 'default'}
            value={commissionPending}
            unit="笔"
            amount={
              commissionPending > 0
                ? `有 ${commissionPending} 笔运营提成记录等待确认`
                : '运营提成记录已全部确认'
            }
            amountMuted={commissionPending === 0}
            foot={commissionPending > 0 ? '确认后进入提成结算' : '暂无待确认提成'}
            linkLabel="查看我的提成"
          />
          <KpiCard
            href="/approvals"
            tone={approvals.total > 0 ? 'sky' : 'default'}
            label="待我审批"
            icon={ClipboardCheck}
            tag={approvals.total > 0 ? '待处理' : '已清空'}
            tagTone={approvals.total > 0 ? 'sky' : 'default'}
            value={approvals.total}
            unit="项"
            amount={approvals.total > 0 ? approvalHint : '暂无待审批事项'}
            amountMuted={approvals.total === 0}
            foot="报销 / 请假 / 审批申请"
            linkLabel="查看审批"
          />
        </section>

        <div className={styles.main}>
          <section className={styles.card} aria-label="待办事项">
            <div className={styles.cardHead}>
              <div>
                <h2 className={styles.cardTitle}>待办事项</h2>
                <p className={styles.cardDesc}>
                  按紧急程度排序，点击右侧按钮直达处理页
                </p>
              </div>
              <span className={styles.tag}>共 {pendingOperationsTodoCount} 项</span>
            </div>
            <div className={styles.todoList}>
              <TodoRow
                icon={Wallet}
                iconTone={receivables.overdueCount > 0 ? 'red' : receivables.orderCount > 0 ? 'amber' : 'muted'}
                title="未收尾款"
                badge={
                  receivables.overdueCount > 0
                    ? `${receivables.overdueCount} 单逾期`
                    : receivables.orderCount > 0
                      ? '需跟进'
                      : '已收齐'
                }
                badgeTone={receivables.overdueCount > 0 ? 'red' : 'amber'}
                hint={
                  receivables.orderCount > 0
                    ? `${receivables.orderCount} 单尚未收齐尾款${
                        receivableHint ? ` · ${receivableHint}` : ''
                      }`
                    : '所有订单已收齐'
                }
                value={receivables.orderCount}
                unit="单"
                valueRed={receivables.overdueCount > 0}
                actionLabel="查看订单"
                href={receivablesHref}
              />
              <TodoRow
                icon={BadgeDollarSign}
                iconTone={commissionPending > 0 ? 'amber' : 'muted'}
                title="待确认提成"
                badge={commissionPending > 0 ? '优先处理' : '已确认'}
                badgeTone={commissionPending > 0 ? 'amber' : 'default'}
                hint={
                  commissionPending > 0
                    ? `${commissionPending} 笔运营提成记录等待确认，确认后进入提成结算`
                    : '运营提成记录已全部确认'
                }
                value={commissionPending}
                unit="笔"
                actionLabel="查看提成"
                href="/finance/my-commission"
              />
              <TodoRow
                icon={ClipboardCheck}
                iconTone={approvals.total > 0 ? 'blue' : 'muted'}
                title="待我审批"
                badge={approvals.total > 0 ? '待处理' : '已清空'}
                badgeTone={approvals.total > 0 ? 'sky' : 'default'}
                hint={approvals.total > 0 ? approvalHint : '暂无待审批事项，报销 / 请假 / 审批申请均已处理'}
                value={approvals.total}
                unit="项"
                actionLabel="查看审批"
                href="/approvals"
              />
            </div>
          </section>
          <div className={styles.side}>
            <QuickAccessCard
              description="常用操作与本月档案"
              links={operationsQuickLinks}
              stats={[
                {
                  label: '我的客户',
                  value: stats.customerCount,
                  sub: '已建档客户',
                },
                { label: '产品库', value: stats.productCount, sub: '可选用产品' },
                {
                  label: '本月新增 PI',
                  value: stats.monthPiCount,
                  sub: `累计 ${stats.piCount} 张`,
                },
              ]}
            />
          </div>
        </div>

        <RecentActivityTabs
          orders={recentOrders}
          pis={recentPis}
          showSalesperson
          footNote="最近 8 条 · 点击单号直达详情"
        />
      </div>
    </div>
  )
}
