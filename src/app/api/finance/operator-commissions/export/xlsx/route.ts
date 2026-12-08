import ExcelJS from 'exceljs'
import { NextResponse } from 'next/server'
import { requireApproved } from '@/lib/auth'
import {
  parseBusinessOrderCommissionFilters,
  type BusinessOrderCommissionFilters,
} from '@/lib/business-order-commission'
import { chinaToday } from '@/lib/china-date'
import { fetchOperatorCommission } from '@/lib/operator-commission-server'
import { createClient } from '@/lib/supabase/server'
import type { OperatorCommissionRow } from '@/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const CURRENCY_FORMAT = '#,##0.00'
const RATE_FORMAT = '0.####'
const QUANTITY_FORMAT = '#,##0.####'

const COLUMNS = [
  '订单日期',
  '订单号',
  '发货单号',
  '店铺',
  '店铺分组',
  '客户',
  '业务员',
  '运营',
  '份额(%)',
  '产品名称',
  'SKU',
  '数量',
  '产品实收金额',
  '币种',
  '汇率',
  '运营提点(%)',
  '运营提成',
  '结清状态',
  '结清月份',
] as const

const WIDTHS = [12, 18, 20, 20, 14, 24, 12, 12, 8, 32, 18, 10, 14, 8, 10, 10, 14, 12, 10]

/** 订单 × 运营级字段：同一订单多产品行时纵向合并，只写首行。 */
const ORDER_LEVEL_COLUMNS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 14, 15, 18, 19]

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

function statusLabel(status: OperatorCommissionRow['clearance_status']) {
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

async function buildXlsx(
  filters: BusinessOrderCommissionFilters,
  options: {
    scope: 'pending' | 'settled'
    operatorId?: string | null
    pendingOnly: boolean
    selectedKeys?: Set<string> | null
  },
) {
  const supabase = await createClient()
  const result = await fetchOperatorCommission(supabase, filters, {
    scope: options.scope,
    operatorId: options.operatorId,
    pendingOnly: options.pendingOnly,
    all: true,
  })
  const selectedKeys = options.selectedKeys
  const rows = selectedKeys
    ? result.rows.filter((row) => selectedKeys.has(`${row.order_id}\u0000${row.operator_id}`))
    : result.rows

  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'PI System'
  const sheet = workbook.addWorksheet('运营提成', { views: [{ state: 'frozen', ySplit: 1 }] })
  sheet.columns = WIDTHS.map((width) => ({ width }))
  styleHeader(sheet.addRow([...COLUMNS]))

  interface OrderGroup {
    key: string
    firstRow: number
    lastRow: number
  }
  const groups: OrderGroup[] = []
  for (const row of rows) {
    const key = `${row.order_id}\u0000${row.operator_id}`
    const last = groups[groups.length - 1]
    const isFirst = !last || last.key !== key
    const productLines = row.products?.length ? row.products : [null]
    const exchangeRate =
      row.currency !== 'USD'
        ? ''
        : row.settlement_exchange_rate_to_cny == null
          ? '缺汇率'
          : row.settlement_exchange_rate_to_cny

    productLines.forEach((product, productIndex) => {
      const first = isFirst && productIndex === 0
      const excelRow = sheet.addRow([
        first ? row.order_date : '',
        first ? row.order_number || '' : '',
        first ? row.shipping_number ?? '' : '',
        first ? row.shop_name ?? '' : '',
        first ? row.shop_group_name ?? '' : '',
        first ? row.customer_name ?? '' : '',
        first ? row.salesperson_name : '',
        first ? row.operator_name : '',
        first ? row.share_percent : '',
        product?.product_name ?? '',
        product?.product_sku ?? '',
        product?.quantity ?? '',
        product ? product.product_received_amount : row.product_received_amount,
        first ? row.currency : '',
        first ? exchangeRate : '',
        product ? product.commission_rate : row.product_commission_rate,
        product ? product.commission_amount : row.commission_amount,
        first ? statusLabel(row.clearance_status) : '',
        first ? row.clearance_period ?? '' : '',
      ])
      styleBody(excelRow)
      excelRow.getCell(12).numFmt = QUANTITY_FORMAT
      excelRow.getCell(13).numFmt = CURRENCY_FORMAT
      excelRow.getCell(17).numFmt = CURRENCY_FORMAT
      for (const column of [9, 16]) excelRow.getCell(column).numFmt = RATE_FORMAT

      if (first) {
        groups.push({ key, firstRow: excelRow.number, lastRow: excelRow.number })
      } else {
        // 同一订单的多条产品行走在同一轮循环里，必须取刚压入的分组，
        // 不能用循环外捕获的 last，否则会把上一个订单的合并区间拉长。
        groups[groups.length - 1].lastRow = excelRow.number
      }
    })
  }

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
  const fileName = `运营提成明细_${date}.xlsx`
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="operator-commissions-${date}.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Content-Length': String(body.byteLength),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

export async function POST(request: Request) {
  const profile = await requireApproved()
  if (profile.role !== 'admin' && profile.role !== 'finance' && profile.role !== 'operations') {
    return NextResponse.json({ error: '当前账号没有运营提成导出权限' }, { status: 403 })
  }

  const body = (await request.json().catch(() => null)) as
    | {
        filterQuery?: string
        scope?: string
        pendingOnly?: boolean
        items?: Array<{ business_order_id?: unknown; operator_id?: unknown }>
      }
    | null
  if (!body || typeof body.filterQuery !== 'string') {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 })
  }

  let selectedKeys: Set<string> | null = null
  if (body.items !== undefined) {
    if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > 5000) {
      return NextResponse.json({ error: '勾选记录格式错误' }, { status: 400 })
    }
    const keys = new Set<string>()
    for (const item of body.items) {
      if (
        !item ||
        typeof item.business_order_id !== 'string' ||
        typeof item.operator_id !== 'string'
      ) {
        return NextResponse.json({ error: '勾选记录格式错误' }, { status: 400 })
      }
      keys.add(`${item.business_order_id}\u0000${item.operator_id}`)
    }
    selectedKeys = keys
  }

  const filters = normalizeFilters(
    parseBusinessOrderCommissionFilters(
      searchParamsToRecord(new URLSearchParams(body.filterQuery)),
    ),
  )
  const scope = body.scope === 'settled' ? 'settled' : 'pending'
  // 运营角色只能导出本人提成；财务 / 管理员可导全部。
  const operatorId = profile.role === 'operations' ? profile.id : null

  try {
    return await buildXlsx(filters, {
      scope,
      operatorId,
      pendingOnly: scope === 'pending' && body.pendingOnly === true,
      selectedKeys,
    })
  } catch (error) {
    console.error('[finance/operator-commissions/export] failed', error)
    return NextResponse.json({ error: '导出运营提成失败，请稍后重试' }, { status: 500 })
  }
}
