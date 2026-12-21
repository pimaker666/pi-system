import { ReimbursementManager } from '@/components/reimbursement/reimbursement-manager'
import { hasCurrentPermission, requireApproved } from '@/lib/auth'
import { chinaToday } from '@/lib/daily-order-costs-server'
import { createClient } from '@/lib/supabase/server'
import type { FinanceReimbursementRequest } from '@/types'

const LIST_LIMIT = 500

export default async function ReimbursementPage() {
  const profile = await requireApproved()
  const canReview = await hasCurrentPermission('reimbursement.review')
  const supabase = await createClient()

  const requestsResult = await supabase
    .from('finance_reimbursement_requests')
    .select(
      '*, applicant:profiles!finance_reimbursement_requests_applicant_id_fkey(id, chinese_name, full_name, email), reviewer:profiles!finance_reimbursement_requests_reviewed_by_fkey(id, chinese_name, full_name, email), completer:profiles!finance_reimbursement_requests_completed_by_fkey(id, chinese_name, full_name, email), items:finance_reimbursement_items(*)',
    )
    .order('created_at', { ascending: false })
    .limit(LIST_LIMIT)

  const requests = (requestsResult.data ?? []) as FinanceReimbursementRequest[]

  return (
    <ReimbursementManager
      requests={requests}
      canReview={canReview}
      currentUserId={profile.id}
      today={chinaToday()}
    />
  )
}
