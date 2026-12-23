import type { SupabaseClient } from '@supabase/supabase-js'

/** 当前用户作为共同跟进人的客户 ID 列表（用于开单/导入等客户选择范围）。 */
export async function fetchCollaboratingCustomerIds(
  supabase: SupabaseClient,
  userId: string,
): Promise<string[]> {
  const { data, error } = await supabase
    .from('customer_collaborators')
    .select('customer_id')
    .eq('user_id', userId)
  if (error) return []
  return ((data ?? []) as Array<{ customer_id: string }>).map((row) => row.customer_id)
}

/** PostgREST or 过滤条件：自己创建的客户 + 自己共同跟进的客户。 */
export function ownedOrCollaboratingFilter(userId: string, collaboratorIds: string[]): string {
  if (collaboratorIds.length === 0) return `created_by.eq.${userId}`
  return `created_by.eq.${userId},id.in.(${collaboratorIds.join(',')})`
}
