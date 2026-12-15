-- 0202 业务业绩按店铺分组过滤 + 年度每月订单额/收款额汇总
-- 1) 业绩相关 RPC 统一新增 p_shop_group_ids uuid[] 参数，按 business_orders.shop_group_id 过滤；
--    未传或空数组时保持原有口径。旧签名先 drop 再重建，避免 PostgREST 重载歧义。
-- 2) get_business_performance_monthly_overview：按店铺分组/月份/币种返回年度每月订单总金额
--    （按下单日期归月）与收款金额（按收款日期归月，口径与业务业绩汇总一致），供业绩页年度柱形图使用。
-- 3) get_business_performance_shop_groups：返回店铺分组选项及推断币种，供业绩页页签/筛选使用。
-- 可重复执行。

begin;

drop function if exists public.get_business_performance_summary(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]);

CREATE OR REPLACE FUNCTION public.get_business_performance_summary(p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date, p_received_from date DEFAULT NULL::date, p_received_to date DEFAULT NULL::date, p_created_from date DEFAULT NULL::date, p_created_to date DEFAULT NULL::date, p_salesperson_ids uuid[] DEFAULT NULL::uuid[], p_shop_ids uuid[] DEFAULT NULL::uuid[], p_product_group_ids uuid[] DEFAULT NULL::uuid[], p_shipping_categories text[] DEFAULT NULL::text[], p_shop_group_ids uuid[] default null)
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
       and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
            or bo.shop_group_id = any (p_shop_group_ids))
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

