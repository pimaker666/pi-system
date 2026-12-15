-- 0194 利润核算：按已双结清商品行独立进入，订单级金额按商品行实收权重分摊
--
-- 背景：同一订单的现货与定制商品行可能分月结算/结清，旧口径要求整单所有商品行
-- 都已双结清才进入利润核算，导致已结清的现货行也无法体现。
-- 新口径：
--   1. 逐商品行判断：商品行存在成本结清记录 + 确认状态的提成结清记录即进入核算；
--      归属月份取该商品行两者中较晚的月份。
--   2. 订单级金额（产品实收、运费实收、运费成本、运费提成、手续费）按订单内
--      全部商品行的实收权重（静态产品实收/行金额 + 有效产品行分摊）分摊；
--      全部商品行都双结清时，各行合计与原整单口径一致。
--   3. 产品提成仍按商品行原始口径计算（行实收静态值 × 提成率 × 结清汇率）；
--      产品成本取该商品行结清单价 × 数量。
--   4. 返回字段新增 item_id / 商品 / 分类 / 数量，返回类型变化，需先删除旧签名。
-- 说明：迁移自身幂等，可重复执行。

begin;

drop function if exists public.get_business_order_profit_rows_filtered(date, date, uuid[], uuid[], uuid[], text[]);
drop function if exists public.get_business_order_profit_rows(date, uuid[], uuid[]);

create function public.get_business_order_profit_rows_filtered(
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
      bo.customer_id, bo.shop_name_snapshot,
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
      oc.total_sales_amount - oc.total_shipping_received_amount
        + coalesce(oa.received_allocations, 0) - coalesce(oa.shipping_allocations, 0) as product_received_pre,
      oc.total_shipping_received_amount + coalesce(oa.shipping_allocations, 0) as freight_received_pre,
      coalesce(oc.clearance_freight_commission_amount,
        ((oc.total_shipping_received_amount + coalesce(oa.shipping_allocations, 0)) * oc.fx - oc.freight_cost)
          * oc.freight_commission_rate / 100) as freight_commission_total
    from order_context oc
    left join order_allocations oa on oa.order_id = oc.order_id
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
      coalesce(ir.product_received_amount, 0)
        * coalesce(ic.commission_rate, tag.product_commission_rate, cr.product_commission_rate, 0) / 100
        * ov.fx as product_commission_amount,
      ov.freight_commission_total * ir.share as freight_commission_amount,
      ov.fee_amount * ov.fx * ir.share as fee_amount,
      ir.sort_order
    from item_rows ir
    join order_values ov on ov.order_id = ir.order_id
    join public.finance_business_order_item_settlements s on s.business_order_item_id = ir.item_id
    join public.finance_business_order_item_commission_clearances c
      on c.business_order_item_id = ir.item_id and c.status = 'confirmed'
    left join public.finance_business_order_item_commissions ic on ic.business_order_item_id = ir.item_id
    left join public.customers customer on customer.id = ov.customer_id
    left join public.finance_customer_commission_tags tag
      on lower(tag.tag_color) = lower(customer.tag_color)
    left join public.finance_commission_category_rates cr
      on cr.category = ir.daily_shipping_category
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

create function public.get_business_order_profit_rows(
  p_period date default null,
  p_salesperson_ids uuid[] default null,
  p_shop_ids uuid[] default null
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
  select f.*
  from public.get_business_order_profit_rows_filtered(
    p_period, p_period, p_salesperson_ids, p_shop_ids, null, null
  ) f;
$$;

revoke all on function public.get_business_order_profit_rows(date, uuid[], uuid[])
  from public, anon, authenticated, service_role;
revoke all on function public.get_business_order_profit_rows_filtered(date, date, uuid[], uuid[], uuid[], text[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_order_profit_rows(date, uuid[], uuid[])
  to authenticated, service_role;
grant execute on function public.get_business_order_profit_rows_filtered(date, date, uuid[], uuid[], uuid[], text[])
  to authenticated, service_role;

commit;
