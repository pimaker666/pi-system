/**
 * 从快递单条码/文字中提取运单号。
 * 输入是条码解码出的原始文本（可能是 420+ZIP+单号的 USPS 串，或 PDF417 长报文）。
 */
const TRACKING_PATTERNS: RegExp[] = [
  /9[2345]\d{20}/g, // USPS IMpb
  /1Z[0-9A-Z]{16}/g, // UPS
  /EG[A-Z0-9]{6,20}/g, // StarTrack
  /\b\d{12}\b/g, // FedEx
]

export function extractTrackingNumbers(raw: string): string[] {
  const text = raw.toUpperCase()
  const found = new Set<string>()

  for (const pattern of TRACKING_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      found.add(match[0])
    }
  }

  if (found.size === 0) {
    for (const token of text.split(/[^A-Z0-9]+/)) {
      if (/^[A-Z0-9]{8,64}$/.test(token) && /\d/.test(token)) {
        found.add(token)
      }
    }
  }

  return [...found]
}
