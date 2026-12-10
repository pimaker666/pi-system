-- 0173 业务提成：整批分摊 + 主管分成
-- 1) 店铺分组增加提成模式：rule=按提成规则逐单计提；batch=整批输入总提成后按订单金额分摊。
-- 2) 整批分摊批次与明细（审计、撤销）；产品行提成覆盖增加金额字段，金额优先于提点。
-- 3) 主管分成师徒对配置（split 从业务员提成划出 / extra 公司额外计提，比例 0~100）。
-- 4) 结清记录快照产品提成、主管分成与业务员实得，历史不随比例调整而变化。

begin;

-- -----------------------------------------------------------------------------
-- 1. 店铺分组提成模式
-- -----------------------------------------------------------------------------
alter table public.finance_daily_order_shop_groups
  add column if not exists commission_mode text not null default 'rule';

do $$ begin
  alter table public.finance_daily_order_shop_groups
    add constraint finance_daily_order_shop_groups_commission_mode_check
    check (commission_mode in ('rule', 'batch'));
exception when duplicate_object then null; end $$;

create or replace function public.save_finance_daily_order_shop_group_with_mode(
  p_group_id uuid,
  p_name text,
  p_commission_mode text default 'rule'
)
returns public.finance_daily_order_shop_groups
language plpgsql
security definer
set search_path = public
as $$
declare v_actor public.profiles%rowtype; v_group public.finance_daily_order_shop_groups%rowtype;
begin
  v_actor := public.assert_daily_order_finance_actor();
  if nullif(btrim(p_name), '') is null or char_length(btrim(p_name)) > 100 then raise exception 'Invalid shop group name'; end if;
  if p_commission_mode not in ('rule', 'batch') then raise exception 'Invalid commission mode'; end if;
  if p_group_id is null then
    insert into public.finance_daily_order_shop_groups(name, commission_mode, created_by)
      values (btrim(p_name), p_commission_mode, v_actor.id) returning * into v_group;
  else
    update public.finance_daily_order_shop_groups
      set name = btrim(p_name), commission_mode = p_commission_mode
      where id = p_group_id returning * into v_group;
    if not found then raise exception 'Shop group does not exist'; end if;
  end if;
  return v_group;
