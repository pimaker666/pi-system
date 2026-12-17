'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { imageThumbTransform } from '@/lib/supabase/image'
import { isImageAttachmentMime } from '@/lib/attachment-mime'
import { getCurrentSensitiveFields, hasCurrentPermission, requireAdmin, requireApproved, requireFinanceAccess } from '@/lib/auth'
import {
  businessCustomerTransferAllocationInputSchema,
  businessCustomerTransferInputSchema,
  businessCustomProductInputSchema,
  businessCustomProductLibraryFilterSchema,
  businessCustomProductStateInputSchema,
  businessCustomProductVersionInputSchema,
  businessOrderAppendItemDeleteInputSchema,
  businessOrderAppendItemEditInputSchema,
  businessOrderAppendItemsInputSchema,
  businessOrderAttachmentInputSchema,
  businessOrderCustomerInputSchema,
  businessOrderFinanceSchema,
  businessOrderInputSchema,
  businessOrderReasonSchema,
  businessOrderReturnInputSchema,
  businessOrderReturnVoidInputSchema,
  businessOrderShipmentInputSchema,
  businessOrderSpecialCloseInputSchema,
  businessOrderVoidInputSchema,
  businessOrderVoidReasonSchema,
} from '@/schemas/business-order'
import { getBusinessOrderItemRemainingQuantity } from '@/lib/business-daily-orders'
import {
  approvalRequiredKey,
  requestApprovalForAction,
  type RequestApprovalResult,
} from '@/lib/approval-gate'
import type { BusinessDailyLedgerOrder } from '@/lib/business-daily-orders'
import type { BusinessOrderAppendItemEditInput } from '@/schemas/business-order'
import type {
  ApprovalActionKey,
  BusinessCustomerPrepayment,
  BusinessCustomerTransfer,
  BusinessCustomProduct,
  BusinessCustomProductLibraryItem,
  BusinessCustomProductListItem,
  BusinessCustomProductVersion,
  BusinessOrderAttachment,
  BusinessOrderEditConstraints,
  BusinessOrderItem,
  BusinessOrderPaymentAllocation,
  BusinessOrderReturn,
  BusinessOrderReturnItem,
  BusinessOrderSettlementSummary,
  BusinessOrderShipment,
  BusinessOrderShipmentItem,
  BusinessOrderStatus,
  BusinessPerformanceDimension,
  BusinessPerformanceCustomerCohortRow,
  BusinessPerformanceNewCustomerFirstYearRow,
  BusinessPerformanceGroupBy,
  BusinessPerformanceGroupRow,
  BusinessPerformanceMonthlyOverviewRow,
  BusinessPerformanceMultiDimensionRow,
  BusinessPerformanceProductRow,
  BusinessPerformanceProductSource,
  BusinessPerformanceShopGroup,
  BusinessPerformanceSummary,
  DailyOrderShippingCategory,
  Product,
  ProductFinancialLabelView,
  ProductGroup,
} from '@/types'
import type { ActionResult } from './products'

export interface BusinessOrderActionResult extends ActionResult {
  id?: string
  order_number?: string
  version?: number
}

export interface BusinessOrderAttachmentActionResult extends ActionResult {
  attachment?: BusinessOrderAttachment
}

export interface BusinessCustomProductActionResult extends ActionResult {
  product?: BusinessCustomProduct
  version?: BusinessCustomProductVersion | null
}

export interface BusinessCustomerTransferActionResult extends ActionResult {
  transfer?: BusinessCustomerTransfer
  allocations?: BusinessOrderPaymentAllocation[]
}

export interface BusinessOrderShipmentActionResult extends ActionResult {
  shipment?: BusinessOrderShipment
  items?: BusinessOrderShipmentItem[]
}

export interface BusinessOrderReturnActionResult extends ActionResult {
  return?: BusinessOrderReturn
  items?: BusinessOrderReturnItem[]
}

export interface BusinessOrderEditConstraintsResult extends ActionResult {
  data?: BusinessOrderEditConstraints
}

export interface BusinessCustomProductListResult extends ActionResult {
  data?: BusinessCustomProductListItem[]
}

export interface BusinessCustomProductLibraryResult extends ActionResult {
  data?: BusinessCustomProductLibraryItem[]
}

export interface BusinessCustomerPrepaymentResult extends ActionResult {
  data?: BusinessCustomerPrepayment[]
}

export interface BusinessOrderSettlementSummaryResult extends ActionResult {
  data?: BusinessOrderSettlementSummary
}

export interface BusinessPerformanceSummaryResult extends ActionResult {
  data?: BusinessPerformanceSummary
}

export interface BusinessPerformanceGroupResult extends ActionResult {
  data?: BusinessPerformanceGroupRow[]
}

export interface BusinessPerformanceMultiDimensionResult extends ActionResult {
  data?: BusinessPerformanceMultiDimensionRow[]
}

export interface BusinessPerformanceShopGroupsResult extends ActionResult {
  data?: BusinessPerformanceShopGroup[]
}

export interface BusinessPerformanceMonthlyOverviewResult extends ActionResult {
  data?: BusinessPerformanceMonthlyOverviewRow[]
}

interface BusinessOrderRpcRow {
  id: string
  order_number: string
  version: number
}

function revalidateBusinessOrders(id?: string) {
  revalidatePath('/finance/daily-orders')
  revalidatePath('/finance/performance')
  revalidatePath('/finance')
  if (id) {
    revalidatePath(`/finance/daily-orders/${id}`)
  }
}

function revalidateBusinessOrderIds(ids: string[]) {
  revalidateBusinessOrders()
  for (const id of new Set(ids)) {
    revalidatePath(`/finance/daily-orders/${id}`)
  }
}

function firstValidationError(error: { issues: Array<{ message: string }> }) {
  return error.issues[0]?.message ?? '数据校验失败'
}

