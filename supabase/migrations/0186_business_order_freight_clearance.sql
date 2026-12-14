-- 0186 运费提成独立结清
-- 产品提成与运费提成分开结清：产品行仍按明细行结清；
-- 运费提成按订单整体维护独立归属月/状态，并快照成本、实收、提点与提成金额。
-- 产品结清不再锁定订单运费成本、运费提点或物流成本同步；运费结清只锁定运费相关字段。

begin;

create table if not exists public.finance_business_order_commission_freight_clearances (
  business_order_id uuid primary key references public.business_orders(id) on delete cascade,
  period date not null,
  status public.commission_clearance_status not null default 'pending',
  -- 快照均为人民币；freight_received_amount 保留订单原币，折算用 settlement_exchange_rate_to_cny。
  freight_received_amount numeric(18, 4) not null default 0,
  freight_cost numeric(18, 4) not null default 0,
  freight_commission_rate numeric(7, 4) not null default 0,
  freight_commission_amount numeric(18, 4) not null default 0,
  settlement_exchange_rate_to_cny numeric(18, 6) null,
  submitted_by uuid references public.profiles(id) on delete set null,
  submitted_at timestamptz not null default now(),
  confirmed_by uuid references public.profiles(id) on delete set null,
  confirmed_at timestamptz null,
  rejected_reason text null,
  rejected_read_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint finance_business_order_commission_freight_clearance_period_month
    check (period = date_trunc('month', period)::date),
  constraint finance_business_order_commission_freight_clearance_amounts
    check (
      freight_received_amount >= 0
      and freight_cost >= 0
      and freight_commission_rate >= 0
      and freight_commission_rate <= 100
      and freight_commission_amount >= 0
    )
);

comment on table public.finance_business_order_commission_freight_clearances is
  '订单级运费提成结清。与产品行结清相互独立，快照运费实收/成本/提点/提成与汇率。';
comment on column public.finance_business_order_commission_freight_clearances.status is
  'pending=财务提交待业务员确认；confirmed=已结清；rejected=业务员驳回，财务可重新提交';

create index if not exists idx_finance_business_order_freight_clearances_period
  on public.finance_business_order_commission_freight_clearances (period);
create index if not exists idx_finance_business_order_freight_clearances_status
  on public.finance_business_order_commission_freight_clearances (status);
create index if not exists idx_finance_business_order_freight_clearances_submitted_by
  on public.finance_business_order_commission_freight_clearances (submitted_by);

drop trigger if exists trg_finance_business_order_freight_clearances_touch
  on public.finance_business_order_commission_freight_clearances;
create trigger trg_finance_business_order_freight_clearances_touch
  before update on public.finance_business_order_commission_freight_clearances
  for each row execute function public.touch_updated_at();

alter table public.finance_business_order_commission_freight_clearances enable row level security;

revoke all on table public.finance_business_order_commission_freight_clearances
  from public, anon, authenticated, service_role;
grant select, insert, update, delete
  on table public.finance_business_order_commission_freight_clearances to authenticated, service_role;

drop policy if exists "business_order_freight_clearances_select"
  on public.finance_business_order_commission_freight_clearances;
create policy "business_order_freight_clearances_select"
  on public.finance_business_order_commission_freight_clearances
  for select to authenticated
  using (public.can_view_business_order(business_order_id));

drop policy if exists "business_order_freight_clearances_insert"
  on public.finance_business_order_commission_freight_clearances;
create policy "business_order_freight_clearances_insert"
  on public.finance_business_order_commission_freight_clearances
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
      from public.business_orders as orders
      where orders.id = business_order_id
        and orders.voided_at is null
        and orders.status in ('approved', 'completed')
    )
  );

drop policy if exists "business_order_freight_clearances_update"
  on public.finance_business_order_commission_freight_clearances;
