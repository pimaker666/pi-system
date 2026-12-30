import type { OrderAttachmentMimeType } from '@/lib/attachment-mime'

export type UserRole = 'admin' | 'finance' | 'sales' | 'supervisor' | 'operations' | 'customer'
export type UserStatus = 'pending' | 'approved' | 'disabled'
export type PermissionDataScope = 'self' | 'self_and_subordinates' | 'team' | 'all'
export type PermissionAuditEntityType =
  | 'permission_template'
  | 'profile_permission_override'
  | 'order_edit_approval_rule'
export type OrderEditApprovalTarget = 'business_order' | 'daily_order'
export type OrderEditApprovalTrigger =
  | 'order_edit'
  | 'amount_or_rate_change'
  | 'shipment_change'
  | 'void_order'
  | 'commission_clearance_cancel'
  | 'item_settlement_cancel'
export type ApprovalMode = 'any' | 'sequential'
export type ApprovalActionKey =
  | 'business_order.review'
  | 'order_edit'
  | 'item_adjust'
  | 'void_order'
  | 'cost_override'
  | 'customer.create_duplicate'
  | 'customer.join_collaborator'

export interface ApprovalCustomerCreationDetail {
  name?: string
  company?: string | null
  contact_person?: string | null
  country?: string | null
  email?: string | null
  phone?: string | null
  address?: string | null
  city?: string | null
  state?: string | null
  postal_code?: string | null
  brand_name?: string | null
  remarks?: string | null
  contact_exception_reason?: string | null
  duplicate_matches?: Array<{
    id?: string
    name?: string
    match_types?: string[]
    pool_status?: string
  }>
  target_customer_id?: string
  target_customer_name?: string
  requested_by_name?: string
}
export type ApprovalRequestStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'applied'
  | 'apply_failed'
export type ApprovalInboxScope = 'pending' | 'mine' | 'done'
export interface ApprovalApprover {
  id: string
  name: string
  role: UserRole
}
export interface PendingApproval {
  requestId: string
  actionKey: ApprovalActionKey
  actionName: string
  mode: ApprovalMode
  approvers: ApprovalApprover[]
}
export interface ApprovalRule {
  id: string
  action_key: ApprovalActionKey
  name: string
  enabled: boolean
  conditions: Record<string, unknown>
  approver_roles: UserRole[]
  approver_ids: string[]
  mode: ApprovalMode
  allow_self_approval: boolean
  updated_at: string
  approvers: ApprovalApprover[]
}
export interface ApprovalStepView {
  step_no: number
  status: 'pending' | 'approved' | 'rejected' | 'skipped'
  approver_roles: UserRole[]
  approver_ids: string[]
  decided_by: string | null
  decided_at: string | null
  note: string | null
}
export interface ApprovalInboxItem {
  id: string
  action_key: ApprovalActionKey
  action_name: string
  entity_type: string
  entity_id: string
  summary: string
  status: ApprovalRequestStatus
  requested_by: string
  requester_name: string
  requested_at: string
  decided_at: string | null
  applied_at: string | null
  note: string | null
  apply_error: string | null
  current_step: number
  order_number: string | null
  detail?: ApprovalCustomerCreationDetail | null
  decision_payload?: Record<string, unknown> | null
  can_decide: boolean
  steps: ApprovalStepView[]
}
export interface ApprovalSideTodo {
  id: string
  label: string
  title: string
  detail: string
  href: string
}
export type CurrencyCode = 'USD' | 'EUR' | 'CNY' | 'GBP' | 'JPY'
export type PiStatus = 'active' | 'void'
export type FinanceRecordStatus = 'active' | 'void'
export type FinanceTransactionType = 'income' | 'expense'
export type FinanceCostType =
  | 'product'
  | 'shipping'
  | 'customs'
  | 'platform_fee'
  | 'payment_fee'
  | 'other'

export type BusinessOrderStatus =
  | 'draft'
  | 'submitted'
  | 'rejected'
  | 'approved'
  | 'completed'
export type BusinessFulfillmentType = 'custom' | 'stock'
export type BusinessPerformanceGroupBy =
  | 'salesperson'
  | 'shop'
  | 'date'
  | 'month'
  | 'product_group'
  | 'shipping_category'
  | 'country'
  | 'catalog_product'
  | 'custom_product'
export type BusinessPerformanceProductSource = 'catalog' | 'custom'
export type BusinessPerformanceDimension =
  | 'salesperson'
  | 'shop'
  | 'country'
  | 'product'
  | 'product_group'
  | 'shipping_category'
  | 'date'
  | 'month'
export type BusinessPaymentType = 'full' | 'deposit' | 'balance'

export interface BusinessPerformanceSummary {
  order_count: number
  /** 全部订单按各自订单汇率折算后的订单总额（CNY）。 */
  order_total_cny: number
  /** USD 订单的订单总额（USD 原币）。 */
  order_total_usd: number
  /** CNY 订单的订单总额（CNY 原币）。 */
  order_total_cny_native: number
  /** 全部订单按各自订单汇率折算后的已收金额（CNY）。 */
  received_cny: number
  /** USD 订单的已收金额（USD 原币）。 */
  received_usd: number
  /** CNY 订单的已收金额（CNY 原币）。 */
  received_cny_native: number
  /** 全部订单按各自订单汇率折算后的未收金额（CNY）。 */
  outstanding_cny: number
  /** USD 订单的未收金额（USD 原币）。 */
  outstanding_usd: number
  /** CNY 订单的未收金额（CNY 原币）。 */
  outstanding_cny_native: number
  overdue_count: number
  /** 人民币订单数（按下单日期）。 */
  order_count_cny?: number
  /** 美元订单数（按下单日期）。 */
  order_count_usd?: number
}

/** 业绩页店铺分组选项（部门），currency 为部门推断币种。 */
export interface BusinessPerformanceShopGroup {
  shop_group_id: string
  shop_group_name: string
  currency: string
}

/** 业绩页年度每月订单额/收款额（按店铺分组、月份、币种）。 */
export interface BusinessPerformanceMonthlyOverviewRow {
  shop_group_id: string | null
  shop_group_name: string
  month_key: string
  currency: string
  order_count: number
  order_total_amount: number
  received_amount: number
}

export interface BusinessPerformanceGroupRow {
  group_key: string
  group_label: string
  group_sort_order: number
  order_count: number
  /** 全部订单按各自订单汇率折算后的订单总额（CNY）。 */
  order_total_cny: number
  /** USD 订单的订单总额（USD 原币）。 */
  order_total_usd: number
  /** CNY 订单的订单总额（CNY 原币）。 */
  order_total_cny_native: number
  /** 全部订单按各自订单汇率折算后的已收金额（CNY）。 */
  received_cny: number
  /** USD 订单的已收金额（USD 原币）。 */
  received_usd: number
  /** CNY 订单的已收金额（CNY 原币）。 */
  received_cny_native: number
  /** 全部订单按各自订单汇率折算后的未收金额（CNY）。 */
  outstanding_cny: number
  /** USD 订单的未收金额（USD 原币）。 */
  outstanding_usd: number
  /** CNY 订单的未收金额（CNY 原币）。 */
  outstanding_cny_native: number
  overdue_count: number
}

export interface BusinessPerformanceProductRow {
  product_key: string
  product_name: string
  product_sku: string
  sales_quantity: number
  sales_amount_cny: number
  sales_amount_usd: number
  settled_sales_amount_cny: number
  settled_quantity: number
  settled_product_cost_cny: number | null
  settled_product_profit_cny: number | null
  unsettled_line_count: number
  missing_exchange_rate_line_count: number
}

export interface BusinessPerformanceMultiDimensionRow {
  dimension_1_key: string
  dimension_1_label: string
  dimension_2_key: string | null
  dimension_2_label: string | null
  dimension_3_key: string | null
  dimension_3_label: string | null
  order_count: number
  sales_quantity: number
  sales_amount_cny: number
  sales_amount_usd: number
}

/** 业绩页新老客户成交看板：section 为 month / period_calendar / period_rolling。 */
export interface BusinessPerformanceCustomerCohortRow {
  /** 业务线币种：CNY=1688，USD=外贸；由服务端分别按币种统计后合并返回。 */
  currency: 'CNY' | 'USD'
  section: 'month' | 'period_calendar' | 'period_rolling'
  period_key: string
  period_label: string
  period_start: string
  period_end: string
  new_customer_count: number
  new_order_count: number
  new_amount_cny: number
  new_amount_usd: number
  /** 新客订单按订单记账汇率折算的人民币口径（柱高与占比用）。 */
  new_amount_cny_equivalent: number
  old_customer_count: number
  old_order_count: number
  old_amount_cny: number
  old_amount_usd: number
  old_amount_cny_equivalent: number
  unbound_order_count: number
  unbound_amount_cny: number
  unbound_amount_usd: number
  unbound_amount_cny_equivalent: number
  first_year_amount_cny: number
  first_year_amount_usd: number
  one_two_year_amount_cny: number
  one_two_year_amount_usd: number
  two_plus_year_amount_cny: number
  two_plus_year_amount_usd: number
  active_customer_count: number
  prior_active_customer_count: number
  retained_customer_count: number
}