function businessOrderError(message: string, fallback = '业务订单操作失败') {
  const mappings: Array<[string, string]> = [
    ['Only approved sales, supervisor, or admin users', '仅已审核的业务员、主管或管理员可以创建订单'],
    ['Approved sales, supervisor, or admin account required', '仅已审核的业务员、主管或管理员可以编辑订单'],
    ['Only approved sales users', '仅已审核通过的业务员或业务主管可以执行此操作'],
    ['Only approved administrators or finance users can create shipments', '仅管理员或财务可以创建发货批次'],
    ['Only approved administrators or finance users can void shipments', '仅管理员或财务可以作废发货批次'],
    ['Invalid shipment screenshot path', '发货截图路径不合法'],
    ['Shipment cannot have more than 10 screenshot images', '发货截图最多 10 张'],
    ['Current account does not have shipment permission', '当前账号没有登记发货权限'],
    ['Only approved administrators or finance users can register returns', '仅管理员或财务可以登记退货'],
    ['Only approved administrators or finance users can void returns', '仅管理员或财务可以作废退货'],
    ['Approved administrator or finance user required to void a business order', '仅已审核通过的管理员或财务可以作废订单'],
    ['Only approved administrators or finance users', '仅管理员或财务可以执行此操作'],
    ['Only an approved administrator', '仅已审核通过的管理员可以执行此操作'],
    ['Approved business role required', '当前账号无业务操作权限'],
    ['Order void reason is required and cannot exceed 1000 characters', '请填写不超过 1000 字的作废原因'],
    ['Business order is already voided', '订单已作废，请刷新页面'],
    ['Voided business order cannot be edited or transitioned', '已作废订单不可编辑或变更状态'],
    ['Voided business order cannot receive new allocations or shipments', '已作废订单不能新增收款分摊或发货'],
    ['Voided business order records are immutable', '已作废订单的业务记录不可修改'],
    ['Voided business order costs are immutable', '已作废订单的成本记录不可修改'],
    ['Idempotency key was already used with a different payload', '该作废请求标识已用于不同内容，请关闭弹窗后重试'],
    ['Approved account required', '账号尚未审核通过'],
    ['new row violates row-level security policy', '无权标记该订单'],
    ['permission denied for table business_order_marks', '当前账号无权标记订单'],
    ['Customer does not exist or is not manageable by current user', '客户不存在或当前账号无权管理'],
    ['Customer does not exist or is not owned', '客户不存在或不属于当前业务员'],
    ['Customer does not exist', '客户不存在或不属于该业务员'],
    ['Customer context is not accessible', '无权访问该客户的定制产品'],
    ['Customer is not accessible', '无权访问该客户'],
    ['Customer is not manageable', '无权管理该客户'],
    ['Custom product customer is not manageable', '无权管理该定制产品所属客户'],
    ['Custom product customer is not owned', '定制产品客户不属于当前业务员'],
    ['Only administrators or finance users can share custom products', '仅管理员或财务可以允许其他客户复用定制产品'],
    ['Custom product does not exist', '定制产品不存在'],
    ['Custom product version does not belong', '定制产品版本与产品不匹配'],
    ['Custom product is archived', '定制产品已归档'],
    ['Archived custom product', '已归档的定制产品不能新增版本'],
    ['Custom product code is required', '定制产品编码不能为空且不能超过 100 字'],
    ['Custom product name is required', '定制产品名称不能为空且不能超过 300 字'],
    ['Custom product unit is required', '定制产品单位不能为空且不能超过 100 字'],
    ['Custom product version text exceeds', '定制产品版本文本超过长度限制'],
    ['Default unit price is invalid', '定制产品默认单价不合法'],
    ['Reason cannot exceed', '原因不能超过 1000 字'],
    ['Product does not exist', '订单中包含不存在的产品'],
    ['Quantity is invalid', '产品数量不合法'],
    ['Unit price is invalid', '成交单价不合法'],
    ['Catalog item requires only product_id', '目录产品明细只能指定产品 ID'],
    ['Custom item requires only', '定制产品明细必须指定产品及版本，且不能指定目录产品'],
    ['Invalid order item source_type', '订单明细来源类型不合法'],
    ['Invalid daily shipping category', '每日订单发货分类不合法'],
    ['Daily order item fields are incomplete', '每日订单明细字段不完整'],
    ['Daily order item amounts are invalid', '每日订单明细金额不合法'],
    ['Daily order item amounts must be non-negative', '每日订单明细金额不能为负且最多保留四位小数'],
    ['Daily order totals are incomplete', '每日订单汇总字段不完整'],
    ['Daily order totals must be non-negative', '每日订单汇总金额不能为负且最多保留四位小数'],
    ['Total sales amount must equal', '实际实收总额必须等于总产品实收加总运费实收'],
    ['Receivable and received amount difference reason is required', '应收与实收存在差额时必须填写原因'],
    ['Receivable and received amount difference reason cannot exceed', '应收实收差额原因不能超过 1000 字'],
    ['Daily order shop does not exist', '所选店铺不存在'],
    ['Daily order shop is inactive', '所选店铺已停用'],
    ['Salesperson is not actively assigned to this shop', '所选业务员未有效分配到该店铺'],
    ['Assigned salesperson must be approved', '所选业务员尚未审核通过'],
    ['Administrator can assign only approved sales or admin users', '管理员只能将订单归属给已审核的业务员或管理员'],
    ['Administrator or finance can assign only approved sales, supervisor, or admin users', '管理员或财务只能将订单归属给已审核的业务员、主管或管理员'],
    ['Daily order shop group does not exist', '店铺所属的分组不存在或已被删除'],
    ['Sales or supervisor users can assign orders only to themselves', '业务员或主管只能将订单归属给自己'],
    ['External order number is required', '订单号不能为空且不能超过 200 字'],
    ['Daily shipping date is required', '请选择发货日期'],
    ['Daily shipping number cannot exceed 200 characters', '发货单号累计不能超过 200 字，请精简后再试'],
    ['Daily payment category is required', '请选择收款类型'],
    ['Business order does not exist', '业务订单不存在'],
    ['Business order is not accessible', '无权查看该业务订单'],
    ['Business order version conflict', '订单已被其他人修改，请刷新后重试'],
    ['Business order cannot be edited in current status', '当前订单状态不可编辑'],
    ['Completed or closed business order cannot be edited', '已完成或已关闭订单不可编辑'],
    ['Closed business order cannot be adjusted', '已特殊关闭的订单不能追加产品'],
    ['Completed business order is immutable', '已完成订单不可追加产品'],
    ['Only approved orders can be adjusted by sales', '仅业务员/主管本人已审核的订单支持直接调整，草稿请使用编辑订单'],
    ['Only approved orders can be adjusted', '仅已审核的订单支持直接调整'],
    ['Sales user cannot adjust another owner business order', '不能调整其他业务员名下的订单'],
    ['Order item product cannot be replaced by an adjustment', '不能更换已有明细的产品'],
    ['Order item id does not belong to order', '订单明细不属于该订单'],
    ['Only appended order items can be modified', '只有追加的产品明细支持修改，首次下单明细不可修改'],
    ['Only appended order items can be deleted', '只有追加的产品明细支持删除，首次下单明细不可删除'],
    ['Order item with shipment or return activity cannot be deleted', '该明细已有发货或退货记录，不能删除'],
    ['Quantity cannot be below net shipped quantity', '数量不能低于净发货数量'],
    ['Adjustment does not change the order', '本次调整没有改变订单内容'],
    ['Invalid adjustment action', '不支持的明细操作'],
    ['Daily shipping category is invalid', '发货分类不合法'],
    ['Product received amount is invalid', '产品实收金额不合法'],
    ['Logistics fee amount is invalid', '运费实收金额不合法'],
    ['Sales total amount is invalid', '明细实收合计不合法'],
    ['Adjustment items count must be between', '加单明细条数必须在 1 到 500 之间'],
    ['Each adjustment order item id must be unique', '加单明细存在重复的明细 ID'],
    ['Adjustment reason type must be', '加单原因类型不合法'],
    ['Adjustment reason cannot exceed', '加单原因不能超过 1000 字'],
    ['Idempotency key is invalid', '加单请求标识不合法，请关闭弹窗后重试'],
    ['Business order daily fields cannot be changed after payment or shipment', '订单已有收款或发货记录，不能修改每日订单字段'],
    ['Business order item daily fields cannot be changed after payment or shipment', '订单明细已有收款或发货记录，不能修改每日订单字段'],
    ['Business order attachments cannot be changed in current status', '当前订单状态不能增删附件'],
    ['Business order attachment does not exist', '业务订单附件不存在'],
    ['Business order attachment is already removed', '业务订单附件已移除'],
    ['Business order cannot have more than 10 attachments', '每条订单最多 10 张附件'],
    ['Invalid attachment type or size', '附件必须为 JPEG/PNG，且单张不能超过 20MB'],
    ['Invalid attachment path', '附件路径不合法'],
    ['Attachment object does not exist', '附件尚未成功上传，请重新上传'],
    ['Attachment object metadata does not match', '附件类型或大小与已上传文件不一致'],
    ['Attachment path is already bound', '附件路径已绑定到其他记录'],
    ['Attachment name cannot exceed', '附件名称不能超过 255 字'],
    ['Sales user cannot set customer for another owner business order', '不能为其他业务员名下的订单设置客户'],
    ['Sales user cannot edit another owner business order', '不能编辑其他业务员名下的订单'],
    ['Salesperson cannot edit', '当前状态下业务员不能编辑此订单'],
    ['Finance users cannot create business orders', '财务不能创建业务订单'],
    ['Finance users cannot edit business orders', '财务不能编辑业务订单'],
    ['Each order item id must be unique', '同一订单明细 ID 不能重复'],
    ['Order item id does not belong to order', '订单明细 ID 不属于当前订单'],
    ['Order item product identity cannot be replaced', '已有订单明细不能更换产品'],
    ['Order items cannot be deleted after an active payment allocation', '已有有效收款分摊，不能删除订单明细'],
    ['Order item product cannot be replaced after an active payment allocation', '已有有效收款分摊，不能更换订单产品'],
    ['Shipped order items cannot be deleted', '已发货订单明细不能删除'],
    ['Shipped order item product cannot be replaced', '已发货订单明细不能更换产品'],
    ['Order item quantity cannot be less than net shipped quantity', '订单数量不能低于净发货数量'],
    ['Cannot change customer after payment allocation', '已有分摊或订单已完成，不能更换客户'],
    [
      'Cannot bind customer different from allocation transfer customer',
      '该订单已有分摊的付款客户与要绑定的客户不一致，不能绑定',
    ],
    ['Cannot change currency after payment allocation', '已有分摊或订单已完成，不能更换币种'],
    ['Order total cannot be less than active payment allocations', '订单总额不能低于有效收款分摊'],
    [
      'Order total cannot be lower than active allocated payments; void allocations first',
      '修改后订单总额低于已分摊的有效收款，请先作废相关分摊',
    ],
    ['Order item is locked', '订单明细已被发货或退货记录引用，不能删除或更换产品'],
    ['Referenced order item cannot be deleted', '订单明细已被发货或退货记录引用，不能删除'],
    ['Completed order items cannot be changed', '已完成并发货的订单不能修改产品明细'],
    ['Completed order correction must preserve', '已完成订单的审批、收款和发货状态必须保持完成'],
    ['Customer transfer does not exist', '客户转账不存在'],
    ['Customer transfer is voided', '客户转账已作废'],
    ['Active customer transfer does not exist', '有效客户转账不存在'],
    ['Transfer idempotency result is missing', '转账幂等记录异常，请联系管理员'],
    ['Idempotency key was already used', '该幂等键已用于不同内容，请勿重复提交'],
    ['Invalid transfer proof path', '收款凭证路径不合法'],
    ['Transfer proof object does not exist', '收款凭证尚未成功上传，请重新上传'],
    ['Transfer cannot have more than 10 proof images', '收款凭证最多 10 张'],
    ['Transfer amount is invalid', '转账金额必须大于 0 且不能超过上限'],
    ['Exchange rate is invalid', '汇率必须大于 0 且不能超过上限'],
    ['CNY exchange rate must equal one', '人民币汇率必须为 1'],
    ['Received time is required', '请选择收款时间'],
    ['Idempotency key is invalid', '缺少有效幂等键或幂等键超过 200 字'],
    ['Idempotency key is required', '缺少有效幂等键'],
    ['Transfer notes cannot exceed', '转账备注不能超过 1000 字'],
    ['Allocations must be a JSON array', '分摊数据格式不正确'],
    ['Allocations cannot exceed', '分摊不能超过 500 条'],
    ['Each allocation must have a unique order_id', '同一订单不能重复分摊'],
    ['One or more allocation orders do not exist', '一个或多个分摊订单不存在'],
    ['Allocations exceed transfer available amount', '分摊金额超过转账可用余额'],
    ['Correction reason is required for legacy completed order allocations', '分摊到历史已完成订单时必须填写修正原因'],
    ['Allocation amount is invalid', '分摊金额不合法'],
    ['Allocation payment type is invalid', '分摊收款类型不合法'],
    ['Allocation exceeds order outstanding amount', '分摊金额超过订单未收金额'],
    ['Allocation order customer does not match', '分摊订单与转账客户不一致'],
    ['Allocation order currency does not match', '分摊订单与转账币种不一致'],
    ['Sales user cannot allocate', '业务员不能向其他业务员的订单分摊'],
    ['Role cannot allocate', '当前角色不能追加转账分摊'],
    ['Active allocation does not exist', '有效收款分摊不存在'],
    ['Voided allocation does not exist', '已作废的收款分摊不存在'],
    ['Allocation is not voided', '该收款分摊尚未作废'],
    ['Sales user cannot void another salesperson allocation', '业务员不能作废其他业务员的分摊'],
    ['Sales user cannot restore another owner allocation', '业务员不能重新分摊其他业务员的分摊'],
    ['Role cannot void payment allocations', '当前角色不能作废收款分摊'],
    ['Role cannot restore payment allocations', '当前角色不能重新分摊收款'],
    ['Customer transfer is not manageable by current user', '当前账号无权管理该转账'],
    ['Restore reason cannot exceed', '重新分摊原因不能超过 1000 字'],
    ['Voided business order is immutable', '已作废订单不可修改'],
    ['Closed business order is immutable', '已特殊关闭的订单不可修改'],
    ['Allocation exceeds order item outstanding amount', '分摊金额超过该产品行的未收金额'],
    ['Allocation exceeds order shipping outstanding amount', '分摊金额超过该订单运费的未收金额'],
    [
      'Completed order allocations require the legacy admin/finance correction path',
      '已完成订单仅允许管理员或财务修正历史订单收款；新版完成订单不可修改',
    ],
    [
      'Completed order transfers require the legacy admin/finance correction path',
      '该转账关联已完成订单，仅允许管理员或财务修正历史订单；关联新版完成订单时不可作废',
    ],
    ['Cannot void allocation on a gate-v2 completed order', '已完成订单的收款分摊不能作废'],
    ['Cannot void transfer allocated to a gate-v2 completed order', '该转账已分摊至完成订单，不能作废'],
    ['Only approved orders can be shipped', '仅已审批订单可以发货'],
    ['Shipped time is required', '请选择发货时间'],
    ['Shipment text exceeds', '物流单号或发货备注超过长度限制'],
    ['Shipment items count must be between', '发货明细必须为 1 至 500 条'],
    ['Each shipment order_item_id must be unique', '同一订单明细不能重复发货'],
    ['One or more shipment items do not belong', '发货明细不属于该订单'],
    ['Shipment quantity is invalid', '发货数量不合法'],
    ['Shipment quantity exceeds remaining', '发货数量超过订单明细剩余数量'],
    ['Shipment idempotency result is missing', '发货幂等记录异常，请联系管理员'],
    ['Sales user cannot ship another salesperson order', '业务员不能为其他业务员的订单发货'],
    ['Role cannot create shipments', '当前角色不能创建发货批次'],
    ['Active shipment does not exist', '有效发货批次不存在'],
    ['Only approved orders can have shipments voided', '仅已审批订单可以作废发货'],
    ['Sales user cannot void another salesperson shipment', '业务员不能作废其他业务员的发货批次'],
    ['Role cannot void shipments', '当前角色不能作废发货批次'],
    ['Shipment with active returns cannot be voided', '该发货批次已被有效退货引用，不能作废'],
    ['Shipment has active return references', '该发货批次已被有效退货引用，不能作废'],
    ['Shipment item is referenced by an active return', '该发货明细已被有效退货引用，不能作废发货'],
    ['Returned time is required', '请选择退货时间'],
    ['Return notes cannot exceed', '退货备注不能超过 1000 字'],
    ['Return items count must be between', '退货明细必须为 1 至 500 条'],
    ['Each return shipment_item_id must be unique', '同一发货明细不能重复退货'],
    ['Return shipment item does not belong to an active shipment of order', '退货来源不是该订单的有效发货明细'],
    ['Return source shipment is invalid or voided', '退货来源发货明细无效或已作废'],
    ['Return quantity is invalid', '退货数量不合法'],
    ['Return quantity exceeds source shipment item quantity', '退货数量超过该发货明细的可退数量'],
    ['Voiding return would make net shipped quantity exceed ordered quantity', '作废退货后净发货数量将超过订单数量'],
    ['Active business order return does not exist', '有效退货记录不存在'],
    ['Close reason is required', '请填写不超过 1000 字的特殊关闭原因'],
    ['Completed business order cannot be specially closed', '已完成订单不能特殊关闭'],
    ['Business order is already closed', '订单已特殊关闭，请勿重复操作'],
    ['Closed business order cannot be transitioned', '已关闭订单不能变更状态'],
    ['Completed business order is immutable', '已完成订单不可修改'],
    ['Closed business order cannot receive new shipments', '已关闭订单不能新增发货'],
    ['Invalid custom product library scope', '定制产品库查看范围不合法'],
    ['Invalid custom product library status', '定制产品库状态筛选不合法'],
    ['Only administrators or finance can list all custom products', '仅管理员或财务可以查看全部定制产品'],
    ['Customer scope requires customer_id', '按客户筛选时请选择客户'],
    ['Void reason is required', '请填写作废原因'],
    ['At least one order item', '订单至少需要一条产品明细'],
    ['Order items count must be between', '订单明细必须为 1 至 500 条'],
    ['Rejection note is required', '驳回时必须填写原因'],
    ['Completion requires approved, fully paid, and fully shipped', '完成订单前必须审批、全额收款并全部发货'],
    ['Wage amount and calculation notes', '完成前必须填写工资/提成与计算说明'],
    ['Invalid business order transition', '当前角色或订单状态不允许此操作'],
    ['Only finance can edit approved', '仅财务可以填写已审批订单的核算信息'],
    ['Finance fields cannot be edited', '当前订单状态不能修改财务信息'],
    ['duplicate key value', '数据已存在，请检查凭证或幂等键是否重复'],
    ['Order fee must be between zero and 999999999999', '订单手续费必须在 0 到 999999999999 之间'],
    ['Payment account cannot exceed 200 characters', '收款账户不能超过 200 字'],
    ['Payment due date cannot be earlier than order date', '付款到期日不能早于订单日期'],
    ['Approved sales, supervisor, admin, or finance account required', '当前账号未审核通过或无权执行此操作'],
    ['Business order customer is required', '请选择订单客户'],
    ['Order date is required', '请填写订单日期'],
    ['Shipping fee is invalid', '运费金额无效'],
    ['Business order text exceeds maximum length', '订单文本超出长度限制，请精简备注或原因'],
    ['Completed or closed order items cannot be replaced', '订单已完结或已关闭，产品明细不能再修改'],
    ['Each item must be an object', '产品明细数据格式异常，请刷新页面重试'],
    ['External order number cannot exceed 200 characters', '外部订单号不能超过 200 字'],
    ['Daily order item count does not match business order items', '产品明细与订单数据不一致，请刷新页面重试'],
    ['Daily order item override flags are required', '产品明细缺少实收覆盖标记，请刷新页面重试'],
    ['Daily order item does not match business order item', '产品明细与订单行不匹配，请刷新页面重试'],
    [
      'Shipped items cannot be removed; void the shipment batch first',
      '该产品行有未作废的发货记录，不能删除或更换产品；请先撤回对应发货批次',
    ],
    [
      'violates foreign key constraint "business_order_shipment_items_order_item_id_fkey"',
      '该产品行已被发货批次记录引用，不能删除或更换产品；请保留原产品行',
    ],
    [
      'violates foreign key constraint "business_order_payment_allocations_order_item_id_fkey"',
      '该产品行已有收款分摊，不能删除或更换产品',
    ],
    [
      'violates foreign key constraint "business_order_return_items_order_item_order_fk"',
      '该产品行已有退货记录，不能删除或更换产品',
    ],
  ]
  const mapped = mappings.find(([source]) => message.includes(source))?.[1]
  return mapped ?? `${fallback}：${message}`
}

