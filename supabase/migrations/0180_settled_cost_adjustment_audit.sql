-- 0180 已结算成本调整与审计
-- 已结算产品行的单位成本允许财务直接调整，但只更新结算归档并追加审计记录，
-- 不要求撤销结算，避免结清与利润归属月份被连带改动。
-- 审计表只读、追加写入，历史不得改删；写入只通过受控 RPC。

begin;

create table if not exists public.finance_business_order_item_cost_adjustments (
  id                    uuid primary key default gen_random_uuid(),
  business_order_item_id uuid not null,
  order_id              uuid not null,
  order_number          text not null,
  product_name          text not null,
  period                date not null,
  quantity              numeric(18, 4) not null,
  old_unit_cost         numeric(18, 4) not null,
  new_unit_cost         numeric(18, 4) not null,
  reason                text not null,
  adjusted_by           uuid references public.profiles(id) on delete set null,
  adjusted_at           timestamptz not null default now(),
  constraint finance_business_order_item_cost_adjustments_cost_nonneg
    check (old_unit_cost >= 0 and new_unit_cost >= 0),
  constraint finance_business_order_item_cost_adjustments_cost_changed
    check (old_unit_cost <> new_unit_cost),
  constraint finance_business_order_item_cost_adjustments_quantity_nonneg
    check (quantity >= 0),
  constraint finance_business_order_item_cost_adjustments_reason
    check (length(btrim(reason)) between 1 and 500)
);

comment on table public.finance_business_order_item_cost_adjustments is
  '已结算产品行成本调整审计：每次调整追加一条旧值/新值/原因/操作人记录，只读不可改删。';

create index if not exists idx_finance_business_order_item_cost_adjustments_item
  on public.finance_business_order_item_cost_adjustments (business_order_item_id, adjusted_at desc);
create index if not exists idx_finance_business_order_item_cost_adjustments_adjusted_by
  on public.finance_business_order_item_cost_adjustments (adjusted_by);

-- 审计表禁止更新和删除，即使误授权也无法改写历史；写入只允许 SECURITY DEFINER RPC。
create or replace function public.reject_cost_adjustment_audit_mutation()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  raise exception 'Cost adjustment audit records are immutable';
end;
$$;

revoke all on function public.reject_cost_adjustment_audit_mutation()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_finance_cost_adjustment_audit_immutable
  on public.finance_business_order_item_cost_adjustments;
create trigger trg_finance_cost_adjustment_audit_immutable
  before update or delete on public.finance_business_order_item_cost_adjustments
  for each row execute function public.reject_cost_adjustment_audit_mutation();

alter table public.finance_business_order_item_cost_adjustments enable row level security;

revoke all on table public.finance_business_order_item_cost_adjustments
  from public, anon, authenticated, service_role;
grant select on table public.finance_business_order_item_cost_adjustments to authenticated;

drop policy if exists "business_order_item_cost_adjustments_select"
  on public.finance_business_order_item_cost_adjustments;
create policy "business_order_item_cost_adjustments_select"
  on public.finance_business_order_item_cost_adjustments
  for select to authenticated
  using (public.is_finance_or_admin());

create or replace function public.adjust_settled_order_item_cost(
  p_item_ids uuid[],
  p_new_unit_cost numeric,
  p_reason text
)
returns table (
  out_item_id uuid,
  out_old_unit_cost numeric,
  out_new_unit_cost numeric
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_ids uuid[];
  v_id uuid;
  v_old_cost numeric(18, 4);
  v_period date;
  v_quantity numeric(18, 4);
  v_order_id uuid;
  v_order_number text;
  v_product_name text;
  v_voided_at timestamptz;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  if not public.is_finance_or_admin() then
    raise exception 'Finance or admin permission required';
  end if;
  if not public.has_current_permission('finance.page.settled_orders') then
    raise exception 'finance.page.settled_orders permission required';
  end if;

  if p_item_ids is null or cardinality(p_item_ids) = 0 then
    raise exception 'At least one settled product line is required';
  end if;
  v_ids := array(
    select distinct item_id
    from unnest(p_item_ids) as item_id
    where item_id is not null
  );
  if cardinality(v_ids) = 0 then
    raise exception 'At least one settled product line is required';
  end if;
  if cardinality(v_ids) > 100 then
    raise exception 'At most 100 settled product lines can be adjusted at once';
  end if;

  if p_new_unit_cost is null
     or p_new_unit_cost < 0
     or p_new_unit_cost > 999999999999 then
    raise exception 'Unit cost is invalid';
  end if;
  if p_new_unit_cost <> round(p_new_unit_cost, 4) then
    raise exception 'Unit cost supports at most 4 decimals';
  end if;
  if v_reason = '' or length(v_reason) > 500 then
    raise exception 'Adjustment reason is required and must be at most 500 characters';
  end if;

  foreach v_id in array v_ids loop
    select s.unit_cost,
           s.period,
           s.quantity,
           i.order_id,
           coalesce(nullif(btrim(i.name_snapshot), ''), '未命名产品'),
           coalesce(nullif(btrim(o.order_number), ''), nullif(btrim(o.external_order_number), ''), o.id::text),
           o.voided_at
      into v_old_cost,
           v_period,
           v_quantity,
           v_order_id,
           v_product_name,
           v_order_number,
           v_voided_at
    from public.finance_business_order_item_settlements s
    join public.business_order_items i on i.id = s.business_order_item_id
    join public.business_orders o on o.id = i.order_id
    where s.business_order_item_id = v_id
    for update of s;

    if not found then
      raise exception 'Product line % is not settled', v_id;
    end if;
    if v_voided_at is not null then
      raise exception 'Order for product line % is voided', v_id;
    end if;
    if v_old_cost is null then
      raise exception 'Settled cost for product line % is empty', v_id;
    end if;
    if v_old_cost = p_new_unit_cost then
      raise exception 'New cost equals current cost for product line %', v_id;
    end if;

    update public.finance_business_order_item_settlements s
    set unit_cost = p_new_unit_cost
    where s.business_order_item_id = v_id;

    insert into public.finance_business_order_item_cost_adjustments (
      business_order_item_id,
      order_id,
      order_number,
      product_name,
      period,
      quantity,
      old_unit_cost,
      new_unit_cost,
      reason,
      adjusted_by
    ) values (
      v_id,
      v_order_id,
      v_order_number,
      v_product_name,
      v_period,
      v_quantity,
      v_old_cost,
      p_new_unit_cost,
      v_reason,
      v_uid
    );

    out_item_id := v_id;
    out_old_unit_cost := v_old_cost;
    out_new_unit_cost := p_new_unit_cost;
    return next;
  end loop;
end;
$$;

comment on function public.adjust_settled_order_item_cost(uuid[], numeric, text)
  is '调整已结算产品行单位成本并追加审计；不撤销结算、不改结清归属。';

revoke all on function public.adjust_settled_order_item_cost(uuid[], numeric, text)
  from public, anon, authenticated, service_role;
grant execute on function public.adjust_settled_order_item_cost(uuid[], numeric, text)
  to authenticated;

commit;

notify pgrst, 'reload schema';
