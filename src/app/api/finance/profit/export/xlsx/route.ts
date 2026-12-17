import ExcelJS from 'exceljs'
import { NextResponse } from 'next/server'
import { getFinancePageAccess } from '@/lib/auth'
import { getBusinessOrderProfitRowsForRange } from '@/lib/actions/business-order-profit'
import {
  filterProfitRowsByColumns,
  parseProfitRange,
  PROFIT_SORT_KEYS,
  sortProfitRows,
  type ProfitSortDirection,
  type ProfitSortKey,
} from '@/lib/profit-range'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** 单次最多导出的商品行数，避免一次生成过大的工作簿。 */
const EXPORT_ROW_LIMIT = 5000

const MONEY_FORMAT = '#,##0.00'
const PERCENT_FORMAT = '0.00%'

const SHIPPING_LABELS: Record<string, string> = {
  stock: '现货',
  sample: '现货样品',
  custom_sample: '定制打样',
  custom: '定制',
  purchase: '外采',
}

const COLUMNS = [
  '归属月',
  '订单号',
  '发货单号',
  '商品名称',
  '商品SKU',
  '发货分类',
  '店铺',
  '业务员',
  '实收',
  '产品成本',
  '运费成本',
  '产品提成（业务员）',
  '主管分成',
  '主管归属',
  '运费提成',
  '手续费',
  '利润',
  '订单利润率',
  '产品利润率',
] as const

const WIDTHS = [10, 24, 22, 30, 18, 12, 20, 14, 14, 14, 14, 14, 14, 14, 12, 14, 10, 12, 12]

function styleHeader(row: ExcelJS.Row) {
  row.height = 26
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
  })
}

function styleBody(row: ExcelJS.Row) {
  row.alignment = { vertical: 'middle' }
  row.eachCell((cell) => {
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFE5E7EB' } } }
  })
}