function firstRpcRow<T extends object>(data: unknown): T | null {
  const candidate = Array.isArray(data) ? data[0] : data
  if (!candidate || typeof candidate !== 'object') return null
  return candidate as T
}

function parseRpcOrder(data: unknown): BusinessOrderRpcRow | null {
  const row = firstRpcRow<Record<string, unknown>>(data)
  if (
    !row ||
    typeof row.id !== 'string' ||
    typeof row.order_number !== 'string' ||
    typeof row.version !== 'number'
  ) {
    return null
  }
  return { id: row.id, order_number: row.order_number, version: row.version }
}

function nullableText(value: string) {
  return value || null
}

function customVersionPayload(
  input: ReturnType<typeof businessCustomProductVersionInputSchema.parse>,
) {
  return {
    product_group_id: input.product_group_id,
    code: input.code,
    name: input.name,
    description: nullableText(input.description),
    specification: nullableText(input.specification),
    unit: input.unit,
    image_url: nullableText(input.image_url),
    quantity: input.quantity,
    default_unit_price: input.default_unit_price,
    default_currency: input.default_currency,
    received_amount: input.received_amount ?? null,
  }
}

function allocationPayload(
  allocations: Array<{
    order_id: string
    order_item_id?: string | null
    allocation_target?: 'order' | 'item' | 'shipping'
    amount: number
    payment_type?: string
  }>,
) {
  return allocations.map((allocation) => ({
    order_id: allocation.order_id,
    order_item_id: allocation.order_item_id ?? null,
    allocation_target: allocation.allocation_target ?? 'order',
    amount: allocation.amount,
    payment_type: allocation.payment_type ?? null,
  }))
}

function orderItemsPayload(
  items: ReturnType<typeof businessOrderInputSchema.parse>['items'],
) {
  return items.map(({ order_item_id: orderItemId, ...item }) =>
    orderItemId ? { id: orderItemId, ...item } : item,
  )
}

function approvalPayload(rpcArgs: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(rpcArgs).map(([key, value]) => [key.replace(/^p_/, ''), value]),
  )
}

async function submitApprovalForOrder(
  supabase: Awaited<ReturnType<typeof createClient>>,
  actionKey: ApprovalActionKey,
  orderId: string,
  rpcArgs: Record<string, unknown>,
  label: string,
): Promise<RequestApprovalResult> {
  const { data } = await supabase
    .from('business_orders')
    .select('order_number, total_sales_amount')
    .eq('id', orderId)
    .maybeSingle()
  const order = data as {
    order_number?: string
    total_sales_amount?: string | number | null
  } | null
  return requestApprovalForAction(supabase, {
    actionKey,
    entityId: orderId,
    payload: approvalPayload(rpcArgs),
    summary: `${label} ${order?.order_number ?? orderId.slice(0, 8)}`,
    amount: Number(order?.total_sales_amount ?? 0),
  })
}

export async function createBusinessOrder(rawInput: unknown): Promise<BusinessOrderActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '仅业务员、业务主管、管理员或财务可以创建业务订单' }
  }

  const parsed = businessOrderInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const input = parsed.data
  if (!input.customer_id && !['admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '业务员和业务主管建单时必须选择客户' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('create_business_order_v6', {
    p_customer_id: input.customer_id,
    p_order_date: input.order_date,
    p_fulfillment_type: input.fulfillment_type,
    p_currency: input.currency,
    p_exchange_rate_to_cny: input.exchange_rate_to_cny,
    p_shipping_fee: input.shipping_fee,
    p_order_fee: input.order_fee,
    p_tracking_number: null,
    p_sales_notes: nullableText(input.sales_notes),
    p_items: orderItemsPayload(input.items),
    p_payment_due_date: nullableText(input.payment_due_date),
    p_shop_id: input.shop_id,
    p_salesperson_id: input.salesperson_id,
    p_external_order_number: nullableText(input.external_order_number),
    p_daily_shipping_date: input.daily_shipping_date,
    p_daily_shipping_number: nullableText(input.daily_shipping_number),
    p_daily_payment_category: input.daily_payment_category,
    p_total_product_received_amount: input.total_product_received_amount,
    p_total_product_received_overridden: input.total_product_received_overridden,
    p_total_shipping_received_amount: input.total_shipping_received_amount,
    p_total_shipping_received_overridden: input.total_shipping_received_overridden,
    p_total_sales_amount: input.total_sales_amount,
    p_total_sales_overridden: input.total_sales_overridden,
    p_receivable_received_difference_reason: nullableText(
      input.receivable_received_difference_reason,
    ),
    p_payment_account: nullableText(input.payment_account),
  })

  if (error) return { ok: false, error: businessOrderError(error.message, '创建业务订单失败') }
  const order = parseRpcOrder(data)
  if (!order) return { ok: false, error: '数据库未返回新订单信息' }

  revalidateBusinessOrders(order.id)
  return { ok: true, ...order }
}