create policy "business_order_freight_clearances_update"
  on public.finance_business_order_commission_freight_clearances
  for update to authenticated
  using (
    public.is_finance_or_admin()
    or (
      status = 'pending'
      and exists (
        select 1
        from public.business_orders as orders
        where orders.id = business_order_id
          and orders.salesperson_id = (select auth.uid())
      )
    )
  )
  with check (
    public.is_finance_or_admin()
    or (
      status in ('confirmed', 'rejected')
      and exists (
        select 1
        from public.business_orders as orders
        where orders.id = business_order_id
          and orders.salesperson_id = (select auth.uid())
      )
    )
  );

drop policy if exists "business_order_freight_clearances_delete"
  on public.finance_business_order_commission_freight_clearances;
create policy "business_order_freight_clearances_delete"
  on public.finance_business_order_commission_freight_clearances
  for delete to authenticated
  using (public.is_finance_or_admin());

-- 订单运费提成表：只受运费结清锁定，产品结清不再阻止修改运费成本/提点。
create or replace function public.commission_order_lock_guard()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'DELETE'
     and not exists (select 1 from public.business_orders where id = old.business_order_id) then
    return old;
  end if;

  if tg_op in ('UPDATE', 'DELETE') and exists (
    select 1
    from public.finance_business_order_commission_freight_clearances c
    where c.business_order_id = old.business_order_id
      and c.status in ('pending', 'confirmed')
  ) then
    raise exception 'Freight commission is locked by an active clearance; cancel the freight clearance before editing';
  end if;

  if tg_op in ('INSERT', 'UPDATE') and exists (
    select 1
    from public.finance_business_order_commission_freight_clearances c
    where c.business_order_id = new.business_order_id
      and c.status in ('pending', 'confirmed')
  ) then
    raise exception 'Freight commission is locked by an active clearance; cancel the freight clearance before editing';
  end if;

  return coalesce(new, old);
end;
$$;

-- 物流单运费成本同步：只检查运费结清；产品结清不影响物流成本进入运费利润。
create or replace function public.recalc_shipment_order_freight_cost(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$declare
  v_total numeric(18, 4);
  v_source text;
begin
  if p_order_id is null then
    return;
  end if;
  if not exists (select 1 from public.business_orders where id = p_order_id) then
    return;
  end if;

  if exists (
    select 1
    from public.finance_business_order_commission_freight_clearances clearance
    where clearance.business_order_id = p_order_id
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

revoke all on function public.recalc_shipment_order_freight_cost(uuid) from public, anon;
grant execute on function public.recalc_shipment_order_freight_cost(uuid)
  to authenticated, service_role;

-- 物流看板修改单票成本：只受运费结清锁定。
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
    from public.finance_business_order_commission_freight_clearances clearance
    where clearance.business_order_id = v_order_id
      and clearance.status in ('pending', 'confirmed')
  ) then
    raise exception '该订单运费提成已提交结清，请先撤销运费结清再修改运费成本'
      using errcode = '55000';
  end if;

  update public.shipment_tracks
     set freight_cost = round(p_cost, 2)
   where id = p_id;
end;
$$;

revoke all on function public.set_shipment_track_freight_cost(uuid, numeric) from public, anon;
grant execute on function public.set_shipment_track_freight_cost(uuid, numeric)
  to authenticated, service_role;

-- 美元结算汇率同时被产品与运费使用：任一结清处于 pending/confirmed 时锁定。
create or replace function public.lock_settled_business_order_exchange_rate()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.settlement_exchange_rate_to_cny is distinct from old.settlement_exchange_rate_to_cny
    and exists (
      select 1
      from public.business_orders bo
      where bo.id = new.business_order_id
        and bo.currency = 'USD'
    )
    and (
      exists (
        select 1
        from public.business_order_items i
        join public.finance_business_order_item_commission_clearances c
          on c.business_order_item_id = i.id
        where i.order_id = new.business_order_id
          and c.status in ('pending', 'confirmed')
      )
      or exists (
        select 1
        from public.finance_business_order_commission_freight_clearances c
        where c.business_order_id = new.business_order_id
          and c.status in ('pending', 'confirmed')
      )
    )
  then
    raise exception '该订单提成已提交结清，结算汇率不可修改';
  end if;
  return new;
end;
$$;

commit;
