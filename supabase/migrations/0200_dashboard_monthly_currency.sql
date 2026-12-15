-- 0200 工作台「今年每月业绩」双币种月度汇总
-- 按订单下单日期归属月份，返回各月人民币 / 美元订单总金额（原币）与订单数；
-- 仅统计未作废且当前用户可见的订单，支持按业务员 ID 过滤。
-- 可重复执行。

begin;

create or replace function public.get_business_performance_monthly_currency(
  p_date_from date,
  p_date_to date,
  p_salesperson_ids uuid[] default null
)
returns table (
  month_key text,
  currency text,
  order_count bigint,
  total_amount numeric
)
language sql
stable
security definer
set search_path = public
as $function$
  select
    to_char(bo.order_date, 'YYYY-MM') as month_key,
    bo.currency::text as currency,
    count(*)::bigint as order_count,
    coalesce(sum(bo.total_amount), 0)::numeric as total_amount
  from public.business_orders bo
  where bo.voided_at is null
    and bo.order_date >= p_date_from
    and bo.order_date <= p_date_to
    and (
      p_salesperson_ids is null
      or array_length(p_salesperson_ids, 1) is null
      or bo.salesperson_id = any (p_salesperson_ids)
    )
    and public.can_view_business_order(bo.id)
  group by to_char(bo.order_date, 'YYYY-MM'), bo.currency
  order by month_key, currency;
$function$;

revoke all on function public.get_business_performance_monthly_currency(date, date, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_monthly_currency(date, date, uuid[])
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
