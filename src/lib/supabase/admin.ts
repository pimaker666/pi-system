import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { SUPABASE_SERVER_URL } from './urls'

/**
 * Admin client using the service_role key. NEVER expose this to the browser.
 * Bypasses RLS — only call from trusted server code for privileged operations
 * (e.g. reading arbitrary profiles, generating signed URLs).
 */
export function createAdminClient() {
  return createSupabaseClient(
    SUPABASE_SERVER_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    },
  )
}