export async function updateBusinessOrder(
  id: string,
  expectedVersion: number,
  rawInput: unknown,
  reason = '',
): Promise<BusinessOrderActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '当前角色不能编辑业务订单' }
  }
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return { ok: false, error: '订单版本无效，请刷新后重试' }
  }

  const parsed = businessOrderInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }
  const parsedReason = businessOrderReasonSchema.safeParse(reason)
  if (!parsedReason.success) return { ok: false, error: firstValidationError(parsedReason.error) }

  const input = parsed.data
  const supabase = await createClient()
  const rpcArgs = {
    p_order_id: id,
    p_expected_version: expectedVersion,
    p_customer_id: input.customer_id,
    p_order_date: input.order_date,
    p_fulfillment_type: input.fulfillment_type,
    p_currency: input.currency,
    p_exchange_rate_to_cny: input.exchange_rate_to_cny,
    p_shipping_fee: input.shipping_fee,
    p_order_fee: input.order_fee,
    p_tracking_number: null,
    p_sales_notes: nullableText(input.sales_notes),
    p_items: orderItemsPayload(input.items),
    p_payment_due_date: nullableText(input.payment_due_date),
    p_reason: nullableText(
      parsedReason.data || input.receivable_received_difference_reason,
    ),
    p_shop_id: input.shop_id,
    p_salesperson_id: input.salesperson_id,
    p_external_order_number: nullableText(input.external_order_number),
    p_daily_shipping_date: input.daily_shipping_date,
    p_daily_shipping_number: nullableText(input.daily_shipping_number),
    p_daily_payment_category: input.daily_payment_category,
    p_total_product_received_amount: input.total_product_received_amount,
    p_total_product_received_overridden: input.total_product_received_overridden,
    p_total_shipping_received_amount: input.total_shipping_received_amount,
    p_total_shipping_received_overridden: input.total_shipping_received_overridden,
    p_total_sales_amount: input.total_sales_amount,
    p_total_sales_overridden: input.total_sales_overridden,
    p_receivable_received_difference_reason: nullableText(
      input.receivable_received_difference_reason,
    ),
    p_payment_account: nullableText(input.payment_account),
  }
  const { data, error } = await supabase.rpc('update_business_order_v6', rpcArgs)

  if (error) {
    if (approvalRequiredKey(error.message)) {
      const approval = await submitApprovalForOrder(
        supabase,
        'order_edit',
        id,
        rpcArgs,
        '编辑订单',
      )
      if (!approval.ok) return { ok: false, error: approval.error }
      return { ok: true, pendingApproval: approval.pendingApproval }
    }
    return { ok: false, error: businessOrderError(error.message, '更新业务订单失败') }
  }
  const order = parseRpcOrder(data)
  if (!order) return { ok: false, error: '数据库未返回订单信息' }

  revalidateBusinessOrders(id)
  return { ok: true, ...order }
}

export async function bindBusinessOrderAttachment(
  rawInput: unknown,
): Promise<BusinessOrderAttachmentActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '仅业务员、业务主管、管理员或财务可以绑定订单附件' }
  }

  const parsed = businessOrderAttachmentInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const input = parsed.data
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('bind_business_order_attachment', {
    p_order_id: input.order_id,
    p_object_path: input.object_path,
    p_original_name: nullableText(input.original_name),
    p_mime_type: input.mime_type,
    p_size_bytes: input.size_bytes,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '绑定订单附件失败') }

  const attachment = firstRpcRow<BusinessOrderAttachment>(data)
  if (!attachment) return { ok: false, error: '数据库未返回订单附件信息' }
  revalidateBusinessOrders(attachment.order_id)
  return { ok: true, attachment }
}

export async function getBusinessOrderAttachmentUrl(
  attachmentId: string,
): Promise<{ url?: string; error?: string }> {
  await requireApproved()
  const parsedId = z.string().uuid('附件 ID 不合法').safeParse(attachmentId)
  if (!parsedId.success) return { error: firstValidationError(parsedId.error) }

  const supabase = await createClient()
  const { data: attachment, error } = await supabase
    .from('business_order_attachments')
    .select('object_path')
    .eq('id', parsedId.data)
    .eq('status', 'active')
    .single()
  if (error || !attachment?.object_path) return { error: '订单附件不存在或无权查看' }

  const admin = createAdminClient()
  const { data: signed, error: signError } = await admin.storage
    .from('finance-daily-order-screenshots')
    .createSignedUrl(attachment.object_path, 60 * 10)
  if (signError) return { error: '生成订单附件链接失败' }
  return { url: signed.signedUrl }
}

const ATTACHMENT_URL_TTL_SECONDS = 60 * 10

export interface BusinessOrderAttachmentLinks {
  /** 原图签名链接：灯箱放大用。 */
  url: string
  /** 缩略图签名链接（经 imgproxy 变换）；生成失败时退回原图。 */
  thumbUrl: string
}

/**
 * 批量签发订单附件链接。传 `thumbSizePx` 时额外签发一份缩略图变换链接：
 * 截图原图动辄上百 KB，列表里只显示 64px 缩略图，外网一屏十几张差别很明显。
 */
export async function getBusinessOrderAttachmentUrls(
  attachmentIds: string[],
  thumbSizePx?: number,
): Promise<Map<string, BusinessOrderAttachmentLinks>> {
  await requireApproved()
  const validIds = [
    ...new Set(attachmentIds.filter((id) => z.string().uuid().safeParse(id).success)),
  ]
  if (validIds.length === 0) return new Map()

  const supabase = await createClient()
  const { data: attachments, error } = await supabase
    .from('business_order_attachments')
    .select('id, object_path, mime_type')
    .in('id', validIds)
    .eq('status', 'active')
  if (error || !attachments) return new Map()

  const paths = attachments
    .filter((attachment) => attachment.object_path)
    .map((attachment) => attachment.object_path as string)
  if (paths.length === 0) return new Map()

  const admin = createAdminClient()
  const { data: signedList, error: signError } = await admin.storage
    .from('finance-daily-order-screenshots')
    .createSignedUrls(paths, ATTACHMENT_URL_TTL_SECONDS)
  if (signError || !signedList) return new Map()

  const urlByPath = new Map(
    signedList
      .filter((signed) => signed?.signedUrl)
      .map((signed) => [signed.path, signed.signedUrl as string]),
  )

  // createSignedUrls 目前不支持 transform，缩略图逐张签发（单张订单附件数量很小）。
  // 文档类附件不能走图片变换，只签原图。
  const imagePaths = attachments
    .filter(
      (attachment) =>
        attachment.object_path && isImageAttachmentMime(attachment.mime_type),
    )
    .map((attachment) => attachment.object_path as string)
  const thumbByPath = new Map<string, string>()
  if (thumbSizePx && imagePaths.length > 0) {
    const thumbs = await Promise.all(
      imagePaths.map(async (path) => {
        const { data } = await admin.storage
          .from('finance-daily-order-screenshots')
          .createSignedUrl(path, ATTACHMENT_URL_TTL_SECONDS, {
            transform: imageThumbTransform(thumbSizePx),
          })
        return { path, url: data?.signedUrl }
      }),
    )
    for (const thumb of thumbs) {
      if (thumb.url) thumbByPath.set(thumb.path, thumb.url)
    }
  }

  const links = new Map<string, BusinessOrderAttachmentLinks>()
  for (const attachment of attachments) {
    const path = attachment.object_path as string | null
    if (!path || !urlByPath.has(path)) continue
    const url = urlByPath.get(path) as string
    links.set(attachment.id, { url, thumbUrl: thumbByPath.get(path) ?? url })
  }
  return links
}

export async function getBusinessOrderShipmentScreenshotUrl(
  shipmentId: string,
): Promise<{ urls?: string[]; error?: string }> {
  await requireApproved()
  const parsedId = z.string().uuid('发货批次 ID 不合法').safeParse(shipmentId)
  if (!parsedId.success) return { error: firstValidationError(parsedId.error) }

  const supabase = await createClient()
  const { data: shipment, error } = await supabase
    .from('business_order_shipments')
    .select('screenshot_path, extra_screenshot_paths')
    .eq('id', parsedId.data)
    .maybeSingle()
  const paths = [
    ...(shipment?.screenshot_path ? [shipment.screenshot_path] : []),
    ...(shipment?.extra_screenshot_paths ?? []),
  ].filter((path): path is string => Boolean(path))
  if (error || paths.length === 0) return { error: '发货截图不存在或无权查看' }

  const admin = createAdminClient()
  const { data: signedList, error: signError } = await admin.storage
    .from('business-shipment-screenshots')
    .createSignedUrls(paths, 60 * 10)
  if (signError || !signedList) return { error: '生成发货截图链接失败' }
  const urls = signedList
    .map((signed) => signed?.signedUrl)
    .filter((url): url is string => Boolean(url))
  if (urls.length !== paths.length) return { error: '生成发货截图链接失败' }
  return { urls }
}

export async function removeBusinessOrderAttachment(
  attachmentId: string,
): Promise<BusinessOrderAttachmentActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '仅业务员、业务主管、管理员或财务可以移除订单附件' }
  }
  const parsedId = z.string().uuid('附件 ID 不合法').safeParse(attachmentId)
  if (!parsedId.success) return { ok: false, error: firstValidationError(parsedId.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('remove_business_order_attachment', {
    p_attachment_id: parsedId.data,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '移除订单附件失败') }

  const attachment = firstRpcRow<BusinessOrderAttachment>(data)
  if (!attachment) return { ok: false, error: '数据库未返回订单附件信息' }
  revalidateBusinessOrders(attachment.order_id)
  return { ok: true, attachment }
}

export async function renameBusinessOrderAttachment(
  attachmentId: string,
  name: string,
): Promise<BusinessOrderAttachmentActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '仅业务员、业务主管、管理员或财务可以修改附件名称' }
  }
  const parsed = z
    .object({
      id: z.string().uuid('附件 ID 不合法'),
      name: z.string().trim().min(1, '附件名称不能为空').max(255, '附件名称不能超过 255 个字符'),
    })
    .safeParse({ id: attachmentId, name })
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('rename_business_order_attachment', {
    p_attachment_id: parsed.data.id,
    p_original_name: parsed.data.name,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '修改附件名称失败') }

  const attachment = firstRpcRow<BusinessOrderAttachment>(data)
  if (!attachment) return { ok: false, error: '数据库未返回订单附件信息' }
  revalidateBusinessOrders(attachment.order_id)
  return { ok: true, attachment }
}

/** 供客户端表单一次性取回多个附件的查看链接（服务端 Action 无法返回 Map）。 */
export async function getBusinessOrderAttachmentPreviews(
  attachmentIds: string[],
): Promise<{ urls: Record<string, string>; thumbs: Record<string, string>; error?: string }> {
  await requireApproved()
  const urlMap = await getBusinessOrderAttachmentUrls(attachmentIds, 64)
  const urls: Record<string, string> = {}
  const thumbs: Record<string, string> = {}
  for (const [id, links] of urlMap) {
    urls[id] = links.url
    thumbs[id] = links.thumbUrl
  }
  return { urls, thumbs }
}

export async function createBusinessCustomProduct(
  rawInput: unknown,
): Promise<BusinessCustomProductActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '当前角色不能创建定制产品' }
  }

  const parsed = businessCustomProductInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('create_business_custom_product', {
    p_initial_version: parsed.data.initial_version
      ? customVersionPayload(parsed.data.initial_version)
      : null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '创建定制产品失败') }

  const result = firstRpcRow<{
    product: BusinessCustomProduct
    version: BusinessCustomProductVersion | null
  }>(data)
  if (!result?.product) return { ok: false, error: '数据库未返回定制产品信息' }

  revalidateBusinessOrders()
  return { ok: true, product: result.product, version: result.version ?? null }
}

