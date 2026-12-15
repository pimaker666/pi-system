-- 0196 利润核算：产品提成以结清快照为准，空快照历史行按提成规则回退
--
-- 背景：0194 仍按「商品行覆盖提点 / 客户标记 / 发货分类默认值」实时套算产品提成，
-- 绕过了业务员提成方式（none / fixed / batch）、整批分摊金额、提成规则引擎以及
-- 财务结清时锁定的 commission_amount_snapshot，导致不提成的业务员仍被按分类默认
-- 3% 扣减利润，且已结清订单的提成与提成页快照不一致。
-- 新口径：
--   1. 已确认提成结清且 commission_amount_snapshot 非空：直接采用快照（原币金额），
--      按订单结清汇率折算人民币；同一商品行后续规则调整不再改写利润。
--   2. 结清快照为空的历史行：按提成页历史兼容口径回退计算——业务员级设置不追溯
--      历史空快照行；若有整批分摊金额（人民币）优先；店铺/分组为 batch 模式时无
--      分摊金额则为 0；否则按商品行覆盖提点，未覆盖时按业务线提成规则 priority
--      顺序匹配（客户标记 / 发货分类 / 定制订单数 / 客户第 N 单 / 客户年限）。
--   3. 未关联客户的行产品提成为 0，与提成页 commission_calculable 口径一致。
-- 说明：迁移自身幂等，可重复执行。

begin;

