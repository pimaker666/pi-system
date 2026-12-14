-- 0192 业务业绩目标（月度 / 季度 / 年度）
--
-- 目标按「周期类型 + 周期键 + 业务员」独立维护，金额为人民币目标。
-- 完成口径与业务业绩订单额一致：统计周期内下单（order_date）、未作废订单的
-- total_cny（订单金额 × 订单汇率折算人民币）合计；月度/季度/年度分别按
-- 当期自然月/自然季度/自然年累计。管理员、财务可写入；主管/业务员只读。

begin;

create table if not exists public.business_performance_targets (
  id                 uuid primary key default uuid_generate_v4(),
  period_type        text not null,
  period_key         text not null,
  salesperson_id     uuid not null references public.profiles(id) on delete cascade,
  target_amount_cny  numeric(14,2) not null check (target_amount_cny > 0),
  created_by         uuid references public.profiles(id) on delete set null,
  updated_by         uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint business_performance_targets_period_type_check
    check (period_type in ('month', 'quarter', 'year')),
  constraint business_performance_targets_period_key_check
    check (
      (period_type = 'month' and period_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
      or (period_type = 'quarter' and period_key ~ '^[0-9]{4}-Q[1-4]$')
      or (period_type = 'year' and period_key ~ '^[0-9]{4}$')
    ),
  constraint business_performance_targets_unique_period_salesperson
    unique (period_type, period_key, salesperson_id)
);

comment on table public.business_performance_targets is
  '业务员业绩目标：周期类型 month/quarter/year，周期键 YYYY-MM / YYYY-Qn / YYYY，金额为人民币目标';
comment on column public.business_performance_targets.period_key is
  '周期键：month=YYYY-MM，quarter=YYYY-Q1..Q4，year=YYYY';

create index if not exists idx_business_performance_targets_period
  on public.business_performance_targets (period_type, period_key);
create index if not exists idx_business_performance_targets_salesperson
  on public.business_performance_targets (salesperson_id);

-- ---------------------------------------------------------------------------
-- 周期边界解析（Asia/Shanghai 业务日期口径，纯日期运算）
-- ---------------------------------------------------------------------------
create or replace function public.business_target_period_bounds(
  p_period_type text,
  p_period_key text
)
returns table (period_start date, period_end date)
language plpgsql
immutable
set search_path = public
as $$
declare
  v_start date;
begin
  if p_period_type = 'month' then
    if p_period_key is null or p_period_key !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
      raise exception '目标月份格式无效' using errcode = '22023';
    end if;
    v_start := to_date(p_period_key || '-01', 'YYYY-MM-DD');
    period_start := v_start;
    period_end := (v_start + interval '1 month - 1 day')::date;
  elsif p_period_type = 'quarter' then
    if p_period_key is null or p_period_key !~ '^[0-9]{4}-Q[1-4]$' then
      raise exception '目标季度格式无效' using errcode = '22023';
    end if;
    v_start := make_date(
      substring(p_period_key from 1 for 4)::int,
      (substring(p_period_key from 7 for 1)::int - 1) * 3 + 1,
      1
    );
    period_start := v_start;
    period_end := (v_start + interval '3 months - 1 day')::date;
  elsif p_period_type = 'year' then
    if p_period_key is null or p_period_key !~ '^[0-9]{4}$' then
      raise exception '目标年份格式无效' using errcode = '22023';
    end if;
    v_start := make_date(p_period_key::int, 1, 1);
    period_start := v_start;
    period_end := make_date(p_period_key::int, 12, 31);
  else
    raise exception '目标周期类型无效' using errcode = '22023';
  end if;
  return next;
end;
$$;

revoke all on function public.business_target_period_bounds(text, text)
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 目标表只读权限：管理员/财务可见全部，主管可见本人及下属，业务员可见本人
-- 写操作仅通过下方 RPC（内部再校验管理员/财务角色）
-- ---------------------------------------------------------------------------
revoke all on table public.business_performance_targets
  from public, anon, authenticated;
grant select on table public.business_performance_targets to authenticated;
grant select, insert, update, delete on table public.business_performance_targets to service_role;

alter table public.business_performance_targets enable row level security;

drop policy if exists business_performance_targets_select on public.business_performance_targets;
create policy business_performance_targets_select on public.business_performance_targets
  for select to authenticated
  using (
    public.is_approved_user()
    and (
      public.is_finance_or_admin()
      or salesperson_id = (select auth.uid())
      or public.is_my_subordinate(salesperson_id)
    )
  );

-- ---------------------------------------------------------------------------
-- 读取：可见业务员列表 + 目标 + 周期内订单金额（按订单金额人民币累计）
-- ---------------------------------------------------------------------------
create or replace function public.get_business_performance_target_breakdown(
  p_period_type text,
  p_period_key text
)
returns table (
  salesperson_id uuid,
  salesperson_name text,
  salesperson_role text,
  target_amount_cny numeric,
  actual_amount_cny numeric,
  order_count bigint
)
language plpgsql
security definer
set search_path = public
stable
as $$
declare
  v_period_start date;
  v_period_end date;
begin
  select b.period_start, b.period_end
    into v_period_start, v_period_end
  from public.business_target_period_bounds(p_period_type, p_period_key) b;

  return query
  with viewer as (
    select p.id, p.role::text as role
    from public.profiles p
    where p.id = (select auth.uid())
      and p.status::text = 'approved'
  ),
  scope as (
    select p.id,
           p.role::text as role,
           coalesce(
             nullif(btrim(p.chinese_name), ''),
             nullif(btrim(p.full_name), ''),
             p.email
           ) as display_name
    from public.profiles p
    cross join viewer v
    where p.status::text = 'approved'
      and p.role::text in ('sales', 'supervisor', 'admin')
      and (
        v.role in ('admin', 'finance')
        or p.id = v.id
        or public.is_my_subordinate(p.id)
      )
  ),
  actuals as (
    select bo.salesperson_id,
           coalesce(sum(bo.total_cny), 0)::numeric as actual_amount_cny,
           count(*)::bigint as order_count
    from public.business_orders bo
    where bo.voided_at is null
      and bo.salesperson_id in (select s.id from scope s)
      and bo.order_date >= v_period_start
      and bo.order_date <= v_period_end
      and public.can_view_business_order(bo.id)
    group by bo.salesperson_id
  ),
  targets as (
    select t.salesperson_id, t.target_amount_cny
    from public.business_performance_targets t
    where t.period_type = p_period_type
      and t.period_key = p_period_key
      and t.salesperson_id in (select s.id from scope s)
  )
  select s.id as salesperson_id,
         s.display_name as salesperson_name,
         s.role as salesperson_role,
         coalesce(t.target_amount_cny, 0)::numeric as target_amount_cny,
         coalesce(a.actual_amount_cny, 0)::numeric as actual_amount_cny,
         coalesce(a.order_count, 0)::bigint as order_count
  from scope s
  left join targets t on t.salesperson_id = s.id
  left join actuals a on a.salesperson_id = s.id
  order by s.display_name;
end;
$$;

revoke all on function public.get_business_performance_target_breakdown(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_performance_target_breakdown(text, text)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 保存：管理员/财务原子写入；目标为 0 或空表示清除该业务员该周期目标
-- ---------------------------------------------------------------------------
create or replace function public.save_business_performance_targets(
  p_period_type text,
  p_period_key text,
  p_entries jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_entry jsonb;
  v_salesperson_id uuid;
  v_amount numeric;
  v_saved integer := 0;
  v_deleted integer := 0;
begin
  if not public.is_finance_or_admin() then
    raise exception '只有管理员和财务可以设置业绩目标' using errcode = '42501';
  end if;

  perform 1 from public.business_target_period_bounds(p_period_type, p_period_key);

  if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
    raise exception '目标数据格式错误' using errcode = '22023';
  end if;
  if jsonb_array_length(p_entries) > 500 then
    raise exception '目标数据过多' using errcode = '22023';
  end if;

  for v_entry in select value from jsonb_array_elements(p_entries) loop
    if jsonb_typeof(v_entry) <> 'object' then
      raise exception '目标数据格式错误' using errcode = '22023';
    end if;

    begin
      v_salesperson_id := nullif(v_entry ->> 'salesperson_id', '')::uuid;
      v_amount := coalesce(nullif(v_entry ->> 'target_amount_cny', '')::numeric, 0);
    exception
      when others then
        raise exception '目标数据格式错误' using errcode = '22023';
    end;

    if v_salesperson_id is null then
      raise exception '缺少业务员信息' using errcode = '22023';
    end if;

    if not exists (
      select 1
      from public.profiles p
      where p.id = v_salesperson_id
        and p.status::text = 'approved'
        and p.role::text in ('sales', 'supervisor', 'admin')
    ) then
      raise exception '业务员不存在或不可设置目标' using errcode = '22023';
    end if;

    if v_amount is null or v_amount = 'NaN'::numeric then
      raise exception '目标金额必须是有效数字' using errcode = '22023';
    end if;
    v_amount := round(v_amount, 2);
    if v_amount < 0 or v_amount > 999999999999 then
      raise exception '目标金额超出允许范围' using errcode = '22023';
    end if;

    if v_amount = 0 then
      delete from public.business_performance_targets t
      where t.period_type = p_period_type
        and t.period_key = p_period_key
        and t.salesperson_id = v_salesperson_id;
      if found then
        v_deleted := v_deleted + 1;
      end if;
    else
      insert into public.business_performance_targets (
        period_type,
        period_key,
        salesperson_id,
        target_amount_cny,
        created_by,
        updated_by
      )
      values (
        p_period_type,
        p_period_key,
        v_salesperson_id,
        v_amount,
        v_uid,
        v_uid
      )
      on conflict (period_type, period_key, salesperson_id)
      do update set
        target_amount_cny = excluded.target_amount_cny,
        updated_by = v_uid,
        updated_at = now();
      v_saved := v_saved + 1;
    end if;
  end loop;

  return jsonb_build_object('saved', v_saved, 'deleted', v_deleted);
end;
$$;

revoke all on function public.save_business_performance_targets(text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_business_performance_targets(text, text, jsonb)
  to authenticated, service_role;

commit;
