export type DuplicateMatchType = 'name' | 'name_country' | 'email' | 'phone'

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
  name: '名称提示 · 仅供核对',
  name_country: '同国同名 · 继续新建需审批',
  email: '邮箱相同',
  phone: '电话相同',
}

export function duplicateMatchLabels(types: readonly string[] | undefined): string[] {
  return (types ?? []).flatMap((type) =>
    type === 'name' || type === 'name_country' || type === 'email' || type === 'phone'
      ? [DUPLICATE_MATCH_LABELS[type]] : [],
  )
}

export function hasStrongDuplicateMatch(match: { match_types?: readonly string[] }): boolean {
  return match.match_types?.some((type) => type === 'email' || type === 'phone') ?? false
}

export function requiresDuplicateCreationApproval(match: { match_types?: readonly string[] }): boolean {
  return hasStrongDuplicateMatch(match) || (match.match_types?.includes('name_country') ?? false)
}

export function selectableDuplicateJoinTargets<
  T extends { id?: string; pool_status?: string; match_types?: readonly string[] },
>(matches: readonly T[] | undefined): Array<T & { id: string }> {
  return (matches ?? []).filter((match): match is T & { id: string } =>
    Boolean(match.id) && match.pool_status === 'private' && hasStrongDuplicateMatch(match),
  )
}

/** Recheck name-only results already saved by the old approval dialog. */
export function isNameReviewHint(input: string | undefined, candidate: string | undefined): boolean {
  const normalize = (value: string | undefined) => (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  const name = normalize(input)
  const target = normalize(candidate)
  return name !== '' && (target === name || (
    /^[a-z]{1,3}$/.test(name) && target.split(/[\s\p{P}\p{S}]+/u).includes(name)
  ))
}

export function poolSourceLabel(source: string | null | undefined): string {
  if (source === 'departure') return '离职自动回收'
  if (source === 'manual') return '手动移入公海'
  return '未分配'
}
