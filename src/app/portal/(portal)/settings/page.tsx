import { requirePortalCustomer } from '@/lib/portal/context'
import { CompanyProfileManager } from '@/components/settings/company-profile-manager'
import type { CompanyProfile } from '@/types'

export default async function PortalSettingsPage() {
  const { admin, userId } = await requirePortalCustomer()

  const { data: profileRows } = await admin
    .from('company_profiles')
    .select('*')
    .eq('created_by', userId)
    .order('created_at', { ascending: true })

  const profiles = (profileRows ?? []) as CompanyProfile[]

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">公司设置</h1>
        <p className="text-sm text-muted-foreground">
          管理你自己的公司信息，生效中的那份会显示在你开具的 Proforma Invoice 上；未设置时使用系统默认公司信息。这里的修改只对你的账号生效。
        </p>
      </div>

      <CompanyProfileManager profiles={profiles} />
    </div>
  )
}
