import { isMainAccount, requireProfile } from '@/lib/auth'
import { createClient } from '@/lib/supabase/server'
import { CompanyForm } from '@/components/settings/company-form'
import { CompanyProfileManager } from '@/components/settings/company-profile-manager'
import { ChangePasswordForm } from '@/components/settings/change-password-form'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { CompanyProfile, CompanySettings } from '@/types'

export default async function SettingsPage() {
  const profile = await requireProfile()
  const supabase = await createClient()

  const [{ data: profilesData }, { data: settingsData }] = await Promise.all([
    supabase
      .from('company_profiles')
      .select('*')
      .eq('created_by', profile.id)
      .order('created_at', { ascending: true }),
    supabase.from('company_settings').select('*').eq('id', 1).maybeSingle(),
  ])

  const profiles = (profilesData ?? []) as CompanyProfile[]
  const defaultCompany = (settingsData ?? null) as CompanySettings | null
  const canEditDefaultCompany = isMainAccount(profile)

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">公司设置</h1>
        <p className="text-sm text-muted-foreground">
          管理你自己的公司信息，生效中的那份会显示在你生成的 Proforma Invoice 上。
        </p>
      </div>

      <CompanyProfileManager profiles={profiles} defaultCompany={defaultCompany} />

      <div className="space-y-3 border-t pt-8">
        <div>
          <h2 className="text-lg font-medium">修改密码</h2>
          <p className="text-sm text-muted-foreground">请输入当前密码后设置新的登录密码。</p>
        </div>
        <ChangePasswordForm />
      </div>

      {profile.role === 'admin' && (
        <div className="space-y-3 border-t pt-8">
          <div>
            <h2 className="text-lg font-medium">系统默认公司信息</h2>
            <p className="text-sm text-muted-foreground">
              当某个账号还没有添加自己的公司信息时，其生成的 PI 会回退使用这份默认信息。
              {canEditDefaultCompany ? '仅主账号可编辑。' : '仅主账号可修改，其他管理员只读。'}
            </p>
          </div>
          {canEditDefaultCompany ? (
            <CompanyForm settings={defaultCompany} />
          ) : (
            <DefaultCompanyReadonly settings={defaultCompany} />
          )}
        </div>
      )}
    </div>
  )
}

function DefaultCompanyReadonly({ settings }: { settings: CompanySettings | null }) {
  if (!settings) {
    return (
      <p className="text-sm text-muted-foreground">尚未设置系统默认公司信息。</p>
    )
  }
  const rows: Array<[string, string | null | undefined]> = [
    ['公司名称', settings.company_name],
    ['地址', settings.address],
    ['电话', settings.phone],
    ['邮箱', settings.email],
    ['网站', settings.website],
    ['开具 PI 币种', settings.pi_currency],
    ['银行名称', settings.bank_name],
    ['账号', settings.bank_account],
    ['SWIFT', settings.bank_swift],
    ['银行地址', settings.bank_address],
    ['默认条款', settings.default_terms],
  ]
  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle className="text-base">默认公司信息（只读）</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          {rows.map(([label, value]) => (
            <div key={label} className="space-y-1">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="whitespace-pre-wrap break-words">{value?.trim() ? value : '—'}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}