export async function addBusinessCustomProductVersion(
  customProductId: string,
  rawInput: unknown,
): Promise<BusinessCustomProductActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '当前角色不能新增定制产品版本' }
  }

  const parsed = businessCustomProductVersionInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }
  const input = parsed.data

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('add_business_custom_product_version', {
    p_custom_product_id: customProductId,
    p_product_group_id: input.product_group_id,
    p_code: input.code,
    p_name: input.name,
    p_description: nullableText(input.description),
    p_specification: nullableText(input.specification),
    p_unit: input.unit,
    p_image_url: nullableText(input.image_url),
    p_default_unit_price: input.default_unit_price,
    p_default_currency: input.default_currency,
    p_quantity: input.quantity,
    p_received_amount: input.received_amount ?? null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '新增定制产品版本失败') }

  const version = firstRpcRow<BusinessCustomProductVersion>(data)
  if (!version) return { ok: false, error: '数据库未返回定制产品版本信息' }

  revalidateBusinessOrders()
  return { ok: true, version }
}

export async function setBusinessCustomProductState(
  customProductId: string,
  rawInput: unknown,
): Promise<BusinessCustomProductActionResult> {
  await requireFinanceAccess()
  const parsed = businessCustomProductStateInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('set_business_custom_product_state', {
    p_custom_product_id: customProductId,
    p_is_archived: parsed.data.is_archived,
    p_reason: nullableText(parsed.data.reason),
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '更新定制产品状态失败') }

  const product = firstRpcRow<BusinessCustomProduct>(data)
  if (!product) return { ok: false, error: '数据库未返回定制产品信息' }

  revalidateBusinessOrders()
  return { ok: true, product }
}

export async function deleteBusinessCustomProduct(
  customProductId: string,
): Promise<BusinessCustomProductActionResult> {
  await requireApproved()
  if (!(await hasCurrentPermission('products.delete'))) {
    return { ok: false, error: '没有删除定制产品的权限' }
  }
  if (!customProductId) return { ok: false, error: '缺少定制产品' }

  const supabase = await createClient()
  const { error } = await supabase.rpc('delete_business_custom_product', {
    p_custom_product_id: customProductId,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '删除定制产品失败') }

  revalidateBusinessOrders()
  return { ok: true }
}

export async function listBusinessCustomProducts(): Promise<BusinessCustomProductListResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('list_business_custom_products')
  if (error) return { ok: false, error: businessOrderError(error.message, '读取定制产品失败') }

  return { ok: true, data: (data ?? []) as BusinessCustomProductListItem[] }
}

export async function listBusinessCustomProductsLibrary(
  rawFilters: unknown = {},
): Promise<BusinessCustomProductLibraryResult> {
  await requireApproved()
  const parsed = businessCustomProductLibraryFilterSchema.safeParse(rawFilters)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('list_business_custom_products_library', {
    p_search: nullableText(parsed.data.search),
    p_product_group_id: parsed.data.product_group_id ?? null,
    p_status: parsed.data.status,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '读取定制产品库失败') }

  return { ok: true, data: (data ?? []) as BusinessCustomProductLibraryItem[] }
}

export async function recordBusinessCustomerTransfer(
  rawInput: unknown,
): Promise<BusinessCustomerTransferActionResult> {
  await requireApproved()
  if (!(await hasCurrentPermission('orders.record_transfer'))) {
    return { ok: false, error: '当前账号没有登记转账权限' }
  }

  const parsed = businessCustomerTransferInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }
  const input = parsed.data

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('record_business_customer_transfer_v2', {
    p_customer_id: input.customer_id,
    p_order_id: input.order_id,
    p_currency: input.currency,
    p_amount: input.amount,
    p_exchange_rate_to_cny: input.exchange_rate_to_cny,
    p_received_at: new Date(input.received_at).toISOString(),
    p_payment_type: input.payment_type,
    p_proof_path: input.proof_path ?? null,
    p_notes: nullableText(input.notes),
    p_correction_reason: nullableText(input.correction_reason),
    p_idempotency_key: input.idempotency_key,
    p_allocations: allocationPayload(input.allocations),
    p_extra_proof_paths:
      input.extra_proof_paths && input.extra_proof_paths.length > 0
        ? input.extra_proof_paths
        : null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '登记客户转账失败') }

  const result = firstRpcRow<{
    transfer: BusinessCustomerTransfer
    allocations: BusinessOrderPaymentAllocation[]
  }>(data)
  if (!result?.transfer) return { ok: false, error: '数据库未返回客户转账信息' }

  revalidateBusinessOrderIds(input.allocations.map((allocation) => allocation.order_id))
  return { ok: true, transfer: result.transfer, allocations: result.allocations ?? [] }
}

export async function allocateBusinessCustomerTransfer(
  transferId: string,
  rawInput: unknown,
): Promise<BusinessCustomerTransferActionResult> {
  await requireApproved()
  if (!(await hasCurrentPermission('orders.record_transfer'))) {
    return { ok: false, error: '当前账号没有追加转账分摊权限' }
  }

  const parsed = businessCustomerTransferAllocationInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('allocate_business_customer_transfer', {
    p_transfer_id: transferId,
    p_allocations: allocationPayload(parsed.data.allocations),
    p_correction_reason: nullableText(parsed.data.correction_reason),
    p_idempotency_key: parsed.data.idempotency_key,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '追加转账分摊失败') }

  const result = firstRpcRow<{
    transfer_id: string
    allocations: BusinessOrderPaymentAllocation[]
  }>(data)
  if (!result) return { ok: false, error: '数据库未返回转账分摊信息' }

  revalidateBusinessOrderIds(parsed.data.allocations.map((allocation) => allocation.order_id))
  return { ok: true, allocations: result.allocations ?? [] }
}

export async function voidBusinessOrderPaymentAllocation(
  allocationId: string,
  reason: string,
): Promise<ActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '当前角色不能作废收款分摊' }
  }
  const parsedReason = businessOrderVoidReasonSchema.safeParse(reason)
  if (!parsedReason.success) return { ok: false, error: firstValidationError(parsedReason.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('void_business_order_payment_allocation', {
    p_allocation_id: allocationId,
    p_reason: parsedReason.data,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '作废收款分摊失败') }

  const allocation = firstRpcRow<BusinessOrderPaymentAllocation>(data)
  revalidateBusinessOrders(allocation?.order_id)
  return { ok: true }
}

export async function restoreBusinessOrderPaymentAllocation(
  allocationId: string,
): Promise<ActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '当前角色不能重新分摊收款' }
  }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('restore_business_order_payment_allocation', {
    p_allocation_id: allocationId,
    p_reason: null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '重新分摊失败') }

  const allocation = firstRpcRow<BusinessOrderPaymentAllocation>(data)
  revalidateBusinessOrders(allocation?.order_id)
  return { ok: true }
}

export async function voidBusinessCustomerTransfer(
  transferId: string,
  reason: string,
): Promise<ActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '当前角色不能作废客户转账' }
  }
  const parsedReason = businessOrderVoidReasonSchema.safeParse(reason)
  if (!parsedReason.success) return { ok: false, error: firstValidationError(parsedReason.error) }

  const supabase = await createClient()
  const { data: relatedAllocations } = await supabase
    .from('business_order_payment_allocations')
    .select('order_id')
    .eq('transfer_id', transferId)
    .is('voided_at', null)

  const { error } = await supabase.rpc('void_business_customer_transfer', {
    p_transfer_id: transferId,
    p_reason: parsedReason.data,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '作废客户转账失败') }

  revalidateBusinessOrderIds((relatedAllocations ?? []).map((item) => item.order_id as string))
  return { ok: true }
}

export async function setBusinessOrderCustomer(rawInput: unknown): Promise<BusinessOrderActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin', 'finance'].includes(profile.role)) {
    return { ok: false, error: '当前角色不能设置订单客户' }
  }
  const parsed = businessOrderCustomerInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('set_business_order_customer', {
    p_order_id: parsed.data.order_id,
    p_customer_id: parsed.data.customer_id,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '设置订单客户失败') }

  const order = parseRpcOrder(data)
  if (!order) return { ok: false, error: '数据库未返回订单信息' }
  revalidateBusinessOrders(order.id)
  revalidatePath('/customers')
  return { ok: true, ...order }
}

export async function createBusinessOrderShipment(
  orderId: string,
  rawInput: unknown,
): Promise<BusinessOrderShipmentActionResult> {
  const profile = await requireApproved()
  if (!await hasCurrentPermission('orders.ship')) {
    return { ok: false, error: '当前账号没有登记发货权限' }
  }

  const parsed = businessOrderShipmentInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('create_business_order_shipment_v2', {
    p_order_id: orderId,
    p_shipped_at: new Date(parsed.data.shipped_at).toISOString(),
    p_tracking_number: nullableText(parsed.data.tracking_number),
    p_notes: nullableText(parsed.data.notes),
    p_items: parsed.data.items,
    p_idempotency_key: parsed.data.idempotency_key,
    p_allow_overship: false,
    p_overship_reason: null,
    p_screenshot_path: parsed.data.screenshot_path ?? null,
    p_extra_screenshot_paths:
      parsed.data.extra_screenshot_paths && parsed.data.extra_screenshot_paths.length > 0
        ? parsed.data.extra_screenshot_paths
        : null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '创建发货批次失败') }

  const result = firstRpcRow<{
    shipment: BusinessOrderShipment
    items: BusinessOrderShipmentItem[]
  }>(data)
  if (!result?.shipment) {
    // 运输层偶发返回 200 空响应：批次可能已创建，回查本订单最新有效批次与请求逐项核对后视为成功。
    console.error('[shipment] create_business_order_shipment_v2 未返回批次数据', {
      orderId,
      dataKind: data === null ? 'null' : Array.isArray(data) ? `array:${data.length}` : typeof data,
    })
    const { data: latestRows } = await supabase
      .from('business_order_shipments')
      .select('*, items:business_order_shipment_items(*)')
      .eq('order_id', orderId)
      .is('voided_at', null)
      .order('created_at', { ascending: false })
      .limit(1)
    const latest = (latestRows?.[0] ?? null) as
      | (BusinessOrderShipment & { items?: BusinessOrderShipmentItem[] })
      | null
    const requested = [...parsed.data.items].sort((a, b) =>
      a.order_item_id.localeCompare(b.order_item_id),
    )
    const found = [...(latest?.items ?? [])].sort((a, b) =>
      a.order_item_id.localeCompare(b.order_item_id),
    )
    const payloadMatches =
      latest !== null &&
      latest.created_by === profile.id &&
      Date.now() - new Date(latest.created_at).getTime() <= 10 * 60 * 1000 &&
      Math.abs(
        new Date(latest.shipped_at).getTime() - new Date(parsed.data.shipped_at).getTime(),
      ) <= 60 * 1000 &&
      (latest.tracking_number ?? '') === (parsed.data.tracking_number ?? '') &&
      requested.length === found.length &&
      requested.every(
        (item, index) =>
          item.order_item_id === found[index].order_item_id &&
          Math.abs(item.quantity - found[index].quantity) < 0.0001,
      )
    if (payloadMatches && latest) {
      const { items: recoveredItems, ...shipment } = latest
      revalidateBusinessOrders(orderId)
      return { ok: true, shipment, items: recoveredItems ?? [] }
    }
    return {
      ok: false,
      error:
        '发货结果未返回，无法确认是否已创建发货批次；请先刷新页面核对，确认未发货后再重试，避免重复发货',
    }
  }

  revalidateBusinessOrders(orderId)
  return { ok: true, shipment: result.shipment, items: result.items ?? [] }
}