/** 业绩页「选定区间新客户 · 首年成交」：首单日期落在区间内的客户，其首单起 12 个月内订单聚合。 */
export interface BusinessPerformanceNewCustomerFirstYearRow {
  /** 业务线币种：CNY=1688，USD=外贸；由服务端分别按币种统计后合并返回。 */
  currency: 'CNY' | 'USD'
  /** 首单月份 YYYY-MM */
  period_key: string
  period_start: string
  customer_count: number
  first_order_count: number
  first_order_amount_cny: number
  first_order_amount_usd: number
  follow_up_order_count: number
  follow_up_amount_cny: number
  follow_up_amount_usd: number
  first_year_order_count: number
  first_year_amount_cny: number
  first_year_amount_usd: number
}

export type BusinessTargetPeriodType = 'month' | 'quarter' | 'year'

/** 业绩目标进度行：目标按人民币金额维护；实际值同时提供人民币累计与美元原币累计。 */
export interface BusinessPerformanceTargetRow {
  salesperson_id: string
  salesperson_name: string
  salesperson_role: string
  target_amount_cny: number
  /** 周期内订单金额人民币累计（total_cny，目标完成率口径）。 */
  actual_amount_cny: number
  /** 周期内人民币订单原币金额累计（currency = CNY 的 total_amount）。 */
  actual_amount_cny_native: number
  /** 周期内美元订单原币金额累计（currency = USD 的 total_amount）。 */
  actual_amount_usd: number
  order_count: number
  order_count_cny: number
  order_count_usd: number
}

export type BusinessOrderItemSourceType = 'catalog' | 'custom' | 'legacy'
export type BusinessApprovalStatus = 'draft' | 'submitted' | 'rejected' | 'approved'
export type BusinessPaymentStatus = 'unpaid' | 'partially_paid' | 'fully_paid'
export type BusinessFulfillmentStatus =
  | 'unshipped'
  | 'partially_shipped'
  | 'fully_shipped'
export type BusinessAuditAction =
  | 'create'
  | 'update'
  | 'payment_add'
  | 'payment_update'
  | 'payment_void'
  | 'submit'
  | 'approve'
  | 'reject'
  | 'finance_update'
  | 'complete'
  | 'correct'

export interface SettledOrderRow {
  business_order_item_id: string
  order_id: string
  order_number: string
  external_order_number: string | null
  /** 订单发货单号（business_orders.daily_shipping_number）；未登记为 null。 */
  shipping_number: string | null
  order_date: string
  shop_name: string | null
  shop_group_name: string | null
  salesperson_name: string
  customer_name: string | null
  currency: CurrencyCode
  /** 产品展示名称：产品库维护了财务产品名称时优先用它，否则回落下单快照名。 */
  product_name: string
  /** 产品展示编码：可看财务编号时为财务编号，否则为下单快照 SKU。 */
  product_sku: string
  /** 下单快照名称（销售英文名），与 product_name 相同时前端不再重复展示。 */
  product_name_snapshot: string
  /** 产品品类：普通产品取产品库当前分组，定制产品取最新版本分组；未分组为空。 */
  product_group_id: string | null
  product_group_name: string | null
  shipping_category: DailyOrderShippingCategory | null
  /** 客户当前国家（与业绩页一致）；未填写为空。 */
  country: string | null
  quantity: number
  unit_cost: number | null
  total_cost: number | null
  /** 产品实收（订单币种）：USD 订单需按订单汇率折算人民币后才计入汇总。 */
  product_received_amount: number | null
  /** 订单级兑人民币汇率；为空表示美元订单尚未维护汇率。 */
  exchange_rate_to_cny: number | null
  /** 订单状态与特别关闭时间：特别关闭的订单不允许在汇总页改汇率。 */
  order_status: string
  order_closed_at: string | null
  /** 结算归属年月（YYYY-MM）。 */
  period: string
  settled_by_name: string | null
  settled_at: string
}

export interface SettledCostAdjustment {
  id: string
  business_order_item_id: string
  old_unit_cost: number
  new_unit_cost: number
  quantity: number
  period: string
  reason: string
  adjusted_at: string
  adjusted_by_name: string | null
}

export interface FinanceOrder {
  id: string
  pi_id: string | null
  pi_number_snapshot: string
  customer_name_snapshot: string | null
  salesperson_id: string | null
  salesperson_name_snapshot: string | null
  salesperson_display_name_snapshot: string | null
  order_date: string
  amount_original: number
  currency: CurrencyCode
  exchange_rate_to_cny: number
  amount_cny: number
  status: FinanceRecordStatus
  notes: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  /** Live-joined salesperson profile (PostgREST embed on salesperson_id) used to
   *  render the current chinese_name; null when the user was deleted. */
  salesperson?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
}

export interface FinanceTransaction {
  id: string
  transaction_type: FinanceTransactionType
  category: string
  transaction_date: string
  amount_original: number
  currency: CurrencyCode
  exchange_rate_to_cny: number
  amount_cny: number
  finance_order_id: string | null
  salesperson_id: string | null
  salesperson_name_snapshot: string | null
  salesperson_display_name_snapshot: string | null
  reference_no: string | null
  description: string | null
  status: FinanceRecordStatus
  created_by: string | null
  created_at: string
  updated_at: string
  /** Live-joined salesperson profile (PostgREST embed on salesperson_id) used to
   *  render the current chinese_name; null when the user was deleted. */
  salesperson?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
}

