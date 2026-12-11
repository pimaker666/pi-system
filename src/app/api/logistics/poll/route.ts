import { NextResponse } from 'next/server'
import { pollShipmentTracks } from '@/lib/logistics/poll'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** 定时抓取入口，供 NAS crontab 调用；用 LOGISTICS_POLL_TOKEN 鉴权 */
async function handle(request: Request) {
  const expected = process.env.LOGISTICS_POLL_TOKEN
  if (!expected) {
    return NextResponse.json({ error: '未配置 LOGISTICS_POLL_TOKEN' }, { status: 503 })
  }

  const header = request.headers.get('x-logistics-token')
  const query = new URL(request.url).searchParams.get('token')
  if (header !== expected && query !== expected) {
    return NextResponse.json({ error: '未授权' }, { status: 401 })
  }

  try {
    const result = await pollShipmentTracks({ limit: 100 })
    return NextResponse.json({ ok: true, ...result })
  } catch (err) {
    const message = err instanceof Error ? err.message : '刷新失败'
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}

export const GET = handle
export const POST = handle
