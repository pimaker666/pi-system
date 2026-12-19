-- 0211 财务重查询页 RLS 性能优化
--
-- 背景：利润核算、成本已结算等页面一次要读取数百条订单/商品行/结清明细。
-- business_orders、business_order_items、提成结清等表的 SELECT 策略逐行调用
-- can_view_business_order / can_view_business_order_item，每条记录都要重新走一次
-- 订单可见性判断（内部还有子查询与递归上下级判断），单条统计 SQL 就会到数百毫秒。
--
-- 目标：
--   1. can_view_business_order_item 内联订单可见性判断，去掉逐行嵌套函数调用，
--      并把开销较大的上下级判断放到最后短路；
--   2. 订单/商品行/提成结清等 SELECT 策略先做一次 is_finance_or_admin() 标量子查询
--      （PostgreSQL 会将其缓存为 InitPlan，每个查询只判定一次），财务/管理员直接短路放行，
--      非财务账号仍按原可见性函数逐行判断；
--   3. 补齐提成结清明细按商品行查询的索引，避免批量回查时整表扫描。
-- 幂等：create or replace / create index if not exists / 策略重写前跳过已包含短路判定的策略。

begin;

-- ---------------------------------------------------------------------------
-- 1. 商品行可见性函数：内联订单可见性判断，去掉嵌套 can_view_business_order 调用
-- ---------------------------------------------------------------------------
create or replace function public.can_view_business_order_item(p_item_id uuid)
returns boolean
language sql
stable
security definer
set search_path to public
as $$
  select case
    when (select auth.uid()) is null then false
    when public.is_finance_or_admin() then exists (
      select 1 from public.business_order_items items where items.id = p_item_id
    )
    else exists (
      select 1
      from public.business_order_items items
      join public.business_orders bo on bo.id = items.order_id
      join public.profiles me on me.id = (select auth.uid())
      left join public.customers c on c.id = bo.customer_id
      where items.id = p_item_id
        and me.status::text = 'approved'
        and (
          bo.salesperson_id = me.id
          or c.created_by = me.id
          or exists (
            select 1
            from public.finance_business_order_operator_assignments a
            where a.business_order_id = bo.id
              and a.operator_id = me.id
          )
          or (
            not exists (
              select 1
              from public.finance_business_order_operator_assignments a
              where a.business_order_id = bo.id
            )
            and exists (
              select 1
              from public.finance_shop_operator_rules r
              where r.shop_id = bo.shop_id
                and r.operator_id = me.id
            )
          )
          or public.is_my_subordinate(bo.salesperson_id)
          or public.is_my_subordinate(c.created_by)
        )
    )
  end;
$$;

revoke all on function public.can_view_business_order_item(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.can_view_business_order_item(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 2. 订单可见性相关 SELECT 策略：财务/管理员一次判定后直接短路
-- ---------------------------------------------------------------------------
do $$
declare
  rec record;
  v_qual text;
begin
  for rec in
    select tablename, policyname, qual
    from pg_policies
    where schemaname = 'public'
      and cmd = 'SELECT'
      and (tablename || '.' || policyname) = any (array[
        'business_orders.business_orders_select',
        'business_order_items.business_order_items_select',
        'business_order_amount_revisions.business_order_amount_revisions_select',
        'business_order_attachments.business_order_attachments_select',
        'business_order_payment_allocations.business_order_payment_allocations_select',
        'business_order_payments.business_order_payments_select',
        'business_order_return_items.business_order_return_items_select',
        'business_order_returns.business_order_returns_select',
        'business_order_shipment_items.business_order_shipment_items_select',
        'business_order_shipments.business_order_shipments_select',
        'finance_business_order_commission_freight_clearances.business_order_freight_clearances_select',
        'finance_business_order_commissions.business_order_commissions_select',
        'finance_business_order_item_commission_clearances.business_order_item_commission_clearances_select',
        'finance_business_order_item_commissions.business_order_item_commissions_select',
        'finance_business_order_operator_assignments.business_order_operator_assignments_select',
        'finance_business_order_operator_commission_clearances.business_order_operator_commission_clearances_select',
        'finance_business_order_operator_commission_item_rates.operator_commission_item_rates_select',
        'finance_business_order_operator_commission_overrides.operator_commission_overrides_select'
      ])
  loop
    v_qual := rec.qual;
    continue when v_qual is null;
    continue when position('is_finance_or_admin()' in v_qual) > 0;
    execute format(
      'alter policy %I on public.%I using ((select public.is_finance_or_admin()) or (%s))',
      rec.policyname,
      rec.tablename,
      v_qual
    );
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 3. 其他高频财务查询表：is_finance_or_admin() 每查询只判定一次
-- ---------------------------------------------------------------------------
alter policy business_order_item_settlements_select
  on public.finance_business_order_item_settlements
  using ((select public.is_finance_or_admin()) or settled_by = (select auth.uid()));

alter policy business_order_profit_fees_select
  on public.finance_business_order_profit_fees
  using ((select public.is_finance_or_admin()));

alter policy business_order_item_cost_overrides_select
  on public.finance_business_order_item_cost_overrides
  using ((select public.is_finance_or_admin()));

alter policy business_order_item_cost_adjustments_select
  on public.finance_business_order_item_cost_adjustments
  using ((select public.is_finance_or_admin()));

-- ---------------------------------------------------------------------------
-- 4. 提成结清明细按商品行批量回查索引
-- ---------------------------------------------------------------------------
create index if not exists idx_finance_business_order_item_commission_clearances_item
  on public.finance_business_order_item_commission_clearances (business_order_item_id);

commit;
