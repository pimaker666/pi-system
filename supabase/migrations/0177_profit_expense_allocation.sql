-- 0177 利润核算：月度其他费用池 + 店铺分摊 + 月度锁定
-- 口径：其他运费 / 人工工资 / 其他费用按月录入，可直归一个店铺，或按实收、订单净利、
--       订单数、手工金额分摊到多个店铺。费用不落到订单行，订单明细仍保持分摊前毛利。
-- 锁定：锁月后费用与分摊只读；管理员和财务均可解锁。

begin;

create table if not exists public.finance_profit_expense_entries (
  id                 uuid primary key default gen_random_uuid(),
  period             date not null,
  category           text not null,
  title              text not null,
  amount_cny         numeric(18,4) not null,
  scope              text not null,
  direct_shop_id     uuid references public.finance_daily_order_shops(id) on delete restrict,
  allocation_basis   text,
  note               text,
  voided_at          timestamptz,
  voided_by          uuid references public.profiles(id) on delete set null,
  void_reason        text,
  created_by         uuid references public.profiles(id) on delete set null,
  updated_by         uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint finance_profit_expense_period_check
    check (period = date_trunc('month', period)::date),
  constraint finance_profit_expense_category_check
    check (category in ('other_freight', 'salary', 'other')),
  constraint finance_profit_expense_title_check
    check (char_length(btrim(title)) between 1 and 200),
  constraint finance_profit_expense_amount_check
    check (amount_cny > 0 and amount_cny <= 999999999999),
  constraint finance_profit_expense_scope_check
    check (scope in ('direct', 'shared')),
  constraint finance_profit_expense_basis_check
    check (allocation_basis is null or allocation_basis in ('revenue', 'order_count', 'profit', 'manual')),
  constraint finance_profit_expense_scope_shape_check
    check (
      (scope = 'direct' and direct_shop_id is not null and allocation_basis is null)
      or (scope = 'shared' and direct_shop_id is null and allocation_basis is not null)
    ),
  constraint finance_profit_expense_void_pair_check
    check (
      (voided_at is null and voided_by is null)
      or (voided_at is not null and voided_by is not null)
    )
);

comment on table public.finance_profit_expense_entries is '利润核算月度其他费用；scope=direct 直归店铺，scope=shared 按分摊明细分摊';
comment on column public.finance_profit_expense_entries.amount_cny is '费用金额，人民币，最多两位小数';

create index if not exists idx_profit_expense_entries_period
  on public.finance_profit_expense_entries (period, created_at desc);
create index if not exists idx_profit_expense_entries_created_by
  on public.finance_profit_expense_entries (created_by);

create table if not exists public.finance_profit_expense_allocations (
  id                 uuid primary key default gen_random_uuid(),
  entry_id           uuid not null references public.finance_profit_expense_entries(id) on delete cascade,
  shop_id            uuid references public.finance_daily_order_shops(id) on delete restrict,
  shop_name_snapshot text not null,
  ratio              numeric(12,8) not null,
  amount_cny         numeric(18,4) not null,
  sort_order         int not null default 0,
  created_at         timestamptz not null default now(),
  constraint finance_profit_expense_allocation_ratio_check
    check (ratio >= 0 and ratio <= 1),
  constraint finance_profit_expense_allocation_amount_check
    check (amount_cny >= 0 and amount_cny <= 999999999999)
);

comment on table public.finance_profit_expense_allocations is '月度费用到店铺的分摊明细；shop_id 为空表示未分摊余额';

create unique index if not exists idx_profit_expense_allocations_shop
  on public.finance_profit_expense_allocations (entry_id, shop_id)
  where shop_id is not null;
create unique index if not exists idx_profit_expense_allocations_unallocated
  on public.finance_profit_expense_allocations (entry_id)
  where shop_id is null;
create index if not exists idx_profit_expense_allocations_entry
  on public.finance_profit_expense_allocations (entry_id, sort_order);

create table if not exists public.finance_profit_period_locks (
  period       date primary key,
  locked_at    timestamptz,
  locked_by    uuid references public.profiles(id) on delete set null,
  unlocked_at  timestamptz,
  unlocked_by  uuid references public.profiles(id) on delete set null,
  constraint finance_profit_period_locks_period_check
    check (period = date_trunc('month', period)::date),
  constraint finance_profit_period_locks_lock_pair_check
    check ((locked_at is null) = (locked_by is null)),
  constraint finance_profit_period_locks_unlock_pair_check
    check ((unlocked_at is null) = (unlocked_by is null))
);