revoke all on function public.get_business_performance_summary(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_summary(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  to authenticated, service_role;

drop function if exists public.get_business_performance_by_group_base(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]);

create or replace function public.get_business_performance_by_group_base(
   p_group_by text default 'salesperson',
   p_date_from date default null,
   p_date_to date default null,
   p_received_from date default null,
   p_received_to date default null,
   p_created_from date default null,
   p_created_to date default null,
   p_salesperson_ids uuid[] default null,
   p_shop_ids uuid[] default null,
   p_product_group_ids uuid[] default null,
   p_shipping_categories text[] default null
,
  p_shop_group_ids uuid[] default null
 )
 returns table (
   group_key text,
   group_label text,
   group_sort_order int,
   order_count bigint,
   order_total_cny numeric,
   order_total_usd numeric,
   order_total_cny_native numeric,
   received_cny numeric,
   received_usd numeric,
   received_cny_native numeric,
   outstanding_cny numeric,
   outstanding_usd numeric,
   outstanding_cny_native numeric,
   overdue_count bigint
 )
 language plpgsql
 security definer
 set search_path = public
 stable
 as $$
 declare
   v_today date := (current_timestamp at time zone 'Asia/Shanghai')::date;
 begin
   if p_group_by not in ('salesperson', 'shop', 'date', 'month', 'product_group', 'shipping_category') then
     raise exception 'Unsupported group_by: %', p_group_by;
   end if;

   -- 业务
   if p_group_by = 'salesperson' then
     return query
     with latest_custom_groups as (
       select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
       from public.business_custom_product_versions v
       order by v.custom_product_id, v.version_no desc
     ),
     filtered_orders as (
       select bo.id,
              bo.salesperson_id,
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
         and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
              or bo.shop_group_id = any (p_shop_group_ids))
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
       select fo.id, fo.salesperson_id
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
         oms.salesperson_id,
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
       coalesce(oa.salesperson_id::text, ''),
       coalesce(
         nullif(btrim(p.chinese_name), ''),
         nullif(btrim(p.full_name), ''),
         p.email,
         '(未分配)'
       ),
       0,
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
       )
     from order_amounts oa
     left join public.profiles p on p.id = oa.salesperson_id
     group by oa.salesperson_id, p.chinese_name, p.full_name, p.email
     order by coalesce(sum(oa.total_cny), 0) desc;

   -- 渠道（店铺）
   elsif p_group_by = 'shop' then
     return query
     with latest_custom_groups as (
       select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
       from public.business_custom_product_versions v
       order by v.custom_product_id, v.version_no desc
     ),
     filtered_orders as (
       select bo.id,
              bo.shop_id,
              bo.shop_name_snapshot,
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
         and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
              or bo.shop_group_id = any (p_shop_group_ids))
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
       select fo.id, fo.shop_id, fo.shop_name_snapshot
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
         oms.shop_id,
         oms.shop_name_snapshot,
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
       coalesce(oa.shop_id::text, ''),
       coalesce(nullif(btrim(oa.shop_name_snapshot), ''), '(未分配)'),
       0,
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
       )
     from order_amounts oa
     group by oa.shop_id, oa.shop_name_snapshot
     order by coalesce(sum(oa.total_cny), 0) desc;

   -- 日期 / 月份：已收按实际收款日归行
   --   - 下单金额类指标（订单数 / 订单总额 / 未收 / 逾期）仍按订单归属行（下单日期）
   --   - 已收拆成三部分：建单录入的实收（扣除追加行）归下单日；追加行的实收归追加日；
   --     登记转账形成的分摊归转账收款日
   --   同一订单可能出现在多个月份，各月只承担落在本月的已收部分，合计口径不变。
   elsif p_group_by in ('date', 'month') then
     return query
     with latest_custom_groups as (
       select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
       from public.business_custom_product_versions v
       order by v.custom_product_id, v.version_no desc
     ),
     filtered_orders as (
       select bo.id,
              bo.order_date,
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
         and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
              or bo.shop_group_id = any (p_shop_group_ids))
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
       select fo.*
       from filtered_orders fo
       where p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
          or exists (
            select 1
            from public.business_order_items i
            where i.order_id = fo.id
              and i.daily_shipping_category::text = any (p_shipping_categories)
          )
     ),
     allocation_rows as (
       select oms.id as order_id,
              (t.received_at at time zone 'Asia/Shanghai')::date as received_date,
              bo.currency as order_currency,
              case
                when t.currency = bo.currency then a.amount
                when bo.currency = 'CNY' then a.amount
                     * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end)
                when t.currency = 'CNY' then a.amount
                     / nullif(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
                else a.amount
                     * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end)
                     / nullif(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
              end as amount_native,
              a.amount
                * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end) as amount_cny
       from orders_matching_shipping oms
       join public.business_orders bo on bo.id = oms.id
       join public.business_order_payment_allocations a
         on a.order_id = oms.id and a.voided_at is null
       join public.business_customer_transfers t
         on t.id = a.transfer_id and t.voided_at is null
     ),
     allocations as (
       select order_id,
              coalesce(sum(amount_cny), 0) as allocated_cny,
              coalesce(sum(amount_native), 0) as allocated_native
       from allocation_rows
       group by order_id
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
       select oms.id,
              oms.order_date,
              bo.currency,
              bo.total_amount,
              bo.total_cny,
              bo.total_sales_amount,
              bo.payment_status,
              bo.payment_due_date,
              greatest(
                (bo.total_amount - coalesce(bo.total_sales_amount, 0))
                * coalesce(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
                - coalesce(a.allocated_cny, 0),
                0
              ) as outstanding_cny,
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
     ),
     row_parts as (
       select oa.order_date as row_date,
              oa.id as order_id,
              1 as is_order,
              oa.currency,
              oa.total_amount,
              oa.total_cny,
              oa.payment_status,
              oa.payment_due_date,
              oa.outstanding_cny,
              oa.outstanding_amount,
              0::numeric as received_cny,
              0::numeric as received_amount
       from order_amounts oa
       union all
       select ar.received_date,
              ar.order_id,
              0,
              ar.order_currency,
              0,
              0,
              null::text,
              null::date,
              0,
              0,
              coalesce(ar.amount_cny, 0),
              coalesce(ar.amount_native, 0)
       from allocation_rows ar
       where (p_received_from is null or ar.received_date >= p_received_from)
         and (p_received_to is null or ar.received_date <= p_received_to)
       union all
       select bo.order_date,
              bo.id,
              0,
              bo.currency,
              0,
              0,
              null::text,
              null::date,
              0,
              0,
              case
                when (p_received_from is null or bo.order_date >= p_received_from)
                  and (p_received_to is null or bo.order_date <= p_received_to)
                then greatest(coalesce(bo.total_sales_amount, 0) - coalesce(ap.append_total, 0), 0)
                  * coalesce(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
                else 0
              end,
              case
                when (p_received_from is null or bo.order_date >= p_received_from)
                  and (p_received_to is null or bo.order_date <= p_received_to)
                then greatest(coalesce(bo.total_sales_amount, 0) - coalesce(ap.append_total, 0), 0)
                else 0
              end
       from orders_matching_shipping oms
       join public.business_orders bo on bo.id = oms.id
       left join append_receipts ap on ap.order_id = bo.id
       where greatest(coalesce(bo.total_sales_amount, 0) - coalesce(ap.append_total, 0), 0) <> 0
       union all
       select (i.created_at at time zone 'Asia/Shanghai')::date,
              i.order_id,
              0,
              bo.currency,
              0,
              0,
              null::text,
              null::date,
              0,
              0,
              coalesce(i.sales_total_amount, 0)
                * coalesce(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0),
              coalesce(i.sales_total_amount, 0)
       from orders_matching_shipping oms
       join public.business_order_items i on i.order_id = oms.id and i.origin = 'append'
       join public.business_orders bo on bo.id = oms.id
       where coalesce(i.sales_total_amount, 0) <> 0
         and (p_received_from is null or (i.created_at at time zone 'Asia/Shanghai')::date >= p_received_from)
         and (p_received_to is null or (i.created_at at time zone 'Asia/Shanghai')::date <= p_received_to)
     )
     select
       case when p_group_by = 'month' then to_char(rp.row_date, 'YYYY-MM') else rp.row_date::text end,
       case when p_group_by = 'month' then to_char(rp.row_date, 'YYYY-MM') else rp.row_date::text end,
       0,
       count(distinct rp.order_id) filter (where rp.is_order = 1),
       coalesce(sum(rp.total_cny), 0),
       coalesce(sum(rp.total_amount) filter (where rp.currency = 'USD'), 0),
       coalesce(sum(rp.total_amount) filter (where rp.currency = 'CNY'), 0),
       coalesce(sum(rp.received_cny), 0),
       coalesce(sum(rp.received_amount) filter (where rp.currency = 'USD'), 0),
       coalesce(sum(rp.received_amount) filter (where rp.currency = 'CNY'), 0),
       coalesce(sum(rp.outstanding_cny), 0),
       coalesce(sum(rp.outstanding_amount) filter (where rp.currency = 'USD'), 0),
       coalesce(sum(rp.outstanding_amount) filter (where rp.currency = 'CNY'), 0),
       count(distinct rp.order_id) filter (
         where rp.is_order = 1
           and rp.payment_status <> 'fully_paid'
           and rp.payment_due_date is not null
           and rp.payment_due_date < v_today
       )
     from row_parts rp
     group by case when p_group_by = 'month' then to_char(rp.row_date, 'YYYY-MM') else rp.row_date::text end
     order by case when p_group_by = 'month' then to_char(rp.row_date, 'YYYY-MM') else rp.row_date::text end;


   -- 产品分组：按明细行聚合
   elsif p_group_by = 'product_group' then
     return query
     with latest_custom_groups as (
       select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
       from public.business_custom_product_versions v
       order by v.custom_product_id, v.version_no desc
     ),
     filtered_orders as (
       select bo.id,
              bo.currency,
              bo.exchange_rate_to_cny,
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
         and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
              or bo.shop_group_id = any (p_shop_group_ids))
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
     items as (
       select
         i.order_id,
         coalesce(p.group_id, lcg.product_group_id) as product_group_id,
         i.line_amount,
         i.product_received_amount,
         i.daily_shipping_category,
         case when i.origin = 'append' then (i.created_at at time zone 'Asia/Shanghai')::date
              else bo.order_date end as received_date
       from public.business_order_items i
       join filtered_orders fo on fo.id = i.order_id
       join public.business_orders bo on bo.id = i.order_id
       left join public.products p on p.id = i.product_id
       left join public.business_custom_product_versions cv on cv.id = i.custom_product_version_id
       left join latest_custom_groups lcg on lcg.custom_product_id = i.custom_product_id
       where (p_product_group_ids is null or array_length(p_product_group_ids, 1) is null
              or coalesce(p.group_id, lcg.product_group_id) = any (p_product_group_ids))
         and (p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
              or i.daily_shipping_category::text = any (p_shipping_categories))
     )
     select
       coalesce(i.product_group_id::text, ''),
       coalesce(pg.name, '(未分组)'),
       coalesce(pg.sort_order, 0),
       count(distinct i.order_id),
       coalesce(sum(i.line_amount * coalesce(bo.exchange_rate_to_cny, 0)), 0),
       coalesce(sum(i.line_amount) filter (where bo.currency = 'USD'), 0),
       coalesce(sum(i.line_amount) filter (where bo.currency = 'CNY'), 0),
       coalesce(sum(
         case when (p_received_from is null or i.received_date >= p_received_from)
               and (p_received_to is null or i.received_date <= p_received_to)
           then coalesce(i.product_received_amount, 0) * coalesce(bo.exchange_rate_to_cny, 0)
           else 0 end
         ), 0),
       coalesce(sum(
         case when (p_received_from is null or i.received_date >= p_received_from)
               and (p_received_to is null or i.received_date <= p_received_to)
           then coalesce(i.product_received_amount, 0)
           else 0 end
         ) filter (where bo.currency = 'USD'), 0),
       coalesce(sum(
         case when (p_received_from is null or i.received_date >= p_received_from)
               and (p_received_to is null or i.received_date <= p_received_to)
           then coalesce(i.product_received_amount, 0)
           else 0 end
         ) filter (where bo.currency = 'CNY'), 0),
       coalesce(sum(
         (i.line_amount - coalesce(i.product_received_amount, 0))
         * coalesce(bo.exchange_rate_to_cny, 0)
       ), 0),
       coalesce(sum(i.line_amount - coalesce(i.product_received_amount, 0)) filter (where bo.currency = 'USD'), 0),
       coalesce(sum(i.line_amount - coalesce(i.product_received_amount, 0)) filter (where bo.currency = 'CNY'), 0),
       count(distinct i.order_id) filter (
         where bo.payment_status <> 'fully_paid'
           and bo.payment_due_date is not null
           and bo.payment_due_date < v_today
       )
     from items i
     join public.business_orders bo on bo.id = i.order_id
     left join public.product_groups pg on pg.id = i.product_group_id
     group by i.product_group_id, pg.name, pg.sort_order
     order by coalesce(sum(i.line_amount * coalesce(bo.exchange_rate_to_cny, 0)), 0) desc;

   -- 发货分类：按明细行聚合
   elsif p_group_by = 'shipping_category' then
     return query
     with latest_custom_groups as (
       select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
       from public.business_custom_product_versions v
       order by v.custom_product_id, v.version_no desc
     ),
     filtered_orders as (
       select bo.id,
              bo.currency,
              bo.exchange_rate_to_cny,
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
         and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
              or bo.shop_group_id = any (p_shop_group_ids))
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
     items as (
       select i.order_id,
              i.daily_shipping_category,
              i.line_amount,
              i.product_received_amount,
              case when i.origin = 'append' then (i.created_at at time zone 'Asia/Shanghai')::date
                   else bo.order_date end as received_date
       from public.business_order_items i
       join filtered_orders fo on fo.id = i.order_id
       join public.business_orders bo on bo.id = i.order_id
       where i.daily_shipping_category is not null
         and (p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
              or i.daily_shipping_category::text = any (p_shipping_categories))
     )
     select
       i.daily_shipping_category::text,
       case i.daily_shipping_category::text
         when 'custom' then '定制'
         when 'stock' then '现货'
         when 'sample' then '现货样品' when 'custom_sample' then '定制打样'
         when 'purchase' then '外采'
         else i.daily_shipping_category::text
       end,
       case i.daily_shipping_category::text
         when 'custom' then 1
         when 'stock' then 2
         when 'sample' then 3
         when 'purchase' then 4
         else 99
       end,
       count(distinct i.order_id),
       coalesce(sum(i.line_amount * coalesce(bo.exchange_rate_to_cny, 0)), 0),
       coalesce(sum(i.line_amount) filter (where bo.currency = 'USD'), 0),
       coalesce(sum(i.line_amount) filter (where bo.currency = 'CNY'), 0),
       coalesce(sum(
         case when (p_received_from is null or i.received_date >= p_received_from)
               and (p_received_to is null or i.received_date <= p_received_to)
           then coalesce(i.product_received_amount, 0) * coalesce(bo.exchange_rate_to_cny, 0)
           else 0 end
         ), 0),
       coalesce(sum(
         case when (p_received_from is null or i.received_date >= p_received_from)
               and (p_received_to is null or i.received_date <= p_received_to)
           then coalesce(i.product_received_amount, 0)
           else 0 end
         ) filter (where bo.currency = 'USD'), 0),
       coalesce(sum(
         case when (p_received_from is null or i.received_date >= p_received_from)
               and (p_received_to is null or i.received_date <= p_received_to)
           then coalesce(i.product_received_amount, 0)
           else 0 end
         ) filter (where bo.currency = 'CNY'), 0),
       coalesce(sum(
         (i.line_amount - coalesce(i.product_received_amount, 0))
         * coalesce(bo.exchange_rate_to_cny, 0)
       ), 0),
       coalesce(sum(i.line_amount - coalesce(i.product_received_amount, 0)) filter (where bo.currency = 'USD'), 0),
       coalesce(sum(i.line_amount - coalesce(i.product_received_amount, 0)) filter (where bo.currency = 'CNY'), 0),
       count(distinct i.order_id) filter (
         where bo.payment_status <> 'fully_paid'
           and bo.payment_due_date is not null
           and bo.payment_due_date < v_today
       )
     from items i
     join public.business_orders bo on bo.id = i.order_id
     group by i.daily_shipping_category
     order by case i.daily_shipping_category::text
       when 'custom' then 1
       when 'stock' then 2
       when 'sample' then 3
       when 'purchase' then 4
       else 99
     end;
   end if;
 end;
 $$;

revoke all on function public.get_business_performance_by_group_base(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_by_group_base(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  to authenticated, service_role;

drop function if exists public.get_business_performance_by_group(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]);

create or replace function public.get_business_performance_by_group(
  p_group_by text default 'salesperson',
  p_date_from date default null,
  p_date_to date default null,
  p_received_from date default null,
  p_received_to date default null,
  p_created_from date default null,
  p_created_to date default null,
  p_salesperson_ids uuid[] default null,
  p_shop_ids uuid[] default null,
  p_product_group_ids uuid[] default null,
  p_shipping_categories text[] default null
,
  p_shop_group_ids uuid[] default null
)
returns table (
  group_key text,
  group_label text,
  group_sort_order int,
  order_count bigint,
  order_total_cny numeric,
  order_total_usd numeric,
  order_total_cny_native numeric,
  received_cny numeric,
  received_usd numeric,
  received_cny_native numeric,
  outstanding_cny numeric,
  outstanding_usd numeric,
  outstanding_cny_native numeric,
  overdue_count bigint
)
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_today date := (current_timestamp at time zone 'Asia/Shanghai')::date;
begin
  if p_group_by <> 'country' then
    return query
    select *
    from public.get_business_performance_by_group_base(
      p_group_by,
      p_date_from,
      p_date_to,
      p_received_from,
      p_received_to,
      p_created_from,
      p_created_to,
      p_salesperson_ids,
      p_shop_ids,
      p_product_group_ids,
      p_shipping_categories,
      p_shop_group_ids
    );
    return;
  end if;

  return query
  with filtered_orders as (
    select
      bo.id,
      bo.customer_id,
      bo.currency,
      bo.order_date,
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
      and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
           or bo.shop_group_id = any (p_shop_group_ids))
      and (p_product_group_ids is null or array_length(p_product_group_ids, 1) is null
           or exists (
             select 1
             from public.business_order_items i
             left join public.products p on p.id = i.product_id
             left join public.business_custom_product_versions cv on cv.id = i.custom_product_version_id
             where i.order_id = bo.id
               and cv.product_group_id = any (p_product_group_ids)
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
    select fo.*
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
    select
      oms.id as order_id,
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
      oms.*,
      case
        when (p_received_from is null or oms.order_date >= p_received_from)
          and (p_received_to is null or oms.order_date <= p_received_to)
        then greatest(coalesce(oms.total_sales_amount, 0) - coalesce(a2.append_total, 0), 0) * coalesce(case when oms.currency = 'CNY' then 1 else oms.exchange_rate_to_cny end, 0)
        else 0
      end
        + coalesce(a2.append_period, 0) * coalesce(case when oms.currency = 'CNY' then 1 else oms.exchange_rate_to_cny end, 0)
        + coalesce(a.allocated_cny_period, 0) as received_cny,
      greatest(
        (oms.total_amount - coalesce(oms.total_sales_amount, 0)) * coalesce(case when oms.currency = 'CNY' then 1 else oms.exchange_rate_to_cny end, 0)
        - coalesce(a.allocated_cny, 0),
        0
      ) as outstanding_cny,
      case
        when (p_received_from is null or oms.order_date >= p_received_from)
          and (p_received_to is null or oms.order_date <= p_received_to)
        then greatest(coalesce(oms.total_sales_amount, 0) - coalesce(a2.append_total, 0), 0)
        else 0
      end
        + coalesce(a2.append_period, 0)
        + coalesce(a.allocated_native_period, 0) as received_amount,
      greatest(
        oms.total_amount
        - coalesce(oms.total_sales_amount, 0)
        - coalesce(a.allocated_native, 0),
        0
      ) as outstanding_amount
    from orders_matching_shipping oms
    left join allocations a on a.order_id = oms.id
    left join append_receipts a2 on a2.order_id = oms.id
  ),
  country_orders as (
    select
      oa.*,
      coalesce(nullif(btrim(c.country), ''), '') as country
    from order_amounts oa
    left join public.customers c on c.id = oa.customer_id
  )
  select
    co.country,
    coalesce(nullif(co.country, ''), '(未填写)'),
    0,
    count(distinct co.id),
    coalesce(sum(co.total_cny), 0),
    coalesce(sum(co.total_amount) filter (where co.currency = 'USD'), 0),
    coalesce(sum(co.total_amount) filter (where co.currency = 'CNY'), 0),
    coalesce(sum(co.received_cny), 0),
    coalesce(sum(co.received_amount) filter (where co.currency = 'USD'), 0),
    coalesce(sum(co.received_amount) filter (where co.currency = 'CNY'), 0),
    coalesce(sum(co.outstanding_cny), 0),
    coalesce(sum(co.outstanding_amount) filter (where co.currency = 'USD'), 0),
    coalesce(sum(co.outstanding_amount) filter (where co.currency = 'CNY'), 0),
    count(distinct co.id) filter (
      where co.payment_status <> 'fully_paid'
        and co.payment_due_date is not null
        and co.payment_due_date < v_today
    )
  from country_orders co
  group by co.country
  order by coalesce(sum(co.total_cny), 0) desc;
end;
$$;

revoke all on function public.get_business_performance_by_group(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_by_group(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  to authenticated, service_role;

drop function if exists public.get_business_performance_by_product(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]);

create or replace function public.get_business_performance_by_product(
  p_source_type text,
  p_date_from date default null,
  p_date_to date default null,
  p_received_from date default null,
  p_received_to date default null,
  p_created_from date default null,
  p_created_to date default null,
  p_salesperson_ids uuid[] default null,
  p_shop_ids uuid[] default null,
  p_product_group_ids uuid[] default null,
  p_shipping_categories text[] default null
,
  p_shop_group_ids uuid[] default null
)
returns table (
  product_key text,
  product_name text,
  product_sku text,
  sales_quantity numeric,
  sales_amount_cny numeric,
  sales_amount_usd numeric,
  settled_sales_amount_cny numeric,
  settled_quantity numeric,
  settled_product_cost_cny numeric,
  settled_product_profit_cny numeric,
  unsettled_line_count bigint,
  missing_exchange_rate_line_count bigint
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
  ),
  filtered_items as (
    select
      i.id,
      i.product_id,
      i.custom_product_id,
      i.name_snapshot,
      i.sku_snapshot,
      p.name as sales_name,
      pf.product_name as financial_name,
      i.quantity,
      i.line_amount,
      bo.currency,
      fc.settlement_exchange_rate_to_cny,
      s.quantity as settled_quantity,
      s.unit_cost
    from public.business_order_items i
    join public.business_orders bo on bo.id = i.order_id
    left join public.products p on p.id = i.product_id
    left join public.product_financials pf on pf.product_id = i.product_id
    left join public.business_custom_product_versions cv on cv.id = i.custom_product_version_id
    left join latest_custom_groups lcg on lcg.custom_product_id = i.custom_product_id
    left join public.finance_business_order_item_settlements s on s.business_order_item_id = i.id
    left join public.finance_business_order_commissions fc on fc.business_order_id = bo.id
    where bo.voided_at is null
      and i.source_type::text = p_source_type
      and (p_date_from is null or bo.order_date >= p_date_from)
      and (p_date_to is null or bo.order_date <= p_date_to)
      and (p_created_from is null or (bo.created_at at time zone 'Asia/Shanghai')::date >= p_created_from)
      and (p_created_to is null or (bo.created_at at time zone 'Asia/Shanghai')::date <= p_created_to)
      and (p_salesperson_ids is null or array_length(p_salesperson_ids, 1) is null
        or bo.salesperson_id = any (p_salesperson_ids))
      and (p_shop_ids is null or array_length(p_shop_ids, 1) is null
        or bo.shop_id = any (p_shop_ids))
      and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
        or bo.shop_group_id = any (p_shop_group_ids))
      and (p_product_group_ids is null or array_length(p_product_group_ids, 1) is null
        or coalesce(p.group_id, lcg.product_group_id) = any (p_product_group_ids))
      and (p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
        or i.daily_shipping_category::text = any (p_shipping_categories))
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
      and public.is_finance_or_admin()
  ), normalized_items as (
    select
      case
        when p_source_type = 'catalog' and product_id is not null then 'catalog:' || product_id::text
        when p_source_type = 'custom' and custom_product_id is not null then 'custom:' || custom_product_id::text
        else p_source_type || ':snapshot:' || name_snapshot || ':' || sku_snapshot
      end as product_key,
      case
        when product_id is not null then coalesce(
          nullif(btrim(financial_name), ''),
          nullif(btrim(sales_name), ''),
          name_snapshot
        )
        else name_snapshot
      end as product_name,
      sku_snapshot as product_sku,
      quantity,
      line_amount,
      currency,
      settlement_exchange_rate_to_cny,
      settled_quantity,
      unit_cost
    from filtered_items
  )
  select
    product_key,
    max(product_name) as product_name,
    max(product_sku) as product_sku,
    coalesce(sum(quantity), 0) as sales_quantity,
    coalesce(sum(line_amount) filter (where currency = 'CNY'), 0) as sales_amount_cny,
    coalesce(sum(line_amount) filter (where currency = 'USD'), 0) as sales_amount_usd,
    coalesce(sum(
      line_amount * case when currency = 'USD' then settlement_exchange_rate_to_cny else 1 end
    ) filter (
      where settled_quantity is not null
        and (currency <> 'USD' or settlement_exchange_rate_to_cny is not null)
    ), 0) as settled_sales_amount_cny,
    coalesce(sum(settled_quantity) filter (
      where currency <> 'USD' or settlement_exchange_rate_to_cny is not null
    ), 0) as settled_quantity,
    coalesce(sum(unit_cost * settled_quantity) filter (
      where currency <> 'USD' or settlement_exchange_rate_to_cny is not null
    ), 0) as settled_product_cost_cny,
    coalesce(sum(
      line_amount * case when currency = 'USD' then settlement_exchange_rate_to_cny else 1 end
      - coalesce(unit_cost, 0) * settled_quantity
    ) filter (
      where settled_quantity is not null
        and (currency <> 'USD' or settlement_exchange_rate_to_cny is not null)
    ), 0) as settled_product_profit_cny,
    count(*) filter (where settled_quantity is null) as unsettled_line_count,
    count(*) filter (
      where settled_quantity is not null
        and currency = 'USD'
        and settlement_exchange_rate_to_cny is null
    ) as missing_exchange_rate_line_count
  from normalized_items
  group by product_key
  order by
    coalesce(sum(line_amount) filter (where currency = 'CNY'), 0)
      + coalesce(sum(line_amount) filter (where currency = 'USD'), 0) desc,
    max(product_name),
    max(product_sku);
$$;

revoke all on function public.get_business_performance_by_product(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_by_product(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  to authenticated, service_role;

drop function if exists public.get_business_performance_multi_dimension(text, text, text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]);

create or replace function public.get_business_performance_multi_dimension(
  p_dimension_1 text default 'salesperson',
  p_dimension_2 text default null,
  p_dimension_3 text default null,
  p_date_from date default null,
  p_date_to date default null,
  p_received_from date default null,
  p_received_to date default null,
  p_created_from date default null,
  p_created_to date default null,
  p_salesperson_ids uuid[] default null,
  p_shop_ids uuid[] default null,
  p_product_group_ids uuid[] default null,
  p_shipping_categories text[] default null
,
  p_shop_group_ids uuid[] default null
)
returns table (
  dimension_1_key text,
  dimension_1_label text,
  dimension_2_key text,
  dimension_2_label text,
  dimension_3_key text,
  dimension_3_label text,
  order_count bigint,
  sales_quantity numeric,
  sales_amount_cny numeric,
  sales_amount_usd numeric
)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  if p_dimension_1 not in (
    'salesperson', 'shop', 'country', 'product', 'product_group',
    'shipping_category', 'date', 'month'
  ) then
    raise exception 'Unsupported first dimension: %', p_dimension_1;
  end if;

  if p_dimension_2 is not null and p_dimension_2 not in (
    'salesperson', 'shop', 'country', 'product', 'product_group',
    'shipping_category', 'date', 'month'
  ) then
    raise exception 'Unsupported second dimension: %', p_dimension_2;
  end if;

  if p_dimension_3 is not null and p_dimension_3 not in (
    'salesperson', 'shop', 'country', 'product', 'product_group',
    'shipping_category', 'date', 'month'
  ) then
    raise exception 'Unsupported third dimension: %', p_dimension_3;
  end if;

  if p_dimension_2 = p_dimension_1
     or p_dimension_3 = p_dimension_1
     or (p_dimension_2 is not null and p_dimension_3 = p_dimension_2) then
    raise exception 'Performance dimensions cannot repeat';
  end if;

  return query
  with latest_custom_groups as (
    select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
    from public.business_custom_product_versions v
    order by v.custom_product_id, v.version_no desc
  ),
  base_items as (
    select
      bo.id as order_id,
      bo.salesperson_id,
      bo.shop_id,
      bo.shop_name_snapshot,
      bo.order_date,
      bo.currency,
      coalesce(nullif(btrim(c.country), ''), '') as country,
      i.product_id,
      i.custom_product_id,
      i.name_snapshot,
      i.sku_snapshot,
      i.quantity,
      i.line_amount,
      i.daily_shipping_category,
      coalesce(p.group_id, lcg.product_group_id) as product_group_id,
      pg.name as product_group_name,
      pr.chinese_name as salesperson_chinese_name,
      pr.full_name as salesperson_full_name,
      pr.email as salesperson_email
    from public.business_order_items i
    join public.business_orders bo on bo.id = i.order_id
    left join public.products p on p.id = i.product_id
    left join public.business_custom_product_versions cv on cv.id = i.custom_product_version_id
    left join latest_custom_groups lcg on lcg.custom_product_id = i.custom_product_id
    left join public.product_groups pg on pg.id = coalesce(p.group_id, lcg.product_group_id)
    left join public.customers c on c.id = bo.customer_id
    left join public.profiles pr on pr.id = bo.salesperson_id
    where bo.voided_at is null
      and (p_date_from is null or bo.order_date >= p_date_from)
      and (p_date_to is null or bo.order_date <= p_date_to)
      and (p_created_from is null or (bo.created_at at time zone 'Asia/Shanghai')::date >= p_created_from)
      and (p_created_to is null or (bo.created_at at time zone 'Asia/Shanghai')::date <= p_created_to)
      and (p_salesperson_ids is null or array_length(p_salesperson_ids, 1) is null
        or bo.salesperson_id = any (p_salesperson_ids))
      and (p_shop_ids is null or array_length(p_shop_ids, 1) is null
        or bo.shop_id = any (p_shop_ids))
      and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
        or bo.shop_group_id = any (p_shop_group_ids))
      and (p_product_group_ids is null or array_length(p_product_group_ids, 1) is null
        or coalesce(p.group_id, lcg.product_group_id) = any (p_product_group_ids))
      and (p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
        or i.daily_shipping_category::text = any (p_shipping_categories))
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
  ), dimensioned_items as (
    select
      bi.*,
      case p_dimension_1
        when 'salesperson' then coalesce(bi.salesperson_id::text, '')
        when 'shop' then coalesce(bi.shop_id::text, '')
        when 'country' then bi.country
        when 'product' then case
          when bi.product_id is not null then 'catalog:' || bi.product_id::text
          when bi.custom_product_id is not null then 'custom:' || bi.custom_product_id::text
          else 'snapshot:' || bi.name_snapshot || ':' || bi.sku_snapshot
        end
        when 'product_group' then coalesce(bi.product_group_id::text, '')
        when 'shipping_category' then coalesce(bi.daily_shipping_category::text, '')
        when 'date' then bi.order_date::text
        when 'month' then to_char(bi.order_date, 'YYYY-MM')
      end as dimension_1_key,
      case p_dimension_1
        when 'salesperson' then coalesce(nullif(btrim(bi.salesperson_chinese_name), ''), nullif(btrim(bi.salesperson_full_name), ''), bi.salesperson_email, '(未分配)')
        when 'shop' then coalesce(nullif(btrim(bi.shop_name_snapshot), ''), '(未分配)')
        when 'country' then coalesce(nullif(bi.country, ''), '(未填写)')
        when 'product' then coalesce(nullif(btrim(bi.name_snapshot), ''), '(未命名产品)')
        when 'product_group' then coalesce(bi.product_group_name, '(未分组)')
        when 'shipping_category' then case bi.daily_shipping_category::text when 'custom' then '定制' when 'stock' then '现货' when 'sample' then '现货样品' when 'custom_sample' then '定制打样' when 'purchase' then '外采' else '(未填写)' end
        when 'date' then bi.order_date::text
        when 'month' then to_char(bi.order_date, 'YYYY-MM')
      end as dimension_1_label,
      case p_dimension_2
        when 'salesperson' then coalesce(bi.salesperson_id::text, '')
        when 'shop' then coalesce(bi.shop_id::text, '')
        when 'country' then bi.country
        when 'product' then case
          when bi.product_id is not null then 'catalog:' || bi.product_id::text
          when bi.custom_product_id is not null then 'custom:' || bi.custom_product_id::text
          else 'snapshot:' || bi.name_snapshot || ':' || bi.sku_snapshot
        end
        when 'product_group' then coalesce(bi.product_group_id::text, '')
        when 'shipping_category' then coalesce(bi.daily_shipping_category::text, '')
        when 'date' then bi.order_date::text
        when 'month' then to_char(bi.order_date, 'YYYY-MM')
      end as dimension_2_key,
      case p_dimension_2
        when 'salesperson' then coalesce(nullif(btrim(bi.salesperson_chinese_name), ''), nullif(btrim(bi.salesperson_full_name), ''), bi.salesperson_email, '(未分配)')
        when 'shop' then coalesce(nullif(btrim(bi.shop_name_snapshot), ''), '(未分配)')
        when 'country' then coalesce(nullif(bi.country, ''), '(未填写)')
        when 'product' then coalesce(nullif(btrim(bi.name_snapshot), ''), '(未命名产品)')
        when 'product_group' then coalesce(bi.product_group_name, '(未分组)')
        when 'shipping_category' then case bi.daily_shipping_category::text when 'custom' then '定制' when 'stock' then '现货' when 'sample' then '现货样品' when 'custom_sample' then '定制打样' when 'purchase' then '外采' else '(未填写)' end
        when 'date' then bi.order_date::text
        when 'month' then to_char(bi.order_date, 'YYYY-MM')
      end as dimension_2_label,
      case p_dimension_3
        when 'salesperson' then coalesce(bi.salesperson_id::text, '')
        when 'shop' then coalesce(bi.shop_id::text, '')
        when 'country' then bi.country
        when 'product' then case
          when bi.product_id is not null then 'catalog:' || bi.product_id::text
          when bi.custom_product_id is not null then 'custom:' || bi.custom_product_id::text
          else 'snapshot:' || bi.name_snapshot || ':' || bi.sku_snapshot
        end
        when 'product_group' then coalesce(bi.product_group_id::text, '')
        when 'shipping_category' then coalesce(bi.daily_shipping_category::text, '')
        when 'date' then bi.order_date::text
        when 'month' then to_char(bi.order_date, 'YYYY-MM')
      end as dimension_3_key,
      case p_dimension_3
        when 'salesperson' then coalesce(nullif(btrim(bi.salesperson_chinese_name), ''), nullif(btrim(bi.salesperson_full_name), ''), bi.salesperson_email, '(未分配)')
        when 'shop' then coalesce(nullif(btrim(bi.shop_name_snapshot), ''), '(未分配)')
        when 'country' then coalesce(nullif(bi.country, ''), '(未填写)')
        when 'product' then coalesce(nullif(btrim(bi.name_snapshot), ''), '(未命名产品)')
        when 'product_group' then coalesce(bi.product_group_name, '(未分组)')
        when 'shipping_category' then case bi.daily_shipping_category::text when 'custom' then '定制' when 'stock' then '现货' when 'sample' then '现货样品' when 'custom_sample' then '定制打样' when 'purchase' then '外采' else '(未填写)' end
        when 'date' then bi.order_date::text
        when 'month' then to_char(bi.order_date, 'YYYY-MM')
      end as dimension_3_label
    from base_items bi
  )
  select
    di.dimension_1_key,
    di.dimension_1_label,
    di.dimension_2_key,
    di.dimension_2_label,
    di.dimension_3_key,
    di.dimension_3_label,
    count(distinct di.order_id),
    coalesce(sum(di.quantity), 0),
    coalesce(sum(di.line_amount) filter (where di.currency = 'CNY'), 0),
    coalesce(sum(di.line_amount) filter (where di.currency = 'USD'), 0)
  from dimensioned_items di
  group by
    di.dimension_1_key, di.dimension_1_label,
    di.dimension_2_key, di.dimension_2_label,
    di.dimension_3_key, di.dimension_3_label
  order by
    coalesce(sum(di.line_amount) filter (where di.currency = 'CNY'), 0) desc,
    coalesce(sum(di.line_amount) filter (where di.currency = 'USD'), 0) desc,
    di.dimension_1_label, di.dimension_2_label, di.dimension_3_label;
end;
$$;

revoke all on function public.get_business_performance_multi_dimension(text, text, text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_multi_dimension(text, text, text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  to authenticated, service_role;

drop function if exists public.get_business_performance_customer_cohorts(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[]);

create or replace function public.get_business_performance_customer_cohorts(
  p_date_from date default null,
  p_date_to date default null,
  p_received_from date default null,
  p_received_to date default null,
  p_created_from date default null,
  p_created_to date default null,
  p_salesperson_ids uuid[] default null,
  p_shop_ids uuid[] default null,
  p_product_group_ids uuid[] default null,
  p_shipping_categories text[] default null
,
  p_shop_group_ids uuid[] default null
)
returns table (
  section text,
  period_key text,
  period_label text,
  period_start date,
  period_end date,
  new_customer_count bigint,
  new_order_count bigint,
  new_amount_cny numeric,
  new_amount_usd numeric,
  new_amount_cny_equivalent numeric,
  old_customer_count bigint,
  old_order_count bigint,
  old_amount_cny numeric,
  old_amount_usd numeric,
  old_amount_cny_equivalent numeric,
  unbound_order_count bigint,
  unbound_amount_cny numeric,
  unbound_amount_usd numeric,
  unbound_amount_cny_equivalent numeric,
  first_year_amount_cny numeric,
  first_year_amount_usd numeric,
  one_two_year_amount_cny numeric,
  one_two_year_amount_usd numeric,
  two_plus_year_amount_cny numeric,
  two_plus_year_amount_usd numeric,
  active_customer_count bigint,
  prior_active_customer_count bigint,
  retained_customer_count bigint
)
language plpgsql
security definer
set search_path = public
stable
as $$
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
           bo.customer_id,
           bo.order_date,
           bo.currency,
           coalesce(bo.total_amount, 0) as total_amount,
           coalesce(bo.total_cny, 0) as total_cny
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
      and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
           or bo.shop_group_id = any (p_shop_group_ids))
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
  amount_orders as (
    select fo.id, fo.customer_id, fo.order_date, fo.currency, fo.total_amount, fo.total_cny
    from filtered_orders fo
    where p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
       or exists (
         select 1
         from public.business_order_items i
         where i.order_id = fo.id
           and i.daily_shipping_category::text = any (p_shipping_categories)
       )
  ),
  customer_first_orders as (
    select bo.customer_id, min(bo.order_date) as first_order_date
    from public.business_orders bo
    where bo.voided_at is null
      and bo.customer_id in (
        select distinct ao.customer_id from amount_orders ao where ao.customer_id is not null
      )
      and public.can_view_business_order(bo.id)
    group by bo.customer_id
  ),
  classified as (
    select ao.id,
           ao.customer_id,
           ao.order_date,
           ao.currency,
           ao.total_amount,
           ao.total_cny,
           date_trunc('month', ao.order_date)::date as order_month,
           cfo.first_order_date,
           date_trunc('month', cfo.first_order_date)::date as first_order_month
    from amount_orders ao
    left join customer_first_orders cfo on cfo.customer_id = ao.customer_id
  ),
  month_bounds as (
    select date_trunc('month', coalesce(p_date_from, (v_today - interval '11 months')::date))::date as start_month,
           date_trunc('month', coalesce(p_date_to, v_today))::date as end_month
  ),
  month_series as (
    select generate_series(mb.start_month, mb.end_month, interval '1 month')::date as month_start
    from month_bounds mb
  ),
  month_agg as (
    select c.order_month as month_start,
           count(distinct c.customer_id) filter (where c.customer_id is not null and c.first_order_month = c.order_month) as new_customer_count,
           count(*) filter (where c.customer_id is not null and c.first_order_month = c.order_month) as new_order_count,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.first_order_month = c.order_month and c.currency = 'CNY'), 0) as new_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.first_order_month = c.order_month and c.currency = 'USD'), 0) as new_amount_usd,
           coalesce(sum(c.total_cny) filter (where c.customer_id is not null and c.first_order_month = c.order_month), 0) as new_amount_cny_equivalent,
           count(distinct c.customer_id) filter (where c.customer_id is not null and c.first_order_month < c.order_month) as old_customer_count,
           count(*) filter (where c.customer_id is not null and c.first_order_month < c.order_month) as old_order_count,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.first_order_month < c.order_month and c.currency = 'CNY'), 0) as old_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.first_order_month < c.order_month and c.currency = 'USD'), 0) as old_amount_usd,
           coalesce(sum(c.total_cny) filter (where c.customer_id is not null and c.first_order_month < c.order_month), 0) as old_amount_cny_equivalent,
           count(*) filter (where c.customer_id is null) as unbound_order_count,
           coalesce(sum(c.total_amount) filter (where c.customer_id is null and c.currency = 'CNY'), 0) as unbound_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is null and c.currency = 'USD'), 0) as unbound_amount_usd,
           coalesce(sum(c.total_cny) filter (where c.customer_id is null), 0) as unbound_amount_cny_equivalent
    from classified c
    group by c.order_month
  ),
  month_rows as (
    select 'month'::text as section,
           to_char(ms.month_start, 'YYYY-MM') as period_key,
           to_char(ms.month_start, 'YYYY-MM') as period_label,
           ms.month_start as period_start,
           (ms.month_start + interval '1 month - 1 day')::date as period_end,
           coalesce(ma.new_customer_count, 0) as new_customer_count,
           coalesce(ma.new_order_count, 0) as new_order_count,
           coalesce(ma.new_amount_cny, 0) as new_amount_cny,
           coalesce(ma.new_amount_usd, 0) as new_amount_usd,
           coalesce(ma.new_amount_cny_equivalent, 0) as new_amount_cny_equivalent,
           coalesce(ma.old_customer_count, 0) as old_customer_count,
           coalesce(ma.old_order_count, 0) as old_order_count,
           coalesce(ma.old_amount_cny, 0) as old_amount_cny,
           coalesce(ma.old_amount_usd, 0) as old_amount_usd,
           coalesce(ma.old_amount_cny_equivalent, 0) as old_amount_cny_equivalent,
           coalesce(ma.unbound_order_count, 0) as unbound_order_count,
           coalesce(ma.unbound_amount_cny, 0) as unbound_amount_cny,
           coalesce(ma.unbound_amount_usd, 0) as unbound_amount_usd,
           coalesce(ma.unbound_amount_cny_equivalent, 0) as unbound_amount_cny_equivalent,
           0::numeric as first_year_amount_cny,
           0::numeric as first_year_amount_usd,
           0::numeric as one_two_year_amount_cny,
           0::numeric as one_two_year_amount_usd,
           0::numeric as two_plus_amount_cny,
           0::numeric as two_plus_amount_usd,
           0::bigint as active_customer_count,
           0::bigint as prior_active_customer_count,
           0::bigint as retained_customer_count
    from month_series ms
    left join month_agg ma on ma.month_start = ms.month_start
  ),
  calendar_periods as (
    select distinct
           date_trunc('year', c.order_date)::date as period_start,
           (date_trunc('year', c.order_date) + interval '1 year - 1 day')::date as period_end,
           to_char(c.order_date, 'YYYY') as period_key,
           to_char(c.order_date, 'YYYY') || ' 年' as period_label
    from classified c
  ),
  rolling_periods as (
    select p.period_start,
           p.period_end,
           to_char(p.period_start, 'YYYY-MM') || '~' || to_char(p.period_end, 'YYYY-MM') as period_key,
           to_char(p.period_start, 'YYYY-MM') || ' ~ ' || to_char(p.period_end, 'YYYY-MM') as period_label
    from (
      select (date_trunc('month', v_today::timestamp) - ((k * 12 + 11) * interval '1 month'))::date as period_start,
             (date_trunc('month', v_today::timestamp) + interval '1 month' - ((k * 12) * interval '1 month'))::date - 1 as period_end
      from generate_series(0, 9) as k
    ) p
    where exists (
      select 1 from classified c
      where c.order_date between p.period_start and p.period_end
    )
  ),
  periods as (
    select 'period_calendar'::text as section, cp.period_start, cp.period_end, cp.period_key, cp.period_label
    from calendar_periods cp
    union all
    select 'period_rolling'::text as section, rp.period_start, rp.period_end, rp.period_key, rp.period_label
    from rolling_periods rp
  ),
  periods_with_prev as (
    select p.section,
           p.period_start,
           p.period_end,
           p.period_key,
           p.period_label,
           lag(p.period_start) over (partition by p.section order by p.period_start) as prev_start
    from periods p
  ),
  period_agg as (
    select pp.section,
           pp.period_key,
           pp.period_label,
           pp.period_start,
           pp.period_end,
           count(distinct c.customer_id) filter (where c.customer_id is not null and c.first_order_date between pp.period_start and pp.period_end) as new_customer_count,
           count(*) filter (where c.customer_id is not null and c.first_order_date between pp.period_start and pp.period_end) as new_order_count,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.first_order_date between pp.period_start and pp.period_end and c.currency = 'CNY'), 0) as new_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.first_order_date between pp.period_start and pp.period_end and c.currency = 'USD'), 0) as new_amount_usd,
           coalesce(sum(c.total_cny) filter (where c.customer_id is not null and c.first_order_date between pp.period_start and pp.period_end), 0) as new_amount_cny_equivalent,
           count(distinct c.customer_id) filter (where c.customer_id is not null and c.first_order_date < pp.period_start) as old_customer_count,
           count(*) filter (where c.customer_id is not null and c.first_order_date < pp.period_start) as old_order_count,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.first_order_date < pp.period_start and c.currency = 'CNY'), 0) as old_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.first_order_date < pp.period_start and c.currency = 'USD'), 0) as old_amount_usd,
           coalesce(sum(c.total_cny) filter (where c.customer_id is not null and c.first_order_date < pp.period_start), 0) as old_amount_cny_equivalent,
           count(*) filter (where c.customer_id is null) as unbound_order_count,
           coalesce(sum(c.total_amount) filter (where c.customer_id is null and c.currency = 'CNY'), 0) as unbound_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is null and c.currency = 'USD'), 0) as unbound_amount_usd,
           coalesce(sum(c.total_cny) filter (where c.customer_id is null), 0) as unbound_amount_cny_equivalent,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.currency = 'CNY' and c.order_date < c.first_order_date + interval '12 months'), 0) as first_year_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.currency = 'USD' and c.order_date < c.first_order_date + interval '12 months'), 0) as first_year_amount_usd,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.currency = 'CNY' and c.order_date >= c.first_order_date + interval '12 months' and c.order_date < c.first_order_date + interval '24 months'), 0) as one_two_year_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.currency = 'USD' and c.order_date >= c.first_order_date + interval '12 months' and c.order_date < c.first_order_date + interval '24 months'), 0) as one_two_year_amount_usd,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.currency = 'CNY' and c.order_date >= c.first_order_date + interval '24 months'), 0) as two_plus_amount_cny,
           coalesce(sum(c.total_amount) filter (where c.customer_id is not null and c.currency = 'USD' and c.order_date >= c.first_order_date + interval '24 months'), 0) as two_plus_amount_usd
    from periods_with_prev pp
    left join classified c on c.order_date between pp.period_start and pp.period_end
    group by pp.section, pp.period_key, pp.period_label, pp.period_start, pp.period_end
  ),
  period_customer_sets as (
    select pp.section, pp.period_start, c.customer_id
    from periods_with_prev pp
    join classified c on c.customer_id is not null
      and c.order_date between pp.period_start and pp.period_end
    group by pp.section, pp.period_start, c.customer_id
  ),
  period_retention as (
    select pp.section,
           pp.period_start,
           (select count(*) from period_customer_sets s
             where s.section = pp.section and s.period_start = pp.period_start) as active_customer_count,
           (select count(*) from period_customer_sets s
             where s.section = pp.section and s.period_start = pp.prev_start) as prior_active_customer_count,
           (select count(*)
              from period_customer_sets cur
              join period_customer_sets prev
                on prev.section = cur.section
               and prev.period_start = pp.prev_start
               and prev.customer_id = cur.customer_id
             where cur.section = pp.section and cur.period_start = pp.period_start) as retained_customer_count
    from periods_with_prev pp
  ),
  period_rows as (
    select pa.section,
           pa.period_key,
           pa.period_label,
           pa.period_start,
           pa.period_end,
           pa.new_customer_count,
           pa.new_order_count,
           pa.new_amount_cny,
           pa.new_amount_usd,
           pa.new_amount_cny_equivalent,
           pa.old_customer_count,
           pa.old_order_count,
           pa.old_amount_cny,
           pa.old_amount_usd,
           pa.old_amount_cny_equivalent,
           pa.unbound_order_count,
           pa.unbound_amount_cny,
           pa.unbound_amount_usd,
           pa.unbound_amount_cny_equivalent,
           pa.first_year_amount_cny,
           pa.first_year_amount_usd,
           pa.one_two_year_amount_cny,
           pa.one_two_year_amount_usd,
           pa.two_plus_amount_cny,
           pa.two_plus_amount_usd,
           coalesce(pr.active_customer_count, 0) as active_customer_count,
           coalesce(pr.prior_active_customer_count, 0) as prior_active_customer_count,
           coalesce(pr.retained_customer_count, 0) as retained_customer_count
    from period_agg pa
    left join period_retention pr
      on pr.section = pa.section and pr.period_start = pa.period_start
  )
  select *
  from (
    select * from month_rows
    union all
    select * from period_rows
  ) cohort_rows
  order by cohort_rows.section, cohort_rows.period_start;
