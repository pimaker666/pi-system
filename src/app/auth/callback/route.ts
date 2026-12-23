import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

/**
 * Handles the email-confirmation / magic-link redirect.
 * Exchanges the `code` for a session, then sends the user to the dashboard.
 */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  const requestedNext = searchParams.get('next')

  if (code) {
    const supabase = await createClient()
    const { data, error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) {
      let next = requestedNext
      if (!next) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('role')
          .eq('id', data.user?.id ?? '')
          .maybeSingle()
        next = profile?.role === 'customer' ? '/portal/pi/create' : '/dashboard'
      }
      return NextResponse.redirect(`${origin}${next}`)
    }
  }

  return NextResponse.redirect(`${origin}/login?error=${encodeURIComponent('验证失败，请重试')}`)
}
