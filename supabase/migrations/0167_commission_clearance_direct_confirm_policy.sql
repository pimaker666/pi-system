-- 0167_commission_clearance_direct_confirm_policy.sql
-- 财务「财务直接结清」在提交时就写入 status = 'confirmed'，但 0070 的 INSERT 策略只允许 status = 'pending'，
-- 新建结清行时数据库直接报 new row violates row-level security policy for table
-- "finance_business_order_item_commission_clearances"。
-- 已结清过的行走 upsert 更新不受影响，所以只在“首次结清”时暴露。
-- 放宽为：财务/管理员可插入 pending 或 confirmed；confirmed 必须提交人与确认人都是本人且 confirmed_at 非空。
-- 其他人本来就无法插入（is_finance_or_admin），订单有效性校验保持不变。

begin;

drop policy if exists "business_order_item_commission_clearances_insert"
  on public.finance_business_order_item_commission_clearances;

create policy "business_order_item_commission_clearances_insert"
  on public.finance_business_order_item_commission_clearances
  for insert to authenticated
  with check (
    public.is_finance_or_admin()
    and submitted_by = (select auth.uid())
    and (
      status = 'pending'
      or (
        status = 'confirmed'
        and confirmed_by = (select auth.uid())
        and confirmed_at is not null
      )
    )
    and exists (
      select 1
      from public.business_order_items as items
      join public.business_orders as orders on orders.id = items.order_id
      where items.id = business_order_item_id
        and orders.voided_at is null
        and orders.status in ('approved', 'completed')
    )
  );

commit;