comment on table public.finance_profit_period_locks is '利润核算费用月度锁定；active 条件为 locked_at 非空且 unlocked_at 为空';

alter table public.finance_profit_expense_entries enable row level security;
alter table public.finance_profit_expense_allocations enable row level security;
alter table public.finance_profit_period_locks enable row level security;

revoke all on table public.finance_profit_expense_entries from anon, authenticated;
revoke all on table public.finance_profit_expense_allocations from anon, authenticated;
revoke all on table public.finance_profit_period_locks from anon, authenticated;

-- 写操作只允许走下方 RPC，避免绕过锁月限制直接改表。
grant select on table public.finance_profit_expense_entries to authenticated;
grant select on table public.finance_profit_expense_allocations to authenticated;
grant select on table public.finance_profit_period_locks to authenticated;

drop policy if exists "profit_expense_entries_finance" on public.finance_profit_expense_entries;
create policy "profit_expense_entries_finance"
  on public.finance_profit_expense_entries
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

drop policy if exists "profit_expense_allocations_finance" on public.finance_profit_expense_allocations;
create policy "profit_expense_allocations_finance"
  on public.finance_profit_expense_allocations
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

drop policy if exists "profit_period_locks_finance" on public.finance_profit_period_locks;
create policy "profit_period_locks_finance"
  on public.finance_profit_period_locks
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

create or replace function public.is_profit_period_locked(p_period date)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.finance_profit_period_locks
    where period = date_trunc('month', p_period)::date
      and locked_at is not null
      and unlocked_at is null
  );
$$;

revoke all on function public.is_profit_period_locked(date) from public;
grant execute on function public.is_profit_period_locked(date) to authenticated;

