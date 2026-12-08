import ExcelJS from 'exceljs'
import { NextResponse } from 'next/server'
import { isRenderableExportImage } from '@/lib/export-image-guard'
import { createClient } from '@/lib/supabase/server'
import { displayProfileName } from '@/lib/utils'
import type { FinanceReimbursementRequest } from '@/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const RECEIPT_BUCKET = 'finance-reimbursement-receipts'
const MAX_REQUEST_IDS = 500
// 列表导出会一次性嵌入多张凭证，总量封顶 100MB（与单据导出同口径），超出部分标注「未嵌入」
const MAX_RECEIPT_BYTES = 100 * 1024 * 1024
const MAX_RECEIPT_COLUMNS = 8
const RECEIPT_DISPLAY = { width: 150, height: 76 }
// 76px ≈ 57pt，留一点余量避免图片被行高裁切
const RECEIPT_ROW_HEIGHT = 60
const RECEIPT_COLUMN_WIDTH = 22
const UUID_RE = /^[0-9a-f-]{36}$/i

// 0 基列号：0 序号 / 1 日期 / 2 报销人 / 3 项目 / 4 状态 / 5 摘要 / 6 单价 / 7 数量 / 8 金额 / 9 凭证张数
const BASE_COLUMN_WIDTHS = [6, 12, 12, 22, 9, 40, 11, 8, 12, 9]
const RECEIPT_START_COLUMN = BASE_COLUMN_WIDTHS.length // 凭证图片从第 11 列开始

const STATUS_TEXT: Record<FinanceReimbursementRequest['status'], string> = {
  pending: '待审批',
  approved: '已通过',
  rejected: '已驳回',
  completed: '已完成',
}

type LoadedReceipt =
  | { status: 'ok'; buffer: Buffer; extension: 'png' | 'jpeg' }
  | { status: 'unavailable' }
  | { status: 'too-large' }

async function mapWithConcurrency<T>(items: T[], limit: number, worker: (item: T) => Promise<void>) {
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      await worker(items[index])
    }
  })
  await Promise.all(runners)
}

