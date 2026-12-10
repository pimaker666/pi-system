-- 0175 业务员级提成方式
-- 在外贸等分组里，个别业务员不参与提成，或需要单独固定提点 / 整批分摊。
-- 新增一张按业务员覆盖的设置表，生效优先级：业务员 > 店铺 > 店铺分组 > 按规则。

begin;

create table if not exists public.finance_salesperson_commission_settings (
  salesperson_id uuid primary key references public.profiles(id) on delete cascade,
  mode text not null default 'rule',
  fixed_rate numeric(7, 4) null,
  note text null,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint finance_salesperson_commission_settings_mode_check
    check (mode in ('rule', 'none', 'fixed', 'batch')),
  constraint finance_salesperson_commission_settings_rate_check
    check (fixed_rate is null or (fixed_rate >= 0 and fixed_rate <= 100)),
  constraint finance_salesperson_commission_settings_fixed_rate_check
    check (mode <> 'fixed' or fixed_rate is not null)
);

comment on table public.finance_salesperson_commission_settings is
  '业务员级提成方式：覆盖店铺/分组设置。rule=按提成规则；none=不提成；fixed=固定提点；batch=整批分摊。';
comment on column public.finance_salesperson_commission_settings.fixed_rate is
  '固定提点（百分数，0~100）；仅 mode=fixed 时有意义。';

drop trigger if exists trg_finance_salesperson_commission_settings_touch
  on public.finance_salesperson_commission_settings;
create trigger trg_finance_salesperson_commission_settings_touch
  before update on public.finance_salesperson_commission_settings
  for each row execute function public.touch_updated_at();

alter table public.finance_salesperson_commission_settings enable row level security;

revoke all on table public.finance_salesperson_commission_settings
  from public, anon, authenticated, service_role;
grant select, insert, update, delete
  on table public.finance_salesperson_commission_settings to authenticated, service_role;

drop policy if exists "salesperson_commission_settings_finance"
  on public.finance_salesperson_commission_settings;
create policy "salesperson_commission_settings_finance"
  on public.finance_salesperson_commission_settings
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

-- 业务员本人可读取自己的提成方式，便于理解「我的提成」为什么为 0 或固定提点。
drop policy if exists "salesperson_commission_settings_self"
  on public.finance_salesperson_commission_settings;
create policy "salesperson_commission_settings_self"
  on public.finance_salesperson_commission_settings
  for select to authenticated
  using (salesperson_id = (select auth.uid()));

-- 吴丽婉：外贸分组内不提成。仅在该业务员尚无设置时写入，已有配置不覆盖。
insert into public.finance_salesperson_commission_settings (salesperson_id, mode, fixed_rate, note)
select p.id, 'none', null, '外贸分组不提成'
from public.profiles p
where coalesce(nullif(btrim(p.chinese_name), ''), nullif(btrim(p.full_name), '')) = '吴丽婉'
  and p.role in ('sales', 'supervisor', 'admin')
  and p.status = 'approved'
on conflict (salesperson_id) do nothing;

commit;

notify pgrst, 'reload schema';