create or replace function public.save_finance_profit_expense(
  p_entry_id uuid,
  p_period date,
  p_category text,
  p_title text,
  p_amount numeric,
  p_scope text,
  p_direct_shop_id uuid,
  p_allocation_basis text,
  p_note text,
  p_allocations jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_entry_id uuid;
  v_period date;
  v_sum numeric;
  v_count int;
  v_direct_shop uuid;
begin
  if not public.is_finance_or_admin() then
    raise exception '没有权限维护利润费用';
  end if;

  if p_period is null then
    raise exception '归属月份不能为空';
  end if;

  if p_entry_id is null then
    v_period := date_trunc('month', p_period)::date;
  else
    select period into v_period
    from public.finance_profit_expense_entries
    where id = p_entry_id and voided_at is null
    for update;
    if v_period is null then
      raise exception '费用记录不存在或已作废';
    end if;
  end if;

  if public.is_profit_period_locked(v_period) then
    raise exception '该月费用已锁定，请先解锁';
  end if;

  if p_category not in ('other_freight', 'salary', 'other') then
    raise exception '费用科目无效';
  end if;
  if coalesce(btrim(p_title), '') = '' or char_length(btrim(p_title)) > 200 then
    raise exception '项目名称需为 1~200 个字符';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 999999999999 then
    raise exception '费用金额无效';
  end if;
  if round(p_amount, 2) <> p_amount then
    raise exception '费用金额最多保留两位小数';
  end if;
  if p_scope not in ('direct', 'shared') then
    raise exception '归属类型无效';
  end if;

  if p_scope = 'direct' then
    if p_direct_shop_id is null then
      raise exception '直接费用必须选择店铺';
    end if;
  else
    if p_allocation_basis is null or p_allocation_basis not in ('revenue', 'order_count', 'profit', 'manual') then
      raise exception '共同费用必须选择有效分摊方式';
    end if;
  end if;

  if p_allocations is null or jsonb_typeof(p_allocations) <> 'array' then
    raise exception '分摊明细格式无效';
  end if;
  v_count := jsonb_array_length(p_allocations);
  if v_count = 0 then
    raise exception '缺少分摊明细';
  end if;

  select coalesce(sum((item->>'amount_cny')::numeric), 0)
  into v_sum
  from jsonb_array_elements(p_allocations) as item;
  if abs(v_sum - p_amount) > 0.005 then
    raise exception '分摊金额合计必须等于费用金额';
  end if;

  if p_scope = 'direct' then
    if v_count <> 1 then
      raise exception '直接费用只能有一个店铺分摊';
    end if;
    v_direct_shop := nullif(p_allocations->0->>'shop_id', '')::uuid;
    if v_direct_shop is distinct from p_direct_shop_id then
      raise exception '直接费用分摊店铺与所选店铺不一致';
    end if;
  end if;

  if p_entry_id is null then
    insert into public.finance_profit_expense_entries (
      period, category, title, amount_cny, scope, direct_shop_id,
      allocation_basis, note, created_by, updated_by
    ) values (
      v_period, p_category, btrim(p_title), p_amount, p_scope,
      case when p_scope = 'direct' then p_direct_shop_id else null end,
      case when p_scope = 'shared' then p_allocation_basis else null end,
      nullif(btrim(coalesce(p_note, '')), ''), v_actor, v_actor
    )
    returning id into v_entry_id;
  else
    update public.finance_profit_expense_entries
    set category = p_category,
        title = btrim(p_title),
        amount_cny = p_amount,
        scope = p_scope,
        direct_shop_id = case when p_scope = 'direct' then p_direct_shop_id else null end,
        allocation_basis = case when p_scope = 'shared' then p_allocation_basis else null end,
        note = nullif(btrim(coalesce(p_note, '')), ''),
        updated_by = v_actor,
        updated_at = now()
    where id = p_entry_id and voided_at is null
    returning id into v_entry_id;
    if v_entry_id is null then
      raise exception '费用记录不存在或已作废';
    end if;
    delete from public.finance_profit_expense_allocations where entry_id = v_entry_id;
  end if;

  insert into public.finance_profit_expense_allocations (
    entry_id, shop_id, shop_name_snapshot, ratio, amount_cny, sort_order
  )
  select
    v_entry_id,
    nullif(item->>'shop_id', '')::uuid,
    coalesce(nullif(btrim(item->>'shop_name'), ''), '未分摊'),
    coalesce((item->>'ratio')::numeric, 0),
    (item->>'amount_cny')::numeric,
    coalesce((item->>'sort_order')::int, ordinality::int - 1)
  from jsonb_array_elements(p_allocations) with ordinality as t(item, ordinality);

  return v_entry_id;
end;
$$;

revoke all on function public.save_finance_profit_expense(uuid, date, text, text, numeric, text, uuid, text, text, jsonb) from public;
grant execute on function public.save_finance_profit_expense(uuid, date, text, text, numeric, text, uuid, text, text, jsonb) to authenticated;

create or replace function public.void_finance_profit_expense(p_entry_id uuid, p_reason text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_period date;
begin
  if not public.is_finance_or_admin() then
    raise exception '没有权限维护利润费用';
  end if;

  select period into v_period
  from public.finance_profit_expense_entries
  where id = p_entry_id and voided_at is null
  for update;
  if v_period is null then
    raise exception '费用记录不存在或已作废';
  end if;
  if public.is_profit_period_locked(v_period) then
    raise exception '该月费用已锁定，请先解锁';
  end if;

  update public.finance_profit_expense_entries
  set voided_at = now(),
      voided_by = v_actor,
      void_reason = nullif(btrim(coalesce(p_reason, '')), ''),
      updated_by = v_actor,
      updated_at = now()
  where id = p_entry_id;
end;
$$;

revoke all on function public.void_finance_profit_expense(uuid, text) from public;
grant execute on function public.void_finance_profit_expense(uuid, text) to authenticated;

create or replace function public.set_finance_profit_period_lock(p_period date, p_locked boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_period date;
begin
  if not public.is_finance_or_admin() then
    raise exception '没有权限锁定利润费用';
  end if;
  if p_period is null then
    raise exception '归属月份不能为空';
  end if;
  v_period := date_trunc('month', p_period)::date;
  if p_locked is null then
    raise exception '锁定状态无效';
  end if;

  if p_locked then
    insert into public.finance_profit_period_locks (period, locked_at, locked_by, unlocked_at, unlocked_by)
    values (v_period, now(), v_actor, null, null)
    on conflict (period) do update
    set locked_at = now(),
        locked_by = v_actor,
        unlocked_at = null,
        unlocked_by = null;
  else
    update public.finance_profit_period_locks
    set unlocked_at = now(),
        unlocked_by = v_actor
    where period = v_period
      and locked_at is not null
      and unlocked_at is null;
    if not found then
      raise exception '该月未锁定';
    end if;
  end if;

  return p_locked;
end;
$$;

revoke all on function public.set_finance_profit_period_lock(date, boolean) from public;
grant execute on function public.set_finance_profit_period_lock(date, boolean) to authenticated;

commit;

notify pgrst, 'reload schema';