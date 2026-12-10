-- 0174 整批分摊：允许财务为未关联客户的订单写入/清除产品提成金额
-- 0065 的产品提成写入策略要求 orders.customer_id is not null，导致 1688 整批分摊
-- 无法写入「待补客户」的订单。整批分摊不依赖客户提点，结清时才要求绑定客户。
-- 新增两条仅财务/管理员可用的策略，与原有策略 OR 生效；业务员侧限制保持不变。

begin;

drop policy if exists "business_order_item_commissions_finance_unbound_insert"
  on public.finance_business_order_item_commissions;
create policy "business_order_item_commissions_finance_unbound_insert"
  on public.finance_business_order_item_commissions
  for insert to authenticated
  with check (
    public.is_finance_or_admin()
    and updated_by = (select auth.uid())
    and exists (
      select 1
      from public.business_order_items as items
      join public.business_orders as orders on orders.id = items.order_id
      where items.id = business_order_item_id
        and orders.voided_at is null
    )
  );

drop policy if exists "business_order_item_commissions_finance_unbound_update"
  on public.finance_business_order_item_commissions;
create policy "business_order_item_commissions_finance_unbound_update"
  on public.finance_business_order_item_commissions
  for update to authenticated
  using (
    public.is_finance_or_admin()
    and exists (
      select 1
      from public.business_order_items as items
      join public.business_orders as orders on orders.id = items.order_id
      where items.id = business_order_item_id
        and orders.voided_at is null
    )
  )
  with check (
    public.is_finance_or_admin()
    and updated_by = (select auth.uid())
    and exists (
      select 1
      from public.business_order_items as items
      join public.business_orders as orders on orders.id = items.order_id
      where items.id = business_order_item_id
        and orders.voided_at is null
    )
  );

commit;

notify pgrst, 'reload schema';
