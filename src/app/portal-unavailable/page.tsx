import { redirect } from 'next/navigation'
import { getCurrentProfile } from '@/lib/auth'
import { LogoutButton } from '@/components/auth/logout-button'

export default async function PortalUnavailablePage() {
  const profile = await getCurrentProfile()
  if (!profile) redirect('/login')
  if (profile.role !== 'customer') redirect('/dashboard')

  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/30 p-4">
      <div className="w-full max-w-md rounded-lg border bg-background p-8 text-center shadow-sm">
        <h1 className="text-xl font-semibold">客户门户暂不可用</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          当前账号（{profile.email}）尚未绑定有效的客户资料，或绑定的客户已停用 / 合并。请联系对接业务员或管理员处理。
        </p>
        <div className="mt-6 flex justify-center">
          <LogoutButton />
        </div>
      </div>
    </div>
  )
}
