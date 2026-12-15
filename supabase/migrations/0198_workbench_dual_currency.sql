-- 0198 工作台业绩双币种展示：目标明细补充美元业绩与分币种订单数
--
-- 背景：工作台业绩概览需要按部门（1688 人民币 / 外贸 美元）分榜展示，
-- 原 get_business_performance_target_breakdown 仅汇总 total_cny，
-- 美元订单的 total_cny 为空，导致只有美元订单的业务员不出现在排行中。
--
-- 修改：
--   1. get_business_performance_target_breakdown 增加 actual_amount_cny_native（人民币原币订单额）、
--      actual_amount_usd（美元原币订单额）、order_count_cny、order_count_usd（分币种订单数）；
--      order_count 保留为全部订单数。actual_amount_cny 仍为 total_cny 累计（目标完成率口径）。
--   2. get_business_performance_summary 增加 order_count_cny、order_count_usd，
--      用于业绩概览订单额卡片分币种展示订单数。
-- 目标进度仍按人民币订单金额（actual_amount_cny / target_amount_cny）统计。
-- 返回列发生变化，先 drop 旧签名再重建，可重复执行。

begin;

drop function if exists public.get_business_performance_target_breakdown(text, text);

CREATE OR REPLACE FUNCTION public.get_business_performance_target_breakdown(p_period_type text, p_period_key text)
 RETURNS TABLE(salesperson_id uuid, salesperson_name text, salesperson_role text, target_amount_cny numeric, actual_amount_cny numeric, actual_amount_cny_native numeric, actual_amount_usd numeric, order_count bigint, order_count_cny bigint, order_count_usd bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_period_start date;
  v_period_end date;
begin
  select b.period_start, b.period_end
    into v_period_start, v_period_end
  from public.business_target_period_bounds(p_period_type, p_period_key) b;

  return query
  with viewer as (
    select p.id, p.role::text as role
    from public.profiles p
    where p.id = (select auth.uid())
      and p.status::text = 'approved'
  ),
  scope as (
    select p.id,
           p.role::text as role,
           coalesce(
             nullif(btrim(p.chinese_name), ''),
             nullif(btrim(p.full_name), ''),
             p.email
           ) as display_name
    from public.profiles p
    cross join viewer v
    where p.status::text = 'approved'
      and p.role::text in ('sales', 'supervisor', 'admin')
      and (
        v.role in ('admin', 'finance')
        or p.id = v.id
        or public.is_my_subordinate(p.id)
      )
  ),
  actuals as (
    select bo.salesperson_id,
           coalesce(sum(bo.total_cny), 0)::numeric as actual_amount_cny,
           coalesce(sum(bo.total_amount) filter (where bo.currency = 'CNY'), 0)::numeric as actual_amount_cny_native,
           coalesce(sum(bo.total_amount) filter (where bo.currency = 'USD'), 0)::numeric as actual_amount_usd,
           count(*)::bigint as order_count,
           count(*) filter (where bo.currency = 'CNY')::bigint as order_count_cny,
           count(*) filter (where bo.currency = 'USD')::bigint as order_count_usd
    from public.business_orders bo
    where bo.voided_at is null
      and bo.salesperson_id in (select s.id from scope s)
      and bo.order_date >= v_period_start
      and bo.order_date <= v_period_end
      and public.can_view_business_order(bo.id)
    group by bo.salesperson_id
  ),
  targets as (
    select t.salesperson_id, t.target_amount_cny
    from public.business_performance_targets t
    where t.period_type = p_period_type
      and t.period_key = p_period_key
      and t.salesperson_id in (select s.id from scope s)
  )
  select s.id as salesperson_id,
         s.display_name as salesperson_name,
         s.role as salesperson_role,
         coalesce(t.target_amount_cny, 0)::numeric as target_amount_cny,
         coalesce(a.actual_amount_cny, 0)::numeric as actual_amount_cny,
         coalesce(a.actual_amount_cny_native, 0)::numeric as actual_amount_cny_native,
         coalesce(a.actual_amount_usd, 0)::numeric as actual_amount_usd,
         coalesce(a.order_count, 0)::bigint as order_count,
         coalesce(a.order_count_cny, 0)::bigint as order_count_cny,
         coalesce(a.order_count_usd, 0)::bigint as order_count_usd
  from scope s
  left join targets t on t.salesperson_id = s.id
  left join actuals a on a.salesperson_id = s.id
  order by s.display_name;
end;
$function$;

revoke all on function public.get_business_performance_target_breakdown(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_target_breakdown(text, text)
  to authenticated, service_role;


drop function if exists public.get_business_performance_summary(
  date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]
);

CREATE OR REPLACE FUNCTION public.get_business_performance_summary(p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_received_from date DEFAULT NULL::date, p_received_to date DEFAULT NULL::date, p_created_from date DEFAULT NULL::date, p_created_to date DEFAULT NULL::date, p_salesperson_ids uuid[] DEFAULT NULL::uuid[], p_shop_ids uuid[] DEFAULT NULL::uuid[], p_product_group_ids uuid[] DEFAULT NULL::uuid[], p_shipping_categories text[] DEFAULT NULL::text[])
 RETURNS TABLE(order_count bigint, order_total_cny numeric, order_total_usd numeric, order_total_cny_native numeric, received_cny numeric, received_usd numeric, received_cny_native numeric, outstanding_cny numeric, outstanding_usd numeric, outstanding_cny_native numeric, overdue_count bigint, order_count_cny bigint, order_count_usd bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
 declare
   v_today date := (current_timestamp at time zone 'Asia/Shanghai')::date;
 begin
   return query
   with latest_custom_groups as (
     select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
     from public.business_custom_product_versions v
     order by v.custom_product_id, v.version_no desc
   ),
   filtered_orders as (
     select bo.id,
            bo.currency,
            bo.total_amount,
            bo.total_cny,
            bo.exchange_rate_to_cny,
            bo.total_sales_amount,
            bo.payment_status,
            bo.payment_due_date
     from public.business_orders bo
     where bo.voided_at is null
       and (p_date_from is null or bo.order_date >= p_date_from)
       and (p_date_to is null or bo.order_date <= p_date_to)
       and (p_created_from is null or (bo.created_at at time zone 'Asia/Shanghai')::date >= p_created_from)
       and (p_created_to is null or (bo.created_at at time zone 'Asia/Shanghai')::date <= p_created_to)
       and (p_salesperson_ids is null or array_length(p_salesperson_ids, 1) is null
            or bo.salesperson_id = any (p_salesperson_ids))
       and (p_shop_ids is null or array_length(p_shop_ids, 1) is null
            or bo.shop_id = any (p_shop_ids))
       and (p_product_group_ids is null or array_length(p_product_group_ids, 1) is null
            or exists (
              select 1
              from public.business_order_items i
              left join public.products p on p.id = i.product_id
              left join public.business_custom_product_versions cv on cv.id = i.custom_product_version_id
              left join latest_custom_groups lcg on lcg.custom_product_id = i.custom_product_id
              where i.order_id = bo.id
                and coalesce(p.group_id, lcg.product_group_id) = any (p_product_group_ids)
            ))
       and public.can_view_business_order(bo.id)
       and (
         (p_received_from is null and p_received_to is null)
         or (coalesce(bo.total_sales_amount, 0) <> 0
             and (p_received_from is null or bo.order_date >= p_received_from)
             and (p_received_to is null or bo.order_date <= p_received_to))
         or exists (
           select 1
           from public.business_order_payment_allocations a
           join public.business_customer_transfers t on t.id = a.transfer_id
           where a.order_id = bo.id
             and a.voided_at is null
             and t.voided_at is null
             and (p_received_from is null or (t.received_at at time zone 'Asia/Shanghai')::date >= p_received_from)
             and (p_received_to is null or (t.received_at at time zone 'Asia/Shanghai')::date <= p_received_to)
         )
         or exists (
           select 1
           from public.business_order_items i
           where i.order_id = bo.id
             and i.origin = 'append'
             and coalesce(i.sales_total_amount, 0) <> 0
             and (p_received_from is null or (i.created_at at time zone 'Asia/Shanghai')::date >= p_received_from)
             and (p_received_to is null or (i.created_at at time zone 'Asia/Shanghai')::date <= p_received_to)
         )
       )
   ),
   orders_matching_shipping as (
     select fo.id
     from filtered_orders fo
     where p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
        or exists (
          select 1
          from public.business_order_items i
          where i.order_id = fo.id
            and i.daily_shipping_category::text = any (p_shipping_categories)
        )
   ),
   allocations as (
     select oms.id as order_id,
            coalesce(sum(a.amount * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end))
              filter (where a.voided_at is null and t.voided_at is null), 0) as allocated_cny,
            coalesce(sum(
              case
                when t.currency = bo.currency then a.amount
                when bo.currency = 'CNY' then a.amount
                  * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end)
                when t.currency = 'CNY' then a.amount
                  / nullif(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
                else a.amount
                  * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end)
                  / nullif(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
              end
            ) filter (where a.voided_at is null and t.voided_at is null), 0) as allocated_native,
            coalesce(sum(a.amount * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end))
              filter (where a.voided_at is null and t.voided_at is null
                and (p_received_from is null or (t.received_at at time zone 'Asia/Shanghai')::date >= p_received_from)
                and (p_received_to is null or (t.received_at at time zone 'Asia/Shanghai')::date <= p_received_to)), 0) as allocated_cny_period,
            coalesce(sum(
              case
                when t.currency = bo.currency then a.amount
                when bo.currency = 'CNY' then a.amount
                  * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end)
                when t.currency = 'CNY' then a.amount
                  / nullif(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
                else a.amount
                  * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end)
                  / nullif(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
              end
            ) filter (where a.voided_at is null and t.voided_at is null
              and (p_received_from is null or (t.received_at at time zone 'Asia/Shanghai')::date >= p_received_from)
              and (p_received_to is null or (t.received_at at time zone 'Asia/Shanghai')::date <= p_received_to)), 0) as allocated_native_period
     from orders_matching_shipping oms
     join public.business_orders bo on bo.id = oms.id
     left join public.business_order_payment_allocations a on a.order_id = oms.id
     left join public.business_customer_transfers t on t.id = a.transfer_id
     group by oms.id
   ),
   append_receipts as (
     select oms.id as order_id,
            coalesce(sum(coalesce(i.sales_total_amount, 0))
              filter (where (p_received_from is null or (i.created_at at time zone 'Asia/Shanghai')::date >= p_received_from)
                       and (p_received_to is null or (i.created_at at time zone 'Asia/Shanghai')::date <= p_received_to)), 0) as append_period,
            coalesce(sum(coalesce(i.sales_total_amount, 0)), 0) as append_total
     from orders_matching_shipping oms
     join public.business_order_items i on i.order_id = oms.id and i.origin = 'append'
     group by oms.id
   ),
   order_amounts as (
     select
       oms.id,
       bo.currency,
       bo.total_amount,
       bo.total_cny,
       bo.exchange_rate_to_cny,
       bo.total_sales_amount,
       bo.payment_status,
       bo.payment_due_date,
       case
         when (p_received_from is null or bo.order_date >= p_received_from)
           and (p_received_to is null or bo.order_date <= p_received_to)
         then greatest(coalesce(bo.total_sales_amount, 0) - coalesce(ap.append_total, 0), 0) * coalesce(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
         else 0
       end
         + coalesce(ap.append_period, 0) * coalesce(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
         + coalesce(a.allocated_cny_period, 0) as received_cny,
       greatest(
         (bo.total_amount - coalesce(bo.total_sales_amount, 0)) * coalesce(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
         - coalesce(a.allocated_cny, 0),
         0
       ) as outstanding_cny,
       case
         when (p_received_from is null or bo.order_date >= p_received_from)
           and (p_received_to is null or bo.order_date <= p_received_to)
         then greatest(coalesce(bo.total_sales_amount, 0) - coalesce(ap.append_total, 0), 0)
         else 0
       end
         + coalesce(ap.append_period, 0)
         + coalesce(a.allocated_native_period, 0) as received_amount,
       greatest(
         bo.total_amount
         - coalesce(bo.total_sales_amount, 0)
         - coalesce(a.allocated_native, 0),
         0
       ) as outstanding_amount
     from orders_matching_shipping oms
     join public.business_orders bo on bo.id = oms.id
     left join allocations a on a.order_id = oms.id
     left join append_receipts ap on ap.order_id = oms.id
   )
   select
     count(distinct oa.id),
     coalesce(sum(oa.total_cny), 0),
     coalesce(sum(oa.total_amount) filter (where oa.currency = 'USD'), 0),
     coalesce(sum(oa.total_amount) filter (where oa.currency = 'CNY'), 0),
     coalesce(sum(oa.received_cny), 0),
     coalesce(sum(oa.received_amount) filter (where oa.currency = 'USD'), 0),
     coalesce(sum(oa.received_amount) filter (where oa.currency = 'CNY'), 0),
     coalesce(sum(oa.outstanding_cny), 0),
     coalesce(sum(oa.outstanding_amount) filter (where oa.currency = 'USD'), 0),
     coalesce(sum(oa.outstanding_amount) filter (where oa.currency = 'CNY'), 0),
     count(distinct oa.id) filter (
       where oa.payment_status <> 'fully_paid'
         and oa.payment_due_date is not null
         and oa.payment_due_date < v_today
     ),
     count(distinct oa.id) filter (where oa.currency = 'CNY'),
     count(distinct oa.id) filter (where oa.currency = 'USD')
   from order_amounts oa;
 end;
 $function$;

revoke all on function public.get_business_performance_summary(
  date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]
) from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_summary(
  date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]
) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