end;
$$;
revoke all on function public.save_finance_daily_order_shop_group_with_mode(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_finance_daily_order_shop_group_with_mode(uuid, text, text)
  to authenticated;

-- -----------------------------------------------------------------------------
-- 1b. 店铺级提成模式：null=跟随分组，rule/batch=该店铺单独指定
-- -----------------------------------------------------------------------------
alter table public.finance_daily_order_shops
  add column if not exists commission_mode text null;

do $$ begin
  alter table public.finance_daily_order_shops
    add constraint finance_daily_order_shops_commission_mode_check
    check (commission_mode is null or commission_mode in ('rule', 'batch'));
exception when duplicate_object then null; end $$;

comment on column public.finance_daily_order_shops.commission_mode is
  '店铺级提成模式：null=跟随所属分组；rule=按提成规则；batch=整批分摊。店铺设置优先于分组。';

create or replace function public.save_finance_daily_order_shop_with_mode(
  p_shop_id uuid,
  p_name text,
  p_group_id uuid,
  p_is_active boolean,
  p_salesperson_ids uuid[],
  p_default_currency public.currency_code,
  p_commission_mode text default null
)
returns public.finance_daily_order_shops
language plpgsql
security definer
set search_path = public
as $$
declare v_shop public.finance_daily_order_shops%rowtype;
begin
  if p_commission_mode is not null and p_commission_mode not in ('rule', 'batch') then
    raise exception 'Invalid commission mode';
  end if;
  v_shop := public.save_finance_daily_order_shop(
    p_shop_id, p_name, p_group_id, p_is_active, p_salesperson_ids, p_default_currency
  );
  update public.finance_daily_order_shops
    set commission_mode = p_commission_mode
    where id = v_shop.id
    returning * into v_shop;
  return v_shop;
end;
$$;
revoke all on function public.save_finance_daily_order_shop_with_mode(uuid, text, uuid, boolean, uuid[], public.currency_code, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_finance_daily_order_shop_with_mode(uuid, text, uuid, boolean, uuid[], public.currency_code, text)
  to authenticated;

-- -----------------------------------------------------------------------------
-- 2. 整批分摊批次
-- -----------------------------------------------------------------------------
create table if not exists public.finance_commission_batches (
  id uuid primary key default gen_random_uuid(),
  currency text not null default 'CNY',
  base text not null default 'product_received',
  total_amount numeric(14, 4) not null,
  order_count integer not null default 0,
  item_count integer not null default 0,
  filters jsonb not null default '{}'::jsonb,
  note text null,
  status text not null default 'active',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  revoked_by uuid references public.profiles(id) on delete set null,
  revoked_at timestamptz null,
  constraint finance_commission_batches_total_check check (total_amount > 0),
  constraint finance_commission_batches_base_check check (base in ('product_received', 'order_total')),
  constraint finance_commission_batches_status_check check (status in ('active', 'revoked'))
);

comment on table public.finance_commission_batches is
  '业务提成整批分摊批次：财务输入总提成金额，按订单金额比例分摊到订单与产品行。';

create table if not exists public.finance_commission_batch_items (
  batch_id uuid not null references public.finance_commission_batches(id) on delete cascade,
  business_order_id uuid not null references public.business_orders(id) on delete cascade,
  business_order_item_id uuid not null references public.business_order_items(id) on delete cascade,
  order_weight numeric(18, 4) not null default 0,
  item_weight numeric(18, 4) not null default 0,
  allocated_amount numeric(14, 4) not null,
  created_at timestamptz not null default now(),
  primary key (batch_id, business_order_item_id)
);

comment on table public.finance_commission_batch_items is
  '整批分摊明细：按产品行记录权重与分摊金额，金额合计严格等于批次总额。';

create index if not exists idx_finance_commission_batch_items_order
  on public.finance_commission_batch_items (business_order_id);
create index if not exists idx_finance_commission_batch_items_item
  on public.finance_commission_batch_items (business_order_item_id);

alter table public.finance_commission_batches enable row level security;
alter table public.finance_commission_batch_items enable row level security;

revoke all on table public.finance_commission_batches
  from public, anon, authenticated, service_role;
grant select, insert, update, delete
  on table public.finance_commission_batches to authenticated, service_role;

revoke all on table public.finance_commission_batch_items
  from public, anon, authenticated, service_role;
grant select, insert, update, delete
  on table public.finance_commission_batch_items to authenticated, service_role;

drop policy if exists "commission_batches_finance" on public.finance_commission_batches;
create policy "commission_batches_finance"
  on public.finance_commission_batches
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

drop policy if exists "commission_batch_items_finance" on public.finance_commission_batch_items;
create policy "commission_batch_items_finance"
  on public.finance_commission_batch_items
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

-- 产品行提成覆盖增加金额与批次；金额优先于提点。
alter table public.finance_business_order_item_commissions
  add column if not exists commission_amount numeric(14, 4) null;
alter table public.finance_business_order_item_commissions
  add column if not exists commission_batch_id uuid null
    references public.finance_commission_batches(id) on delete set null;

do $$ begin
  alter table public.finance_business_order_item_commissions
    add constraint finance_business_order_item_commission_amount_check
    check (commission_amount is null or commission_amount >= 0);
exception when duplicate_object then null; end $$;

comment on column public.finance_business_order_item_commissions.commission_amount is
  '整批分摊写入的产品提成金额（人民币）；有值时优先于 commission_rate 计算。';
comment on column public.finance_business_order_item_commissions.commission_batch_id is
  '来源分摊批次；非整批分摊时为 null。';

create index if not exists idx_finance_business_order_item_commissions_batch
  on public.finance_business_order_item_commissions (commission_batch_id)
  where commission_batch_id is not null;

-- -----------------------------------------------------------------------------
-- 3. 主管分成配置
-- -----------------------------------------------------------------------------
create table if not exists public.finance_supervisor_commission_rates (
  id uuid primary key default gen_random_uuid(),
  supervisor_id uuid not null references public.profiles(id) on delete cascade,
  salesperson_id uuid not null references public.profiles(id) on delete cascade,
  mode text not null default 'split',
  rate numeric(7, 4) not null default 0,
  enabled boolean not null default true,
  note text null,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (supervisor_id, salesperson_id),
  constraint finance_supervisor_commission_rates_mode_check check (mode in ('split', 'extra')),
  constraint finance_supervisor_commission_rates_rate_check check (rate >= 0 and rate <= 100),
  constraint finance_supervisor_commission_rates_distinct_check check (supervisor_id <> salesperson_id)
);

comment on table public.finance_supervisor_commission_rates is
  '主管分成配置：按师徒对设置比例；split=从业务员提成里划出，extra=公司额外计提。比例 0~100。';

create index if not exists idx_finance_supervisor_commission_rates_salesperson
  on public.finance_supervisor_commission_rates (salesperson_id);

-- 一个业务员同一时间只挂一个主管，避免同一笔提成被重复计提；应用层已校验，这里落库兜底。
create unique index if not exists uq_finance_supervisor_commission_rates_salesperson
  on public.finance_supervisor_commission_rates (salesperson_id);

drop trigger if exists trg_finance_supervisor_commission_rates_touch
  on public.finance_supervisor_commission_rates;
create trigger trg_finance_supervisor_commission_rates_touch
  before update on public.finance_supervisor_commission_rates
  for each row execute function public.touch_updated_at();

alter table public.finance_supervisor_commission_rates enable row level security;

revoke all on table public.finance_supervisor_commission_rates
  from public, anon, authenticated, service_role;
grant select, insert, update, delete
  on table public.finance_supervisor_commission_rates to authenticated, service_role;

drop policy if exists "supervisor_commission_rates_finance" on public.finance_supervisor_commission_rates;
create policy "supervisor_commission_rates_finance"
  on public.finance_supervisor_commission_rates
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

-- 师徒双方可读取自己的分成比例，保证「我的提成」在提交前也能看到主管分成预告。
drop policy if exists "supervisor_commission_rates_self" on public.finance_supervisor_commission_rates;
create policy "supervisor_commission_rates_self"
  on public.finance_supervisor_commission_rates
  for select to authenticated
  using (
    salesperson_id = (select auth.uid())
    or supervisor_id = (select auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 4. 结清快照：产品提成、主管分成、业务员实得
-- -----------------------------------------------------------------------------
alter table public.finance_business_order_item_commission_clearances
  add column if not exists commission_amount_snapshot numeric(14, 4) null;
alter table public.finance_business_order_item_commission_clearances
  add column if not exists supervisor_id uuid references public.profiles(id) on delete set null;
alter table public.finance_business_order_item_commission_clearances
  add column if not exists supervisor_mode text null;
alter table public.finance_business_order_item_commission_clearances
  add column if not exists supervisor_rate numeric(7, 4) null;
alter table public.finance_business_order_item_commission_clearances
  add column if not exists supervisor_amount numeric(14, 4) null;
alter table public.finance_business_order_item_commission_clearances
  add column if not exists salesperson_amount numeric(14, 4) null;

do $$ begin
  alter table public.finance_business_order_item_commission_clearances
    add constraint finance_business_order_item_commission_clearance_supervisor_mode_check
    check (supervisor_mode is null or supervisor_mode in ('split', 'extra'));
exception when duplicate_object then null; end $$;

comment on column public.finance_business_order_item_commission_clearances.supervisor_amount is
  '提交结清时的主管分成金额快照；extra 模式不影响业务员实得。';
comment on column public.finance_business_order_item_commission_clearances.salesperson_amount is
  '提交结清时的业务员实得快照；split 模式已扣除主管分成。';

create index if not exists idx_finance_business_order_item_commission_clearances_supervisor
  on public.finance_business_order_item_commission_clearances (supervisor_id, period)
  where supervisor_id is not null;

-- 主管分成明细：以结清快照里的 supervisor_id 为准，security definer 读取订单信息。
-- 这样即使主管不在组织架构里、或之后删除了师徒配置，已提交/已结清的历史分成仍然可见。
create or replace function public.list_my_supervisor_commission_shares()
returns table (
  business_order_item_id uuid,
  period text,
  status text,
  supervisor_mode text,
  supervisor_rate numeric,
  supervisor_amount numeric,
  commission_amount_snapshot numeric,
  product_name text,
  order_id uuid,
  order_number text,
  order_date date,
  currency text,
  salesperson_name text
)
language sql
security definer
stable
set search_path = public
as $$
  select
    c.business_order_item_id,
    to_char(c.period, 'YYYY-MM'),
    c.status::text,
    c.supervisor_mode,
    c.supervisor_rate,
    c.supervisor_amount,
    c.commission_amount_snapshot,
    i.name_snapshot,
    o.id,
    o.order_number,
    o.order_date,
    o.currency,
    coalesce(nullif(btrim(p.chinese_name), ''), nullif(btrim(p.full_name), ''), p.email, '—')
  from public.finance_business_order_item_commission_clearances c
  join public.business_order_items i on i.id = c.business_order_item_id
  join public.business_orders o on o.id = i.order_id
  left join public.profiles p on p.id = o.salesperson_id
  where c.supervisor_id = (select auth.uid())
    and c.status in ('pending', 'confirmed')
    and c.supervisor_amount > 0
  order by c.period desc
  limit 500;
$$;
revoke all on function public.list_my_supervisor_commission_shares()
  from public, anon, authenticated, service_role;
grant execute on function public.list_my_supervisor_commission_shares()
  to authenticated;

-- 陈宇恒（主管）→ 陈泽彬（业务员）先建 0%，财务可在提成规则里调整到 0~100%。
insert into public.finance_supervisor_commission_rates (supervisor_id, salesperson_id, mode, rate)
select supervisor.id, salesperson.id, 'split', 0
from public.profiles supervisor
join public.profiles salesperson
  on coalesce(nullif(btrim(salesperson.chinese_name), ''), nullif(btrim(salesperson.full_name), '')) = '陈泽彬'
where coalesce(nullif(btrim(supervisor.chinese_name), ''), nullif(btrim(supervisor.full_name), '')) = '陈宇恒'
  and supervisor.role = 'supervisor'
  and salesperson.role in ('sales', 'supervisor', 'admin')
  and salesperson.id <> supervisor.id
  and salesperson.status = 'approved'
  and supervisor.status = 'approved'
on conflict do nothing;

commit;
