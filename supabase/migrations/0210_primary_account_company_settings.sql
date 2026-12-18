-- 0210 系统默认公司信息仅主账号可修改
--
-- 目标：
--   1. profiles 增加 is_primary_admin 标记，迁移时回填为最早创建的已审核管理员（主账号）；
--   2. 仅主账号可写入 company_settings（系统默认公司信息），其他管理员只读；
--   3. 数据库层拒绝非受信角色直接改动 is_primary_admin 标记。
-- 幂等：add column if not exists / 仅无主账号时回填 / 策略与函数重建均可重复执行。

begin;

-- ---------------------------------------------------------------------------
-- 1. 主账号标记（全库至多一个）
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists is_primary_admin boolean not null default false;

comment on column public.profiles.is_primary_admin is '主账号标记：仅主账号可修改系统默认公司信息，由系统初始化回填最早创建的已审核管理员';

create unique index if not exists idx_profiles_single_primary_admin
  on public.profiles (is_primary_admin)
  where is_primary_admin;

do $$
begin
  if not exists (select 1 from public.profiles where is_primary_admin) then
    update public.profiles
    set is_primary_admin = true
    where id = (
      select p.id
      from public.profiles p
      where p.role = 'admin'
        and p.status = 'approved'
      order by p.created_at asc, p.id asc
      limit 1
    );
  end if;
end $$;

create or replace function public.protect_primary_admin_flag()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.is_primary_admin is distinct from old.is_primary_admin then
    if current_user not in ('postgres', 'supabase_admin', 'service_role') then
      raise exception '主账号标记只能由数据库管理员变更';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_protect_primary_admin on public.profiles;
create trigger trg_profiles_protect_primary_admin
  before update on public.profiles
  for each row
  execute function public.protect_primary_admin_flag();

revoke all on function public.protect_primary_admin_flag()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. 判定函数与 company_settings 写策略：仅主账号可写，其余登录账号只读
-- ---------------------------------------------------------------------------
create or replace function public.is_main_account()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.is_primary_admin
      and p.role = 'admin'
      and p.status = 'approved'
  );
$$;

revoke all on function public.is_main_account() from public, anon, authenticated, service_role;
grant execute on function public.is_main_account() to authenticated;

drop policy if exists "company_admin_write" on public.company_settings;
drop policy if exists "company_settings_main_account_write" on public.company_settings;
create policy "company_settings_main_account_write" on public.company_settings
  for all using (public.is_main_account()) with check (public.is_main_account());

commit;
