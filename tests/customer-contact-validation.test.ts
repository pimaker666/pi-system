import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  checkCustomerEmail,
  checkCustomerPhone,
} from '../src/lib/customer-contact-validation.ts'
import { customerSchema, newCustomerSchema } from '../src/schemas/customer.ts'

const customerFixture = {
  name: '渠道验证客户',
  country: '英国',
  email: 'buyer@company.co.uk',
  logo_urls: [],
}

const shopId = '21800000-0000-4000-8000-000000000001'

test('新建客户：缺少获客渠道不能保存，有效店铺 ID 可以保存', () => {
  for (const value of [undefined, '', '   ']) {
    const parsed = newCustomerSchema.safeParse({ ...customerFixture, acquisition_shop_id: value })
    assert.equal(parsed.success, false)
    if (!parsed.success) assert.deepEqual(parsed.error.flatten().fieldErrors.acquisition_shop_id, ['请选择获客渠道'])
  }
  const invalid = newCustomerSchema.safeParse({ ...customerFixture, acquisition_shop_id: 'not-a-shop-id' })
  assert.equal(invalid.success, false)
  if (!invalid.success) assert.deepEqual(invalid.error.flatten().fieldErrors.acquisition_shop_id, ['获客渠道无效'])
  assert.equal(newCustomerSchema.parse({ ...customerFixture, acquisition_shop_id: shopId }).acquisition_shop_id, shopId)
})

test('编辑客户：未提交渠道字段或主动清空时仍然可以保存', () => {
  assert.equal(customerSchema.parse(customerFixture).acquisition_shop_id, undefined)
  assert.equal(customerSchema.parse({ ...customerFixture, acquisition_shop_id: '' }).acquisition_shop_id, '')
  assert.equal(customerSchema.parse({ ...customerFixture, acquisition_shop_id: shopId }).acquisition_shop_id, shopId)
})

test('邮箱规范化：去空格并转小写', () => {
  assert.deepEqual(checkCustomerEmail('  Buyer@OceanBeauty.COM '), {
    normalized: 'buyer@oceanbeauty.com',
    error: null,
  })
})

test('邮箱校验：真实企业邮箱通过', () => {
  assert.equal(checkCustomerEmail('first.last+tag@sub.company.co.uk').error, null)
  assert.equal(checkCustomerEmail('').error, null)
  assert.equal(checkCustomerEmail('').normalized, '')
})

test('邮箱校验：拦截占位、示例/临时域名、拼写错误和格式问题', () => {
  for (const value of [
    'test@oceanbeauty.com',
    'buyer@example.com',
    'buyer@sub.example.org',
    'abc@mailinator.com',
    'buyer@company',
    'buyer@company.c',
    'buyer..name@company.com',
    '.buyer@company.com',
    'buyer.@company.com',
    'buyer@gmail.con',
    'buyer@gmail.cmo',
    'user@yopmail.com',
    'aaa@company.com',
    '测试@company.com',
  ]) {
    assert.ok(checkCustomerEmail(value).error, `应拦截邮箱：${value}`)
  }
})

test('电话规范化：按国家/地区校验并转 E.164', () => {
  assert.deepEqual(checkCustomerPhone('+1 (212) 555-0123', '美国'), {
    normalized: '+12125550123',
    error: null,
  })
  assert.deepEqual(checkCustomerPhone('(212) 555-0123', '美国'), {
    normalized: '+12125550123',
    error: null,
  })
  assert.deepEqual(checkCustomerPhone('+86 139 2847 6150', '中国'), {
    normalized: '+8613928476150',
    error: null,
  })
})

test('电话校验：拦截占位、规律、错误长度', () => {
  for (const [phone, country] of [
    ['+1 123 456 7890', '美国'],
    ['+1 111 111 1111', '美国'],
    ['+1 (212) 121-2121', '美国'],
    ['+86 138 0013 8000', '中国'],
    ['123', '美国'],
    ['abc', '美国'],
    ['+1234567890123456', '美国'],
    ['00', '美国'],
  ] as const) {
    assert.ok(checkCustomerPhone(phone, country).error, `应拦截电话：${phone}`)
  }
  assert.equal(checkCustomerPhone('', '美国').error, null)
})

test('电话提示：号码归属国家与所选国家/地区不一致时仅提示、不拦截', () => {
  const inferred = checkCustomerPhone('8615920867629', 'NG')
  assert.equal(inferred.error, null)
  assert.equal(inferred.normalized, '+8615920867629')
  assert.ok(inferred.warning?.includes('中国'))
  assert.ok(inferred.warning?.includes('尼日利亚'))

  const plusMismatch = checkCustomerPhone('+1 (212) 555-0123', '中国')
  assert.equal(plusMismatch.error, null)
  assert.equal(plusMismatch.normalized, '+12125550123')
  assert.ok(plusMismatch.warning?.includes('美国'))

  const unparseable = checkCustomerPhone('2125550123', '')
  assert.equal(unparseable.error, null)
  assert.equal(unparseable.normalized, '2125550123')
  assert.ok(unparseable.warning)
})