function exportDateStamp() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { request_ids?: unknown } | null
  const rawIds = body?.request_ids
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    return NextResponse.json({ error: '请选择要导出的报销单' }, { status: 400 })
  }
  const ids = [...new Set(rawIds.filter((id): id is string => typeof id === 'string' && UUID_RE.test(id)))]
  if (ids.length === 0) return NextResponse.json({ error: '报销单 ID 无效' }, { status: 400 })
  if (ids.length > MAX_REQUEST_IDS) {
    return NextResponse.json(
      { error: `一次最多导出 ${MAX_REQUEST_IDS} 张报销单，请缩小筛选范围` },
      { status: 400 },
    )
  }

  const supabase = await createClient()
  // Kong 网关对 URL 长度有限制，按 id 查询固定 100 条一批
  const ID_BATCH = 100
  const fetched: FinanceReimbursementRequest[] = []
  for (let offset = 0; offset < ids.length; offset += ID_BATCH) {
    const { data, error } = await supabase
      .from('finance_reimbursement_requests')
      .select(
        '*, applicant:profiles!finance_reimbursement_requests_applicant_id_fkey(id, chinese_name, full_name, email), items:finance_reimbursement_items(*)',
      )
      .in('id', ids.slice(offset, offset + ID_BATCH))
    // 可见性由 RLS 决定：本人 / 财务 / 管理员
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    fetched.push(...((data ?? []) as FinanceReimbursementRequest[]))
  }
  const requests = fetched.sort(
    (a, b) =>
      a.expense_date.localeCompare(b.expense_date) ||
      a.created_at.localeCompare(b.created_at),
  )
  if (requests.length === 0) {
    return NextResponse.json({ error: '所选报销单不存在或无权限' }, { status: 404 })
  }

  const sortedItems = new Map<string, FinanceReimbursementRequest['items']>()
  let maxReceipts = 0
  let totalReceipts = 0
  for (const request of requests) {
    const items = [...(request.items ?? [])].sort((a, b) => a.sort_order - b.sort_order)
    sortedItems.set(request.id, items)
    for (const item of items) {
      totalReceipts += item.receipt_paths?.length ?? 0
      maxReceipts = Math.max(maxReceipts, item.receipt_paths?.length ?? 0)
    }
  }
  const receiptColumns = Math.max(1, Math.min(maxReceipts, MAX_RECEIPT_COLUMNS))

  // 先把需要嵌入的凭证按「每条明细前 N 张」去重下载，再逐行写表
  const receiptPaths = [
    ...new Set(
      requests.flatMap((request) =>
        (sortedItems.get(request.id) ?? []).flatMap((item) =>
          (item.receipt_paths ?? []).slice(0, MAX_RECEIPT_COLUMNS),
        ),
      ),
    ),
  ]
  const receiptCache = new Map<string, LoadedReceipt>()
  let receiptBytes = 0
  await mapWithConcurrency(receiptPaths, 6, async (path) => {
    const { data: blob, error: downloadError } = await supabase.storage
      .from(RECEIPT_BUCKET)
      .download(path)
    if (downloadError || !blob) {
      receiptCache.set(path, { status: 'unavailable' })
      return
    }
    const buffer = Buffer.from(await blob.arrayBuffer())
    if (receiptBytes + buffer.byteLength > MAX_RECEIPT_BYTES) {
      receiptCache.set(path, { status: 'too-large' })
      return
    }
    if (!(await isRenderableExportImage(buffer))) {
      receiptCache.set(path, { status: 'unavailable' })
      return
    }
    receiptBytes += buffer.byteLength
    receiptCache.set(path, {
      status: 'ok',
      buffer,
      extension: path.toLowerCase().endsWith('.png') ? 'png' : 'jpeg',
    })
  })

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'PI System'
  const sheet = workbook.addWorksheet('费用报销明细')
  const totalColumns = RECEIPT_START_COLUMN + receiptColumns
  sheet.columns = [
    ...BASE_COLUMN_WIDTHS,
    ...Array.from({ length: receiptColumns }, () => RECEIPT_COLUMN_WIDTH),
  ].map((width) => ({ width }))

  // 标题
  sheet.mergeCells(1, 1, 1, totalColumns)
  const titleCell = sheet.getCell(1, 1)
  titleCell.value = '费  用  报  销  明  细  汇  总'
  titleCell.font = { size: 18, bold: true }
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' }
  sheet.getRow(1).height = 34

  const totalAmount = requests.reduce(
    (sum, request) =>
      sum + (sortedItems.get(request.id) ?? []).reduce((sub, item) => sub + Number(item.amount), 0),
    0,
  )
  sheet.mergeCells(2, 1, 2, totalColumns)
  const metaCell = sheet.getCell(2, 1)
  metaCell.value = `共 ${requests.length} 张报销单 · ${totalReceipts} 张凭证 · 报销金额合计 ${totalAmount.toFixed(2)} · 导出于 ${exportDateStamp()}`
  metaCell.font = { size: 10, color: { argb: 'FF6B7280' } }
  metaCell.alignment = { horizontal: 'left', vertical: 'middle' }
  sheet.getRow(2).height = 20

  const header = sheet.addRow([
    '序号',
    '报销日期',
    '报销人',
    '项目名称',
    '状态',
    '摘要',
    '单价',
    '数量',
    '金额',
    '凭证张数',
    ...Array.from({ length: receiptColumns }, (_, index) => `凭证图片 ${index + 1}`),
  ])
  header.height = 24
  header.eachCell((cell) => {
    cell.font = { bold: true }
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } }
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
      bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
    }
  })

  const firstDataRow = 4
  let rowNumber = 0
  for (const request of requests) {
    const items = sortedItems.get(request.id) ?? []
    const rows = items.length > 0 ? items : [null]
    for (const item of rows) {
      rowNumber += 1
      const paths = item?.receipt_paths ?? []
      const summary =
        item == null
          ? '（无明细）'
          : paths.length > MAX_RECEIPT_COLUMNS
            ? `${item.summary}（另有 ${paths.length - MAX_RECEIPT_COLUMNS} 张凭证未嵌入）`
            : item.summary
      const row = sheet.addRow([
        rowNumber,
        request.expense_date,
        displayProfileName(request.applicant) || '',
        request.project_name ?? '',
        STATUS_TEXT[request.status],
        summary,
        item ? Number(item.unit_price) : null,
        item ? Number(item.quantity) : null,
        item ? Number(item.amount) : null,
        paths.length,
        ...Array.from({ length: receiptColumns }, () => ''),
      ])
      row.height = paths.length > 0 ? RECEIPT_ROW_HEIGHT : 20
      row.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' }
      row.getCell(2).alignment = { horizontal: 'center', vertical: 'middle' }
      row.getCell(3).alignment = { vertical: 'middle', wrapText: true }
      row.getCell(4).alignment = { vertical: 'middle', wrapText: true }
      row.getCell(5).alignment = { horizontal: 'center', vertical: 'middle' }
      row.getCell(6).alignment = { vertical: 'middle', wrapText: true }
      for (const col of [7, 8, 9]) {
        row.getCell(col).numFmt = '#,##0.00'
        row.getCell(col).alignment = { horizontal: 'right', vertical: 'middle' }
      }
      row.getCell(10).alignment = { horizontal: 'center', vertical: 'middle' }
      row.eachCell((cell) => {
        cell.border = { bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } } }
      })

      // 一张凭证独占一个单元格：第 i 张放在「凭证图片 i+1」列
      if (item == null) continue
      for (let imageIndex = 0; imageIndex < receiptColumns; imageIndex += 1) {
        const path = paths[imageIndex]
        if (!path) continue
        const cell = row.getCell(RECEIPT_START_COLUMN + imageIndex + 1)
        cell.alignment = { horizontal: 'center', vertical: 'middle' }
        const loaded = receiptCache.get(path)
        if (!loaded) {
          cell.value = '凭证不可用'
          continue
        }
        if (loaded.status === 'unavailable') {
          cell.value = '凭证不可用'
          continue
        }
        if (loaded.status === 'too-large') {
          cell.value = '凭证过大未嵌入'
          continue
        }
        cell.value = ''
        const imageId = workbook.addImage({
          base64: loaded.buffer.toString('base64'),
          extension: loaded.extension,
        })
        sheet.addImage(imageId, {
          tl: { col: RECEIPT_START_COLUMN + imageIndex + 0.06, row: row.number - 1 + 0.04 },
          ext: RECEIPT_DISPLAY,
          editAs: 'oneCell',
        })
      }
    }
  }

  // 合计
  const lastDataRow = firstDataRow + rowNumber - 1
  const totalRow = sheet.addRow([
    '合计：',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    { formula: rowNumber > 0 ? `SUM(I${firstDataRow}:I${lastDataRow})` : 0 } as ExcelJS.CellValue,
    totalReceipts,
    ...Array.from({ length: receiptColumns }, () => ''),
  ])
  totalRow.height = 22
  totalRow.getCell(1).font = { bold: true }
  totalRow.getCell(1).alignment = { horizontal: 'right', vertical: 'middle' }
  totalRow.getCell(9).numFmt = '#,##0.00'
  totalRow.getCell(9).font = { bold: true }
  totalRow.getCell(9).alignment = { horizontal: 'right', vertical: 'middle' }
  totalRow.getCell(10).alignment = { horizontal: 'center', vertical: 'middle' }

  sheet.views = [{ state: 'frozen', ySplit: 3 }]

  const buffer = await workbook.xlsx.writeBuffer()
  const bodyBytes = new Uint8Array(buffer as ArrayBuffer)
  const stamp = exportDateStamp()
  const fileName = `费用报销明细_${requests.length}单_${stamp}.xlsx`
  return new NextResponse(bodyBytes, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="reimbursement-list-${stamp}.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Content-Length': String(bodyBytes.byteLength),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