export interface BulkShipBusinessOrdersResult extends ActionResult {
  shippedCount?: number
  skippedCount?: number
}

export async function bulkShipBusinessOrders(
  orderIds: string[],
  shippedAt: string,
): Promise<BulkShipBusinessOrdersResult> {
  await requireApproved()
  if (!await hasCurrentPermission('orders.ship')) {
    return { ok: false, error: '当前账号没有登记发货权限' }
  }

  const validIds = orderIds.filter((id) => z.string().uuid().safeParse(id).success)
  if (validIds.length === 0) return { ok: false, error: '请选择有效订单' }

  const parsedShippedAt = new Date(shippedAt)
  if (Number.isNaN(parsedShippedAt.getTime())) return { ok: false, error: '请选择有效发货时间' }

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('business_orders')
    .select(
      `*, business_order_items(*), business_order_shipments(*, business_order_shipment_items(*)), business_order_returns(*, business_order_return_items(*))`,
    )
    .in('id', validIds)
    .eq('status', 'approved')
    .is('closed_at', null)
    .is('voided_at', null)

  if (error) return { ok: false, error: `读取订单失败：${error.message}` }

  const orderMap = new Map(
    ((data ?? []) as unknown as BusinessDailyLedgerOrder[]).map((order) => [order.id, order]),
  )
  const orders = validIds
    .map((id) => orderMap.get(id))
    .filter((order): order is BusinessDailyLedgerOrder => Boolean(order))

  let shippedCount = 0
  let skippedCount = 0
  const errors: string[] = []

  for (const order of orders) {
    const items = order.business_order_items ?? []
    const shipmentItems = items
      .map((item): { order_item_id: string; quantity: number } => ({
        order_item_id: item.id,
        quantity: getBusinessOrderItemRemainingQuantity(order, item),
      }))
      .filter((item) => item.quantity > 0)

    if (shipmentItems.length === 0) {
      skippedCount += 1
      continue
    }

    const { error: shipError } = await supabase.rpc('create_business_order_shipment', {
      p_order_id: order.id,
      p_shipped_at: parsedShippedAt.toISOString(),
      p_tracking_number: null,
      p_notes: null,
      p_items: shipmentItems,
      p_idempotency_key: crypto.randomUUID(),
    })

    if (shipError) {
      errors.push(`${order.order_number}: ${businessOrderError(shipError.message, '发货失败')}`)
      continue
    }
    shippedCount += 1
  }

  revalidateBusinessOrderIds(orders.map((order) => order.id))
  if (errors.length > 0) return { ok: false, error: errors.join('；') }
  return { ok: true, shippedCount, skippedCount }
}

/**
 * 个人标记/取消标记每日订单。标记按账号隔离（business_order_marks 的 RLS
 * 只允许本人读写，并限制为可查看的订单），不修改订单本身与任何金额口径。
 */
export async function setBusinessOrderMarks(
  orderIds: string[],
  marked: boolean,
): Promise<ActionResult> {
  const profile = await requireApproved()
  const validIds = [...new Set(orderIds.filter((id) => z.string().uuid().safeParse(id).success))]
  if (validIds.length === 0) return { ok: false, error: '请选择有效订单' }
  if (validIds.length > 500) return { ok: false, error: '一次最多标记 500 个订单' }

  const supabase = await createClient()
  if (marked) {
    const { error } = await supabase
      .from('business_order_marks')
      .upsert(
        validIds.map((orderId) => ({ order_id: orderId, user_id: profile.id })),
        { onConflict: 'order_id,user_id', ignoreDuplicates: true },
      )
    if (error) return { ok: false, error: businessOrderError(error.message, '标记订单失败') }
  } else {
    const { error } = await supabase
      .from('business_order_marks')
      .delete()
      .eq('user_id', profile.id)
      .in('order_id', validIds)
      .select('order_id')
    if (error) return { ok: false, error: businessOrderError(error.message, '取消标记失败') }
  }

  revalidatePath('/finance/daily-orders')
  return { ok: true }
}

/**
 * 个人标记/取消标记成本页订单。独立于台账标记（business_order_marks），
 * 存 business_order_cost_marks，两个页面的标记互不影响。
 */
export async function setBusinessOrderCostMarks(
  orderIds: string[],
  marked: boolean,
): Promise<ActionResult> {
  const profile = await requireApproved()
  const validIds = [...new Set(orderIds.filter((id) => z.string().uuid().safeParse(id).success))]
  if (validIds.length === 0) return { ok: false, error: '请选择有效订单' }
  if (validIds.length > 500) return { ok: false, error: '一次最多标记 500 个订单' }

  const supabase = await createClient()
  if (marked) {
    const { error } = await supabase
      .from('business_order_cost_marks')
      .upsert(
        validIds.map((orderId) => ({ order_id: orderId, user_id: profile.id })),
        { onConflict: 'order_id,user_id', ignoreDuplicates: true },
      )
    if (error) return { ok: false, error: businessOrderError(error.message, '标记订单失败') }
  } else {
    const { error } = await supabase
      .from('business_order_cost_marks')
      .delete()
      .eq('user_id', profile.id)
      .in('order_id', validIds)
      .select('order_id')
    if (error) return { ok: false, error: businessOrderError(error.message, '取消标记失败') }
  }

  revalidatePath('/finance/costs')
  return { ok: true }
}

export async function voidBusinessOrderShipment(
  shipmentId: string,
  reason: string,
): Promise<ActionResult> {
  await requireApproved()
  if (!await hasCurrentPermission('orders.ship')) {
    return { ok: false, error: '当前账号没有登记发货权限' }
  }
  const parsedReason = businessOrderVoidReasonSchema.safeParse(reason)
  if (!parsedReason.success) return { ok: false, error: firstValidationError(parsedReason.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('void_business_order_shipment', {
    p_shipment_id: shipmentId,
    p_reason: parsedReason.data,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '作废发货批次失败') }

  const shipment = firstRpcRow<BusinessOrderShipment>(data)
  revalidateBusinessOrders(shipment?.order_id)
  return { ok: true }
}

export async function createBusinessOrderReturn(
  orderId: string,
  rawInput: unknown,
): Promise<BusinessOrderReturnActionResult> {
  await requireFinanceAccess()
  const parsedOrderId = z.string().uuid('请选择有效订单').safeParse(orderId)
  if (!parsedOrderId.success) return { ok: false, error: firstValidationError(parsedOrderId.error) }

  const parsed = businessOrderReturnInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }
  const input = parsed.data

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('create_business_order_return', {
    p_order_id: parsedOrderId.data,
    p_returned_at: new Date(input.returned_at).toISOString(),
    p_notes: nullableText(input.notes),
    p_items: input.items,
    p_idempotency_key: input.idempotency_key,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '登记退货失败') }

  const result = firstRpcRow<{
    return: BusinessOrderReturn
    items: BusinessOrderReturnItem[]
  }>(data)
  if (!result?.return) return { ok: false, error: '数据库未返回退货记录' }

  revalidateBusinessOrders(parsedOrderId.data)
  return { ok: true, return: result.return, items: result.items ?? [] }
}

export async function voidBusinessOrderReturn(
  returnId: string,
  reason: string,
): Promise<ActionResult> {
  await requireFinanceAccess()
  const parsed = businessOrderReturnVoidInputSchema.safeParse({ return_id: returnId, reason })
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('void_business_order_return', {
    p_return_id: parsed.data.return_id,
    p_reason: parsed.data.reason,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '作废退货失败') }

  const orderReturn = firstRpcRow<BusinessOrderReturn>(data)
  revalidateBusinessOrders(orderReturn?.order_id)
  return { ok: true }
}

export async function getBusinessCustomerPrepayment(
  customerId: string,
): Promise<BusinessCustomerPrepaymentResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_customer_prepayment', {
    p_customer_id: customerId,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '读取客户预收余额失败') }

  return { ok: true, data: (data ?? []) as BusinessCustomerPrepayment[] }
}

export async function getBusinessOrderSettlementSummary(
  orderId: string,
): Promise<BusinessOrderSettlementSummaryResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_order_settlement_summary', {
    p_order_id: orderId,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '读取订单结算汇总失败') }

  const summary = firstRpcRow<BusinessOrderSettlementSummary>(data)
  if (!summary) return { ok: false, error: '订单结算汇总不存在' }
  return { ok: true, data: summary }
}

export async function getBusinessOrderEditConstraints(
  orderId: string,
): Promise<BusinessOrderEditConstraintsResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_order_edit_constraints', {
    p_order_id: orderId,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '读取订单编辑约束失败') }

  const constraints = firstRpcRow<BusinessOrderEditConstraints>(data)
  if (!constraints) return { ok: false, error: '订单编辑约束不存在' }
  return { ok: true, data: constraints }
}

export interface BusinessPerformanceFilters {
  dateFrom?: string
  dateTo?: string
  receivedFrom?: string
  receivedTo?: string
  createdFrom?: string
  createdTo?: string
  salespersonIds?: string[]
  shopIds?: string[]
  shopGroupIds?: string[]
  productGroupIds?: string[]
  shippingCategories?: DailyOrderShippingCategory[]
}

export async function getBusinessPerformanceSummary(
  filters: BusinessPerformanceFilters,
): Promise<BusinessPerformanceSummaryResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_performance_summary', {
    p_date_from: filters.dateFrom ?? null,
    p_date_to: filters.dateTo ?? null,
    p_received_from: filters.receivedFrom ?? null,
    p_received_to: filters.receivedTo ?? null,
    p_created_from: filters.createdFrom ?? null,
    p_created_to: filters.createdTo ?? null,
    p_salesperson_ids: filters.salespersonIds ?? null,
    p_shop_ids: filters.shopIds ?? null,
    p_shop_group_ids: filters.shopGroupIds ?? null,
    p_product_group_ids: filters.productGroupIds ?? null,
    p_shipping_categories: filters.shippingCategories ?? null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '读取业绩汇总失败') }

  const summary = firstRpcRow<BusinessPerformanceSummary>(data)
  if (!summary) return { ok: false, error: '业绩汇总不存在' }
  return { ok: true, data: summary }
}