export interface FinanceJournalAccount {
  id: string
  name: string
  currency: CurrencyCode
  initial_balance: number
  is_active: boolean
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface FinanceJournalCategory {
  id: string
  name: string
  kind: FinanceTransactionType
  sort_order: number
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface FinanceJournalEntry {
  id: string
  account_id: string
  category_id: string
  entry_date: string
  kind: FinanceTransactionType
  amount_original: number
  currency: CurrencyCode
  exchange_rate_to_cny: number
  amount_cny: number
  summary: string
  counterparty: string | null
  reference_no: string | null
  reimbursee: string | null
  shop: string | null
  remark: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  voided_at: string | null
  voided_by: string | null
  void_reason: string | null
  split_group_id: string | null
  /** Live-joined account/category/creator via PostgREST embeds. */
  account?: Pick<FinanceJournalAccount, 'id' | 'name' | 'currency'> | null
  category?: Pick<FinanceJournalCategory, 'id' | 'name' | 'kind'> | null
  creator?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
}

export interface FinanceJournalImportRule {
  id: string
  keyword: string
  category_id: string | null
  shop: string | null
  created_at: string
  category?: Pick<FinanceJournalCategory, 'id' | 'name' | 'kind'> | null
}

export interface FinanceJournalAccountBalance {
  account_id: string
  name: string
  currency: CurrencyCode
  initial_balance: number
  total_income: number
  total_expense: number
  balance: number
  total_income_cny: number
  total_expense_cny: number
}

export type FinanceReimbursementStatus = 'pending' | 'approved' | 'rejected' | 'completed'

export interface FinanceReimbursementRequest {
  id: string
  applicant_id: string
  expense_date: string
  project_name: string | null
  status: FinanceReimbursementStatus
  reject_reason: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  completed_by: string | null
  completed_at: string | null
  created_at: string
  updated_at: string
  applicant?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
  reviewer?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
  completer?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
  items?: FinanceReimbursementItem[]
}

export interface FinanceReimbursementItem {
  id: string
  request_id: string
  summary: string
  unit_price: number
  quantity: number
  amount: number
  receipt_paths: string[]
  sort_order: number
}

export interface FinanceOrderCost {
  id: string
  finance_order_id: string | null
  business_order_id: string | null
  cost_type: FinanceCostType
  incurred_date: string
  amount_original: number
  currency: CurrencyCode
  exchange_rate_to_cny: number
  amount_cny: number
  description: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface DailyOrderProductCost {
  daily_order_id: string
  shipping_date: string
  order_date: string
  order_number: string
  shop_name: string
  salesperson_name: string
  shipping_category: DailyOrderShippingCategory
  sales_product_name: string
  sales_product_sku: string
  quantity: number
  financial_number: string | null
  financial_product_name: string | null
  catalog_cost: number | null
  cost: number | null
  cost_overridden: boolean
}

export interface BusinessOrderProductCost {
  order_id: string
  item_id: string
  /** 合并行对应的底层明细行 ID；单行时与 item_id 相同。 */
  item_ids: string[]
  order_date: string
  /** 全部有效发货批次日期 ∪ 登记的发货日期，升序。 */
  shipping_dates: string[]
  shop_name: string | null
  shop_group_name: string | null
  salesperson_name: string
  order_number: string
  external_order_number: string | null
  customer_name: string | null
  customer_tag_color: string | null
  payment_account: string | null
  shipping_number: string | null
  shipping_category: DailyOrderShippingCategory | null
  product_name: string
  product_sku: string
  image_url: string | null
  quantity: number
  shipping_progress: string
  unit_price: number
  product_received_amount: number
  logistics_fee_amount: number | null
  sales_total_amount: number
  currency: CurrencyCode
  order_total_amount: number
  order_sales_total_amount: number
  outstanding_amount: number
  order_status: BusinessOrderStatus
  order_closed_at: string | null
  payment_category: DailyOrderPaymentCategory | null
  sales_notes: string | null
  attachments: BusinessOrderAttachment[]
  financial_number: string | null
  financial_product_name: string | null
  catalog_cost: number | null
  cost: number | null
  cost_overridden: boolean
  total_cost: number | null
  fully_shipped: boolean
  /** 该合并行的所有明细行是否都已结算（进入“已结算订单”）。 */
  settled: boolean
  /** 结算归属年月（YYYY-MM）；未结算为 null。 */
  settled_period: string | null
  /** 当前账号在成本页的个人标记（business_order_cost_marks），与台账标记独立。 */
  marked?: boolean
}

export interface CommissionCategoryRate {
  category: DailyOrderShippingCategory
  /** 产品提点（百分数，例如 5 表示 5%）。 */
  product_commission_rate: number
}

export interface CustomerCommissionTag {
  /** 标记颜色（十六进制 #RRGGBB），与 customers.tag_color 对应。 */
  tag_color: string
  /** 标记含义（图例文字）。 */
  label: string
  /** 该标记的产品提点（百分数，例如 5 表示 5%）。 */
  product_commission_rate: number
  /** 展示排序。 */
  sort_order: number
}

export interface CustomerCustomOrderCommissionRate {
  /** 累计定制订单数不超过此值时适用；取满足条件的最低上限。 */
  maximum_custom_order_count: number
  /** 产品提点（百分数，例如 5 表示 5%）。 */
  product_commission_rate: number
}

export type BusinessOrderCommissionRateSource =
  | 'override'
  | 'customer_tag'
  | 'custom_order_count'
  | 'shipping_category'
  | 'rule'
  | 'salesperson_fixed'
  | 'salesperson_none'
  | 'batch_allocation'
  | 'none'

/** 店铺分组的业务提成模式：按规则逐单计提，或整批输入总额后分摊。 */
export type ShopGroupCommissionMode = 'rule' | 'batch'

/**
 * 业务员级提成模式：可覆盖店铺/分组设置。
 * rule=按提成规则；none=不提成；fixed=按固定提点；batch=整批分摊。
 */
export type SalespersonCommissionMode = 'rule' | 'none' | 'fixed' | 'batch'

/** 订单最终生效的提成模式：业务员 > 店铺 > 分组。 */
export type BusinessCommissionMode = ShopGroupCommissionMode | SalespersonCommissionMode

/** 主管分成方式：split=从业务员提成里划出；extra=公司额外计提。 */
export type SupervisorCommissionMode = 'split' | 'extra'

export type CommissionRuleLine = 'business' | 'operator'

/** 旧设置入口同步到规则表的来源键。 */
export type CommissionRuleLegacySource = 'tag' | 'category' | 'custom_tier'

/**
 * 提成规则。同一 line 内按 priority 升序逐条匹配，第一条命中即采用；
 * 业务与运营各自独立排序；业务行级手填提点始终高于规则。
 */
export interface CommissionRule {
  id: string
  line: CommissionRuleLine
  name: string
  enabled: boolean
  priority: number
  /** 客户标记颜色（小写 #rrggbb）；null 表示不限。 */
  tag_color: string | null
  /** 发货分类；业务线按产品行匹配，运营线按订单是否含该分类匹配。null 表示不限。 */
  shipping_category: DailyOrderShippingCategory | null
  /** 客户累计定制订单数上限（含）；仅业务线支持，null 表示不限。 */
  custom_order_count_max: number | null
  /** 客户第 N 单上限（按成交单计，含本单）；null 表示不限。 */
  order_index_max: number | null
  /** 客户年限上限（月，含本单下单时点）；null 表示不限。 */
  tenure_months_max: number | null
  /** 产品提点（百分数，例如 5 表示 5%）。 */
  product_commission_rate: number
  legacy_source: CommissionRuleLegacySource | null
  legacy_key: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export type OperatorRateMode = 'fixed' | 'rules'

export interface BusinessOrderCommissionRow {
  order_id: string
  item_id: string
  /** 合并行对应的底层明细行 ID；单行时与 item_id 相同。 */
  item_ids: string[]
  /** 合并行内各底层明细行的金额权重（产品实收+生效收款分摊），与 item_ids 一一对应。 */
  item_amounts: number[]
  order_date: string
  /** 全部有效发货批次日期 ∪ 登记的发货日期，升序。 */
  shipping_dates: string[]
  shop_name: string | null
  shop_group_name: string | null
  /** 订单归属业务员 ID（主管分成按此匹配师徒对）。 */
  salesperson_id: string | null
  salesperson_name: string
  /** 该订单生效的业务提成模式：业务员单独设置 > 店铺单独设置 > 店铺分组。 */
  commission_mode: BusinessCommissionMode
  order_number: string
  external_order_number: string | null
  customer_name: string | null
  /** 是否已关联客户；未关联时保留订单展示但不能计算或结清提成。 */
  commission_calculable: boolean
  customer_tag_color: string | null
  /** 客户标记含义（图例文字），无标记或标记未定义时为 null。 */
  customer_tag_label: string | null
  /** 客户库中该客户的定制订单数（匹配客户列表口径）。 */
  custom_order_count: number
  shipping_category: DailyOrderShippingCategory | null
  product_name: string
  product_sku: string
  image_url: string | null
  quantity: number
  unit_price: number
  product_received_amount: number
  currency: CurrencyCode
  order_total_amount: number
  /** 产品提点（百分数，优先级：手动逐行覆盖 > 业务员固定提点 > 提成规则 > 0）。 */
  product_commission_rate: number
  /** 实际生效的产品提点来源。 */
  product_commission_rate_source: BusinessOrderCommissionRateSource
  /** 该行是否单独设置过产品提点（覆盖）。 */
  product_commission_rate_overridden: boolean
  /** 命中的提成规则名称；手填覆盖或未命中时为 null。 */
  product_commission_rule_name: string | null
  /** 该行发货分类的默认产品提点（百分数），无默认时为 null。 */
  category_default_rate: number | null
  /** 仅定制发货分类按定制订单数匹配到的提点（百分数），未命中时为 null。 */
  custom_order_count_rate: number | null
  /** 产品提成金额（原币）。整批分摊时等于该行分摊金额之和。 */
  product_commission_amount: number
  /** 产品提成金额来源：按提点计算或整批分摊。 */
  product_commission_amount_source: 'rate' | 'batch'
  /** 整批分摊批次 ID；按提点计算时为 null。 */
  commission_batch_id: string | null
  /** 主管 ID/姓名；未配置师徒对时为 null。 */
  supervisor_id: string | null
  supervisor_name: string | null
  /** 主管分成方式；未配置时为 null。 */
  supervisor_mode: SupervisorCommissionMode | null
  /** 主管分成比例（百分数）。 */
  supervisor_rate: number
  /** 主管分成金额（原币）。 */
  supervisor_amount: number
  /** 业务员实得（原币）：split 时已扣除主管分成，extra 时等于产品提成。 */
  salesperson_commission_amount: number
  /** 运费实收金额（订单级）。 */
  freight_received_amount: number
  /** 运费成本（订单级，人民币）；物流单录入后为各票合计。 */
  freight_cost: number
  /** 运费成本来源：人工维护，或由关联物流单合计自动写入。 */
  freight_cost_source: 'manual' | 'shipment'
  /** 运费利润 = 运费实收 − 运费成本（订单级）。 */
  freight_profit: number
  /** 运费提点（百分数，订单级，人工填）。 */
  freight_commission_rate: number
  /** 运费提成 = 运费利润 × 运费提点% ÷ 100（订单级）。 */
  freight_commission_amount: number
  /** 美元订单结算时保存的 USD→CNY 汇率；运费成本始终以人民币保存。 */
  settlement_exchange_rate_to_cny: number | null
  /** 是否为该订单在当前结果中的首行（用于运费列合并渲染）。 */
  is_order_lead_row: boolean
  /** 该订单在当前结果中占据的产品行数（用于运费列 rowspan）。 */
  order_row_span: number
  /** 该产品行的提成结清状态；未提交时为 null。 */
  clearance_status: BusinessOrderCommissionClearanceStatus | null
  /** 提成结清归属年月（YYYY-MM）；未提交时为 null。 */
  clearance_period: string | null
  /** 订单级运费提成结清状态；未提交时为 null。产品与运费结清相互独立。 */
  freight_clearance_status: BusinessOrderCommissionClearanceStatus | null
  /** 运费提成结清归属年月（YYYY-MM）；未提交时为 null。 */
  freight_clearance_period: string | null
}

export type CommissionClearanceStatus = 'pending' | 'confirmed' | 'rejected'
export type BusinessOrderCommissionClearanceStatus = CommissionClearanceStatus

export interface ShopOperatorRule {
  id: string
  shop_id: string
  operator_id: string
  /** 本店铺该运营的提成份额（百分数，按人独立：可多人合计 100%，也可每人 100%）。 */
  share_percent: number
  /** 运营产品提点（百分数，基数为产品实收）；rate_mode='rules' 时按运营规则线匹配。 */
  product_commission_rate: number
  /** fixed=固定点数；rules=按运营提成规则逐条匹配。 */
  rate_mode: OperatorRateMode
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface BusinessOrderOperatorAssignment {
  id: string
  business_order_id: string
  operator_id: string
  share_percent: number
  product_commission_rate: number
  rate_mode: OperatorRateMode
  assigned_by: string | null
  created_at: string
  updated_at: string
}

export interface BusinessOrderOperatorCommissionClearance {
  business_order_id: string
  operator_id: string
  period: string
  status: CommissionClearanceStatus
  settlement_exchange_rate_to_cny: number | null
  submitted_by: string | null
  submitted_at: string
  confirmed_by: string | null
  confirmed_at: string | null
  rejected_reason: string | null
  created_at: string
  updated_at: string
}

/** 运营提成订单下的单个产品行（已收齐且已发货的合并产品行）。 */
export interface OperatorCommissionProductLine {
  item_id: string
  /** 合并产品行包含的底层明细 ID，手动提点按这些 ID 落库。 */
  item_ids: string[]
  product_name: string
  product_sku: string
  quantity: number
  unit_price: number
  /** 该产品行产品实收（原币）。 */
  product_received_amount: number
  /** 该行实际生效提点：产品行手动提点优先，否则取订单手动提点或归属规则。 */
  commission_rate: number
  /** 归属规则 / 固定点数中的提点（未手动调整时的基数）。 */
  base_commission_rate: number
  /** 该产品行手动提点；null = 未手动覆盖。 */
  override_commission_rate: number | null
  /** 该产品行运营提成（原币）= 本行产品实收 × 提点% × 份额%。 */
  commission_amount: number
}

/** 运营提成页一行 = 订单 × 运营人（界面再按 products 展开为产品行）。 */
export interface OperatorCommissionRow {
  order_id: string
  order_number: string
  order_date: string
  shop_id: string | null
  shop_name: string | null
  customer_name: string | null
  salesperson_name: string
  operator_id: string
  operator_name: string
  /** 实际生效份额：手动份额优先，否则取归属规则。 */
  share_percent: number
  /** 归属规则中的份额（未手动调整时的基数）。 */
  base_share_percent: number
  /** 实际生效的产品提点：手动提点优先，否则取固定点数或规则命中值。 */
  product_commission_rate: number
  /** 归属规则中的提点（未手动调整时的基数）。 */
  base_product_commission_rate: number
  /** 该归属的提点方式：固定点数或按运营规则线匹配。 */
  rate_mode: OperatorRateMode
  /** 命中运营规则名称；固定点数或未命中时为 null。 */
  commission_rule_name: string | null
  /** 订单产品实收合计（原币）。 */
  product_received_amount: number
  /** 最终运营提成（原币）；存在手动金额时取手动值。 */
  commission_amount: number
  /** 按当前提点/份额公式计算的原币提成（不含手动金额覆盖）。 */
  auto_commission_amount: number
  /** 是否启用了任一手动调整。 */
  has_manual_override: boolean
  /** 手动覆盖的提点；null = 沿用归属规则。 */
  override_product_commission_rate: number | null
  /** 手动覆盖的份额；null = 沿用归属规则。 */
  override_share_percent: number | null
  /** 手动覆盖的提成金额（原币）；null = 按公式计算。 */
  override_commission_amount: number | null
  /** 手动调整备注。 */
  override_note: string | null
  currency: CurrencyCode
  settlement_exchange_rate_to_cny: number | null
  clearance_status: CommissionClearanceStatus | null
  clearance_period: string | null
  /** true = 该订单来自订单级指定；false = 来自店铺规则。 */
  has_assignment: boolean
  /** 发货日期（有效批次 ∪ 登记日期，升序去重），供可选列展示。 */
  shipping_dates: string[]
  /** 订单发货单号（多个用「、」分隔）；未登记时为 null。 */
  shipping_number: string | null
  /** 店铺分组名称快照，供可选列展示。 */
  shop_group_name: string | null
  /** 该订单下的产品行，界面按「一个产品一行」展开。 */
  products: OperatorCommissionProductLine[]
}

/** 运营提成手动调整（订单 × 运营人）。三列至少一列非空。 */
export interface BusinessOrderOperatorCommissionOverride {
  business_order_id: string
  operator_id: string
  product_commission_rate: number | null
  share_percent: number | null
  commission_amount: number | null
  note: string | null
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

/** 运营提成产品行手动提点（订单 × 运营人 × 产品明细行）。 */
export interface BusinessOrderOperatorCommissionItemRate {
  business_order_id: string
  operator_id: string
  business_order_item_id: string
  product_commission_rate: number
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

export interface OperatorCommissionSummaryTotal {
  operatorName: string
  period: string
  amount: number
  missingRateCount: number
}

/** 运营提成结清确认明细一行 = 订单 × 运营人（与业务提成结清明细同层级展示）。 */
export interface OperatorCommissionClearanceDetail {
  business_order_id: string
  operator_id: string
  order_number: string
  external_order_number: string | null
  /** 客户当前国家；未关联客户时回退订单下单快照。 */
  country: string | null
  shop_name: string | null
  salesperson_name: string
  operator_name: string
  /** 结清归属年月（YYYY-MM）。 */
  period: string
  /** 产品实收金额（按结清汇率折算人民币；缺少汇率时为 null）。 */
  product_received_amount_cny: number | null
  /** 运营提成（按结清汇率折算人民币；缺少汇率时为 null）。 */
  commission_amount_cny: number | null
  status: CommissionClearanceStatus
  submitted_by_name: string | null
  submitted_at: string
  confirmed_by_name: string | null
  confirmed_at: string | null
  rejected_reason: string | null
}

export interface BusinessOrderCommissionClearance {
  business_order_item_id: string
  period: string
  status: CommissionClearanceStatus
  submitted_by: string | null
  submitted_at: string
  confirmed_by: string | null
  confirmed_at: string | null
  rejected_reason: string | null
  rejected_read_at: string | null
  created_at: string
  updated_at: string
}

export interface BusinessOrderCommissionClearanceDetail {
  business_order_item_id: string
  order_id: string
  order_number: string
  external_order_number: string | null
  salesperson_name: string
  product_name: string
  product_sku: string
  quantity: number
  period: string
  status: CommissionClearanceStatus
  submitted_by_name: string | null
  submitted_at: string
  confirmed_by_name: string | null
  confirmed_at: string | null
  rejected_reason: string | null
  rejected_read_at: string | null
}

export type DailyOrderShippingCategory = 'stock' | 'sample' | 'custom_sample' | 'custom' | 'purchase'
export type DailyOrderPaymentCategory = 'full' | 'deposit' | 'balance'

export interface DailyOrderShop {
  id: string
  name: string
  group_id: string | null
  is_active: boolean
  default_currency: CurrencyCode
  /** 店铺级提成模式：null=跟随所属分组；rule/batch=该店铺单独指定。 */
  commission_mode: ShopGroupCommissionMode | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface DailyOrderShopGroup {
  id: string
  name: string
  /** 业务提成模式：rule=按提成规则计提；batch=整批输入总额后按订单金额分摊。 */
  commission_mode: ShopGroupCommissionMode
  created_by: string | null
  created_at: string
  updated_at: string
}

/** 主管分成配置：一个主管对一个下属业务员的提成分成。 */
export interface SupervisorCommissionRate {
  id: string
  supervisor_id: string
  salesperson_id: string
  mode: SupervisorCommissionMode
  /** 分成比例（百分数，0~100）。 */
  rate: number
  enabled: boolean
  note: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

/** 整批分摊批次（审计与撤销）。 */
export interface CommissionAllocationBatch {
  id: string
  currency: CurrencyCode
  /** 分摊基数：按订单产品实收或订单总额。 */
  base: 'product_received' | 'order_total'
  total_amount: number
  order_count: number
  item_count: number
  note: string | null
  status: 'active' | 'revoked'
  created_by: string | null
  created_by_name: string | null
  created_at: string
  revoked_at: string | null
}

/** 主管在「我的提成」看到的下属订单分成。 */
export interface SupervisorCommissionShareRow {
  item_id: string
  order_id: string
  order_number: string
  order_date: string
  salesperson_name: string
  product_name: string
  period: string
  currency: string | null
  commission_amount: number
  supervisor_mode: SupervisorCommissionMode
  supervisor_rate: number
  supervisor_amount: number
  status: CommissionClearanceStatus
}

export interface DailyOrderShopSalesperson {
  shop_id: string
  salesperson_id: string
  is_active: boolean
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface PaymentAccount {
  id: string
  name: string
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface DailyOrderScreenshot {
  id: string
  order_id: string
  object_path: string
  original_name: string | null
  mime_type: 'image/jpeg' | 'image/png'
  size_bytes: number
  status: FinanceRecordStatus
  created_by: string | null
  removed_by: string | null
  removed_at: string | null
  created_at: string
}

export interface DailyOrder {
  id: string
  version: number
  status: FinanceRecordStatus
  order_date: string
  shop_id: string | null
  shop_name_snapshot: string
  salesperson_id: string | null
  salesperson_name_snapshot: string
  order_number: string
  shipping_date: string
  shipping_number: string | null
  shipping_category: DailyOrderShippingCategory
  product_id: string | null
  product_name_snapshot: string
  product_sku_snapshot: string
  quantity: number
  sales_unit_price_amount: number
  sales_unit_price_currency: CurrencyCode
  product_received_amount: number
  product_received_currency: CurrencyCode
  logistics_fee_amount: number
  logistics_fee_currency: CurrencyCode
  sales_total_amount: number
  sales_total_currency: CurrencyCode
  payment_category: DailyOrderPaymentCategory
  remarks: string | null
  workflow_id: string | null
  created_by: string | null
  updated_by: string | null
  voided_by: string | null
  voided_at: string | null
  created_at: string
  updated_at: string
  finance_daily_order_screenshots?: DailyOrderScreenshot[]
  /** Live-joined salesperson profile (PostgREST embed on salesperson_id) used to
   *  render the current chinese_name; null when the user was deleted. */
  salesperson?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
}

export type DailyOrderWorkflowStatus =
  | 'unclaimed'
  | 'claimed'
  | 'submitted'
  | 'approved'
  | 'rejected'
export type DailyOrderChangeStatus = 'pending' | 'approved' | 'rejected' | 'cancelled'
export type DailyOrderWorkflowAuditAction =
  | 'claim'
  | 'bind_customer'
  | 'submit'
  | 'approve'
  | 'reject'
  | 'commission_saved'
  | 'change_requested'
  | 'change_approved'
  | 'change_rejected'
  | 'change_cancelled'

export interface DailyOrderWorkflow {
  id: string
  version: number
  status: DailyOrderWorkflowStatus
  salesperson_id: string
  salesperson_name_snapshot: string
  order_number: string
  customer_id: string | null
  customer_name_snapshot: string | null
  customer_tag_color: string | null
  total_product_received_amount: number
  total_product_received_currency: CurrencyCode
  total_product_received_overridden: boolean
  total_shipping_received_amount: number
  total_shipping_received_currency: CurrencyCode
  total_shipping_received_overridden: boolean
  total_sales_amount: number
  total_sales_currency: CurrencyCode
  total_sales_overridden: boolean
  claimed_at: string | null
  submitted_at: string | null
  reviewed_at: string | null
  reviewed_by: string | null
  review_reason: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  /** Live-joined salesperson profile (PostgREST embed on salesperson_id) used to
   *  render the current chinese_name; null when the user was deleted. */
  salesperson?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
}

export interface DailyOrderCommission {
  id: string
  workflow_id: string
  commission_amount: number
  commission_currency: CurrencyCode
  remarks: string | null
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

export interface DailyOrderChangeRequest {
  id: string
  order_id: string
  workflow_id: string
  status: DailyOrderChangeStatus
  payload: Record<string, string | number>
  requested_by: string | null
  requested_at: string
  reviewed_by: string | null
  reviewed_at: string | null
  review_reason: string | null
  created_at: string
  updated_at: string
}

export interface DailyOrderWorkflowAuditLog {
  id: string
  workflow_id: string
  action: DailyOrderWorkflowAuditAction
  actor_id: string | null
  detail: Record<string, unknown>
  created_at: string
}

export interface BusinessOrder {
  id: string
  order_number: string
  status: BusinessOrderStatus
  approval_status: BusinessApprovalStatus
  payment_status: BusinessPaymentStatus
  fulfillment_status: BusinessFulfillmentStatus
  version: number
  completion_gate_version: 1 | 2
  customer_id: string | null
  customer_snapshot: CustomerSnapshot
  shop_id: string | null
  shop_name_snapshot: string | null
  shop_group_id: string | null
  shop_group_name_snapshot: string | null
  salesperson_id: string | null
  salesperson_name_snapshot: string | null
  salesperson_display_name_snapshot: string | null
  external_order_number: string | null
  order_date: string
  payment_due_date: string | null
  daily_shipping_date: string | null
  daily_shipping_number: string | null
  daily_payment_category: DailyOrderPaymentCategory | null
  fulfillment_type: BusinessFulfillmentType
  currency: CurrencyCode
  exchange_rate_to_cny: number | null
  items_subtotal: number
  shipping_fee: number
  /** 订单手续费：仅用于利润核算扣减，不参与应收或实收。 */
  order_fee: number | null
  total_amount: number
  total_cny: number | null
  total_product_received_amount: number | null
  total_product_received_overridden: boolean
  total_shipping_received_amount: number | null
  total_shipping_received_overridden: boolean
  total_sales_amount: number | null
  total_sales_overridden: boolean
  receivable_received_difference_reason: string | null
  tracking_number: string | null
  payment_account: string | null
  sales_notes: string | null
  review_note: string | null
  submitted_by: string | null
  submitted_at: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  completed_by: string | null
  completed_at: string | null
  closed_at: string | null
  closed_by: string | null
  close_reason: string | null
  voided_at: string | null
  voided_by: string | null
  void_reason: string | null
  created_at: string
  updated_at: string
  /** Live-joined salesperson profile (PostgREST embed on salesperson_id) used to
   *  render the current chinese_name; null when the user was deleted. */
  salesperson?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
  /** Linked customer's current country, attached server-side for flag rendering so
   *  the flag reflects the live customer record rather than the frozen snapshot.
   *  Undefined when not attached; null when the order has no linked customer. */
  current_customer_country?: string | null
}

export interface BusinessOrderItem {
  id: string
  order_id: string
  source_type: BusinessOrderItemSourceType
  product_id: string | null
  custom_product_id: string | null
  custom_product_version_id: string | null
  sku_snapshot: string
  name_snapshot: string
  description_snapshot: string | null
  specification_snapshot: string | null
  unit_snapshot: string
  image_url_snapshot: string | null
  quantity: number
  unit_price: number
  line_amount: number
  daily_shipping_category: DailyOrderShippingCategory | null
  product_received_amount: number | null
  product_received_overridden: boolean
  logistics_fee_amount: number | null
  sales_total_amount: number | null
  sales_total_overridden: boolean
  /** 明细来源：original=首次下单（不可改删），append=追加加单（可改删） */
  origin: 'original' | 'append'
  sort_order: number
  created_at: string
  updated_at: string
}

export interface BusinessOrderAttachment {
  id: string
  order_id: string
  object_path: string
  original_name: string | null
  mime_type: OrderAttachmentMimeType
  size_bytes: number
  status: FinanceRecordStatus
  created_by: string | null
  removed_by: string | null
  removed_at: string | null
  created_at: string
}

/**
 * Legacy read-only payment row retained for existing screens.
 * @deprecated New writes use BusinessCustomerTransfer and BusinessOrderPaymentAllocation.
 */
export interface BusinessOrderPayment {
  id: string
  order_id: string
  payment_type: BusinessPaymentType
  amount: number
  currency: CurrencyCode
  exchange_rate_to_cny: number
  received_at: string
  proof_path: string
  notes: string | null
  created_by: string | null
  updated_by: string | null
  voided_at: string | null
  voided_by: string | null
  created_at: string
  updated_at: string
}

export interface BusinessCustomProduct {
  id: string
  is_archived: boolean
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

export interface BusinessCustomProductVersion {
  id: string
  custom_product_id: string
  version_no: number
  product_group_id: string | null
  code: string
  name: string
  description: string | null
  specification: string | null
  unit: string
  image_url: string | null
  quantity: number | null
  default_unit_price: number
  default_currency: CurrencyCode
  order_amount: number | null
  received_amount: number | null
  outstanding_amount: number | null
  created_by: string | null
  created_at: string
}

export interface BusinessCustomProductListItem {
  custom_product_id: string
  is_archived: boolean
  created_by: string | null
  created_at: string
  updated_by: string | null
  updated_at: string
  version_id: string
  version_no: number
  product_group_id: string | null
  product_group_name: string | null
  code: string
  name: string
  description: string | null
  specification: string | null
  unit: string
  image_url: string | null
  quantity: number | null
  default_unit_price: number
  default_currency: CurrencyCode
  order_amount: number | null
  received_amount: number | null
  outstanding_amount: number | null
}

export interface BusinessCustomProductOrderHistoryItem {
  code: string
  name: string
  unit: string
  image_url: string | null
  quantity: number
  order_date: string
  order_number: string
  external_order_number: string | null
  currency: CurrencyCode
  order_amount: number
}

export interface BusinessCustomProductOrderAmount {
  currency: CurrencyCode
  amount: number
}

export interface BusinessCustomProductLibraryItem {
  custom_product_id: string
  is_archived: boolean
  created_by: string | null
  created_at: string
  updated_by: string | null
  updated_at: string
  latest_version_id: string | null
  latest_version_no: number | null
  version_count: number
  product_group_id: string | null
  product_group_name: string | null
  code: string | null
  name: string | null
  description: string | null
  specification: string | null
  unit: string | null
  image_url: string | null
  quantity: number | null
  default_unit_price: number | null
  default_currency: CurrencyCode | null
  order_amount: number | null
  received_amount: number | null
  outstanding_amount: number | null
  order_history: BusinessCustomProductOrderHistoryItem[]
  total_order_quantity: number
  total_order_amounts: BusinessCustomProductOrderAmount[]
  salespeople: string[]
}

export interface BusinessCustomerTransfer {
  id: string
  customer_id: string | null
  order_id: string | null
  currency: CurrencyCode
  amount: number
  exchange_rate_to_cny: number | null
  received_at: string
  payment_type: BusinessPaymentType
  proof_path: string | null
  extra_proof_paths: string[] | null
  notes: string | null
  idempotency_key: string | null
  payload_hash: string | null
  created_by: string | null
  created_at: string
  updated_by: string | null
  updated_at: string
  voided_at: string | null
  voided_by: string | null
  void_reason: string | null
  legacy_payment_id: string | null
}

export type BusinessOrderPaymentAllocationTarget = 'order' | 'item' | 'shipping'

export interface BusinessOrderPaymentAllocation {
  id: string
  transfer_id: string
  order_id: string
  order_item_id: string | null
  allocation_target: BusinessOrderPaymentAllocationTarget
  amount: number
  payment_type: BusinessPaymentType
  created_by: string | null
  created_at: string
  voided_at: string | null
  voided_by: string | null
  void_reason: string | null
  legacy_payment_id: string | null
}

export interface BusinessOrderShipment {
  id: string
  order_id: string
  shipped_at: string
  tracking_number: string | null
  notes: string | null
  screenshot_path: string | null
  extra_screenshot_paths: string[] | null
  created_by: string | null
  created_at: string
  voided_at: string | null
  voided_by: string | null
  void_reason: string | null
}

export interface BusinessOrderShipmentItem {
  id: string
  shipment_id: string
  order_item_id: string
  quantity: number
  created_at: string
}

export interface BusinessOrderReturn {
  id: string
  order_id: string
  returned_at: string
  notes: string | null
  idempotency_key: string | null
  payload_hash: string | null
  created_by: string | null
  created_at: string
  voided_at: string | null
  voided_by: string | null
  void_reason: string | null
}

export interface BusinessOrderReturnItem {
  id: string
  return_id: string
  order_id: string
  shipment_item_id: string
  order_item_id: string
  quantity: number
  created_at: string
}

export interface BusinessOrderItemEditConstraint {
  order_item_id: string
  source_type: BusinessOrderItemSourceType
  product_id: string | null
  custom_product_id: string | null
  custom_product_version_id: string | null
  ordered_quantity: number
  gross_shipped_quantity: number
  returned_quantity: number
  net_shipped_quantity: number
  minimum_quantity: number
  can_delete: boolean
  can_replace_product: boolean
  can_change_unit_price: boolean
}

export interface BusinessOrderEditConstraints {
  order_id: string
  version: number
  status: BusinessOrderStatus
  is_closed: boolean
  is_completed: boolean
  has_active_allocation: boolean
  active_allocated_amount: number
  can_edit_order: boolean
  can_add_allocation: boolean
  can_add_shipment: boolean
  items: BusinessOrderItemEditConstraint[]
}

export interface BusinessOrderPaymentAllocationWithTransfer
  extends BusinessOrderPaymentAllocation {
  transfer: BusinessCustomerTransfer
}

export interface BusinessOrderShipmentWithItems extends BusinessOrderShipment {
  business_order_shipment_items: BusinessOrderShipmentItem[]
}

export interface BusinessOrderReturnWithItems extends BusinessOrderReturn {
  business_order_return_items: BusinessOrderReturnItem[]
}

export interface BusinessCustomerTransferWithAllocations extends BusinessCustomerTransfer {
  business_order_payment_allocations: BusinessOrderPaymentAllocation[]
}

export interface BusinessCustomerPrepayment {
  currency: CurrencyCode
  total_received: number
  total_allocated: number
  available_balance: number
}

export interface BusinessOrderSettlementSummary {
  order_id: string
  currency: CurrencyCode
  total_amount: number
  allocated_amount: number
  outstanding_amount: number
  payment_status: BusinessPaymentStatus
  payment_due_date: string | null
  item_quantity: number
  shipped_quantity: number
  fulfillment_status: BusinessFulfillmentStatus
}

export interface BusinessOrderFinanceDetail {
  order_id: string
  wage_amount_cny: number
  calculation_notes: string
  updated_by: string | null
  created_at: string
  updated_at: string
}

export type BusinessLifecycleEntityType =
  | 'custom_product'
  | 'custom_product_version'
  | 'transfer'
  | 'allocation'
  | 'shipment'
  | 'return'
  | 'closure'
  | 'order_void'

export type BusinessLifecycleAuditAction =
  | 'create'
  | 'version_create'
  | 'state_change'
  | 'void'
  | 'special_close'

export interface BusinessLifecycleAuditLog {
  id: number
  order_id: string | null
  customer_id: string | null
  entity_type: BusinessLifecycleEntityType
  entity_id: string
  action: BusinessLifecycleAuditAction
  old_data: Record<string, unknown> | null
  new_data: Record<string, unknown> | null
  reason: string | null
  actor_id: string | null
  actor_snapshot: {
    id: string
    email: string | null
    full_name: string | null
    role: UserRole
  }
  actor_display_name_snapshot: string | null
  created_at: string
  actor?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
}

export interface BusinessOrderAuditLog {
  id: number
  order_id: string
  entity_type: 'order' | 'item' | 'payment'
  entity_id: string
  action: BusinessAuditAction
  from_status: BusinessOrderStatus | null
  to_status: BusinessOrderStatus | null
  old_data: Record<string, unknown> | null
  new_data: Record<string, unknown> | null
  reason: string | null
  actor_id: string | null
  actor_snapshot: {
    id: string
    email: string | null
    full_name: string | null
    role: UserRole
  }
  actor_display_name_snapshot: string | null
  created_at: string
  /** Current actor profile is only a fallback for legacy rows without a snapshot. */
  actor?: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
}

export interface BusinessOrderWithDetails extends BusinessOrder {
  business_order_items: BusinessOrderItem[]
  business_order_attachments?: BusinessOrderAttachment[]
  /** @deprecated Legacy rows retained only for historical compatibility. */
  business_order_payments: BusinessOrderPayment[]
  business_order_payment_allocations?: BusinessOrderPaymentAllocationWithTransfer[]
  business_order_shipments?: BusinessOrderShipmentWithItems[]
  business_order_returns?: BusinessOrderReturnWithItems[]
}

export interface ProfileShopGroup {
  profile_id: string
  shop_group_id: string
  created_by: string | null
  created_at: string
}

export interface Profile {
  id: string
  email: string
  full_name: string | null
  chinese_name: string | null
  role: UserRole
  status: UserStatus
  supervisor_id: string | null
  disabled_at: string | null
  disabled_by: string | null
  is_primary_admin?: boolean
  created_at: string
  updated_at: string
}

export interface PermissionTemplate {
  id: string
  system_role: UserRole
  name: string
  description: string
  permissions: Record<string, unknown>
  data_scope: PermissionDataScope
  sensitive_fields: Record<string, unknown>
  created_at: string
  updated_at: string
  updated_by: string | null
}

export interface ProfilePermissionOverride {
  profile_id: string
  allowed_permissions: string[]
  denied_permissions: string[]
  data_scope: PermissionDataScope | null
  sensitive_fields: Record<string, unknown>
  expires_at: string | null
  created_at: string
  updated_at: string
  updated_by: string | null
}

export interface ResolvedProfilePermission {
  profile_id: string
  role: UserRole
  template_permissions: Record<string, unknown>
  allowed_permissions: string[]
  denied_permissions: string[]
  data_scope: PermissionDataScope
  sensitive_fields: Record<string, unknown>
  override_expires_at: string | null
}

export interface OrderEditApprovalRule {
  id: string
  name: string
  enabled: boolean
  target: OrderEditApprovalTarget
  trigger_actions: OrderEditApprovalTrigger[]
  conditions: Record<string, unknown>
  reviewer_roles: UserRole[]
  reviewer_ids: string[]
  approval_mode: ApprovalMode
  created_at: string
  updated_at: string
  updated_by: string | null
}

export interface PermissionAuditLog {
  id: number
  entity_type: PermissionAuditEntityType
  entity_id: string
  action: 'create' | 'update' | 'delete'
  old_data: Record<string, unknown> | null
  new_data: Record<string, unknown> | null
  actor_id: string | null
  actor_snapshot: Record<string, unknown>
  created_at: string
}

export interface CompanySettings {
  id: number
  company_name: string
  address: string | null
  phone: string | null
  email: string | null
  website: string | null
  logo_url: string | null
  accent_color: string | null
  bank_name: string | null
  bank_account: string | null
  bank_swift: string | null
  bank_address: string | null
  default_terms: string | null
  /** 开具 PI 的币种（USD/CNY），PI 创建时快照到单据本身。 */
  pi_currency: 'USD' | 'CNY'
  updated_at: string
}

/** Pure company + bank data snapshotted onto a PI and fed to the PDF. */
export interface CompanySnapshot {
  company_name: string
  address: string | null
  phone: string | null
  email: string | null
  website: string | null
  logo_url: string | null
  accent_color: string | null
  bank_name: string | null
  bank_account: string | null
  bank_swift: string | null
  bank_address: string | null
  default_terms: string | null
}

/** Per-account saved company profile; one may be marked active. */
export interface CompanyProfile {
  id: string
  created_by: string
  label: string
  company_name: string
  address: string | null
  phone: string | null
  email: string | null
  website: string | null
  logo_url: string | null
  accent_color: string | null
  bank_name: string | null
  bank_account: string | null
  bank_swift: string | null
  bank_address: string | null
  default_terms: string | null
  /** 开具 PI 的币种（USD/CNY），PI 创建时快照到单据本身。 */
  pi_currency: 'USD' | 'CNY'
  is_active: boolean
  created_at: string
  updated_at: string
}

export interface Product {
  id: string
  sku: string
  name: string
  description: string | null
  specification: string | null
  /** Product weight in grams (g). Not shown in PI by default. */
  weight_g: number | null
  unit: string
  unit_price: number
  currency: CurrencyCode
  image_url: string | null
  category: string | null
  group_id: string | null
  is_active: boolean
  /** 是否对客户门户开放（仅管理员可切换，默认 false）。 */
  customer_visible: boolean
  /** Joined from product_financials for search/display; null when not fetched or no access. */
  financial_number?: string | null
  financial_product_name?: string | null
  created_at: string
  updated_at: string
}

export interface ProductFinancial {
  product_id: string
  financial_number: string | null
  product_name: string | null
  cost: number | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

/** product_financial_labels 视图：只有名称与财务编号，对所有登录角色只读可见。 */
export type ProductFinancialLabelView = Pick<
  ProductFinancial,
  'product_id' | 'financial_number' | 'product_name'
>

export interface ProductGroup {
  id: string
  name: string
  description: string | null
  sort_order: number
  created_by: string | null
  created_at: string
}

export interface CustomerGroup {
  id: string
  name: string
  description: string | null
  created_by: string | null
  created_at: string
}

export interface CustomerAcquisitionShop {
  id: string
  name: string
  group_id: string | null
  group_name: string | null
  is_active: boolean
}

export interface Customer {
  id: string
  name: string
  company: string | null
  email: string | null
  phone: string | null
  address: string | null
  city: string | null
  state: string | null
  postal_code: string | null
  country: string | null
  contact_person: string | null
  brand_name: string | null
  logo_url: string | null
  logo_urls: string[]
  remarks: string | null
  group_id: string | null
  acquisition_shop_id: string | null
  tag_color: string | null
  /** 回收站标记。null = 正常客户，非 null = 已移入回收站。 */
  deleted_at: string | null
  deleted_by: string | null
  /** private = 私海（归属 created_by）；public = 公海（所有已审核账号可见）。 */
  pool_status: 'private' | 'public'
  public_released_at: string | null
  public_released_by: string | null
  public_release_source: 'manual' | 'departure' | null
  public_released_from_user_id: string | null
  public_released_from_name: string | null
  public_release_reason: string | null
  /** 重复客户合并：被合并的源记录指向保留的主客户；正常客户为 null。 */
  merged_into_id: string | null
  merged_at: string | null
  merged_by: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface CustomerCollaborator {
  id: string
  customer_id: string
  user_id: string
  added_by: string | null
  created_at: string
}

export interface CustomerCollaborationAuditLog {
  id: string
  customer_id: string
  event: 'add_collaborator' | 'remove_collaborator' | 'merge' | 'released_to_public' | 'departure_transfer' | 'approval_join' | string
  actor_id: string | null
  detail: Record<string, unknown> | null
  created_at: string
}

export interface CustomerSnapshot {
  name: string
  company: string | null
  email: string | null
  phone: string | null
  address: string | null
  city: string | null
  state: string | null
  postal_code: string | null
  country: string | null
  contact_person: string | null
  tag_color: string | null
}

export interface PiItem {
  id: string
  pi_id: string
  product_id: string | null
  sku: string
  name: string
  description: string | null
  image_url: string | null
  remark_image_url: string | null
  /** Product specification snapshot for this line, e.g. "34g*4pcs/box". */
  specification: string | null
  /** Product weight snapshot in grams (g) for this line. */
  weight_g: number | null
  unit: string
  unit_price: number
  quantity: number
  line_total: number
  sort_order: number
}

export interface ProformaInvoice {
  id: string
  pi_number: string
  customer_id: string | null
  customer_snapshot: CustomerSnapshot
  company_snapshot: CompanySnapshot | null
  currency: CurrencyCode
  subtotal: number
  tax_rate: number
  tax_amount: number
  shipping_fee: number
  discount: number
  total: number
  /** Transport method + lead time snapshot, e.g. "Sea Transportation, 22~40 Days". */
  shipping_method: string | null
  /** Whether this PI shows the SPECIFICATION column. */
  show_specification: boolean
  /** Whether this PI shows the weight (克重) column. Default false. */
  show_weight: boolean
  notes: string | null
  terms: string | null
  status: PiStatus
  pdf_path: string | null
  /** Soft-delete marker. null = active, non-null = in recycle bin. */
  deleted_at: string | null
  /** PI 来源：internal=内部开具，customer_portal=客户门户自助开具。 */
  source?: 'internal' | 'customer_portal'
  created_by: string | null
  creator_display_name_snapshot: string | null
  created_at: string
  updated_at: string
}

export interface ProformaInvoiceWithItems extends ProformaInvoice {
  pi_items: PiItem[]
}

/** A PI history row enriched with the current account's favorite state. */
export interface PiHistoryRow {
  id: string
  pi_number: string
  customer_snapshot: CustomerSnapshot
  currency: CurrencyCode
  total: number
  status: PiStatus
  deleted_at: string | null
  created_by: string | null
  creator_display_name_snapshot: string | null
  created_at: string
  is_favorite: boolean
}

/** Cart line item used before the PI is persisted. */
export interface PiLineItem {
  /** Stable unique id for this cart line (a product can be added multiple times). */
  line_id: string
  /** Product id in the library; null when the source product was deleted. */
  product_id: string | null
  sku: string
  name: string
  description: string | null
  image_url: string | null
  remark_image_url: string | null
  specification: string | null
  weight_g: number | null
  unit: string
  unit_price: number | null
  currency: CurrencyCode
  quantity: number | null
  /** True when this line's replaced image was auto-saved as a new library product. */
  auto_saved_product?: boolean
}

/** Charges applied at PI level in "simple mode". */
export interface PiCharges {
  tax_rate: number
  shipping_fee: number
  discount: number
}

export interface PiTotals {
  subtotal: number
  tax_amount: number
  total: number
}

// ---------------- 计算重量（Weight Calculation）----------------

/** A saved weight-calculation header. */
export interface WeightCalculation {
  id: string
  calc_number: string
  title: string | null
  source_pi_id: string | null
  total_quantity: number
  total_weight_g: number
  created_by: string | null
  creator_display_name_snapshot: string | null
  created_at: string
}

/** A line inside a saved weight calculation. */
export interface WeightCalcItem {
  id: string
  calc_id: string
  product_id: string | null
  sku: string | null
  name: string
  image_url: string | null
  weight_g: number
  quantity: number
  line_weight_g: number
  sort_order: number
}

export interface WeightCalculationWithItems extends WeightCalculation {
  weight_calc_items: WeightCalcItem[]
}

/** History list row for weight calculations. */
export interface WeightCalcHistoryRow {
  id: string
  calc_number: string
  title: string | null
  total_quantity: number
  total_weight_g: number
  created_by: string | null
  creator_display_name_snapshot: string | null
  created_at: string
}

/** Cart line used while building a weight calculation (before persistence). */
export interface WeightCalcLineItem {
  product_id: string
  sku: string | null
  name: string
  image_url: string | null
  weight_g: number | null
  quantity: number | null
}

// ---------------- 工资表（Payroll）----------------

export interface PayrollSheet {
  id: string
  period_month: string
  payout_month: string | null
  full_attendance_days: number | null
  status: 'draft' | 'published'
  published_by: string | null
  published_at: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface PayrollItem {
  id: string
  sheet_id: string
  profile_id: string | null
  salary_profile_id: string | null
  employee_name: string
  sort_order: number
  attendance_days: number
  base_salary: number
  commission: number
  bonus: number
  attendance_deduction: number
  other_deduction: number
  social_insurance: number
  housing_fund: number
  tax: number
  remark: string | null
  pushed_at: string | null
  confirmation: 'pending' | 'confirmed' | 'rejected'
  confirmed_at: string | null
  rejected_reason: string | null
  rejected_at: string | null
}

export interface PayrollItemWithProfile extends PayrollItem {
  profile: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'> | null
}

/** 工资表「刷新提成」预览的单行差异。 */
export interface PayrollCommissionRefreshChange {
  item_id: string
  employee_name: string
  current_commission: number
  next_commission: number
  delta: number
}

/** 工资表「刷新提成」预览：只改提成列，其他工资项保持不变。 */
export interface PayrollCommissionRefreshPreview {
  month: string
  changes: PayrollCommissionRefreshChange[]
  /** 账号员工当前提成合计。 */
  currentTotal: number
  /** 账号员工按当前结清数据重算后的提成合计。 */
  nextTotal: number
  totalDelta: number
  /** 表内无系统账号、没有提成来源、刷新时保留原值的人数。 */
  noAccountCount: number
}

export interface PayrollSalaryProfile {
  id: string
  profile_id: string | null
  name: string
  base_salary: number
  social_insurance: number
  housing_fund: number
  sort_order: number
  updated_by: string | null
  created_at: string
  updated_at: string
}

// ---------------- 考勤表（Attendance）----------------

export interface AttendanceSheet {
  id: string
  month: string
  note: string | null
  /** 推送时间；未推送时员工端不可见。 */
  pushed_at: string | null
  /** 最近一次推送操作人。 */
  pushed_by: string | null
  created_by: string | null
  created_at: string
  updated_at: string
}

export interface AttendanceMember {
  id: string
  sheet_id: string
  profile_id: string | null
  name: string
  sort_order: number
  created_at: string
  updated_at: string
}

export interface AttendanceEntry {
  id: string
  sheet_id: string
  member_id: string
  profile_id: string | null
  day: number
  morning: string
  afternoon: string
  /** 上午小时假时长（小时），>0 时 morning 为 √。 */
  morning_leave_hours: number
  /** 下午小时假时长（小时），>0 时 afternoon 为 √。 */
  afternoon_leave_hours: number
  morning_leave_type: LeaveType | null
  afternoon_leave_type: LeaveType | null
}

// ---------------- 请假申请（Leave Request）----------------

export type LeaveType = 'personal' | 'sick' | 'vacation'
export type LeaveDayPart = 'full' | 'morning' | 'afternoon'
export type LeaveStatus = 'pending' | 'approved' | 'rejected'

export interface LeaveRequest {
  id: string
  applicant_id: string
  leave_type: LeaveType
  start_date: string
  end_date: string
  day_part: LeaveDayPart
  /** 小时假时长；null 表示按天/半天请假。 */
  hours: number | null
  reason: string | null
  status: LeaveStatus
  reject_reason: string | null
  reviewed_by: string | null
  reviewed_at: string | null
  created_at: string
  updated_at: string
}

export interface LeaveRequestWithProfile extends LeaveRequest {
  applicant: Pick<Profile, 'id' | 'chinese_name' | 'full_name' | 'email'>
}

export type ShipmentTrackLocalStatus = '' | 'delivered'

export type ShipmentTrackStatus = 'transit' | 'delivered' | 'exception' | 'unknown'

/** 货代轨迹单条记录，date 为北京时间文本，如 2026-11-24 18:10:11 */
export interface ShipmentTrackEvent {
  date: string
  loc: string
  text: string
}

/** 运单面单原图（私有 bucket shipment-label-images） */
export interface ShipmentTrackImage {
  id: string
  track_id: string
  storage_path: string
  file_name: string | null
  mime_type: string | null
  size_bytes: number | null
  created_at: string
}

/** 运单创建人 / 归属业务，随运单查询一起带出 */
export interface ShipmentTrackCreator {
  id: string
  chinese_name: string | null
  full_name: string | null
  email: string
}

/** 物流看板「归属业务」可选项 */
export type ShipmentOwnerOption = ShipmentTrackCreator

/** 物流看板的一票（一个运单号） */
export interface ShipmentTrack {
  id: string
  tracking_number: string
  carrier: string | null
  forwarder_ref: string | null
  destination_country: string | null
  pieces: number | null
  recipient: string | null
  latest_status: string | null
  latest_event_at: string | null
  events: ShipmentTrackEvent[]
  local_note: string | null
  local_status: ShipmentTrackLocalStatus
  order_id: string | null
  customer_id: string | null
  customer_name: string | null
  customer_tag_color: string | null
  link_source: 'auto' | 'manual'
  last_fetched_at: string | null
  fetch_error: string | null
  created_by: string | null
  /** 本票运费成本（人民币），仅财务/管理员可维护；关联订单后自动合计到订单提成。 */
  freight_cost: number
  /** 运费收款手动覆盖值（订单币种）；未覆盖为 null，关联订单时自动取订单总运费实收。 */
  freight_received_override?: number | null
  /** 归属业务；默认录入人，可由主管/管理员转派 */
  owner_id: string | null
  created_at: string
  updated_at: string
  /** 归属业务姓名 / 邮箱 */
  owner?: ShipmentTrackCreator | null
  /** 录入人，保留用于审计 */
  creator?: ShipmentTrackCreator | null
  /** 面单原图 */
  images?: ShipmentTrackImage[]
}

/** 页面展示用：附带派生出的状态与停滞天数 */
export interface ShipmentTrackView extends ShipmentTrack {
  status: ShipmentTrackStatus
  stale_days: number | null
  needs_attention: boolean
}

/** 物流看板「手动关联订单」的可选订单 */
export interface ShipmentOrderOption {
  id: string
  order_number: string
  customer_name: string | null
  order_date: string | null
  country: string | null
  currency: string | null
  total_amount: number | null
  /** 订单总运费实收（订单币种），物流看板「运费收款」自动取值来源 */
  total_shipping_received_amount: number | null
  salesperson_id: string | null
  /** 订单业务员姓名，用于物流看板绑定订单时提示默认归属业务 */
  salesperson_name?: string | null
}

/** 物流看板绑定订单后弹出的发货界面所需上下文 */
export interface ShipmentOrderContext {
  order: {
    id: string
    order_number: string
    status: string
    approval_status: string
    closed_at: string | null
    voided_at: string | null
    completion_gate_version: number
    salesperson_name: string | null
  }
  items: Array<{
    id: string
    display_name: string
    display_sku: string
    specification: string | null
    unit: string
    quantity: number
  }>
  shipments: Array<{ id: string; voided_at: string | null }>
  shipment_items: Array<{ shipment_id: string; order_item_id: string; quantity: number }>
  returns: Array<{ id: string; voided_at: string | null }>
  return_items: Array<{ return_id: string; order_item_id: string; quantity: number }>
  can_ship: boolean
}
