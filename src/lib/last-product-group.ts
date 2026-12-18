/**
 * 记住最近一次为产品选择的产品品类，用于新增产品时默认带出。
 * 新增与编辑保存时都会写入，下次打开新增表单直接预选。
 * localStorage 不可用时静默降级为空。
 */
const STORAGE_KEY = 'pi:last-product-group-id'

export function readLastProductGroupId(): string {
  if (typeof window === 'undefined') return ''
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? ''
  } catch {
    return ''
  }
}

export function rememberProductGroupId(groupId: string | null | undefined) {
  if (typeof window === 'undefined') return
  const value = groupId?.trim()
  if (!value) return
  try {
    window.localStorage.setItem(STORAGE_KEY, value)
  } catch {
    // 忽略隐私模式或存储被禁用的情况
  }
}