end;
$$;

revoke all on function public.get_business_performance_customer_cohorts(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_customer_cohorts(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])
  to authenticated, service_role;

drop function if exists public.get_business_performance_new_customer_first_year(date, date, uuid[], uuid[], uuid[], text[]);

create or replace function public.get_business_performance_new_customer_first_year(
  p_window_from date,
  p_window_to date,
  p_salesperson_ids uuid[] default null,
  p_shop_ids uuid[] default null,
  p_product_group_ids uuid[] default null,
  p_shipping_categories text[] default null
,
  p_shop_group_ids uuid[] default null
)
returns table (
  period_key text,
  period_start date,
  customer_count bigint,
  first_order_count bigint,
  first_order_amount_cny numeric,
  first_order_amount_usd numeric,
  follow_up_order_count bigint,
  follow_up_amount_cny numeric,
  follow_up_amount_usd numeric,
  first_year_order_count bigint,
  first_year_amount_cny numeric,
  first_year_amount_usd numeric
)
language plpgsql
security definer
set search_path = public
stable
as $$
begin
  return query
  with latest_custom_groups as (
    select distinct on (v.custom_product_id) v.custom_product_id, v.product_group_id
    from public.business_custom_product_versions v
    order by v.custom_product_id, v.version_no desc
  ),
  visible_orders as (
    select bo.id,
           bo.customer_id,
           bo.order_date,
           bo.currency,
           coalesce(bo.total_amount, 0) as total_amount
    from public.business_orders bo
    where bo.voided_at is null
      and bo.customer_id is not null
      and (p_salesperson_ids is null or array_length(p_salesperson_ids, 1) is null
           or bo.salesperson_id = any (p_salesperson_ids))
      and (p_shop_ids is null or array_length(p_shop_ids, 1) is null
           or bo.shop_id = any (p_shop_ids))
      and (p_shop_group_ids is null or array_length(p_shop_group_ids, 1) is null
           or bo.shop_group_id = any (p_shop_group_ids))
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
      and (p_shipping_categories is null or array_length(p_shipping_categories, 1) is null
           or exists (
             select 1
             from public.business_order_items i
             where i.order_id = bo.id
               and i.daily_shipping_category::text = any (p_shipping_categories)
           ))
      and public.can_view_business_order(bo.id)
  ),
  customer_first_orders as (
    select bo.customer_id, min(bo.order_date) as first_order_date
    from public.business_orders bo
    where bo.voided_at is null
      and bo.customer_id in (select distinct vo.customer_id from visible_orders vo)
      and public.can_view_business_order(bo.id)
    group by bo.customer_id
  ),
  cohort as (
    select cfo.customer_id, cfo.first_order_date
    from customer_first_orders cfo
    where cfo.first_order_date between p_window_from and p_window_to
  ),
  cohort_orders as (
    select vo.customer_id,
           date_trunc('month', c.first_order_date)::date as first_order_month,
           (vo.order_date = c.first_order_date) as is_first_order,
           vo.currency,
           vo.total_amount
    from visible_orders vo
    join cohort c on c.customer_id = vo.customer_id
    where vo.order_date >= c.first_order_date
      and vo.order_date < c.first_order_date + interval '12 months'
  )
  select to_char(co.first_order_month, 'YYYY-MM') as period_key,
         co.first_order_month as period_start,
         count(distinct co.customer_id) as customer_count,
         count(*) filter (where co.is_first_order) as first_order_count,
         coalesce(sum(co.total_amount) filter (where co.is_first_order and co.currency = 'CNY'), 0) as first_order_amount_cny,
         coalesce(sum(co.total_amount) filter (where co.is_first_order and co.currency = 'USD'), 0) as first_order_amount_usd,
         count(*) filter (where not co.is_first_order) as follow_up_order_count,
         coalesce(sum(co.total_amount) filter (where not co.is_first_order and co.currency = 'CNY'), 0) as follow_up_amount_cny,
         coalesce(sum(co.total_amount) filter (where not co.is_first_order and co.currency = 'USD'), 0) as follow_up_amount_usd,
         count(*) as first_year_order_count,
         coalesce(sum(co.total_amount) filter (where co.currency = 'CNY'), 0) as first_year_amount_cny,
         coalesce(sum(co.total_amount) filter (where co.currency = 'USD'), 0) as first_year_amount_usd
  from cohort_orders co
  group by co.first_order_month
  order by co.first_order_month;