export async function getBusinessPerformanceByProduct(
  sourceType: BusinessPerformanceProductSource,
  filters: BusinessPerformanceFilters,
): Promise<{ ok: boolean; data?: BusinessPerformanceProductRow[]; error?: string }> {
  await requireFinanceAccess()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_performance_by_product', {
    p_source_type: sourceType,
    p_date_from: filters.dateFrom ?? null,
    p_date_to: filters.dateTo ?? null,
    p_received_from: filters.receivedFrom ?? null,
    p_received_to: filters.receivedTo ?? null,
    p_created_from: filters.createdFrom ?? null,
    p_created_to: filters.createdTo ?? null,
    p_salesperson_ids: filters.salespersonIds ?? null,
    p_shop_ids: filters.shopIds ?? null,
    p_shop_group_ids: filters.shopGroupIds ?? null,
    p_product_group_ids: filters.productGroupIds ?? null,
    p_shipping_categories: filters.shippingCategories ?? null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '读取产品业绩失败') }

  const sensitiveFields = await getCurrentSensitiveFields()
  const canViewCost = sensitiveFields.cost === true
  const canViewProfit = sensitiveFields.profit === true
  return {
    ok: true,
    data: ((data ?? []) as BusinessPerformanceProductRow[]).map((row) => ({
      ...row,
      sales_quantity: Number(row.sales_quantity),
      sales_amount_cny: Number(row.sales_amount_cny),
      sales_amount_usd: Number(row.sales_amount_usd),
      settled_sales_amount_cny: Number(row.settled_sales_amount_cny),
      settled_quantity: Number(row.settled_quantity),
      settled_product_cost_cny: canViewCost ? Number(row.settled_product_cost_cny) : null,
      settled_product_profit_cny: canViewProfit ? Number(row.settled_product_profit_cny) : null,
      unsettled_line_count: Number(row.unsettled_line_count),
      missing_exchange_rate_line_count: Number(row.missing_exchange_rate_line_count),
    })),
  }
}

export async function getBusinessPerformanceMultiDimension(
  dimensions: [BusinessPerformanceDimension, BusinessPerformanceDimension | null, BusinessPerformanceDimension | null],
  filters: BusinessPerformanceFilters,
): Promise<BusinessPerformanceMultiDimensionResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_performance_multi_dimension', {
    p_dimension_1: dimensions[0],
    p_dimension_2: dimensions[1],
    p_dimension_3: dimensions[2],
    p_date_from: filters.dateFrom ?? null,
    p_date_to: filters.dateTo ?? null,
    p_received_from: filters.receivedFrom ?? null,
    p_received_to: filters.receivedTo ?? null,
    p_created_from: filters.createdFrom ?? null,
    p_created_to: filters.createdTo ?? null,
    p_salesperson_ids: filters.salespersonIds ?? null,
    p_shop_ids: filters.shopIds ?? null,
    p_shop_group_ids: filters.shopGroupIds ?? null,
    p_product_group_ids: filters.productGroupIds ?? null,
    p_shipping_categories: filters.shippingCategories ?? null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '读取多维销售总览失败') }

  return {
    ok: true,
    data: ((data ?? []) as BusinessPerformanceMultiDimensionRow[]).map((row) => ({
      ...row,
      order_count: Number(row.order_count),
      sales_quantity: Number(row.sales_quantity),
      sales_amount_cny: Number(row.sales_amount_cny),
      sales_amount_usd: Number(row.sales_amount_usd),
    })),
  }
}

const CUSTOMER_COHORT_CURRENCIES = ['CNY', 'USD'] as const

export async function getBusinessPerformanceCustomerCohorts(
  filters: BusinessPerformanceFilters,
): Promise<{ ok: boolean; data?: BusinessPerformanceCustomerCohortRow[]; error?: string }> {
  await requireApproved()
  const supabase = await createClient()

  const numericKeys = [
    'new_customer_count',
    'new_order_count',
    'new_amount_cny',
    'new_amount_usd',
    'new_amount_cny_equivalent',
    'old_customer_count',
    'old_order_count',
    'old_amount_cny',
    'old_amount_usd',
    'old_amount_cny_equivalent',
    'unbound_order_count',
    'unbound_amount_cny',
    'unbound_amount_usd',
    'unbound_amount_cny_equivalent',
    'first_year_amount_cny',
    'first_year_amount_usd',
    'one_two_year_amount_cny',
    'one_two_year_amount_usd',
    'two_plus_year_amount_cny',
    'two_plus_year_amount_usd',
    'active_customer_count',
    'prior_active_customer_count',
    'retained_customer_count',
  ] as const
  type NumericKey = (typeof numericKeys)[number]
  type NumericRecord = Record<NumericKey, number>
  type RawCohortRow = Omit<BusinessPerformanceCustomerCohortRow, 'currency' | NumericKey> &
    Record<NumericKey, number | string>

  // 1688（CNY）与外贸（USD）分开统计：分别按币种调用同一 RPC，
  // 客户首单、新老客判定、客户数、订单数与金额都在各自币种内独立计算。
  const results = await Promise.all(
    CUSTOMER_COHORT_CURRENCIES.map(async (currency) => {
      const { data, error } = await supabase.rpc('get_business_performance_customer_cohorts', {
        p_date_from: filters.dateFrom ?? null,
        p_date_to: filters.dateTo ?? null,
        p_received_from: filters.receivedFrom ?? null,
        p_received_to: filters.receivedTo ?? null,
        p_created_from: filters.createdFrom ?? null,
        p_created_to: filters.createdTo ?? null,
        p_salesperson_ids: filters.salespersonIds ?? null,
        p_shop_ids: filters.shopIds ?? null,
        p_shop_group_ids: filters.shopGroupIds ?? null,
        p_product_group_ids: filters.productGroupIds ?? null,
        p_shipping_categories: filters.shippingCategories ?? null,
        p_currency: currency,
      })
      if (error) {
        return {
          error: businessOrderError(error.message, '读取新老客户成交失败'),
          data: null as BusinessPerformanceCustomerCohortRow[] | null,
        }
      }
      const rows = ((data ?? []) as RawCohortRow[]).map((row) => {
        const numeric = Object.fromEntries(
          numericKeys.map((key) => [key, Number(row[key] ?? 0)]),
        ) as NumericRecord
        return { ...row, currency, ...numeric }
      })
      return { error: null as string | null, data: rows }
    }),
  )

  const failed = results.find((result) => result.error)
  if (failed) return { ok: false, error: failed.error || '读取新老客户成交失败' }

  return {
    ok: true,
    data: results.flatMap((result) => result.data ?? []),
  }
}

export async function getBusinessPerformanceNewCustomerFirstYear(
  filters: BusinessPerformanceFilters,
  window: { from: string; to: string },
): Promise<{
  ok: boolean
  data?: BusinessPerformanceNewCustomerFirstYearRow[]
  error?: string
}> {
  await requireApproved()
  const supabase = await createClient()

  const numericKeys = [
    'customer_count',
    'first_order_count',
    'first_order_amount_cny',
    'first_order_amount_usd',
    'follow_up_order_count',
    'follow_up_amount_cny',
    'follow_up_amount_usd',
    'first_year_order_count',
    'first_year_amount_cny',
    'first_year_amount_usd',
  ] as const
  type NumericKey = (typeof numericKeys)[number]
  type NumericRecord = Record<NumericKey, number>
  type RawFirstYearRow = Omit<BusinessPerformanceNewCustomerFirstYearRow, 'currency' | NumericKey> &
    Record<NumericKey, number | string>

  const results = await Promise.all(
    CUSTOMER_COHORT_CURRENCIES.map(async (currency) => {
      const { data, error } = await supabase.rpc('get_business_performance_new_customer_first_year', {
        p_window_from: window.from,
        p_window_to: window.to,
        p_salesperson_ids: filters.salespersonIds ?? null,
        p_shop_ids: filters.shopIds ?? null,
        p_shop_group_ids: filters.shopGroupIds ?? null,
        p_product_group_ids: filters.productGroupIds ?? null,
        p_shipping_categories: filters.shippingCategories ?? null,
        p_currency: currency,
      })
      if (error) {
        return {
          error: businessOrderError(error.message, '读取新客户首年成交失败'),
          data: null as BusinessPerformanceNewCustomerFirstYearRow[] | null,
        }
      }
      const rows = ((data ?? []) as RawFirstYearRow[]).map((row) => {
        const numeric = Object.fromEntries(
          numericKeys.map((key) => [key, Number(row[key] ?? 0)]),
        ) as NumericRecord
        return { ...row, currency, ...numeric }
      })
      return { error: null as string | null, data: rows }
    }),
  )

  const failed = results.find((result) => result.error)
  if (failed) return { ok: false, error: failed.error || '读取新客户首年成交失败' }

  return {
    ok: true,
    data: results.flatMap((result) => result.data ?? []),
  }
}

export async function getBusinessPerformanceShopGroups(): Promise<BusinessPerformanceShopGroupsResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_performance_shop_groups')
  if (error) return { ok: false, error: businessOrderError(error.message, '读取店铺分组失败') }
  return { ok: true, data: (data ?? []) as BusinessPerformanceShopGroup[] }
}

export async function getBusinessPerformanceMonthlyOverview(
  filters: BusinessPerformanceFilters,
  range: { from: string; to: string },
): Promise<BusinessPerformanceMonthlyOverviewResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_performance_monthly_overview', {
    p_date_from: range.from,
    p_date_to: range.to,
    p_salesperson_ids: filters.salespersonIds ?? null,
    p_shop_group_ids: filters.shopGroupIds ?? null,
  })
  if (error) {
    return { ok: false, error: businessOrderError(error.message, '读取年度每月业绩失败') }
  }
  return {
    ok: true,
    data: ((data ?? []) as Array<
      BusinessPerformanceMonthlyOverviewRow & {
        order_count: number | string
        order_total_amount: number | string
        received_amount: number | string
      }
    >).map((row) => ({
      ...row,
      order_count: Number(row.order_count ?? 0),
      order_total_amount: Number(row.order_total_amount ?? 0),
      received_amount: Number(row.received_amount ?? 0),
    })),
  }
}

export async function getBusinessPerformanceByGroup(
  groupBy: BusinessPerformanceGroupBy,
  filters: BusinessPerformanceFilters,
): Promise<BusinessPerformanceGroupResult> {
  await requireApproved()
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_business_performance_by_group', {
    p_group_by: groupBy,
    p_date_from: filters.dateFrom ?? null,
    p_date_to: filters.dateTo ?? null,
    p_received_from: filters.receivedFrom ?? null,
    p_received_to: filters.receivedTo ?? null,
    p_created_from: filters.createdFrom ?? null,
    p_created_to: filters.createdTo ?? null,
    p_salesperson_ids: filters.salespersonIds ?? null,
    p_shop_ids: filters.shopIds ?? null,
    p_shop_group_ids: filters.shopGroupIds ?? null,
    p_product_group_ids: filters.productGroupIds ?? null,
    p_shipping_categories: filters.shippingCategories ?? null,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '读取业绩分组失败') }

  return { ok: true, data: (data ?? []) as BusinessPerformanceGroupRow[] }
}

