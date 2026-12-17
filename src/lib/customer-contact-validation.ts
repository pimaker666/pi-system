import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/min'
import { resolveCountryCode } from './country-flags.ts'

/**
 * 新建客户联系方式校验（前端表单、Zod、服务端 Action 共用）。
 * 数据库侧 0207 迁移也有同等的基础兜底校验，防止绕过应用直接写入占位信息。
 */
export interface ContactFieldCheck {
  normalized: string
  error: string | null
}

const EMAIL_FORMAT_RE =
  /^[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/

const PLACEHOLDER_EMAIL_LOCALS = new Set([
  'test', 'tests', 'testing', 'demo', 'sample', 'fake', 'dummy', 'abc', 'abcd',
  'asdf', 'asdfg', 'qwerty', 'placeholder', 'noemail', 'no-email', 'none',
  'null', 'na', 'n/a', 'xxx', 'xxxx', 'temp', 'temporary', '123', '1234',
  '12345', '123456', '1234567', '12345678', 'user', 'username',
])

const FAKE_EMAIL_DOMAINS = new Set([
  'example.com', 'example.org', 'example.net', 'test.com', 'test.org',
  'test.local', 'localhost', 'mailinator.com', 'tempmail.com', 'temp-mail.org',
  '10minutemail.com', 'guerrillamail.com', 'yopmail.com', 'trashmail.com',
  'sharklasers.com', 'dispostable.com', 'throwawaymail.com', 'fakeinbox.com',
  'maildrop.cc', 'getnada.com', 'mohmal.com', 'emailondeck.com', 'mintemail.com',
  'mytrashmail.com', 'spam4.me', 'grr.la', 'mailnesia.com', 'tempr.email',
  'discard.email', 'getairmail.com',
])

const EMAIL_DOMAIN_TYPOS: Record<string, string> = {
  'gmail.con': 'gmail.com',
  'gmail.cmo': 'gmail.com',
  'gmail.comm': 'gmail.com',
  'gmial.com': 'gmail.com',
  'gmai.com': 'gmail.com',
  'hotmail.con': 'hotmail.com',
  'hotmial.com': 'hotmail.com',
  'hotmai.com': 'hotmail.com',
  'outlook.con': 'outlook.com',
  'outlok.com': 'outlook.com',
  'outllok.com': 'outlook.com',
  'yahoo.con': 'yahoo.com',
  'yahho.com': 'yahoo.com',
  'yaho.com': 'yahoo.com',
}

const PLACEHOLDER_PHONE_TEXT = new Set([
  'test', 'testing', 'demo', 'sample', 'fake', 'dummy', 'none', 'null', 'na',
  'n/a', 'xxx', 'xxxx', '000', '0000', '00000', '000000', '0000000',
  '暂无', '没有', '无', '待补', '待补充', '假号', '测试',
])

const PLACEHOLDER_PHONE_DIGITS = new Set([
  '13800138000', '13900139000', '13000000000', '15555555555',
  '18000000000', '18888888888', '4000000000', '1234567', '7654321',
  '12345678', '87654321', '1234567890', '0987654321',
])

function isRepeatedPattern(digits: string) {
  for (let period = 1; period <= 3; period += 1) {
    if (digits.length < period * 3) continue
    const unit = digits.slice(0, period)
    let repeats = true
    for (let index = period; index < digits.length; index += 1) {
      if (digits[index] !== unit[index % period]) {
        repeats = false
        break
      }
    }
    if (repeats) return true
  }
  return false
}

function hasSequentialRun(digits: string) {
  for (let start = 0; start + 5 < digits.length; start += 1) {
    let ascending = true
    let descending = true
    for (let offset = 0; offset < 5; offset += 1) {
      const diff = Number(digits[start + offset + 1]) - Number(digits[start + offset])
      if (diff !== 1) ascending = false
      if (diff !== -1) descending = false
    }
    if (ascending || descending) return true
  }
  return false
}

export function checkCustomerEmail(raw: string | null | undefined): ContactFieldCheck {
  const normalized = (raw ?? '').trim().toLowerCase()
  if (!normalized) return { normalized: '', error: null }
  if (normalized.length > 254) {
    return { normalized, error: '邮箱长度不能超过 254 个字符' }
  }
  if (!EMAIL_FORMAT_RE.test(normalized)) {
    return { normalized, error: '邮箱格式不正确，请填写真实邮箱（如 name@company.com）' }
  }

  const [local, domain] = normalized.split('@')
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) {
    return { normalized, error: '邮箱格式不正确，请检查邮箱地址' }
  }
  const localBase = local.split('+')[0]
  const localDigits = local.replace(/\D/g, '')
  if (
    PLACEHOLDER_EMAIL_LOCALS.has(local) ||
    PLACEHOLDER_EMAIL_LOCALS.has(localBase) ||
    /^(.)\1{2,}$/.test(local) ||
    (localDigits.length >= 6 &&
      localDigits.length === local.length &&
      (isRepeatedPattern(localDigits) || hasSequentialRun(localDigits)))
  ) {
    return { normalized, error: '邮箱疑似占位内容，请填写客户真实邮箱' }
  }

  const fakeDomain = Array.from(FAKE_EMAIL_DOMAINS).find(
    (item) => domain === item || domain.endsWith(`.${item}`),
  )
  if (fakeDomain) {
    return { normalized, error: '请使用客户真实邮箱，不支持示例或临时邮箱域名' }
  }
  if (EMAIL_DOMAIN_TYPOS[domain]) {
    return {
      normalized,
      error: `邮箱域名疑似拼写错误，应为 ${EMAIL_DOMAIN_TYPOS[domain]}`,
    }
  }
  return { normalized, error: null }
}

