import type { Metadata } from 'next'
import '../../../(dashboard)/quote/quote.css'
import { requirePortalCustomer } from '@/lib/portal/context'
import { QuoteClient } from '@/app/(dashboard)/quote/quote-client'

export const metadata: Metadata = {
  title: '报价计算',
}

export default async function PortalQuotePage() {
  const { customer } = await requirePortalCustomer()
  return (
    <QuoteClient
      isAdmin={false}
      customerMode
      defaultClient={customer.company || customer.name || ''}
    />
  )
}