export async function getBusinessOrderPaymentProofUrl(
  allocationId: string,
): Promise<{ url?: string; error?: string }> {
  await requireApproved()
  const supabase = await createClient()
  const { data: allocation, error: allocationError } = await supabase
    .from('business_order_payment_allocations')
    .select('transfer_id')
    .eq('id', allocationId)
    .single()

  if (allocationError || !allocation?.transfer_id) {
    return { error: '收款分摊不存在或无权查看' }
  }

  const { data: transfer, error: transferError } = await supabase
    .from('business_customer_transfers')
    .select('proof_path, extra_proof_paths')
    .eq('id', allocation.transfer_id)
    .single()

  const proofPath =
    transfer?.proof_path ??
    (transfer?.extra_proof_paths as string[] | null | undefined)?.find(
      (path) => Boolean(path),
    ) ??
    null
  if (transferError || !proofPath) {
    return { error: '收款凭证不存在或无权查看' }
  }

  const admin = createAdminClient()
  const { data: signed, error: signError } = await admin.storage
    .from('business-payment-proofs')
    .createSignedUrl(proofPath, 60 * 10)
  if (signError) return { error: '生成收款凭证链接失败' }

  return { url: signed.signedUrl }
}

export async function closeBusinessOrderSpecial(
  orderId: string,
  expectedVersion: number,
  reason: string,
): Promise<BusinessOrderActionResult> {
  await requireAdmin()
  const parsed = businessOrderSpecialCloseInputSchema.safeParse({
    order_id: orderId,
    reason,
    expected_version: expectedVersion,
  })
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('close_business_order_special', {
    p_order_id: parsed.data.order_id,
    p_reason: parsed.data.reason,
    p_expected_version: parsed.data.expected_version,
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '特殊关闭订单失败') }

  const order = parseRpcOrder(data)
  if (!order) return { ok: false, error: '数据库未返回关闭后的订单信息' }
  revalidateBusinessOrders(order.id)
  return { ok: true, ...order }
}

export async function voidBusinessOrder(
  orderId: string,
  expectedVersion: number,
  reason: string,
  idempotencyKey: string,
): Promise<BusinessOrderActionResult> {
  if (!(await hasCurrentPermission('orders.void'))) {
    return { ok: false, error: '当前账号没有作废订单权限' }
  }
  const parsed = businessOrderVoidInputSchema.safeParse({
    order_id: orderId,
    expected_version: expectedVersion,
    reason,
    idempotency_key: idempotencyKey,
  })
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const rpcArgs = {
    p_order_id: parsed.data.order_id,
    p_expected_version: parsed.data.expected_version,
    p_reason: parsed.data.reason,
    p_idempotency_key: parsed.data.idempotency_key,
  }
  const { data, error } = await supabase.rpc('void_business_order', rpcArgs)
  if (error) {
    if (approvalRequiredKey(error.message)) {
      const approval = await submitApprovalForOrder(
        supabase,
        'void_order',
        parsed.data.order_id,
        rpcArgs,
        '作废订单',
      )
      if (!approval.ok) return { ok: false, error: approval.error }
      return { ok: true, pendingApproval: approval.pendingApproval }
    }
    return { ok: false, error: businessOrderError(error.message, '作废订单失败') }
  }

  const order = parseRpcOrder(data)
  if (!order) return { ok: false, error: '数据库未返回作废后的订单信息' }
  revalidateBusinessOrders(order.id)
  return { ok: true, ...order }
}

async function transitionBusinessOrder(
  id: string,
  target: BusinessOrderStatus,
  note: string,
): Promise<ActionResult> {
  const parsedNote = businessOrderReasonSchema.safeParse(note)
  if (!parsedNote.success) return { ok: false, error: firstValidationError(parsedNote.error) }

  const supabase = await createClient()
  const { error } = await supabase.rpc('transition_business_order', {
    p_order_id: id,
    p_target: target,
    p_note: nullableText(parsedNote.data),
  })
  if (error) return { ok: false, error: businessOrderError(error.message, '订单状态更新失败') }

  revalidateBusinessOrders(id)
  return { ok: true }
}

export async function submitBusinessOrder(id: string, note = ''): Promise<ActionResult> {
  const profile = await requireApproved()
  if (!['sales', 'supervisor', 'admin'].includes(profile.role)) {
    return { ok: false, error: '仅业务员、业务主管或管理员可以提交订单' }
  }
  return transitionBusinessOrder(id, 'submitted', note)
}

export async function approveBusinessOrder(id: string, note = ''): Promise<ActionResult> {
  await requireApproved()
  return transitionBusinessOrder(id, 'approved', note)
}

export async function rejectBusinessOrder(id: string, note: string): Promise<ActionResult> {
  await requireApproved()
  if (!note.trim()) return { ok: false, error: '驳回时必须填写原因' }
  return transitionBusinessOrder(id, 'rejected', note)
}

export async function saveBusinessOrderFinance(
  id: string,
  rawInput: unknown,
): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  if (profile.role !== 'finance') {
    return { ok: false, error: '仅财务可以填写订单核算信息' }
  }
  const parsed = businessOrderFinanceSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const { error } = await supabase.rpc('save_business_order_finance', {
    p_order_id: id,
    p_wage_amount_cny: parsed.data.wage_amount_cny,
    p_calculation_notes: parsed.data.calculation_notes,
    p_reason: nullableText(parsed.data.reason),
  })

  if (error) return { ok: false, error: businessOrderError(error.message, '保存财务核算失败') }
  revalidateBusinessOrders(id)
  return { ok: true }
}

export async function completeBusinessOrder(id: string, note = ''): Promise<ActionResult> {
  const profile = await requireFinanceAccess()
  if (profile.role !== 'finance') return { ok: false, error: '仅财务可以完成订单' }
  return transitionBusinessOrder(id, 'completed', note)
}

export interface BusinessOrderAppendCatalogResult extends ActionResult {
  data?: { products: Product[]; productGroups: ProductGroup[] }
}

export async function listBusinessOrderAppendCatalog(): Promise<BusinessOrderAppendCatalogResult> {
  await requireApproved()
  const supabase = await createClient()
  const [productsResult, groupsResult, financialsResult] = await Promise.all([
    supabase.from('products').select('*').order('name'),
    supabase.from('product_groups').select('*').order('sort_order'),
    supabase.from('product_financial_labels').select('product_id, financial_number, product_name'),
  ])
  if (productsResult.error) {
    return { ok: false, error: `读取产品列表失败：${productsResult.error.message}` }
  }
  if (groupsResult.error) {
    return { ok: false, error: `读取产品品类失败：${groupsResult.error.message}` }
  }
  const financials = (financialsResult.data ?? []) as ProductFinancialLabelView[]
  const financialByProductId = new Map(financials.map((item) => [item.product_id, item]))
  const products = ((productsResult.data ?? []) as Product[]).map((product) => ({
    ...product,
    financial_number: financialByProductId.get(product.id)?.financial_number ?? null,
    financial_product_name: financialByProductId.get(product.id)?.product_name ?? null,
  }))
  return {
    ok: true,
    data: {
      products,
      productGroups: (groupsResult.data ?? []) as ProductGroup[],
    },
  }
}

export async function appendBusinessOrderItems(rawInput: unknown): Promise<ActionResult> {
  await requireApproved()
  const parsed = businessOrderAppendItemsInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const rpcArgs = {
    p_order_id: parsed.data.order_id,
    p_expected_version: parsed.data.expected_version,
    p_items: parsed.data.items,
    p_reason_type: 'add_on',
    p_reason: nullableText(parsed.data.reason),
    p_idempotency_key: crypto.randomUUID(),
  }
  const { error } = await supabase.rpc('adjust_business_order_items', rpcArgs)
  if (error) {
    if (approvalRequiredKey(error.message)) {
      const approval = await submitApprovalForOrder(
        supabase,
        'item_adjust',
        parsed.data.order_id,
        rpcArgs,
        '追加产品',
      )
      if (!approval.ok) return { ok: false, error: approval.error }
      return { ok: true, pendingApproval: approval.pendingApproval }
    }
    return { ok: false, error: businessOrderError(error.message, '追加产品失败') }
  }
  revalidateBusinessOrders(parsed.data.order_id)
  return { ok: true }
}

export async function editBusinessOrderAppendedItem(rawInput: unknown): Promise<ActionResult> {
  await requireApproved()
  const parsed = businessOrderAppendItemEditInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const rpcArgs = {
    p_order_id: parsed.data.order_id,
    p_expected_version: parsed.data.expected_version,
    p_items: [
      {
        id: parsed.data.item_id,
        quantity: parsed.data.quantity,
        unit_price: parsed.data.unit_price,
        ...optionalDailyPayload(parsed.data),
      },
    ],
    p_reason_type: 'quantity_fix',
    p_reason: nullableText(parsed.data.reason),
    p_idempotency_key: crypto.randomUUID(),
  }
  const { error } = await supabase.rpc('adjust_business_order_items', rpcArgs)
  if (error) {
    if (approvalRequiredKey(error.message)) {
      const approval = await submitApprovalForOrder(
        supabase,
        'item_adjust',
        parsed.data.order_id,
        rpcArgs,
        '修改订单明细',
      )
      if (!approval.ok) return { ok: false, error: approval.error }
      return { ok: true, pendingApproval: approval.pendingApproval }
    }
    return { ok: false, error: businessOrderError(error.message, '修改追加明细失败') }
  }
  revalidateBusinessOrders(parsed.data.order_id)
  return { ok: true }
}

export async function deleteBusinessOrderAppendedItem(rawInput: unknown): Promise<ActionResult> {
  await requireApproved()
  const parsed = businessOrderAppendItemDeleteInputSchema.safeParse(rawInput)
  if (!parsed.success) return { ok: false, error: firstValidationError(parsed.error) }

  const supabase = await createClient()
  const rpcArgs = {
    p_order_id: parsed.data.order_id,
    p_expected_version: parsed.data.expected_version,
    p_items: [{ id: parsed.data.item_id, action: 'delete' }],
    p_reason_type: 'quantity_fix',
    p_reason: nullableText(parsed.data.reason),
    p_idempotency_key: crypto.randomUUID(),
  }
  const { error } = await supabase.rpc('adjust_business_order_items', rpcArgs)
  if (error) {
    if (approvalRequiredKey(error.message)) {
      const approval = await submitApprovalForOrder(
        supabase,
        'item_adjust',
        parsed.data.order_id,
        rpcArgs,
        '删除订单明细',
      )
      if (!approval.ok) return { ok: false, error: approval.error }
      return { ok: true, pendingApproval: approval.pendingApproval }
    }
    return { ok: false, error: businessOrderError(error.message, '删除追加明细失败') }
  }
  revalidateBusinessOrders(parsed.data.order_id)
  return { ok: true }
}

function optionalDailyPayload(
  data: Pick<
    BusinessOrderAppendItemEditInput,
    | 'daily_shipping_category'
    | 'product_received_amount'
    | 'product_received_overridden'
    | 'logistics_fee_amount'
    | 'sales_total_amount'
    | 'sales_total_overridden'
  >,
) {
  if (data.daily_shipping_category === undefined) return {}
  return {
    daily_shipping_category: data.daily_shipping_category,
    product_received_amount: data.product_received_amount,
    product_received_overridden: data.product_received_overridden,
    logistics_fee_amount: data.logistics_fee_amount,
    sales_total_amount: data.sales_total_amount,
    sales_total_overridden: data.sales_total_overridden,
  }
}
