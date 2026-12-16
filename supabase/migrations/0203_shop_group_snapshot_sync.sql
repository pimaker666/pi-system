-- 0203: 订单店铺分组快照自动同步
--
-- business_orders.shop_group_id / shop_group_name_snapshot 原先只在建单时
-- 写入一次；之后店铺调整分组或分组改名时，历史订单快照不会跟随，导致
-- 业绩年度图出现「未分组」等不一致。
--
-- 本迁移：
-- 1. 回填现有非作废订单的店铺分组快照（当前仅 BO-2026-0369 变为「外贸」）；
-- 2. 店铺调整分组 / 分组改名 / 分组删除时，自动同步历史订单快照；
-- 3. 给日字段锁与关闭锁增加受限旁路：仅当 app.sync_shop_group_snapshot
--    开关为 true 且仅变更两个分组快照字段时放行，其余字段仍按原规则冻结。

begin;

-- ---------------------------------------------------------------------------
-- 1. 守卫函数：仅放行分组快照字段同步
-- ---------------------------------------------------------------------------
create or replace function public.protect_business_order_daily_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_setting('app.adjust_business_order_items_rpc', true) = 'true' then
    return new;
  end if;

  if coalesce(current_setting('app.sync_shop_group_snapshot', true), '') = 'true'
     and row(
       new.shop_id,
       new.shop_name_snapshot,
       new.external_order_number,
       new.daily_shipping_date,
       new.daily_shipping_number,
       new.daily_payment_category,
       new.total_product_received_amount,
       new.total_product_received_overridden,
       new.total_shipping_received_amount,
       new.total_shipping_received_overridden,
       new.total_sales_amount,
       new.total_sales_overridden,
       new.receivable_received_difference_reason
     ) is not distinct from row(
       old.shop_id,
       old.shop_name_snapshot,
       old.external_order_number,
       old.daily_shipping_date,
       old.daily_shipping_number,
       old.daily_payment_category,
       old.total_product_received_amount,
       old.total_product_received_overridden,
       old.total_shipping_received_amount,
       old.total_shipping_received_overridden,
       old.total_sales_amount,
       old.total_sales_overridden,
       old.receivable_received_difference_reason
     ) then
    return new;
  end if;

  if row(
    new.shop_id,
    new.shop_name_snapshot,
    new.shop_group_id,
    new.shop_group_name_snapshot,
    new.external_order_number,
    new.daily_shipping_date,
    new.daily_shipping_number,
    new.daily_payment_category,
    new.total_product_received_amount,
    new.total_product_received_overridden,
    new.total_shipping_received_amount,
    new.total_shipping_received_overridden,
    new.total_sales_amount,
    new.total_sales_overridden,
    new.receivable_received_difference_reason
  ) is distinct from row(
    old.shop_id,
    old.shop_name_snapshot,
    old.shop_group_id,
    old.shop_group_name_snapshot,
    old.external_order_number,
    old.daily_shipping_date,
    old.daily_shipping_number,
    old.daily_payment_category,
    old.total_product_received_amount,
    old.total_product_received_overridden,
    old.total_shipping_received_amount,
    old.total_shipping_received_overridden,
    old.total_sales_amount,
    old.total_sales_overridden,
    old.receivable_received_difference_reason
  ) and (
    exists (
      select 1
      from public.business_order_payment_allocations a
      join public.business_customer_transfers t on t.id = a.transfer_id
      where a.order_id = old.id
        and a.voided_at is null
        and t.voided_at is null
    )
    or exists (
      select 1
      from public.business_order_shipments s
      where s.order_id = old.id and s.voided_at is null
    )
  ) then
    raise exception 'Business order daily fields cannot be changed after payment or shipment';
  end if;
  return new;
end;
$$;
revoke all on function public.protect_business_order_daily_fields()
  from public, anon, authenticated, service_role;