export function checkCustomerPhone(
  raw: string | null | undefined,
  country: string | null | undefined,
): ContactFieldCheck {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return { normalized: '', error: null }
  if (PLACEHOLDER_PHONE_TEXT.has(trimmed.toLowerCase())) {
    return { normalized: trimmed, error: '电话疑似占位内容，请填写客户真实电话' }
  }
  if (/[^\d\s()+\-./]/.test(trimmed)) {
    return {
      normalized: trimmed,
      error: '电话只能填写数字、空格、+、-、括号，请填写带国家区号的真实号码',
    }
  }

  const digits = trimmed.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) {
    return { normalized: trimmed, error: '电话号码长度不正确，请填写带国家区号的真实号码' }
  }
  if (
    isRepeatedPattern(digits) ||
    hasSequentialRun(digits) ||
    Array.from(PLACEHOLDER_PHONE_DIGITS).some((placeholder) => digits.includes(placeholder))
  ) {
    return { normalized: trimmed, error: '电话疑似占位或规律号码，请填写客户真实电话' }
  }

  const iso2 = resolveCountryCode(country)
  if (!iso2 && !trimmed.startsWith('+')) {
    return {
      normalized: trimmed,
      error: '请先填写正确的国家/地区，或填写带 + 国际区号的电话',
    }
  }

  try {
    const parsed = iso2
      ? parsePhoneNumberFromString(trimmed, iso2.toUpperCase() as CountryCode)
      : parsePhoneNumberFromString(trimmed)
    if (!parsed || !parsed.isValid()) {
      return {
        normalized: trimmed,
        error: iso2
          ? '电话格式与国家/地区不匹配或号码无效，请填写带国际区号的真实号码'
          : '电话格式不正确，请填写带 + 国际区号的真实号码',
      }
    }
    const normalized = parsed.number
    const normalizedDigits = normalized.replace(/\D/g, '')
    if (
      isRepeatedPattern(normalizedDigits) ||
      hasSequentialRun(normalizedDigits) ||
      Array.from(PLACEHOLDER_PHONE_DIGITS).some((placeholder) =>
        normalizedDigits.includes(placeholder),
      )
    ) {
      return { normalized, error: '电话疑似占位或规律号码，请填写客户真实电话' }
    }
    return { normalized, error: null }
  } catch {
    return { normalized: trimmed, error: '电话格式不正确，请填写真实号码' }
  }
}

export function normalizeCustomerEmail(raw: string | null | undefined) {
  return checkCustomerEmail(raw).normalized
}

export function normalizeCustomerPhone(
  raw: string | null | undefined,
  country: string | null | undefined,
) {
  return checkCustomerPhone(raw, country).normalized
}
