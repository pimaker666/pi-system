export type DuplicateMatchType = 'name' | 'email' | 'phone'

export interface DuplicateCustomerMatch {
  id: string
  name: string
  company: string | null
  country: string | null
  email: string | null
  phone: string | null
  pool_status: 'private' | 'public'
  owner_id: string | null
  owner_name: string | null
  released_from_name: string | null
  created_at: string
  match_types: DuplicateMatchType[]
  can_view_contact: boolean
  can_claim: boolean
  is_owner?: boolean
  is_collaborator?: boolean
}

export const DUPLICATE_MATCH_LABELS: Record<DuplicateMatchType, string> = {
  name: '名称相近',
  email: '邮箱相同',
  phone: '电话相同',
}

export function duplicateMatchLabels(types: DuplicateMatchType[] | undefined): string[] {
  return (types ?? []).map((type) => DUPLICATE_MATCH_LABELS[type]).filter(Boolean)
}

export function poolSourceLabel(source: string | null | undefined): string {
  if (source === 'departure') return '离职自动回收'
  if (source === 'manual') return '手动移入公海'
  return '未分配'
}
