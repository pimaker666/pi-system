import { z } from 'zod'
import {
  checkCustomerEmail,
  checkCustomerPhone,
} from '../lib/customer-contact-validation.ts'

const acquisitionShopIdSchema = z.string().uuid('获客渠道无效')

export const customerSchema = z.object({
  name: z.string().trim().min(1, '客户名称不能为空').max(200),
  company: z.string().trim().max(200).optional().or(z.literal('')),
  email: z.string().trim().email('邮箱格式错误').optional().or(z.literal('')),
  phone: z.string().trim().max(64).optional().or(z.literal('')),
  address: z.string().trim().max(1000).optional().or(z.literal('')),
  city: z.string().trim().max(200).optional().or(z.literal('')),
  state: z.string().trim().max(200).optional().or(z.literal('')),
  postal_code: z.string().trim().max(20).optional().or(z.literal('')),
  country: z.string().trim().max(100).optional().or(z.literal('')),
  contact_person: z.string().trim().max(200).optional().or(z.literal('')),
  brand_name: z.string().trim().max(200).optional().or(z.literal('')),
  logo_urls: z.array(z.string().trim().url('Logo 地址无效').max(2000)).max(10, '最多上传 10 张 Logo'),
  remarks: z.string().trim().max(2000).optional().or(z.literal('')),
  group_id: z.string().uuid().optional().nullable().or(z.literal('')),
  acquisition_shop_id: acquisitionShopIdSchema.optional().or(z.literal('')),
})

export const newCustomerSchema = customerSchema
  .extend({
    country: z.string().trim().min(1, '国家/地区不能为空').max(100),
    acquisition_shop_id: z.string({ required_error: '请选择获客渠道' })
      .trim().min(1, '请选择获客渠道').pipe(acquisitionShopIdSchema),
  })
  .superRefine((data, context) => {
    const emailCheck = checkCustomerEmail(data.email)
    if (emailCheck.error) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: emailCheck.error,
        path: ['email'],
      })
    }
    const phoneCheck = checkCustomerPhone(data.phone, data.country)
    if (phoneCheck.error) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: phoneCheck.error,
        path: ['phone'],
      })
    }

    const hasEmail = Boolean(emailCheck.normalized)
    const hasPhone = Boolean(phoneCheck.normalized)
    if (!hasEmail && !hasPhone) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: '邮箱和电话至少填写一项',
        path: ['email'],
      })
    }
  })

export const customerGroupSchema = z.object({
  name: z.string().trim().min(1, '分组名称不能为空').max(100),
  description: z.string().trim().max(500).optional().or(z.literal('')),
})

export type CustomerInput = z.infer<typeof customerSchema>
export type CustomerGroupInput = z.infer<typeof customerGroupSchema>