export async function GET(request: Request) {
  const access = await getFinancePageAccess()
  if (!access.profit) {
    return NextResponse.json({ error: '当前账号没有利润核算导出权限' }, { status: 403 })
  }

  const params = new URL(request.url).searchParams
  const legacyPeriod = params.get('period') ?? ''
  const explicitYear = params.get('year') ?? ''
  const hasYear = /^\d{4}$/.test(explicitYear)
  const hasLegacyPeriod = /^\d{4}-(0[1-9]|1[0-2])$/.test(legacyPeriod)
  if (!hasYear && !hasLegacyPeriod) {
    return NextResponse.json({ error: '请选择导出年度（year=YYYY）' }, { status: 400 })
  }

  const fallbackYear = String(new Date().getFullYear())
  const range = parseProfitRange(
    {
      year: hasYear ? explicitYear : undefined,
      months: params.get('months') ?? undefined,
      period: hasLegacyPeriod ? legacyPeriod : undefined,
    },
    fallbackYear,
  )

  try {
    // 与页面明细表一致：导出沿用表头「分类 / 店铺 / 业务员」的多选筛选。
    // category 允许空串（未分类），因此用 has 判断是否带了这个参数。
    const columnFilters = {
      categories: params.has('category') ? params.getAll('category') : [],
      shops: params.getAll('shop').map((value) => value.trim()).filter(Boolean),
      salespeople: params.getAll('salesperson').map((value) => value.trim()).filter(Boolean),
    }
    const allRows = await getBusinessOrderProfitRowsForRange({ periods: range.periods })
    const rows = filterProfitRowsByColumns(allRows, columnFilters)
    if (rows.length > EXPORT_ROW_LIMIT) {
      return NextResponse.json(
        {
          error: `${range.label}共有 ${rows.length} 个商品行，单次最多导出 ${EXPORT_ROW_LIMIT} 个商品行，请缩小范围`,
        },
        { status: 413 },
      )
    }

    // 与页面明细表保持一致：导出沿用当前列排序；未指定时保持后端原始顺序。
    const sortParam = params.get('sort')
    const sortKey = PROFIT_SORT_KEYS.find((key) => key === sortParam) as
      | ProfitSortKey
      | undefined
    const sortDirection: ProfitSortDirection = params.get('direction') === 'asc' ? 'asc' : 'desc'
    const sortedRows = sortKey ? sortProfitRows(rows, sortKey, sortDirection) : rows

    const workbook = new ExcelJS.Workbook()
    workbook.creator = 'PI System'
    const sheet = workbook.addWorksheet('利润核算明细', { views: [{ state: 'frozen', ySplit: 1 }] })
    sheet.columns = WIDTHS.map((width) => ({ width }))
    styleHeader(sheet.addRow([...COLUMNS]))

    let totalReceived = 0
    let totalProductReceived = 0
    let totalProductCost = 0
    let totalFreightCost = 0
    let totalProductCommission = 0
    let totalSalespersonCommission = 0
    let totalSupervisorCommission = 0
    let totalFreightCommission = 0
    let totalFee = 0
    let totalProfit = 0

    for (const row of sortedRows) {
      const profitRate = row.received_amount > 0 ? row.profit_amount / row.received_amount : null
      const productProfitRate =
        row.product_received_amount > 0
          ? (row.product_received_amount - row.product_cost - row.product_commission_amount) /
            row.product_received_amount
          : null
      totalReceived += row.received_amount
      totalProductReceived += row.product_received_amount
      totalProductCost += row.product_cost
      totalFreightCost += row.freight_cost
      totalProductCommission += row.product_commission_amount
      totalSalespersonCommission += row.salesperson_commission_amount
      totalSupervisorCommission += row.supervisor_commission_amount
      totalFreightCommission += row.freight_commission_amount
      totalFee += row.fee_amount
      totalProfit += row.profit_amount

      const category = row.shipping_category
      const excelRow = sheet.addRow([
        row.profit_period,
        row.external_order_number || row.order_number,
        row.shipping_number ?? '',
        row.product_name ?? '',
        row.product_sku ?? '',
        category ? (SHIPPING_LABELS[category] ?? category) : '',
        row.shop_name ?? '',
        row.salesperson_name ?? '',
        row.received_amount,
        row.product_cost,
        row.freight_cost,
        row.salesperson_commission_amount,
        row.supervisor_commission_amount,
        row.supervisor_commission_amount > 0 ? row.supervisor_commission_name ?? '' : '',
        row.freight_commission_amount,
        row.fee_amount,
        row.profit_amount,
        profitRate,
        productProfitRate,
      ])
      styleBody(excelRow)
      for (let column = 9; column <= 17; column += 1) {
        excelRow.getCell(column).numFmt = MONEY_FORMAT
      }
      excelRow.getCell(18).numFmt = PERCENT_FORMAT
      excelRow.getCell(19).numFmt = PERCENT_FORMAT
    }

    if (sortedRows.length > 0) {
      const totalRow = sheet.addRow([
        '合计',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        totalReceived,
        totalProductCost,
        totalFreightCost,
        totalSalespersonCommission,
        totalSupervisorCommission,
        '',
        totalFreightCommission,
        totalFee,
        totalProfit,
        totalReceived > 0 ? totalProfit / totalReceived : null,
        totalProductReceived > 0
          ? (totalProductReceived - totalProductCost - totalProductCommission) / totalProductReceived
          : null,
      ])
      totalRow.font = { bold: true }
      totalRow.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } }
        cell.border = { top: { style: 'thin', color: { argb: 'FFCBD5E1' } } }
      })
      for (let column = 9; column <= 17; column += 1) {
        totalRow.getCell(column).numFmt = MONEY_FORMAT
      }
      totalRow.getCell(18).numFmt = PERCENT_FORMAT
      totalRow.getCell(19).numFmt = PERCENT_FORMAT
      sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1 + sortedRows.length, column: COLUMNS.length },
      }
    }

    const buffer = await workbook.xlsx.writeBuffer()
    const body = new Uint8Array(buffer as ArrayBuffer)
    const fileLabel = range.isFullYear
      ? `${range.year}年全年`
      : `${range.year}年${range.monthCodes.map((code) => Number(code)).join('、')}月`
    const asciiSuffix = range.isFullYear
      ? `${range.year}-full`
      : `${range.year}-${range.monthCodes.join('-')}`
    const fileName = `利润核算明细_${fileLabel}.xlsx`
    return new NextResponse(body, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="profit-${asciiSuffix}.xlsx"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    console.error('[finance/profit/export] failed', error)
    return NextResponse.json({ error: '导出利润核算明细失败，请稍后重试' }, { status: 500 })
  }
}