-- 0197 店铺支持删除（软删除）
--
-- 背景：店铺被历史订单（restrict）、利润核算费用（restrict）等外键引用，直接物理删除会
-- 失败或破坏历史数据。改为软删除：标记 deleted_at 并停用，历史订单仍通过 shop_id /
-- shop_name_snapshot 保留归属，不再出现在店铺设置、筛选和新建订单的可选范围内。
-- 约束：
--   1. 已删除店铺不可再被编辑或恢复。
--   2. 仅财务/管理员可删除；重复删除幂等。
--   3. 已关联利润核算费用（直归或分摊）的店铺禁止删除，避免破坏历史费用归属。
--   4. 唯一店铺名索引改为仅约束未删除店铺，删除后允许重新创建同名店铺。

begin;

alter table public.finance_daily_order_shops
  add column if not exists deleted_at timestamptz;

comment on column public.finance_daily_order_shops.deleted_at is
  '软删除时间；非空表示店铺已删除，不再出现在可选列表，历史订单保留快照';

drop index if exists public.idx_daily_order_shops_name_ci;
create unique index idx_daily_order_shops_name_ci
  on public.finance_daily_order_shops (lower(btrim(name)))
  where deleted_at is null;

create or replace function public.guard_deleted_daily_order_shop()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.deleted_at is not null then
    raise exception 'Deleted shop cannot be modified';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_deleted_daily_order_shop()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_daily_order_shops_guard_deleted on public.finance_daily_order_shops;
create trigger trg_daily_order_shops_guard_deleted
  before update on public.finance_daily_order_shops
  for each row execute function public.guard_deleted_daily_order_shop();

create or replace function public.delete_finance_daily_order_shop(p_shop_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_shop public.finance_daily_order_shops%rowtype;
begin
  perform public.assert_daily_order_finance_actor();
  if p_shop_id is null then
    raise exception 'Shop id is required';
  end if;

  select * into v_shop
  from public.finance_daily_order_shops
  where id = p_shop_id
  for update;
  if not found then
    raise exception 'Shop does not exist';
  end if;
  if v_shop.deleted_at is not null then
    return;
  end if;

  if exists (
    select 1 from public.finance_profit_expense_entries where direct_shop_id = p_shop_id
  ) or exists (
    select 1 from public.finance_profit_expense_allocations where shop_id = p_shop_id
  ) then
    raise exception 'Shop is referenced by profit expenses';
  end if;

  update public.finance_daily_order_shops
  set is_active = false, deleted_at = now()
  where id = p_shop_id;
end;
$$;
revoke all on function public.delete_finance_daily_order_shop(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.delete_finance_daily_order_shop(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
