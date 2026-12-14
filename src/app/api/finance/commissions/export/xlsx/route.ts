import ExcelJS from 'exceljs'
import { NextResponse } from 'next/server'
import { requireApproved } from '@/lib/auth'
import {
  parseBusinessOrderCommissionFilters,
  type BusinessOrderCommissionFilters,
} from '@/lib/business-order-commission'
import { fetchBusinessOrderCommissions } from '@/lib/business-order-commissions-server'
import { chinaToday } from '@/lib/china-date'
import { SHIPPING_LABELS } from '@/lib/daily-orders'
import { createClient } from '@/lib/supabase/server'
import type { BusinessOrderCommissionRow } from '@/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** 单次最多导出 2000 个订单（产品行可能更多），超出要求缩小筛选范围。 */
const EXPORT_ORDER_LIMIT = 2000

const CURRENCY_FORMAT = '#,##0.00'
const RATE_FORMAT = '0.####'
const QUANTITY_FORMAT = '#,##0.####'

const COLUMNS = [
  '订单号',
  '订单日期',
  '发货日期',
  '店铺',
  '店铺分组',
  '业务员',
  '定制订单数',
  '客户',
  '客户标记',
  '发货分类',
  '产品名称',
  'SKU',
  '数量',
  '单价',
  '产品实收金额',
  '币种',
  '产品提点(%)',
  '产品提成',
  '提成来源',
  '主管',
  '主管方式',
  '主管比例(%)',
  '主管分成',
  '业务员实得',
  '运费实收金额',
  '运费成本(CNY)',
  '运费利润',
  '运费提点(%)',
  '运费提成',
  '结清状态',
  '结清月份',
  '运费结清状态',
  '运费结清月份',
] as const

const WIDTHS = [
  18, 12, 12, 20, 14, 12, 10, 24, 14, 10, 32, 18, 10, 12, 14, 8, 10, 14, 10, 10, 10, 10, 14, 14,
  14, 14, 14, 10, 14, 12, 10, 12, 12,
]

/** 订单级字段：同一订单多产品行时纵向合并，只写首行。 */
const ORDER_LEVEL_COLUMNS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 16, 25, 26, 27, 28, 29, 32, 33]

function styleHeader(row: ExcelJS.Row) {
  row.height = 26
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
  })
}

function styleBody(row: ExcelJS.Row) {
  row.alignment = { vertical: 'middle', wrapText: true }
  row.eachCell((cell) => {
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } } }
  })
}

function searchParamsToRecord(searchParams: URLSearchParams): Record<string, string | string[]> {
  const raw: Record<string, string | string[]> = {}
  searchParams.forEach((value, key) => {
    const existing = raw[key]
    if (existing === undefined) raw[key] = value
    else raw[key] = Array.isArray(existing) ? [...existing, value] : [existing, value]
  })
  return raw
}

function clearanceLabel(status: BusinessOrderCommissionRow['clearance_status']) {
  if (status === 'confirmed') return '已结清'
  if (status === 'pending') return '待确认'
  if (status === 'rejected') return '已驳回'
  return '未结清'
}

function normalizeFilters(filters: BusinessOrderCommissionFilters) {
  return {
    ...filters,
    page: 1,
    shops: filters.shops.filter((id) => id !== '__all__'),
  }
}

