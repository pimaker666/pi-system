import { requirePortalCustomer } from '@/lib/portal/context'
import { PortalShell } from '@/components/portal/portal-shell'

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const { customer, email, fullName } = await requirePortalCustomer()
  return (
    <PortalShell
      customerName={customer.name || fullName || email}
      customerCompany={customer.company}
      email={email}
    >
      {children}
    </PortalShell>
  )
}
