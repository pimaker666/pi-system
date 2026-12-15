-- 0195: 客户近一年下单金额改为按订单原币种汇总展示
--
-- 背景：旧口径在 exchange_rate_to_cny 非空时把美元订单折算进 CNY 列，
-- 未填汇率的美元订单留在 USD 列，导致同一客户同为美元订单却同时显示 CNY/USD。
-- 新口径：按订单自身 currency 汇总近一年有效订单的 total_amount（原币），不做汇率折算。
-- 兼容：保留原有 last_year_amount_cny / last_year_amount_usd 列，口径不变，
--       供旧调用方使用；前端展示与排序/筛选改用 last_year_amounts。

begin;

drop function if exists public.get_customer_order_stats(uuid[]);

create function public.get_customer_order_stats(p_customer_ids uuid[])
returns table (
  customer_id uuid,
  last_year_amount_cny numeric,
  last_year_amount_usd numeric,
  last_year_amounts jsonb,
  last_order_date date,
  custom_order_count integer,
  first_order_date date,
  deal_order_count integer,
  last_year_order_count integer,
  avg_order_interval_days integer
)
language sql
stable
security invoker
set search_path = public
as $$
  with valid_orders as (
    select
      o.id,
      o.customer_id,
      o.order_date,
      o.fulfillment_type,
      o.total_amount,
      o.total_cny,
      o.currency,
      o.exchange_rate_to_cny
    from public.business_orders o
    where o.customer_id = any(p_customer_ids)
      and o.voided_at is null
      and o.status in ('approved', 'completed')
  ),
  item_stats as (
    select
      i.order_id,
      count(*) as item_count,
      count(*) filter (
        where coalesce(i.daily_shipping_category::text, '') not in ('sample', 'custom_sample')
      ) as deal_item_count
    from public.business_order_items i
    where i.order_id in (select id from valid_orders)
    group by i.order_id
  ),
  currency_totals as (
    select
      t.customer_id,
      jsonb_object_agg(t.currency::text, t.amount) as amounts
    from (
      select customer_id, currency, sum(total_amount)::numeric as amount
      from valid_orders
      where order_date >= current_date - interval '365 days'
      group by customer_id, currency
    ) t
    group by t.customer_id
  )
  select
    o.customer_id,
    coalesce(
      sum(o.total_cny) filter (
        where o.order_date >= (current_date - interval '365 days')
          and o.exchange_rate_to_cny is not null
      ),
      0
    )::numeric as last_year_amount_cny,
    coalesce(
      sum(o.total_amount) filter (
        where o.order_date >= (current_date - interval '365 days')
          and o.currency = 'USD'
          and o.exchange_rate_to_cny is null
      ),
      0
    )::numeric as last_year_amount_usd,
    coalesce(ct.amounts, '{}'::jsonb) as last_year_amounts,
    max(o.order_date) as last_order_date,
    (count(*) filter (where o.fulfillment_type = 'custom'))::integer as custom_order_count,
    min(o.order_date) as first_order_date,
    (count(*) filter (
      where coalesce(st.item_count, 0) > 0
        and coalesce(st.deal_item_count, 0) > 0
    ))::integer as deal_order_count,
    (count(*) filter (
      where o.order_date >= (current_date - interval '365 days')
    ))::integer as last_year_order_count,
    case
      when count(*) > 1 then
        round(((max(o.order_date) - min(o.order_date))::numeric) / (count(*) - 1))::integer
      else null
    end as avg_order_interval_days
  from valid_orders o
  left join item_stats st on st.order_id = o.id
  left join currency_totals ct on ct.customer_id = o.customer_id
  group by o.customer_id, ct.amounts
$$;

revoke all on function public.get_customer_order_stats(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_customer_order_stats(uuid[]) to authenticated;

notify pgrst, 'reload schema';

commit;
