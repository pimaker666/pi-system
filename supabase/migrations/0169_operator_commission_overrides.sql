-- 0169: 运营提成手动调整（订单 × 运营人）
--
-- 口径：
--   提点 / 份额 / 提成金额可分别覆盖店铺规则或订单指定；
--   提点、份额留空沿用归属规则，提成金额留空按「实收 × 提点% × 份额%」计算；
--   填了提成金额则以金额为准（原币），产品行按公式比例拆分展示。
--   已提交（pending）或已确认（confirmed）结清后锁定，需先撤回结清才能修改。

begin;

create table if not exists public.finance_business_order_operator_commission_overrides (
  business_order_id uuid not null references public.business_orders(id) on delete cascade,
  operator_id uuid not null references public.profiles(id) on delete cascade,
  product_commission_rate numeric(7, 4) null,
  share_percent numeric(7, 4) null,
  commission_amount numeric(14, 4) null,
  note text null,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (business_order_id, operator_id),
  constraint bo_operator_override_rate_valid
    check (product_commission_rate is null
           or (product_commission_rate >= 0 and product_commission_rate <= 100)),
  constraint bo_operator_override_share_valid
    check (share_percent is null or (share_percent > 0 and share_percent <= 100)),
  constraint bo_operator_override_amount_valid
    check (commission_amount is null or commission_amount >= 0),
  constraint bo_operator_override_has_value
    check (num_nonnulls(product_commission_rate, share_percent, commission_amount) > 0)
);

comment on table public.finance_business_order_operator_commission_overrides is
  '运营提成手动调整。按订单 × 运营人独立覆盖提点/份额/提成金额；结清提交后锁定。';

create index if not exists idx_finance_bo_operator_override_operator
  on public.finance_business_order_operator_commission_overrides (operator_id);

-- ---------------------------------------------------------------------------
-- 结清锁定：pending / confirmed 时禁止新增、修改、删除手动调整
-- ---------------------------------------------------------------------------
create or replace function public.operator_commission_override_lock_guard()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  -- 订单被删除时允许级联清理
  if tg_op = 'DELETE'
     and not exists (select 1 from public.business_orders where id = old.business_order_id) then
    return old;
  end if;

  if tg_op in ('UPDATE', 'DELETE') and exists (
    select 1
    from public.finance_business_order_operator_commission_clearances c
    where c.business_order_id = old.business_order_id
      and c.operator_id = old.operator_id
      and c.status in ('pending', 'confirmed')
  ) then
    raise exception 'Operator commission is locked by an active clearance; cancel the clearance before editing';
  end if;

  if tg_op in ('INSERT', 'UPDATE') and exists (
    select 1
    from public.finance_business_order_operator_commission_clearances c
    where c.business_order_id = new.business_order_id
      and c.operator_id = new.operator_id
      and c.status in ('pending', 'confirmed')
  ) then
    raise exception 'Operator commission is locked by an active clearance; cancel the clearance before editing';
  end if;

  return coalesce(new, old);
end;
$$;

revoke all on function public.operator_commission_override_lock_guard()
  from public, anon, authenticated, service_role;
grant execute on function public.operator_commission_override_lock_guard() to authenticated;

drop trigger if exists trg_finance_bo_operator_override_lock
  on public.finance_business_order_operator_commission_overrides;
create trigger trg_finance_bo_operator_override_lock
  before insert or update or delete on public.finance_business_order_operator_commission_overrides
  for each row execute function public.operator_commission_override_lock_guard();

drop trigger if exists trg_finance_bo_operator_override_touch
  on public.finance_business_order_operator_commission_overrides;
create trigger trg_finance_bo_operator_override_touch
  before update on public.finance_business_order_operator_commission_overrides
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.finance_business_order_operator_commission_overrides enable row level security;

revoke all on table public.finance_business_order_operator_commission_overrides
  from public, anon, authenticated, service_role;
grant select, insert, update, delete
  on table public.finance_business_order_operator_commission_overrides
  to authenticated, service_role;

drop policy if exists "operator_commission_overrides_select"
  on public.finance_business_order_operator_commission_overrides;
create policy "operator_commission_overrides_select"
  on public.finance_business_order_operator_commission_overrides
  for select to authenticated
  using (
    public.can_view_business_order(business_order_id)
    or operator_id = (select auth.uid())
  );

drop policy if exists "operator_commission_overrides_write"
  on public.finance_business_order_operator_commission_overrides;
create policy "operator_commission_overrides_write"
  on public.finance_business_order_operator_commission_overrides
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

commit;