async function buildXlsx(filters: BusinessOrderCommissionFilters, scope: 'pending' | 'settled') {
  const supabase = await createClient()
  const result = await fetchBusinessOrderCommissions(supabase, filters, 1, EXPORT_ORDER_LIMIT, scope)
  if (result.totalCount > EXPORT_ORDER_LIMIT) {
    return NextResponse.json(
      {
        error: `筛选结果包含 ${result.totalCount} 个订单，单次最多导出 ${EXPORT_ORDER_LIMIT} 个，请缩小筛选范围`,
      },
      { status: 413 },
    )
  }

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'PI System'
  const sheet = workbook.addWorksheet('业务提成', { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = WIDTHS.map((width) => ({ width }))
  styleHeader(sheet.addRow([...COLUMNS]))

  interface OrderGroup {
    orderId: string
    firstRow: number
    lastRow: number
  }
  const groups: OrderGroup[] = []
  for (const row of result.rows) {
    const last = groups[groups.length - 1]
    const isFirst = !last || last.orderId !== row.order_id
    const displayOrderNumber = row.external_order_number || row.order_number
    const shippingDates = row.shipping_dates.join('、')
    const customerName = row.customer_name ?? (row.commission_calculable ? '' : '未关联客户')
    const excelRow = sheet.addRow([
      isFirst ? displayOrderNumber : '',
      isFirst ? row.order_date : '',
      isFirst ? shippingDates : '',
      isFirst ? row.shop_name ?? '' : '',
      isFirst ? row.shop_group_name ?? '' : '',
      isFirst ? row.salesperson_name : '',
      isFirst ? row.custom_order_count : '',
      isFirst ? customerName : '',
      isFirst ? row.customer_tag_label ?? '' : '',
      row.shipping_category ? SHIPPING_LABELS[row.shipping_category] : '',
      row.product_name,
      row.product_sku,
      row.quantity,
      row.unit_price,
      row.product_received_amount,
      isFirst ? row.currency : '',
      row.product_commission_rate,
      row.product_commission_amount,
      row.product_commission_amount_source === 'batch' ? '整批分摊' : '提点规则',
      isFirst ? row.supervisor_name ?? '' : '',
      row.supervisor_mode ? (row.supervisor_mode === 'split' ? '从提成划出' : '额外计提') : '',
      row.supervisor_mode ? row.supervisor_rate : '',
      row.supervisor_mode ? row.supervisor_amount : '',
      row.supervisor_mode ? row.salesperson_commission_amount : '',
      isFirst ? row.freight_received_amount : '',
      isFirst ? row.freight_cost : '',
      isFirst ? row.freight_profit : '',
      isFirst ? row.freight_commission_rate : '',
      isFirst ? row.freight_commission_amount : '',
      clearanceLabel(row.clearance_status),
      row.clearance_period ?? '',
      isFirst ? clearanceLabel(row.freight_clearance_status ?? null) : '',
      isFirst ? row.freight_clearance_period ?? '' : '',
    ])
    styleBody(excelRow)
    for (const column of [14, 15, 18, 23, 24, 25, 26, 27, 29]) {
      excelRow.getCell(column).numFmt = CURRENCY_FORMAT
    }
    for (const column of [17, 22, 28]) {
      excelRow.getCell(column).numFmt = RATE_FORMAT
    }
    excelRow.getCell(7).numFmt = '0'
    excelRow.getCell(13).numFmt = QUANTITY_FORMAT

    if (isFirst) {
      groups.push({ orderId: row.order_id, firstRow: excelRow.number, lastRow: excelRow.number })
    } else {
      last.lastRow = excelRow.number
    }
  }

  // 合并订单级单元格；合并会丢掉从属单元格样式，需补回底部分隔线。
  for (const group of groups) {
    if (group.lastRow <= group.firstRow) continue
    for (const column of ORDER_LEVEL_COLUMNS) {
      sheet.mergeCells(group.firstRow, column, group.lastRow, column)
      sheet.getCell(group.lastRow, column).border = {
        bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } },
      }
    }
  }

  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } }
  const buffer = await workbook.xlsx.writeBuffer()
  const body = new Uint8Array(buffer as ArrayBuffer)
  const date = chinaToday()
  const fileName = `业务提成明细_${date}.xlsx`
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="business-commissions-${date}.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function POST(request: Request) {
  const profile = await requireApproved()
  // 运营的提成在「运营提成」导出，不混入业务提成明细。
  if (profile.role === 'operations') {
    return NextResponse.json({ error: '当前账号没有业务提成导出权限' }, { status: 403 })
  }

  const body = (await request.json().catch(() => null)) as
    | { filterQuery?: string; scope?: string }
    | null
  if (!body || typeof body.filterQuery !== 'string') {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 })
  }

  const filters = parseBusinessOrderCommissionFilters(
    searchParamsToRecord(new URLSearchParams(body.filterQuery)),
  )
  // 业务员 / 主管只能导出本人范围，和服务端页面过滤保持一致。
  const scoped =
    profile.role === 'sales' || profile.role === 'supervisor'
      ? { ...filters, salespeople: [profile.id] }
      : filters
  const scope = body.scope === 'settled' ? 'settled' : 'pending'

  try {
    return await buildXlsx(normalizeFilters(scoped), scope)
  } catch (error) {
    console.error('[finance/commissions/export] failed', error)
    return NextResponse.json({ error: '导出业务提成失败，请稍后重试' }, { status: 500 })
  }
}
