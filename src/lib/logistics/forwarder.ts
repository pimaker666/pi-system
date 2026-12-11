import http from 'node:http'
import type { ShipmentTrackEvent } from '@/types'

/**
 * 货代轨迹查询（华磊物流系统）。站点只接受表单 POST，返回服务端渲染的 HTML，
 * 没有任何鉴权与限流承诺，改版即可能失配——所有调用方都要能接受 found=false。
 */
const DEFAULT_FORWARDER_URL = 'http://106.53.207.181:8082/trackIndex.htm'
const REQUEST_TIMEOUT_MS = 20_000

export interface ForwarderTrack {
  found: boolean
  pieces: number | null
  forwarder_ref: string
  destination_country: string
  recipient: string
  latest_status: string
  latest_event_at: string | null
  events: ShipmentTrackEvent[]
}

const ENTITY_MAP: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
}

function decodeEntities(value: string) {
  return value
    .replace(/&nbsp;|&amp;|&lt;|&gt;|&quot;/g, (entity) => ENTITY_MAP[entity] ?? entity)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
}

function plainText(fragment: string) {
  return decodeEntities(fragment.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

function requestForwarder(trackingNumber: string): Promise<string> {
  const endpoint = process.env.LOGISTICS_FORWARDER_URL || DEFAULT_FORWARDER_URL
  const body = new URLSearchParams({ documentCode: trackingNumber }).toString()

  return new Promise((resolve, reject) => {
    const request = http.request(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error(`货代系统返回 HTTP ${response.statusCode}`))
          return
        }
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      },
    )
    request.setTimeout(REQUEST_TIMEOUT_MS, () => request.destroy(new Error('查询货代系统超时')))
    request.on('error', reject)
    request.end(body)
  })
}

/** 'YYYY-MM-DD HH:mm:ss'（北京时间）转 ISO 字符串 */
function beijingToIso(value: string | null | undefined) {
  if (!value) return null
  const match = value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/)
  if (!match) return null
  const parsed = new Date(`${match[1]}T${match[2]}+08:00`)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

export function parseForwarderHtml(html: string): ForwarderTrack {
  const piecesMatch = html.match(/件数[:：]\s*【(\d+)】/)
  const pieces = piecesMatch ? Number(piecesMatch[1]) : null

  const rows = [...html.matchAll(/<ul class="clearfix">([\s\S]*?)<\/ul>/g)]
    .map((match) =>
      [...match[1].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((item) => plainText(item[1])),
    )
    .filter((list) => list.length > 0)

  let summary: string[] | null = null
  for (const list of rows) {
    if (list[0] === '参考号' || list[0] === '跟踪号码') continue
    if (list.length >= 5) {
      summary = list
      break
    }
  }

  const events: ShipmentTrackEvent[] = []
  for (const table of html.matchAll(
    /<table style="table-layout:fixed;display: inline-table;">([\s\S]*?)<\/table>/g,
  )) {
    for (const row of table[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) =>
        plainText(cell[1]),
      )
      if (cells.length === 3 && /^\d{4}-\d{2}-\d{2}/.test(cells[0])) {
        events.push({ date: cells[0], loc: cells[1] || '', text: cells[2] || '' })
      }
    }
  }

  if (!summary && events.length === 0) {
    return {
      found: false,
      pieces: null,
      forwarder_ref: '',
      destination_country: '',
      recipient: '',
      latest_status: '',
      latest_event_at: null,
      events: [],
    }
  }

  const latestStatus = summary
    ? summary[4].replace(/\/\s*$/, '').trim()
    : events[0]?.text ?? ''
  const latestDate = summary ? summary[3] : events[0]?.date ?? null

  return {
    found: true,
    pieces,
    forwarder_ref: summary?.[0] ?? '',
    destination_country: summary?.[2] ?? '',
    recipient: summary?.[5] ?? '',
    latest_status: latestStatus,
    latest_event_at: beijingToIso(latestDate),
    events,
  }
}

export async function fetchForwarderTrack(trackingNumber: string): Promise<ForwarderTrack> {
  const html = await requestForwarder(trackingNumber)
  return parseForwarderHtml(html)
}
