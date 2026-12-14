-- 0185 物流看板运费成本：按票维护、仅财务/管理员可改，并按订单合计同步到提成。
-- 1) 运单新增人民币运费成本；2) 提成表标记成本来源；3) 运单成本变化时重算订单合计。

do $$
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'shipment_tracks'
      and column_name = 'freight_cost'
  ) then
    alter table public.shipment_tracks
      add column freight_cost numeric(14, 2) not null default 0;
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'shipment_tracks_freight_cost_check'
  ) then
    alter table public.shipment_tracks
      add constraint shipment_tracks_freight_cost_check
      check (freight_cost >= 0 and freight_cost <= 999999999);
  end if;

  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'finance_business_order_commissions'
      and column_name = 'freight_cost_source'
  ) then
    alter table public.finance_business_order_commissions
      add column freight_cost_source text not null default 'manual';
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'finance_business_order_commission_source_check'
  ) then
    alter table public.finance_business_order_commissions
      add constraint finance_business_order_commission_source_check
      check (freight_cost_source in ('manual', 'shipment'));
  end if;
end $$;

comment on column public.shipment_tracks.freight_cost is
  '本票运费成本（人民币），仅财务/管理员可维护；关联订单后按订单合计写入提成运费成本';
comment on column public.finance_business_order_commissions.freight_cost_source is
  '运费成本来源：manual=人工维护，shipment=关联物流单合计自动写入';

-- 按订单重算运费成本合计。只有已经出现物流成本，或该订单已由物流单接管时才更新，
-- 避免给没有录入运费的订单写入 0 而覆盖历史人工成本。
create or replace function public.recalc_shipment_order_freight_cost(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total numeric(18, 4);
  v_source text;
begin
  if p_order_id is null then
    return;
  end if;
  if not exists (select 1 from public.business_orders where id = p_order_id) then
    return;
  end if;

  -- 已有提成行进入结清流程时冻结订单运费，避免倒改已提交/已结清的历史提成。
  if exists (
    select 1
    from public.finance_business_order_item_commission_clearances as clearance
    join public.business_order_items as item
      on item.id = clearance.business_order_item_id
    where item.order_id = p_order_id
      and clearance.status in ('pending', 'confirmed')
  ) then
    return;
  end if;

  select coalesce(sum(freight_cost), 0)
    into v_total
    from public.shipment_tracks
   where order_id = p_order_id;

  select freight_cost_source
    into v_source
    from public.finance_business_order_commissions
   where business_order_id = p_order_id;

  if v_source is null then
    if v_total > 0 then
      insert into public.finance_business_order_commissions (
        business_order_id,
        freight_cost,
        freight_commission_rate,
        freight_cost_source,
        updated_by
      )
      values (
        p_order_id,
        v_total,
        coalesce(
          (select freight_commission_rate from public.finance_freight_commission_settings where id = 1),
          0
        ),
        'shipment',
        auth.uid()
      )
      on conflict (business_order_id) do update
        set freight_cost = excluded.freight_cost,
            freight_cost_source = 'shipment',
            updated_by = excluded.updated_by;
    end if;
  elsif v_source = 'shipment' or v_total > 0 then
    update public.finance_business_order_commissions
       set freight_cost = v_total,
           freight_cost_source = 'shipment',
           updated_by = coalesce(auth.uid(), updated_by)
     where business_order_id = p_order_id;
  end if;
end;
$$;

revoke all on function public.recalc_shipment_order_freight_cost(uuid) from public;
grant execute on function public.recalc_shipment_order_freight_cost(uuid) to authenticated, service_role;

create or replace function public.sync_shipment_track_freight_cost()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    perform public.recalc_shipment_order_freight_cost(old.order_id);
    return old;
  end if;

  if tg_op = 'UPDATE' then
    if new.order_id is distinct from old.order_id then
      perform public.recalc_shipment_order_freight_cost(old.order_id);
      perform public.recalc_shipment_order_freight_cost(new.order_id);
    elsif new.freight_cost is distinct from old.freight_cost then
      perform public.recalc_shipment_order_freight_cost(new.order_id);
    end if;
    return new;
  end if;

  -- 新录入的运单默认 0 成本，不触发同步；保留订单已有的人工成本。
  if new.freight_cost is distinct from 0 then
    perform public.recalc_shipment_order_freight_cost(new.order_id);
  end if;
  return new;
end;
$$;

revoke all on function public.sync_shipment_track_freight_cost() from public;

drop trigger if exists trg_shipment_track_freight_cost_ins on public.shipment_tracks;
create trigger trg_shipment_track_freight_cost_ins
  after insert on public.shipment_tracks
  for each row execute function public.sync_shipment_track_freight_cost();

drop trigger if exists trg_shipment_track_freight_cost_upd on public.shipment_tracks;
create trigger trg_shipment_track_freight_cost_upd
  after update of freight_cost, order_id on public.shipment_tracks
  for each row execute function public.sync_shipment_track_freight_cost();

drop trigger if exists trg_shipment_track_freight_cost_del on public.shipment_tracks;
create trigger trg_shipment_track_freight_cost_del
  after delete on public.shipment_tracks
  for each row execute function public.sync_shipment_track_freight_cost();

-- 仅财务/管理员可以维护运单运费成本；更新后由上面的触发器自动合计到订单提成。
create or replace function public.set_shipment_track_freight_cost(
  p_id uuid,
  p_cost numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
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
    raise exception 'Only finance or admin can edit shipment freight cost'
      using errcode = '42501';
  end if;

  if p_cost is null or p_cost < 0 or p_cost > 999999999 then
    raise exception 'Freight cost must be between 0 and 999999999'
      using errcode = '22023';
  end if;

  select order_id
    into v_order_id
    from public.shipment_tracks
   where id = p_id;

  if not found then
    raise exception 'Shipment track not found'
      using errcode = 'P0002';
  end if;

  if v_order_id is not null and exists (
    select 1
    from public.finance_business_order_item_commission_clearances as clearance
    join public.business_order_items as item
      on item.id = clearance.business_order_item_id
    where item.order_id = v_order_id
      and clearance.status in ('pending', 'confirmed')
  ) then
    raise exception '该订单已有提成行提交结清，请先撤销结清再修改运费成本'
      using errcode = '55000';
  end if;

  update public.shipment_tracks
     set freight_cost = round(p_cost, 2)
   where id = p_id;
end;
$$;

revoke all on function public.set_shipment_track_freight_cost(uuid, numeric) from public;
grant execute on function public.set_shipment_track_freight_cost(uuid, numeric) to authenticated, service_role;
