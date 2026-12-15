-- 0201 账号店铺分组 + 工作台年度业绩按店铺分组过滤
-- 1) profile_shop_groups：账号与店铺分组多对多，用于账号管理多选归属；
--    店铺分组删除时自动清理关联，账号删除时级联清理。
-- 2) admin_set_profile_shop_groups：仅已通过管理员可维护账号店铺分组。
-- 3) get_my_profile_shop_groups：当前已通过账号读取自己的分组（供工作台展示范围）。
-- 4) get_business_performance_monthly_currency 增加 p_shop_group_ids 参数，
--    按店铺分组过滤年度月度业绩；未传或空数组时保持原有口径。
-- 可重复执行。

begin;

create table if not exists public.profile_shop_groups (
  profile_id uuid not null references public.profiles(id) on delete cascade,
  shop_group_id uuid not null references public.finance_daily_order_shop_groups(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (profile_id, shop_group_id)
);

comment on table public.profile_shop_groups is
  '账号所属店铺分组（多选）；工作台年度业绩按账号已选店铺分组过滤。';

create index if not exists idx_profile_shop_groups_group
  on public.profile_shop_groups (shop_group_id);

alter table public.profile_shop_groups enable row level security;
revoke all on table public.profile_shop_groups from anon, authenticated;
grant select on table public.profile_shop_groups to authenticated;

drop policy if exists "profile_shop_groups_select" on public.profile_shop_groups;
create policy "profile_shop_groups_select" on public.profile_shop_groups
  for select to authenticated using (
    profile_id = (select auth.uid()) or public.is_finance_or_admin()
  );

create or replace function public.admin_set_profile_shop_groups(
  p_user_id uuid,
  p_shop_group_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.profiles%rowtype;
  v_target public.profiles%rowtype;
  v_group_ids uuid[];
  v_group_count int;
begin
  if p_user_id is null then raise exception 'User ID is required'; end if;

  perform pg_advisory_xact_lock(hashtext('profiles_supervisor_hierarchy')::bigint);
  select * into v_actor
  from public.profiles
  where id = (select auth.uid())
  for update;
  if not found or v_actor.status::text <> 'approved' or v_actor.role::text <> 'admin' then
    raise exception 'Only approved administrators can change shop groups';
  end if;

  select * into v_target from public.profiles where id = p_user_id for update;
  if not found then raise exception 'User does not exist'; end if;

  select coalesce(array_agg(distinct gid order by gid), array[]::uuid[])
    into v_group_ids
  from unnest(coalesce(p_shop_group_ids, array[]::uuid[])) as gid
  where gid is not null;

  select count(*) into v_group_count
  from public.finance_daily_order_shop_groups
  where id = any (v_group_ids);
  if v_group_count <> coalesce(array_length(v_group_ids, 1), 0) then
    raise exception 'Shop group does not exist';
  end if;

  delete from public.profile_shop_groups where profile_id = p_user_id;
  if coalesce(array_length(v_group_ids, 1), 0) > 0 then
    insert into public.profile_shop_groups(profile_id, shop_group_id, created_by)
    select p_user_id, gid, v_actor.id from unnest(v_group_ids) as gid;
  end if;
  return p_user_id;
end;
$$;

revoke all on function public.admin_set_profile_shop_groups(uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_profile_shop_groups(uuid, uuid[])
  to authenticated;

create or replace function public.get_my_profile_shop_groups()
returns table (
  shop_group_id uuid,
  shop_group_name text
)
language sql
stable
security definer
set search_path = public
as $$
  select g.id as shop_group_id, g.name as shop_group_name
  from public.profile_shop_groups psg
  join public.finance_daily_order_shop_groups g on g.id = psg.shop_group_id
  join public.profiles me on me.id = (select auth.uid()) and me.status::text = 'approved'
  where psg.profile_id = me.id
  order by g.name, g.id;
$$;

revoke all on function public.get_my_profile_shop_groups()
  from public, anon, authenticated, service_role;
grant execute on function public.get_my_profile_shop_groups() to authenticated;

drop function if exists public.get_business_performance_monthly_currency(date, date, uuid[]);

create or replace function public.get_business_performance_monthly_currency(
  p_date_from date,
  p_date_to date,
  p_salesperson_ids uuid[] default null,
  p_shop_group_ids uuid[] default null
)
returns table (
  month_key text,
  currency text,
  order_count bigint,
  total_amount numeric
)
language sql
stable
security definer
set search_path = public
as $function$
  select
    to_char(bo.order_date, 'YYYY-MM') as month_key,
    bo.currency::text as currency,
    count(*)::bigint as order_count,
    coalesce(sum(bo.total_amount), 0)::numeric as total_amount
  from public.business_orders bo
  where bo.voided_at is null
    and bo.order_date >= p_date_from
    and bo.order_date <= p_date_to
    and (
      p_salesperson_ids is null
      or array_length(p_salesperson_ids, 1) is null
      or bo.salesperson_id = any (p_salesperson_ids)
    )
    and (
      p_shop_group_ids is null
      or array_length(p_shop_group_ids, 1) is null
      or bo.shop_group_id = any (p_shop_group_ids)
    )
    and public.can_view_business_order(bo.id)
  group by to_char(bo.order_date, 'YYYY-MM'), bo.currency
  order by month_key, currency;
$function$;

revoke all on function public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
