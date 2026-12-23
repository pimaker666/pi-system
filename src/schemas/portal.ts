import { z } from 'zod'

export const PORTAL_CURRENCIES = ['USD', 'EUR', 'CNY', 'GBP', 'JPY'] as const

const portalQuantity = z
  .number({ invalid_type_error: '数量必须是数字' })
  .int('数量必须是整数')
  .min(1, '数量至少为 1')
  .max(1_000_000, '数量过大')

export const portalPiItemSchema = z.object({
  product_id: z.string().uuid('产品无效'),
  quantity: portalQuantity,
})

export const portalPiInputSchema = z
  .object({
    currency: z.enum(PORTAL_CURRENCIES),
    items: z.array(portalPiItemSchema).min(1, '请至少选择一个产品').max(100, '产品行过多'),
    tax_rate: z.number().min(0, '税率不能为负').max(100, '税率不能超过 100').optional().default(0),
    shipping_fee: z.number().min(0, '运费不能为负').max(9_999_999_999).optional().default(0),
    discount: z.number().min(0, '折扣不能为负').max(9_999_999_999).optional().default(0),
    notes: z.string().trim().max(2000, '备注过长').optional().nullable(),
    terms: z.string().trim().max(4000, '条款过长').optional().nullable(),
    shipping_method: z.string().trim().max(200, '运输说明过长').optional().nullable(),
    show_specification: z.boolean().optional().default(true),
    show_weight: z.boolean().optional().default(false),
  })
  .strict()

export const portalWeightItemSchema = z.object({
  product_id: z.string().uuid('产品无效'),
  quantity: portalQuantity,
  weight_g: z.number().min(0, '克重不能为负').max(100_000_000, '克重过大').optional().nullable(),
})

export const portalWeightInputSchema = z
  .object({
    title: z.string().trim().max(200, '标题过长').optional().nullable(),
    source_pi_id: z.string().uuid('来源 PI 无效').optional().nullable(),
    items: z.array(portalWeightItemSchema).min(1, '请至少添加一个产品').max(200, '产品行过多'),
  })
  .strict()

export const adminCreatePortalAccountSchema = z
  .object({
    email: z.string().trim().email('请输入有效邮箱'),
    password: z.string().min(6, '密码至少 6 位').max(128, '密码过长'),
    full_name: z.string().trim().min(1, '请输入客户姓名').max(100, '姓名过长'),
    customer_id: z.string().uuid('请选择绑定客户'),
  })
  .strict()

export const adminBindPortalAccountSchema = z
  .object({
    user_id: z.string().uuid('账号无效'),
    customer_id: z.string().uuid('请选择绑定客户'),
    full_name: z.string().trim().max(100, '姓名过长').optional().nullable(),
  })
  .strict()

export const productVisibilitySchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1, '请选择产品').max(500, '一次最多操作 500 个产品'),
    visible: z.boolean(),
  })
  .strict()
