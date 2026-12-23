import { redirect } from 'next/navigation'
import { getCurrentProfile } from '@/lib/auth'

export default async function Home() {
  const profile = await getCurrentProfile()
  if (profile?.role === 'customer') redirect('/portal/pi/create')
  redirect('/dashboard')
}
