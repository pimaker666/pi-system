import { NextResponse } from 'next/server'
import { renderToBuffer } from '@react-pdf/renderer'
import { createElement } from 'react'
import { createClient } from '@/lib/supabase/server'
import { getPortalLookup } from '@/lib/portal/context'
import { PiDocument } from '@/components/pi/pi-document'
import { buildPiFilename, contentDisposition } from '@/lib/pi-filename'
import type { CompanySettings, CompanySnapshot, ProformaInvoiceWithItems } from '@/types'

export const dynamic = 'force-dynamic'

/**
 * On-demand PDF rendering. RLS on the session ensures only the owner (or an
 * admin) can fetch a given PI. Streams the freshly rendered document so the
 * output always reflects the latest data / void state.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params
  const inline = new URL(_request.url).searchParams.get('inline') === '1'
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return new NextResponse('Unauthorized', { status: 401 })
  }

  const portal = await getPortalLookup()
  let piData: unknown = null
  let companyData: unknown = null

  if (portal.kind === 'ok') {
    // 外部客户：只能读取绑定到自己名下、未删除的 PI。
    const [{ data: portalPi, error: portalError }, { data: portalCompany }] = await Promise.all([
      portal.context.admin
        .from('proforma_invoices')
        .select('*, pi_items(*)')
        .eq('id', id)
        .eq('customer_id', portal.context.customerId)
        .is('deleted_at', null)
        .maybeSingle(),
      portal.context.admin.from('company_settings').select('*').eq('id', 1).maybeSingle(),
    ])
    if (portalError || !portalPi) {
      return new NextResponse('Not found', { status: 404 })
    }
    piData = portalPi
    companyData = portalCompany
  } else if (portal.kind === 'internal') {
    const [{ data: internalPi, error }, { data: internalCompany }] = await Promise.all([
      supabase.from('proforma_invoices').select('*, pi_items(*)').eq('id', id).single(),
      supabase.from('company_settings').select('*').eq('id', 1).maybeSingle(),
    ])
    if (error || !internalPi) {
      return new NextResponse('Not found', { status: 404 })
    }
    piData = internalPi
    companyData = internalCompany
  } else {
    return new NextResponse('Forbidden', { status: 403 })
  }

  const pi = piData as ProformaInvoiceWithItems
  const company = (pi.company_snapshot ?? companyData ?? null) as
    | CompanySettings
    | CompanySnapshot
    | null

  const buffer = await renderToBuffer(
    // react-pdf's renderToBuffer types insist on a Document element; our
    // PiDocument renders a <Document> at runtime, so the cast is safe.
    createElement(PiDocument, { pi, company }) as never,
  )

  // Buffer isn't a valid BodyInit under these lib types; hand over a Uint8Array.
  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': contentDisposition(
        buildPiFilename(pi, 'pdf'),
        inline ? 'inline' : 'attachment',
      ),
      'Cache-Control': 'no-store',
    },
  })
}
