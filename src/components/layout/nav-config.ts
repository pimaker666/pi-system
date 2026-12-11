import {
  BadgeCheck,
  BadgeDollarSign,
  BarChart3,
  Boxes,
  CalendarCheck,
  CalendarPlus,
  Calculator,
  Check,
  ClipboardCheck,
  CreditCard,
  FilePlus2,
  FileText,
  HandCoins,
  Landmark,
  LayoutDashboard,
  NotebookText,
  Package,
  PackageSearch,
  ReceiptText,
  Scale,
  Settings,
  ShieldCheck,
  Truck,
  Users,
  UsersRound,
  Wallet,
} from 'lucide-react'
import type { FinancePage, FinancePageAccess } from '@/lib/finance-permissions'
import type { UserRole } from '@/types'

export interface NavItem {
  href: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  allowedRoles?: UserRole[]
  requiredFinancePage?: FinancePage
  attentionBadge?: 'commission' | 'approval'
  /** 角标只对部分角色展示（额度来源不同，如运营读运营提成待确认数）。 */
  attentionBadgeRoles?: UserRole[]
  match?: (pathname: string) => boolean
}

export const NAV: NavItem[] = [
  { href: '/dashboard', label: '工作台', icon: LayoutDashboard },
  {
    href: '/approvals',
    label: '审批中心',
    icon: ClipboardCheck,
    attentionBadge: 'approval',
  },
  {
    href: '/finance',
    label: '财务总览',
    icon: BarChart3,
    requiredFinancePage: 'overview',
  },
  { href: '/pi/create', label: '开具 PI', icon: FilePlus2 },
  {
    href: '/pi/history',
    label: 'PI 历史',
    icon: FileText,
    match: (pathname) => pathname.startsWith('/pi') && pathname !== '/pi/create',
  },
  { href: '/weight-calc', label: '计算重量', icon: Scale },
  { href: '/quote', label: '报价计算', icon: Calculator },
  { href: '/reimbursement', label: '费用报销', icon: Wallet },
  {
    href: '/finance/daily-orders',
    label: '每日订单',
    icon: FileText,
    allowedRoles: ['sales', 'supervisor', 'admin', 'finance', 'operations'],
  },
  {
    href: '/logistics',
    label: '物流看板',
    icon: Truck,
    allowedRoles: ['sales', 'supervisor', 'admin', 'finance'],
  },
  {
    href: '/finance/costs',
    label: '订单成本',
    icon: CreditCard,
    requiredFinancePage: 'costs',
  },
  {
    href: '/finance/settled-orders',
    label: '已结算订单',
    icon: Check,
    requiredFinancePage: 'settledOrders',
  },
  {
    href: '/finance/payroll',
    label: '工资表',
    icon: ReceiptText,
  },
  {
    href: '/finance/attendance',
    label: '考勤表',
    icon: CalendarCheck,
  },
  {
    href: '/finance/leave',
    label: '请假申请',
    icon: CalendarPlus,
  },
  {
    href: '/finance/journal',
    label: '财务日记账',
    icon: NotebookText,
    requiredFinancePage: 'journal',
  },
  { href: '/finance/performance', label: '业务业绩', icon: BarChart3 },
  {
    href: '/finance/profit',
    label: '利润核算',
    icon: Landmark,
    requiredFinancePage: 'profit',
  },
  {
    href: '/finance/commission',
    label: '提成计算',
    icon: BadgeDollarSign,
    allowedRoles: ['admin', 'finance', 'sales', 'supervisor'],
    attentionBadge: 'commission',
    attentionBadgeRoles: ['sales', 'supervisor'],
  },
  {
    href: '/finance/my-commission',
    label: '我的提成',
    icon: HandCoins,
    allowedRoles: ['sales', 'supervisor', 'operations'],
    attentionBadge: 'commission',
    attentionBadgeRoles: ['operations'],
  },
  {
    href: '/finance/commission/settled',
    label: '提成已结清',
    icon: BadgeCheck,
    requiredFinancePage: 'commissionSettled',
  },
  {
    href: '/products',
    label: '产品库',
    icon: Package,
    match: (pathname) =>
      pathname.startsWith('/products') && !pathname.startsWith('/products/groups'),
  },
  { href: '/products/groups', label: '产品分组', icon: Boxes },
  {
    href: '/finance/custom-products',
    label: '定制产品库',
    icon: PackageSearch,
    allowedRoles: ['sales', 'supervisor', 'admin', 'finance'],
  },
  {
    href: '/customers',
    label: '客户',
    icon: Users,
    match: (pathname) =>
      pathname.startsWith('/customers') && !pathname.startsWith('/customers/groups'),
  },
  { href: '/customers/groups', label: '客户分组', icon: UsersRound },
  { href: '/settings', label: '公司设置', icon: Settings },
  {
    href: '/users',
    label: '账号管理',
    icon: ShieldCheck,
    allowedRoles: ['admin', 'finance'],
    match: (pathname) => pathname === '/users' || /^\/users\/[^/]+\/permissions$/.test(pathname),
  },
  {
    href: '/users/permissions',
    label: '权限管理',
    icon: ShieldCheck,
    allowedRoles: ['admin'],
    match: (pathname) =>
      pathname.startsWith('/users/permissions') ||
      pathname.startsWith('/users/approval-flow') ||
      pathname.startsWith('/users/audit-logs'),
  },
]

export const NAV_GROUPS = [
  { label: null, hrefs: ['/dashboard', '/approvals', '/finance'] },
  { label: 'PI 与工具', hrefs: ['/pi/create', '/pi/history', '/weight-calc', '/quote'] },
  {
    label: '订单与收款',
    hrefs: ['/finance/daily-orders', '/logistics', '/finance/costs', '/finance/settled-orders'],
  },
  {
    label: '财务与人事',
    hrefs: ['/finance/journal', '/finance/payroll', '/finance/attendance', '/finance/leave', '/reimbursement'],
  },
  {
    label: '业绩与提成',
    hrefs: [
      '/finance/performance',
      '/finance/profit',
      '/finance/commission',
      '/finance/my-commission',
      '/finance/commission/settled',
    ],
  },
  { label: '产品', hrefs: ['/products', '/products/groups', '/finance/custom-products'] },
  { label: '客户', hrefs: ['/customers', '/customers/groups'] },
  { label: '系统', hrefs: ['/settings', '/users', '/users/permissions'] },
]

export function filterNavItems(role: UserRole, financeAccess: FinancePageAccess): NavItem[] {
  return NAV.filter((item) => {
    if (item.requiredFinancePage) return financeAccess[item.requiredFinancePage]
    return !item.allowedRoles || item.allowedRoles.includes(role)
  })
}