create or replace function public.protect_business_order_closure()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_is_admin boolean;
  v_is_trusted_void boolean := coalesce(
    current_setting('app.void_business_order_rpc', true), ''
  ) = 'true';
begin
  if coalesce(current_setting('app.customer_purge', true), '') = 'true'
     and old.customer_id is not null
     and new.customer_id is null
     and (to_jsonb(new) - array['updated_at', 'total_cny', 'customer_id'])
         is not distinct from
         (to_jsonb(old) - array['updated_at', 'total_cny', 'customer_id']) then
    return new;
  end if;

  if coalesce(current_setting('app.sync_shop_group_snapshot', true), '') = 'true'
     and (to_jsonb(new) - array['shop_group_id', 'shop_group_name_snapshot', 'updated_at', 'total_cny'])
         is not distinct from
         (to_jsonb(old) - array['shop_group_id', 'shop_group_name_snapshot', 'updated_at', 'total_cny']) then
    return new;
  end if;

  if old.voided_at is null and new.voided_at is not null then
    if not v_is_trusted_void then
      raise exception 'Business order can only be voided through the controlled RPC';
    end if;
    if (to_jsonb(new) - array[
      'voided_at', 'voided_by', 'void_reason', 'version', 'updated_at', 'total_cny'
    ]) is distinct from (to_jsonb(old) - array[
      'voided_at', 'voided_by', 'void_reason', 'version', 'updated_at', 'total_cny'
    ]) then
      raise exception 'Order void cannot modify other business order fields';
    end if;
    return new;
  elsif old.voided_at is not null then
    if new.voided_at is distinct from old.voided_at
       or new.voided_by is distinct from old.voided_by
       or new.void_reason is distinct from old.void_reason then
      raise exception 'Business order void is immutable';
    end if;
    if (to_jsonb(new) - array['updated_at', 'total_cny'])
       is distinct from
       (to_jsonb(old) - array['updated_at', 'total_cny']) then
      raise exception 'Voided business order cannot be edited or transitioned';
    end if;
    return new;
  end if;

  if old.closed_at is null and new.closed_at is not null then
    select exists (
      select 1 from public.profiles p
      where p.id = v_uid and p.status::text = 'approved' and p.role::text = 'admin'
    ) into v_is_admin;
    if old.status::text = 'completed' then
      raise exception 'Completed business order cannot be specially closed';
    end if;
    if not v_is_admin or new.closed_by is distinct from v_uid then
      raise exception 'Only an approved administrator can specially close an order';
    end if;
    if (to_jsonb(new) - array[
      'closed_at', 'closed_by', 'close_reason', 'version', 'updated_at', 'total_cny'
    ]) is distinct from (to_jsonb(old) - array[
      'closed_at', 'closed_by', 'close_reason', 'version', 'updated_at', 'total_cny'
    ]) then
      raise exception 'Special close cannot modify other business order fields';
    end if;
  elsif old.closed_at is not null then
    if v_is_trusted_void and (
      to_jsonb(new) - array['payment_status', 'updated_at', 'total_cny']
    ) is not distinct from (
      to_jsonb(old) - array['payment_status', 'updated_at', 'total_cny']
    ) then
      return new;
    end if;
    if new.closed_at is distinct from old.closed_at
       or new.closed_by is distinct from old.closed_by
       or new.close_reason is distinct from old.close_reason then
      raise exception 'Business order closure is immutable';
    end if;
    if (to_jsonb(new) - array['version', 'updated_at', 'total_cny'])
       is distinct from
       (to_jsonb(old) - array['version', 'updated_at', 'total_cny']) then
      raise exception 'Closed business order cannot be edited or transitioned';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_business_order_closure()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. 回填现有订单的店铺分组快照
