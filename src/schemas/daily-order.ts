import { z } from 'zod'

export const dailyOrderCurrencies = ['CNY', 'USD'] as const
export const dailyOrderShippingCategories = ['stock', 'sample', 'custom_sample', 'custom', 'purchase'] as const
export const dailyOrderPaymentCategories = ['full', 'deposit', 'balance'] as const

const date = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, '请选择有效日期')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number)
    const parsed = new Date(Date.UTC(year, month - 1, day))
    return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day
  }, '请选择有效日期')
const amount = z.union([
  z.number(),
  z.string().trim().min(1, '请输入金额'),
])
  .refine((value) => /^\d+(?:\.\d{1,4})?$/.test(String(value)), '金额最多保留 4 位小数')
  .pipe(z.coerce.number().min(0, '金额不能小于 0').max(999999999999, '金额超过上限'))
const quantity = z.union([
  z.number(),
  z.string().trim().min(1, '请输入数量'),
])
  .refine((value) => /^\d+(?:\.\d{1,4})?$/.test(String(value)), '数量最多保留 4 位小数')
  .pipe(z.coerce.number().positive('数量必须大于 0').max(999999999999))

export const dailyOrderSchema = z.object({
  order_date: date,
  shop_id: z.string().uuid('请选择店铺'),
  salesperson_id: z.string().uuid('请选择业务员'),
  order_number: z.string().trim().min(1, '请输入订单号').max(200),
  shipping_date: date,
  shipping_number: z.string().trim().max(200).optional().default(''),
  shipping_category: z.enum(dailyOrderShippingCategories),
  product_id: z.string().uuid('请选择产品'),
  quantity,
  sales_unit_price_amount: amount,
  sales_unit_price_currency: z.enum(dailyOrderCurrencies),
  product_received_amount: amount,
  product_received_currency: z.enum(dailyOrderCurrencies),
  logistics_fee_amount: amount,
  logistics_fee_currency: z.enum(dailyOrderCurrencies),
  sales_total_amount: amount,
  sales_total_currency: z.enum(dailyOrderCurrencies),
  payment_category: z.enum(dailyOrderPaymentCategories),
  remarks: z.string().trim().max(2000).optional().default(''),
})

export const dailyOrderCompletionStatuses = ['completed', 'incomplete'] as const
export const dailyOrderBalanceStatuses = ['settled', 'unsettled'] as const
export const dailyOrderCustomerBindingStatuses = ['bound', 'unbound'] as const
export const dailyOrderFulfillmentStatuses = ['fully_shipped', 'partially_shipped', 'unshipped'] as const
/** 结算/提成结清/记录状态筛选可多选；空数组视为不限制（settlement 缺省见解析的未结算默认）。 */
export const dailyOrderSettlementFilterValues = ['settled', 'unsettled'] as const
export const dailyOrderCommissionClearanceFilterValues = ['cleared', 'uncleared'] as const
export const dailyOrderRecordFilterValues = ['active', 'special_closed', 'voided'] as const

export const dailyOrderFilterSchema = z.object({
  q: z.string().trim().max(200).optional().default(''),
  dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** 发货日期：任一有效发货批次或订单登记的发货日期落在区间内即命中。 */
  shippingDateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  shippingDateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  shops: z.array(z.string().uuid()).default([]),
  shopGroups: z.array(z.string().uuid()).default([]),
  salespeople: z.array(z.string().uuid()).default([]),
  categories: z.array(z.enum(dailyOrderShippingCategories)).default([]),
  payments: z.array(z.enum(dailyOrderPaymentCategories)).default([]),
  completions: z.array(z.enum(dailyOrderCompletionStatuses)).default([]),
  balanceStatuses: z.array(z.enum(dailyOrderBalanceStatuses)).default([]),
  settlementStatuses: z.array(z.enum(dailyOrderSettlementFilterValues)).default(['unsettled']),
  commissionClearanceStatuses: z.array(z.enum(dailyOrderCommissionClearanceFilterValues)).default([]),
  customerBindingStatuses: z.array(z.enum(dailyOrderCustomerBindingStatuses)).default([]),
  recordStatuses: z.array(z.enum(dailyOrderRecordFilterValues)).default(['active']),
  fulfillmentStatuses: z.array(z.enum(dailyOrderFulfillmentStatuses)).default([]),
  /** 只看当前账号标记过的订单；空表示不限制。 */
  markedOnly: z.enum(['1']).optional(),
})

export const dailyOrderShopSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, '请输入店铺名称').max(100),
  group_id: z.string().uuid().nullable().optional(),
  is_active: z.boolean(),
  default_currency: z.enum(dailyOrderCurrencies),
  // null=跟随分组；rule=按提成规则；batch=整批分摊。店铺设置优先于分组。
  commission_mode: z.enum(['rule', 'batch']).nullable().optional(),
  salesperson_ids: z.array(z.string().uuid()).max(200),
})

export const dailyOrderShopGroupSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, '请输入分组名称').max(100),
  // rule=按提成规则逐单计提；batch=整批输入总提成后按订单金额分摊。
  commission_mode: z.enum(['rule', 'batch']),
})

export const paymentAccountSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, '请输入收款账户').max(200),
  is_active: z.boolean(),
})

export const dailyOrderScreenshotSchema = z.object({
  order_id: z.string().uuid(),
  object_path: z.string().min(1).max(500),
  original_name: z.string().max(255),
  mime_type: z.enum(['image/jpeg', 'image/png']),
  size_bytes: z.number().int().positive().max(5 * 1024 * 1024),
})

export const dailyOrderBatchSchema = z.array(dailyOrderSchema).min(1).max(500)

export const dailyOrderTotalsSchema = z.object({
  total_product_received_amount: amount,
  total_product_received_currency: z.enum(dailyOrderCurrencies),
  total_product_received_overridden: z.boolean(),
  total_shipping_received_amount: amount,
  total_shipping_received_currency: z.enum(dailyOrderCurrencies),
  total_shipping_received_overridden: z.boolean(),
  total_sales_amount: amount,
  total_sales_currency: z.enum(dailyOrderCurrencies),
  total_sales_overridden: z.boolean(),
}).strict()

export type DailyOrderInput = z.infer<typeof dailyOrderSchema>
export type DailyOrderTotalsInput = z.infer<typeof dailyOrderTotalsSchema>
export type DailyOrderFilters = z.infer<typeof dailyOrderFilterSchema>
