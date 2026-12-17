-- 0206 物流看板「运费收款」：自动取关联订单的总运费实收，并支持手动覆盖
--
-- 口径：
--   1. 运单关联订单后，看板自动读取 business_orders.total_shipping_received_amount
--      （订单币种，订单表单中的「总运费实收」），订单值变化时自动跟随；
--   2. 手动修改后写入覆盖表：未关联订单的按运单保存；已关联订单的按订单保存，
--      同一订单的多票共用一份覆盖值，避免重复计算；
--   3. 清除覆盖后恢复自动读取订单值；
--   4. 表只给 authenticated 开放 select，写入统一走 security definer RPC，
--      仅财务/管理员可修改（与运费成本一致）。
-- 幂等：create ... if not exists / create or replace，可重复执行。

begin;

create table if not exists public.shipment_freight_received_overrides (
  id          uuid primary key default uuid_generate_v4(),
  order_id    uuid references public.business_orders(id) on delete cascade,
  track_id    uuid references public.shipment_tracks(id) on delete cascade,
  amount      numeric(14, 2) not null,
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint shipment_freight_received_overrides_scope_check
    check ((order_id is not null)::int + (track_id is not null)::int = 1),
  constraint shipment_freight_received_overrides_amount_check
    check (amount >= 0 and amount <= 999999999),
  constraint shipment_freight_received_overrides_order_key unique (order_id),
  constraint shipment_freight_received_overrides_track_key unique (track_id)
);

comment on table public.shipment_freight_received_overrides is
  '物流看板运费收款手动覆盖值：关联订单的按 order_id 存一份，未关联订单的按 track_id 存';
comment on column public.shipment_freight_received_overrides.amount is
  '手动覆盖的运费收款金额（关联订单时按订单币种理解）；无记录时自动取订单总运费实收';

alter table public.shipment_freight_received_overrides enable row level security;

revoke all on table public.shipment_freight_received_overrides
  from public, anon, authenticated;
grant select on table public.shipment_freight_received_overrides to authenticated;
grant select, insert, update, delete on table public.shipment_freight_received_overrides
  to service_role;

drop policy if exists shipment_freight_received_overrides_select
  on public.shipment_freight_received_overrides;
create policy shipment_freight_received_overrides_select
  on public.shipment_freight_received_overrides
  for select to authenticated
  using (public.is_approved_user());

-- 运单切换订单时清掉旧的按票覆盖，避免取消关联后旧手动值意外复活。
create or replace function public.clear_track_scoped_freight_received_override()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.order_id is distinct from old.order_id then
    delete from public.shipment_freight_received_overrides
     where track_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function public.clear_track_scoped_freight_received_override()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_clear_track_scoped_freight_received_override
  on public.shipment_tracks;
create trigger trg_clear_track_scoped_freight_received_override
  after update of order_id on public.shipment_tracks
  for each row
  when (old.order_id is distinct from new.order_id)
  execute function public.clear_track_scoped_freight_received_override();

-- 设置或清除运费收款手动覆盖：p_amount 为 null 表示恢复订单自动取值。
create or replace function public.set_shipment_track_freight_received(
  p_id uuid,
  p_amount numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_order_id uuid;
begin
  if v_uid is null
    or not exists (
      select 1
      from public.profiles
      where id = v_uid
        and status = 'approved'
        and role in ('finance'::public.user_role, 'admin'::public.user_role)
    )
  then
    raise exception 'Only finance or admin can edit shipment freight received'
      using errcode = '42501';
  end if;

  select order_id
    into v_order_id
    from public.shipment_tracks
   where id = p_id;

  if not found then
    raise exception 'Shipment track not found'
      using errcode = 'P0002';
  end if;

  if p_amount is null then
    delete from public.shipment_freight_received_overrides
     where (v_order_id is not null and order_id = v_order_id)
        or (v_order_id is null and track_id = p_id);
    return;
  end if;

  if p_amount < 0 or p_amount > 999999999 then
    raise exception 'Freight received must be between 0 and 999999999'
      using errcode = '22023';
  end if;

  if v_order_id is not null then
    insert into public.shipment_freight_received_overrides (order_id, amount, updated_by)
    values (v_order_id, round(p_amount, 2), v_uid)
    on conflict (order_id) do update
      set amount = excluded.amount,
          updated_by = excluded.updated_by,
          updated_at = now();
  else
    insert into public.shipment_freight_received_overrides (track_id, amount, updated_by)
    values (p_id, round(p_amount, 2), v_uid)
    on conflict (track_id) do update
      set amount = excluded.amount,
          updated_by = excluded.updated_by,
          updated_at = now();
  end if;
end;
$$;
revoke all on function public.set_shipment_track_freight_received(uuid, numeric)
  from public, anon, authenticated, service_role;
grant execute on function public.set_shipment_track_freight_received(uuid, numeric)
  to authenticated;

commit;