end;
$$;

revoke all on function public.get_business_performance_new_customer_first_year(date, date, uuid[], uuid[], uuid[], text[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_new_customer_first_year(date, date, uuid[], uuid[], uuid[], text[], uuid[])
  to authenticated, service_role;

-- 店铺分组选项（含按店铺默认币种 / 订单主币种推断的展示币种）
create or replace function public.get_business_performance_shop_groups()
returns table (
  shop_group_id uuid,
  shop_group_name text,
  currency text
)
language sql
stable
security definer
set search_path = public
as $function$
  select
    g.id as shop_group_id,
    g.name as shop_group_name,
    coalesce(
      (
        select s.default_currency::text
        from public.finance_daily_order_shops s
        where s.group_id = g.id
          and s.deleted_at is null
        group by s.default_currency
        order by count(*) desc, s.default_currency
        limit 1
      ),
      (
        select bo.currency::text
        from public.business_orders bo
        where bo.shop_group_id = g.id
          and bo.voided_at is null
          and public.can_view_business_order(bo.id)
        group by bo.currency
        order by coalesce(sum(bo.total_amount), 0) desc, bo.currency
        limit 1
      ),
      'CNY'
    ) as currency
  from public.finance_daily_order_shop_groups g
  where exists (
    select 1
    from public.profiles me
    where me.id = (select auth.uid())
      and me.status::text = 'approved'
  )
  order by g.name, g.id;
$function$;

revoke all on function public.get_business_performance_shop_groups()
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_shop_groups()
  to authenticated, service_role;

-- 年度月度订单额与收款额（按店铺分组 / 月份 / 币种）
create or replace function public.get_business_performance_monthly_overview(
  p_date_from date,
  p_date_to date,
  p_salesperson_ids uuid[] default null,
  p_shop_group_ids uuid[] default null
)
returns table (
  shop_group_id uuid,
  shop_group_name text,
  month_key text,
  currency text,
  order_count bigint,
  order_total_amount numeric,
  received_amount numeric
)
language sql
stable
security definer
set search_path = public
as $function$
  with base_orders as (
    select
      bo.id,
      bo.shop_group_id,
      bo.order_date,
      bo.currency,
      coalesce(bo.total_amount, 0) as total_amount,
      coalesce(bo.total_sales_amount, 0) as total_sales_amount,
      bo.exchange_rate_to_cny
    from public.business_orders bo
    where bo.voided_at is null
      and (
        p_salesperson_ids is null
        or array_length(p_salesperson_ids, 1) is null
        or bo.salesperson_id = any (p_salesperson_ids)
      )
      and (
        p_shop_group_ids is null
        or array_length(p_shop_group_ids, 1) is null
        or bo.shop_group_id = any (p_shop_group_ids)
      )
      and public.can_view_business_order(bo.id)
  ),
  append_all as (
    select i.order_id,
           coalesce(sum(coalesce(i.sales_total_amount, 0)), 0) as append_total
    from public.business_order_items i
    where i.origin = 'append'
    group by i.order_id
  ),
  order_totals as (
    select
      bo.shop_group_id,
      to_char(bo.order_date, 'YYYY-MM') as month_key,
      bo.currency::text as currency,
      count(*)::bigint as order_count,
      coalesce(sum(bo.total_amount), 0)::numeric as order_total_amount
    from base_orders bo
    where bo.order_date >= p_date_from
      and bo.order_date <= p_date_to
    group by bo.shop_group_id, to_char(bo.order_date, 'YYYY-MM'), bo.currency
  ),
  receipt_lines as (
    -- 建单实收扣掉全部追加行后的余额，归订单下单日期所在月
    select
      bo.shop_group_id,
      to_char(bo.order_date, 'YYYY-MM') as month_key,
      bo.currency::text as currency,
      greatest(bo.total_sales_amount - coalesce(ap.append_total, 0), 0)::numeric as amount
    from base_orders bo
    left join append_all ap on ap.order_id = bo.id
    where bo.order_date >= p_date_from
      and bo.order_date <= p_date_to
      and greatest(bo.total_sales_amount - coalesce(ap.append_total, 0), 0) > 0
    union all
    -- 追加行实收，按追加行创建时间（上海日期）归月
    select
      bo.shop_group_id,
      to_char(i.created_at at time zone 'Asia/Shanghai', 'YYYY-MM') as month_key,
      bo.currency::text as currency,
      coalesce(i.sales_total_amount, 0)::numeric as amount
    from base_orders bo
    join public.business_order_items i on i.order_id = bo.id and i.origin = 'append'
    where (i.created_at at time zone 'Asia/Shanghai')::date >= p_date_from
      and (i.created_at at time zone 'Asia/Shanghai')::date <= p_date_to
      and coalesce(i.sales_total_amount, 0) <> 0
    union all
    -- 转账分摊实收，按到账日期（上海日期）归月，并折算为订单币种原币
    select
      bo.shop_group_id,
      to_char(t.received_at at time zone 'Asia/Shanghai', 'YYYY-MM') as month_key,
      bo.currency::text as currency,
      (case
        when t.currency = bo.currency then a.amount
        when bo.currency = 'CNY' then a.amount
          * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end)
        when t.currency = 'CNY' then a.amount
          / nullif(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
        else a.amount
          * (case when t.currency = 'CNY' then 1 else t.exchange_rate_to_cny end)
          / nullif(case when bo.currency = 'CNY' then 1 else bo.exchange_rate_to_cny end, 0)
      end)::numeric as amount
    from base_orders bo
    join public.business_order_payment_allocations a on a.order_id = bo.id
    join public.business_customer_transfers t on t.id = a.transfer_id
    where a.voided_at is null
      and t.voided_at is null
      and (t.received_at at time zone 'Asia/Shanghai')::date >= p_date_from
      and (t.received_at at time zone 'Asia/Shanghai')::date <= p_date_to
  ),
  combined as (
    select shop_group_id, month_key, currency, order_count, order_total_amount, 0::numeric as received_amount
    from order_totals
    union all
    select shop_group_id, month_key, currency, 0::bigint, 0::numeric, amount
    from receipt_lines
  ),
  aggregated as (
    select
      shop_group_id,
      month_key,
      currency,
      coalesce(sum(order_count), 0)::bigint as order_count,
      coalesce(sum(order_total_amount), 0)::numeric as order_total_amount,
      coalesce(sum(received_amount), 0)::numeric as received_amount
    from combined
    group by shop_group_id, month_key, currency
  )
  select
    a.shop_group_id,
    coalesce(g.name, '未分组') as shop_group_name,
    a.month_key,
    a.currency,
    a.order_count,
    a.order_total_amount,
    a.received_amount
  from aggregated a
  left join public.finance_daily_order_shop_groups g on g.id = a.shop_group_id
  order by shop_group_name, a.month_key, a.currency;
$function$;

revoke all on function public.get_business_performance_monthly_overview(date, date, uuid[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_monthly_overview(date, date, uuid[], uuid[])
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