create or replace function public.get_business_order_profit_rows_filtered(
  p_period_from date default null,
  p_period_to date default null,
  p_salesperson_ids uuid[] default null,
  p_shop_ids uuid[] default null,
  p_product_group_ids uuid[] default null,
  p_shipping_categories text[] default null
)
returns table (
  order_id uuid,
  item_id uuid,
  profit_period date,
  order_date date,
  order_number text,
  external_order_number text,
  shop_name text,
  salesperson_name text,
  currency public.currency_code,
  product_name text,
  product_sku text,
  shipping_category text,
  quantity numeric,
  received_amount numeric,
  product_received_amount numeric,
  product_cost numeric,
  freight_cost numeric,
  commission_amount numeric,
  product_commission_amount numeric,
  freight_commission_amount numeric,
  fee_amount numeric,
  profit_amount numeric
)
language sql
security definer
set search_path = public
stable
as $$
  with latest_custom_groups as (
    select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
    from public.business_custom_product_versions v
    order by v.custom_product_id, v.version_no desc
  ), order_context as (
    select bo.id as order_id,
      bo.order_date, bo.order_number, bo.external_order_number,
      bo.customer_id, bo.shop_id, bo.shop_group_id, bo.shop_name_snapshot,
      coalesce(nullif(bo.salesperson_display_name_snapshot, ''), bo.salesperson_name_snapshot, '') as salesperson_name,
      bo.currency,
      case when bo.currency = 'USD' then fc.settlement_exchange_rate_to_cny else 1 end as fx,
      coalesce(bo.total_sales_amount, 0) as total_sales_amount,
      coalesce(bo.total_shipping_received_amount, 0) as total_shipping_received_amount,
      coalesce(fc.freight_cost, 0) as freight_cost,
      coalesce(fc.freight_commission_rate, 0) as freight_commission_rate,
      coalesce(bo.order_fee, fee.fee_amount, 0) as fee_amount,
      fcl.freight_commission_amount as clearance_freight_commission_amount
    from public.business_orders bo
    left join public.finance_business_order_commissions fc on fc.business_order_id = bo.id
    left join public.finance_business_order_profit_fees fee on fee.business_order_id = bo.id
    left join public.finance_business_order_commission_freight_clearances fcl
      on fcl.business_order_id = bo.id and fcl.status in ('pending', 'confirmed')
    where bo.voided_at is null
      and public.is_finance_or_admin()
      and (bo.currency <> 'USD' or coalesce(fc.settlement_exchange_rate_to_cny, 0) > 0)
      and (p_salesperson_ids is null or array_length(p_salesperson_ids, 1) is null
        or bo.salesperson_id = any (p_salesperson_ids))
      and (p_shop_ids is null or array_length(p_shop_ids, 1) is null
        or bo.shop_id = any (p_shop_ids))
  ), order_allocations as (
    select a.order_id,
      coalesce(sum(a.amount) filter (where a.voided_at is null and t.voided_at is null), 0) as received_allocations,
      coalesce(sum(a.amount) filter (where a.voided_at is null and t.voided_at is null and a.allocation_target = 'shipping'), 0) as shipping_allocations
    from public.business_order_payment_allocations a
    join order_context oc on oc.order_id = a.order_id
    left join public.business_customer_transfers t on t.id = a.transfer_id
    group by a.order_id
  ), item_allocations as (
    select a.order_id, a.order_item_id,
      coalesce(sum(a.amount), 0) as amount
    from public.business_order_payment_allocations a
    join order_context oc on oc.order_id = a.order_id
    left join public.business_customer_transfers t on t.id = a.transfer_id
    where a.voided_at is null and t.voided_at is null
      and a.allocation_target = 'item'
      and a.order_item_id is not null
    group by a.order_id, a.order_item_id
  ), weighted_items as (
    select i.id as item_id, i.order_id, i.sort_order, i.product_id,
      i.custom_product_id, i.custom_product_version_id,
      i.name_snapshot, i.sku_snapshot, i.daily_shipping_category, i.quantity,
      i.product_received_amount,
      coalesce(i.product_received_amount, i.line_amount, 0) + coalesce(ia.amount, 0) as weight
    from public.business_order_items i
    join order_context oc on oc.order_id = i.order_id
    left join item_allocations ia
      on ia.order_id = i.order_id and ia.order_item_id = i.id
  ), order_weights as (
    select order_id,
      sum(weight) as total_weight,
      sum(quantity) as total_quantity,
      count(*) as item_count
    from weighted_items
    group by order_id
  ), item_rows as (
    select wi.*,
      case
        when ow.total_weight <> 0 then wi.weight / ow.total_weight
        when ow.total_quantity <> 0 then wi.quantity / ow.total_quantity
        else 1::numeric / ow.item_count
      end as share,
      coalesce(p.group_id, cv.product_group_id, lcg.product_group_id) as product_group_id
    from weighted_items wi
    join order_weights ow on ow.order_id = wi.order_id
    left join public.products p on p.id = wi.product_id
    left join public.business_custom_product_versions cv on cv.id = wi.custom_product_version_id
    left join latest_custom_groups lcg on lcg.custom_product_id = wi.custom_product_id
  ), order_values as (
    select oc.*,
      lower(customer.tag_color) as customer_tag_color,
      oc.total_sales_amount - oc.total_shipping_received_amount
        + coalesce(oa.received_allocations, 0) - coalesce(oa.shipping_allocations, 0) as product_received_pre,
      oc.total_shipping_received_amount + coalesce(oa.shipping_allocations, 0) as freight_received_pre,
      coalesce(oc.clearance_freight_commission_amount,
        ((oc.total_shipping_received_amount + coalesce(oa.shipping_allocations, 0)) * oc.fx - oc.freight_cost)
          * oc.freight_commission_rate / 100) as freight_commission_total
    from order_context oc
    left join public.customers customer on customer.id = oc.customer_id
    left join order_allocations oa on oa.order_id = oc.order_id
  ), order_commit_modes as (
    select oc.order_id,
      case
        when coalesce(shop.commission_mode,
          case when grp.commission_mode = 'batch' then 'batch' else 'rule' end,
          'rule') = 'batch' then true
        else false
      end as legacy_batch_mode
    from order_context oc
    left join public.finance_daily_order_shops shop on shop.id = oc.shop_id
    left join public.finance_daily_order_shop_groups grp on grp.id = oc.shop_group_id
  ), order_rule_context as (
    select ctx.order_id, ctx.customer_order_index, ctx.tenure_months
    from public.get_business_order_commission_context(
      array(select oc.order_id from order_context oc)
    ) ctx
  ), customer_custom_counts as (
    select bo.customer_id, count(*)::integer as custom_order_count
    from public.business_orders bo
    where bo.customer_id in (
        select distinct oc.customer_id from order_context oc where oc.customer_id is not null
      )
      and bo.voided_at is null
      and bo.status in ('approved', 'completed')
      and bo.fulfillment_type = 'custom'
    group by bo.customer_id
  ), item_rule_matches as (
    select distinct on (ir.item_id)
      ir.item_id,
      r.product_commission_rate as rule_rate
    from item_rows ir
    join order_values ov on ov.order_id = ir.order_id
    left join order_rule_context orc on orc.order_id = ir.order_id
    left join customer_custom_counts cc on cc.customer_id = ov.customer_id
    join public.finance_commission_rules r
      on r.line = 'business' and r.enabled
    where ov.customer_id is not null
      and (r.tag_color is null or r.tag_color = ov.customer_tag_color)
      and (r.shipping_category is null or r.shipping_category = ir.daily_shipping_category::text)
      and (r.custom_order_count_max is null
        or (ov.customer_id is not null
          and coalesce(cc.custom_order_count, 0) <= r.custom_order_count_max))
      and (r.order_index_max is null
        or (orc.customer_order_index is not null
          and orc.customer_order_index <= r.order_index_max))
      and (r.tenure_months_max is null
        or (orc.tenure_months is not null
          and orc.tenure_months <= r.tenure_months_max))
    order by ir.item_id, r.priority asc, r.created_at asc, r.id asc
  ), calculated as (
    select
      ir.order_id,
      ir.item_id,
      greatest(s.period, c.period) as profit_period,
      ov.order_date,
      ov.order_number,
      ov.external_order_number,
      ov.shop_name_snapshot as shop_name,
      ov.salesperson_name,
      ir.name_snapshot as product_name,
      ir.sku_snapshot as product_sku,
      ir.daily_shipping_category::text as shipping_category,
      ir.quantity,
      ir.product_group_id,
      (ov.product_received_pre + ov.freight_received_pre) * ov.fx * ir.share as received_amount,
      ov.product_received_pre * ov.fx * ir.share as product_received_amount,
      coalesce(s.unit_cost * s.quantity, 0) as product_cost,
      ov.freight_cost * ir.share as freight_cost,
      case
        when c.commission_amount_snapshot is not null
          then c.commission_amount_snapshot * ov.fx
        when ic.commission_amount is not null
          then ic.commission_amount
        when ocm.legacy_batch_mode
          then 0
        when ov.customer_id is null
          then 0
        when ic.commission_rate is not null
          then round(coalesce(ir.product_received_amount, 0) * ic.commission_rate / 100, 4) * ov.fx
        when rm.rule_rate is not null
          then round(coalesce(ir.product_received_amount, 0) * rm.rule_rate / 100, 4) * ov.fx
        else 0
      end as product_commission_amount,
      ov.freight_commission_total * ir.share as freight_commission_amount,
      ov.fee_amount * ov.fx * ir.share as fee_amount,
      ir.sort_order
    from item_rows ir
    join order_values ov on ov.order_id = ir.order_id
    join public.finance_business_order_item_settlements s on s.business_order_item_id = ir.item_id
    join public.finance_business_order_item_commission_clearances c
      on c.business_order_item_id = ir.item_id and c.status = 'confirmed'
    left join public.finance_business_order_item_commissions ic on ic.business_order_item_id = ir.item_id
    left join order_commit_modes ocm on ocm.order_id = ir.order_id
    left join item_rule_matches rm on rm.item_id = ir.item_id
  )
  select calc.order_id, calc.item_id, calc.profit_period, calc.order_date,
    calc.order_number, calc.external_order_number, calc.shop_name, calc.salesperson_name,
    'CNY'::public.currency_code,
    calc.product_name, calc.product_sku, calc.shipping_category, calc.quantity,
    calc.received_amount, calc.product_received_amount, calc.product_cost, calc.freight_cost,
    calc.product_commission_amount + calc.freight_commission_amount,
    calc.product_commission_amount, calc.freight_commission_amount,
    calc.fee_amount,
    calc.received_amount - calc.product_cost - calc.freight_cost
      - calc.product_commission_amount - calc.freight_commission_amount - calc.fee_amount
  from calculated calc
  where (p_period_from is null or calc.profit_period >= p_period_from)
    and (p_period_to is null or calc.profit_period <= p_period_to)
    and (p_product_group_ids is null or array_length(p_product_group_ids, 1) is null
      or calc.product_group_id = any (p_product_group_ids))
    and (p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
      or calc.shipping_category = any (p_shipping_categories))
  order by calc.profit_period desc, calc.order_date desc, calc.order_id desc,
    calc.sort_order asc, calc.item_id asc;
$$;

revoke all on function public.get_business_order_profit_rows_filtered(date, date, uuid[], uuid[], uuid[], text[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_order_profit_rows_filtered(date, date, uuid[], uuid[], uuid[], text[])
  to authenticated, service_role;

commit;
