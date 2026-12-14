-- 0189: 每日订单金额归一化触发器改用 4 位小数
--
-- 0096 引入的 normalize_adjusted_daily_order_sales_total_0096 在
-- app.adjust_business_order_items_rpc='true'（v5/日订单 RPC 事务内）时
-- 把 total_sales_amount 重算为 round(product + shipping, 2)。
-- 0108 已把金额列与录入精度统一到 4 位小数，2 位取整会把
-- 226589.6512 截成 226589.65，与 total_product_received_amount 不再相等，
-- 触发 business_orders_daily_totals_balance_check，导致日订单保存失败
-- （更新业务订单失败: ... violates check constraint
--   "business_orders_daily_totals_balance_check"）。
--
-- 修复：归一化取整改为 4 位，与 0108 之后各 RPC 的 round(..., 4) 保持一致。

begin;

create or replace function public.normalize_adjusted_daily_order_sales_total_0096()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_setting('app.adjust_business_order_items_rpc', true) = 'true'
     and (
       new.total_product_received_amount is distinct from old.total_product_received_amount
       or new.total_shipping_received_amount is distinct from old.total_shipping_received_amount
     ) then
    new.total_sales_amount := round(
      coalesce(new.total_product_received_amount, 0)
      + coalesce(new.total_shipping_received_amount, 0),
      4
    );
    new.total_sales_overridden := false;
  end if;
  return new;
end;
$$;

revoke all on function public.normalize_adjusted_daily_order_sales_total_0096()
  from public, anon, authenticated, service_role;

commit;