-- ---------------------------------------------------------------------------
do $$
begin
  perform set_config('app.sync_shop_group_snapshot', 'true', true);

  update public.business_orders bo
     set shop_group_id = s.group_id,
         shop_group_name_snapshot = nullif(btrim(g.name), '')
    from public.finance_daily_order_shops s
    left join public.finance_daily_order_shop_groups g on g.id = s.group_id
   where bo.shop_id = s.id
     and bo.voided_at is null
     and (
       bo.shop_group_id is distinct from s.group_id
       or bo.shop_group_name_snapshot is distinct from nullif(btrim(g.name), '')
     );

  perform set_config('app.sync_shop_group_snapshot', '', true);
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. 同步触发器函数
-- ---------------------------------------------------------------------------
create or replace function public.sync_business_orders_shop_group_from_shop()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_name text;
begin
  if new.group_id is null then
    v_group_name := null;
  else
    select nullif(btrim(g.name), '')
      into v_group_name
      from public.finance_daily_order_shop_groups g
     where g.id = new.group_id;
  end if;

  perform set_config('app.sync_shop_group_snapshot', 'true', true);

  update public.business_orders bo
     set shop_group_id = new.group_id,
         shop_group_name_snapshot = v_group_name
   where bo.shop_id = new.id
     and bo.voided_at is null
     and (
       bo.shop_group_id is distinct from new.group_id
       or bo.shop_group_name_snapshot is distinct from v_group_name
     );

  perform set_config('app.sync_shop_group_snapshot', '', true);
  return null;
end;
$$;
revoke all on function public.sync_business_orders_shop_group_from_shop()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_sync_business_orders_shop_group_from_shop
  on public.finance_daily_order_shops;
create trigger trg_sync_business_orders_shop_group_from_shop
  after update of group_id on public.finance_daily_order_shops
  for each row
  execute function public.sync_business_orders_shop_group_from_shop();

create or replace function public.sync_business_orders_shop_group_from_group()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_name text := nullif(btrim(new.name), '');
begin
  perform set_config('app.sync_shop_group_snapshot', 'true', true);

  update public.business_orders bo
     set shop_group_id = new.id,
         shop_group_name_snapshot = v_group_name
   where bo.voided_at is null
     and (
       bo.shop_id in (
         select s.id
           from public.finance_daily_order_shops s
          where s.group_id = new.id
       )
       or bo.shop_group_id = new.id
     )
     and (
       bo.shop_group_id is distinct from new.id
       or bo.shop_group_name_snapshot is distinct from v_group_name
     );

  perform set_config('app.sync_shop_group_snapshot', '', true);
  return null;
end;
$$;
revoke all on function public.sync_business_orders_shop_group_from_group()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_sync_business_orders_shop_group_from_group
  on public.finance_daily_order_shop_groups;
create trigger trg_sync_business_orders_shop_group_from_group
  after update of name on public.finance_daily_order_shop_groups
  for each row
  when (old.name is distinct from new.name)
  execute function public.sync_business_orders_shop_group_from_group();

create or replace function public.clear_business_orders_shop_group_before_group_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('app.sync_shop_group_snapshot', 'true', true);

  update public.business_orders bo
     set shop_group_id = null,
         shop_group_name_snapshot = null
   where (
       bo.shop_group_id = old.id
       or (
         bo.voided_at is null
         and bo.shop_id in (
           select s.id
             from public.finance_daily_order_shops s
            where s.group_id = old.id
         )
       )
     )
     and (
       bo.shop_group_id is not null
       or bo.shop_group_name_snapshot is not null
     );

  perform set_config('app.sync_shop_group_snapshot', '', true);
  return old;
end;
$$;
revoke all on function public.clear_business_orders_shop_group_before_group_delete()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_clear_business_orders_shop_group_before_group_delete
  on public.finance_daily_order_shop_groups;
create trigger trg_clear_business_orders_shop_group_before_group_delete
  before delete on public.finance_daily_order_shop_groups
  for each row
  execute function public.clear_business_orders_shop_group_before_group_delete();

commit;
