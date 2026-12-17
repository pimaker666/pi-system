import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  checkCustomerEmail,
  checkCustomerPhone,
} from '../src/lib/customer-contact-validation.ts'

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

test('电话校验：拦截占位、规律、错误长度及无法识别国家', () => {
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
  assert.ok(checkCustomerPhone('2125550123', '').error)
  assert.equal(checkCustomerPhone('', '美国').error, null)
})
