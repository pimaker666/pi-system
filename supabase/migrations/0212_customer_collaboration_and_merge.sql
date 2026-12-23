-- 0212 客户共同跟进 + 重复客户合并
--
-- 目标：
--   1. 客户可添加共同跟进人（customer_collaborators），共同跟进人可查看/编辑客户资料、
--      查看该客户全部订单与 PI、并以该客户开单/开 PI；不能转移负责人、移入公海、删除、
--      合并客户或管理共同跟进人。
--   2. 合并重复客户：仅管理员可跨负责人合并，主负责人可合并自己名下的重复客户；
--      合并后源记录隐藏保留（merged_into_id 指向主客户）并写审计日志，源负责人与
--      源共同跟进人并入主客户共同跟进人；订单、PI、定制产品、转账、物流追踪改挂主客户；
--      每笔订单的 salesperson_id / 业绩 / 提成归属保持不变。
--   3. 审批：查重审批默认「通过并加入共同跟进」（选目标客户），仍保留「通过并新建独立
--      客户」；新增「客户共同跟进申请」审批动作。
--   4. 边界：移入公海清空共同跟进人并写审计快照；离职账号名下有共同跟进人的客户转给
--      顺位第一共同跟进人，不自动进公海；公海客户不可合并。
-- 幂等：create ... if not exists / create or replace / drop trigger if exists / on conflict。

begin;

-- ---------------------------------------------------------------------------
-- 1. 表与字段
-- ---------------------------------------------------------------------------
alter table public.customers
  add column if not exists merged_into_id uuid references public.customers(id) on delete set null,
  add column if not exists merged_at timestamptz,
  add column if not exists merged_by uuid references public.profiles(id) on delete set null;

create index if not exists idx_customers_merged_into
  on public.customers (merged_into_id)
  where merged_into_id is not null;

create table if not exists public.customer_collaborators (
  id          uuid primary key default uuid_generate_v4(),
  customer_id uuid not null references public.customers(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  added_by    uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint customer_collaborators_customer_user_key unique (customer_id, user_id)
);

create index if not exists idx_customer_collaborators_user
  on public.customer_collaborators (user_id);
create index if not exists idx_customer_collaborators_customer
  on public.customer_collaborators (customer_id);

create table if not exists public.customer_collaboration_audit_logs (
  id          bigint generated always as identity primary key,
  customer_id uuid references public.customers(id) on delete cascade,
  event       text not null,
  actor_id    uuid references public.profiles(id) on delete set null,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists idx_customer_collab_audit_customer
  on public.customer_collaboration_audit_logs (customer_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 2. 辅助函数
-- ---------------------------------------------------------------------------
create or replace function public.is_customer_collaborator(p_customer_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.customer_collaborators cc
    where cc.customer_id = p_customer_id
      and cc.user_id = (select auth.uid())
  );
$$;
revoke all on function public.is_customer_collaborator(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.is_customer_collaborator(uuid) to authenticated;

create or replace function public.can_view_customer_collaborators(p_customer_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.customers c
    where c.id = p_customer_id
      and (
        c.created_by = (select auth.uid())
        or public.is_admin()
        or public.is_my_subordinate(c.created_by)
        or (c.pool_status = 'public' and c.deleted_at is null)
      )
  )
  or public.is_customer_collaborator(p_customer_id);
$$;
revoke all on function public.can_view_customer_collaborators(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.can_view_customer_collaborators(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. 权限与保护触发器
-- ---------------------------------------------------------------------------
drop policy if exists "customers_select_own" on public.customers;
create policy "customers_select_own" on public.customers
  for select to authenticated using (
    public.is_approved_user()
    and (
      (pool_status = 'public' and deleted_at is null)
      or created_by = (select auth.uid())
      or public.is_admin()
      or public.is_my_subordinate(created_by)
      or public.is_customer_collaborator(id)
      or (
        merged_into_id is not null
        and public.is_customer_collaborator(merged_into_id)
      )
    )
  );

drop policy if exists "customers_update" on public.customers;
create policy "customers_update" on public.customers
  for update to authenticated using (
    public.is_approved_user() and (
      created_by = (select auth.uid()) or public.is_admin() or public.is_customer_collaborator(id)
    )
  ) with check (
    public.is_approved_user() and (
      created_by = (select auth.uid()) or public.is_admin() or public.is_customer_collaborator(id)
    )
  );

alter table public.customer_collaborators enable row level security;
drop policy if exists "customer_collaborators_select" on public.customer_collaborators;
create policy "customer_collaborators_select" on public.customer_collaborators
  for select to authenticated using (
    public.is_approved_user() and (
      user_id = (select auth.uid())
      or public.is_admin()
      or public.can_view_customer_collaborators(customer_id)
    )
  );
revoke all on table public.customer_collaborators from public, anon, authenticated;
grant select on table public.customer_collaborators to authenticated;

alter table public.customer_collaboration_audit_logs enable row level security;
drop policy if exists "customer_collab_audit_select_admin" on public.customer_collaboration_audit_logs;
create policy "customer_collab_audit_select_admin" on public.customer_collaboration_audit_logs
  for select to authenticated using (public.is_admin());
revoke all on table public.customer_collaboration_audit_logs from public, anon, authenticated;
grant select on table public.customer_collaboration_audit_logs to authenticated;

-- 合并字段只能由合并 RPC 修改。
create or replace function public.protect_customer_merge_fields()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_merge_rpc boolean := coalesce(current_setting('app.customer_merge_rpc', true), '') = 'true';
begin
  if tg_op = 'INSERT' then
    if new.merged_into_id is not null or new.merged_at is not null or new.merged_by is not null then
      raise exception 'Customer merge fields must use the protected merge RPC';
    end if;
    return new;
  end if;

  if new.merged_into_id is distinct from old.merged_into_id
     or new.merged_at is distinct from old.merged_at
     or new.merged_by is distinct from old.merged_by then
    if not v_merge_rpc then
      raise exception 'Customer merge fields must use the protected merge RPC';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_customer_merge_fields()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_customers_protect_merge_fields on public.customers;
create trigger trg_customers_protect_merge_fields
  before insert or update on public.customers
  for each row execute function public.protect_customer_merge_fields();

-- 共同跟进人可编辑资料，但回收站操作（删除/恢复）仍仅限主负责人或管理员。
create or replace function public.protect_customer_delete_fields()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if new.deleted_at is distinct from old.deleted_at
     or new.deleted_by is distinct from old.deleted_by then
    if v_uid is not null
       and not public.is_admin()
       and old.created_by is distinct from v_uid then
      raise exception 'Only customer owner or admin can delete or restore customer';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_customer_delete_fields()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_customers_protect_delete_fields on public.customers;
create trigger trg_customers_protect_delete_fields
  before update on public.customers
  for each row execute function public.protect_customer_delete_fields();

-- 允许离职自动交接修改客户归属（其余场景保持原保护）。
create or replace function public.customer_owner_rpc_trusted()
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1
    from pg_catalog.pg_proc proc
    join pg_catalog.pg_roles owner_role on owner_role.oid = proc.proowner
    where proc.oid in (
      to_regprocedure('public.admin_handover_user(uuid,uuid,uuid[],boolean,boolean,text)'),
      to_regprocedure('public.transfer_customers(uuid[],uuid,text,text,text)'),
      to_regprocedure('public.customer_release_to_public_internal(uuid[],text,text,uuid)'),
      to_regprocedure('public.customer_claim_public_internal(uuid,uuid)'),
      to_regprocedure('public.release_departed_user_customers()')
    )
      and owner_role.rolname = current_user
  );
$$;
grant execute on function public.customer_owner_rpc_trusted() to authenticated;

-- ---------------------------------------------------------------------------
-- 4. 订单 / PI 可见性与建单门禁
-- ---------------------------------------------------------------------------
create or replace function public.can_view_business_order(p_order_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.business_orders bo
    join public.profiles me on me.id = (select auth.uid())
    left join public.customers c on c.id = bo.customer_id
    where bo.id = p_order_id
      and me.status::text = 'approved'
      and (
        me.role::text in ('admin', 'finance')
        or bo.salesperson_id = me.id
        or public.is_my_subordinate(bo.salesperson_id)
        or c.created_by = me.id
        or public.is_my_subordinate(c.created_by)
        or public.is_customer_collaborator(c.id)
        or exists (
          select 1 from public.finance_business_order_operator_assignments a
          where a.business_order_id = bo.id
            and a.operator_id = me.id
        )
        or (
          not exists (
            select 1 from public.finance_business_order_operator_assignments a
            where a.business_order_id = bo.id
          )
          and exists (
            select 1 from public.finance_shop_operator_rules r
            where r.shop_id = bo.shop_id
              and r.operator_id = me.id
          )
        )
      )
  );
$$;
revoke all on function public.can_view_business_order(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.can_view_business_order(uuid) to authenticated;

create or replace function public.can_view_business_order_item(p_item_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when (select auth.uid()) is null then false
    when public.is_finance_or_admin() then exists (
      select 1 from public.business_order_items items where items.id = p_item_id
    )
    else exists (
      select 1
      from public.business_order_items items
      join public.business_orders bo on bo.id = items.order_id
      join public.profiles me on me.id = (select auth.uid())
      left join public.customers c on c.id = bo.customer_id
      where items.id = p_item_id
        and me.status::text = 'approved'
        and (
          bo.salesperson_id = me.id
          or c.created_by = me.id
          or public.is_customer_collaborator(c.id)
          or exists (
            select 1
            from public.finance_business_order_operator_assignments a
            where a.business_order_id = bo.id
              and a.operator_id = me.id
          )
          or (
            not exists (
              select 1
              from public.finance_business_order_operator_assignments a
              where a.business_order_id = bo.id
            )
            and exists (
              select 1
              from public.finance_shop_operator_rules r
              where r.shop_id = bo.shop_id
                and r.operator_id = me.id
            )
          )
          or public.is_my_subordinate(bo.salesperson_id)
          or public.is_my_subordinate(c.created_by)
        )
    )
  end;
$$;
revoke all on function public.can_view_business_order_item(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.can_view_business_order_item(uuid) to authenticated;

create or replace function public.can_view_pi(p_pi_id uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.proforma_invoices pi
    join public.profiles me on me.id = (select auth.uid())
    left join public.customers c on c.id = pi.customer_id
    where pi.id = p_pi_id
      and me.status::text = 'approved'
      and (
        me.role::text in ('admin', 'finance')
        or pi.created_by = me.id
        or c.created_by = me.id
        or public.is_my_subordinate(pi.created_by)
        or public.is_my_subordinate(c.created_by)
        or public.is_customer_collaborator(c.id)
      )
  );
$$;
revoke all on function public.can_view_pi(uuid) from public, anon, authenticated, service_role;
grant execute on function public.can_view_pi(uuid) to authenticated;

create or replace function public.guard_current_customer_assignment_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_customer_owner uuid;
  v_is_collab boolean := false;
begin
  if v_actor_id is null then
    return new;
  end if;

  select * into v_actor
  from public.profiles
  where id = v_actor_id
  for update;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Only approved users can create customer assets';
  end if;

  if tg_table_name = 'business_orders' then
    if v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
      raise exception 'Current user cannot create business orders';
    end if;
    if new.customer_id is null then
      if v_actor.role::text not in ('admin', 'finance') then
        raise exception 'Business order customer is required';
      end if;
      return new;
    end if;
  end if;

  if tg_table_name = 'business_customer_transfers' and new.customer_id is null then
    if new.order_id is null then
      raise exception 'Customer transfer requires a customer or an order';
    end if;
    if v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
      raise exception 'Role cannot record order transfers';
    end if;
    return new;
  end if;

  select created_by into v_customer_owner
  from public.customers
  where id = new.customer_id
    and deleted_at is null
    and merged_into_id is null
  for share;
  if not found then
    raise exception 'Customer does not exist';
  end if;

  if v_actor.role::text not in ('admin', 'finance')
     and v_customer_owner is distinct from v_actor.id then
    v_is_collab := public.is_customer_collaborator(new.customer_id);
  end if;

  if tg_table_name = 'business_orders' then
    if v_actor.role::text in ('sales', 'supervisor')
       and (
         new.salesperson_id is distinct from v_actor.id
         or (v_customer_owner is distinct from v_actor.id and not v_is_collab)
       ) then
      raise exception 'Business order salesperson must match the current customer owner';
    end if;
  elsif v_actor.role::text not in ('admin', 'finance')
        and v_customer_owner is distinct from v_actor.id
        and not v_is_collab then
    raise exception 'Customer is not manageable by current user';
  end if;

  return new;
end;
$$;
revoke all on function public.guard_current_customer_assignment_insert()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. 销售/回款相关订单保护：合并改挂客户时放行（仅允许 customer_id 变化）
-- ---------------------------------------------------------------------------
create or replace function public.protect_business_order_allocation_invariants()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_paid numeric;
  v_mismatched bigint;
begin
  if coalesce(current_setting('app.customer_purge', true), '') = 'true'
     and old.customer_id is not null
     and new.customer_id is null
     and new.currency is not distinct from old.currency
     and new.total_amount is not distinct from old.total_amount then
    return new;
  end if;

  if coalesce(current_setting('app.customer_merge', true), '') = 'true'
     and new.customer_id is distinct from old.customer_id
     and new.currency is not distinct from old.currency
     and new.total_amount is not distinct from old.total_amount then
    return new;
  end if;

  select coalesce(sum(a.amount), 0) into v_paid
  from public.business_order_payment_allocations a
  join public.business_customer_transfers t on t.id = a.transfer_id
  where a.order_id = old.id
    and a.voided_at is null
    and t.voided_at is null;

  if new.customer_id is distinct from old.customer_id then
    if old.customer_id is null and new.customer_id is not null then
      select count(*) into v_mismatched
      from public.business_order_payment_allocations a
      join public.business_customer_transfers t on t.id = a.transfer_id
      where a.order_id = old.id
        and a.voided_at is null
        and t.voided_at is null
        and t.customer_id is not null
        and t.customer_id is distinct from new.customer_id;
      if v_mismatched > 0 then
        raise exception 'Cannot bind customer different from allocation transfer customer';
      end if;
    elsif v_paid > 0 or (old.status::text = 'completed' and old.completion_gate_version >= 2) then
      raise exception 'Cannot change customer after payment allocation or completion';
    end if;
  end if;

  if (v_paid > 0 or (old.status::text = 'completed' and old.completion_gate_version >= 2))
     and new.currency is distinct from old.currency then
    raise exception 'Cannot change currency after payment allocation or completion';
  end if;
  if v_paid > new.total_amount then
    raise exception 'Order total cannot be less than active payment allocations';
  end if;
  return new;
end;
$$;
revoke all on function public.protect_business_order_allocation_invariants()
  from public, anon, authenticated, service_role;

create or replace function public.protect_business_order_closure()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_is_admin boolean;
  v_is_trusted_void boolean := coalesce(
    current_setting('app.void_business_order_rpc', true), ''
  ) = 'true';
begin
  if coalesce(current_setting('app.customer_purge', true), '') = 'true'
     and old.customer_id is not null
     and new.customer_id is null
     and (to_jsonb(new) - array['updated_at', 'total_cny', 'customer_id'])
         is not distinct from
         (to_jsonb(old) - array['updated_at', 'total_cny', 'customer_id']) then
    return new;
  end if;

  if coalesce(current_setting('app.customer_merge', true), '') = 'true'
     and new.customer_id is distinct from old.customer_id
     and (to_jsonb(new) - array['customer_id', 'updated_at', 'total_cny'])
         is not distinct from
         (to_jsonb(old) - array['customer_id', 'updated_at', 'total_cny']) then
    return new;
  end if;

  if coalesce(current_setting('app.sync_shop_group_snapshot', true), '') = 'true'
     and (to_jsonb(new) - array['shop_group_id', 'shop_group_name_snapshot', 'updated_at', 'total_cny'])
         is not distinct from
         (to_jsonb(old) - array['shop_group_id', 'shop_group_name_snapshot', 'updated_at', 'total_cny']) then
    return new;
  end if;

  if old.voided_at is null and new.voided_at is not null then
    if not v_is_trusted_void then
      raise exception 'Business order can only be voided through the controlled RPC';
    end if;
    if (to_jsonb(new) - array[
      'voided_at', 'voided_by', 'void_reason', 'version', 'updated_at', 'total_cny'
    ]) is distinct from (to_jsonb(old) - array[
      'voided_at', 'voided_by', 'void_reason', 'version', 'updated_at', 'total_cny'
    ]) then
      raise exception 'Order void cannot modify other business order fields';
    end if;
    return new;
  elsif old.voided_at is not null then
    if new.voided_at is distinct from old.voided_at
       or new.voided_by is distinct from old.voided_by
       or new.void_reason is distinct from old.void_reason then
      raise exception 'Business order void is immutable';
    end if;
    if (to_jsonb(new) - array['updated_at', 'total_cny'])
       is distinct from
       (to_jsonb(old) - array['updated_at', 'total_cny']) then
      raise exception 'Voided business order cannot be edited or transitioned';
    end if;
    return new;
  end if;

  if old.closed_at is null and new.closed_at is not null then
    select exists (
      select 1 from public.profiles p
      where p.id = v_uid and p.status::text = 'approved' and p.role::text = 'admin'
    ) into v_is_admin;
    if old.status::text = 'completed' then
      raise exception 'Completed business order cannot be specially closed';
    end if;
    if not v_is_admin or new.closed_by is distinct from v_uid then
      raise exception 'Only an approved administrator can specially close an order';
    end if;
    if (to_jsonb(new) - array[
      'closed_at', 'closed_by', 'close_reason', 'version', 'updated_at', 'total_cny'
    ]) is distinct from (to_jsonb(old) - array[
      'closed_at', 'closed_by', 'close_reason', 'version', 'updated_at', 'total_cny'
    ]) then
      raise exception 'Special close cannot modify other business order fields';
    end if;
  elsif old.closed_at is not null then
    if v_is_trusted_void and (
      to_jsonb(new) - array['payment_status', 'updated_at', 'total_cny']
    ) is not distinct from (
      to_jsonb(old) - array['payment_status', 'updated_at', 'total_cny']
    ) then
      return new;
    end if;
    if new.closed_at is distinct from old.closed_at
       or new.closed_by is distinct from old.closed_by
       or new.close_reason is distinct from old.close_reason then
      raise exception 'Business order closure is immutable';
    end if;
    if (to_jsonb(new) - array['version', 'updated_at', 'total_cny'])
       is distinct from (to_jsonb(old) - array['version', 'updated_at', 'total_cny']) then
      raise exception 'Closed business order cannot be edited or transitioned';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_business_order_closure()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. 公海 / 离职联动
-- ---------------------------------------------------------------------------
create or replace function public.customer_release_to_public_internal(
  p_customer_ids uuid[],
  p_source text,
  p_reason text,
  p_actor uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
  v_count int := 0;
begin
  if p_source not in ('manual', 'departure') then
    raise exception 'Invalid release source';
  end if;
  select coalesce(array_agg(distinct requested.id order by requested.id), '{}'::uuid[])
    into v_ids
  from unnest(coalesce(p_customer_ids, '{}'::uuid[])) as requested(id)
  where requested.id is not null;
  if cardinality(v_ids) = 0 then return 0; end if;

  perform c.id
  from public.customers c
  where c.id = any(v_ids)
  order by c.id
  for update;

  -- 记录被清空的共同跟进人快照，便于事后审计。
  insert into public.customer_collaboration_audit_logs (customer_id, event, actor_id, detail)
  select cc.customer_id, 'released_to_public', p_actor,
         jsonb_build_object(
           'source', p_source,
           'collaborators', jsonb_agg(
             jsonb_build_object(
               'user_id', cc.user_id,
               'user_name', public.profile_display_name(cc.user_id),
               'added_by', cc.added_by,
               'created_at', cc.created_at
             ) order by cc.created_at, cc.id
           )
         )
  from public.customer_collaborators cc
  where cc.customer_id = any(v_ids)
  group by cc.customer_id;

  perform set_config('app.customer_owner_rpc', 'pool', true);
  update public.customers c
  set created_by = null,
      pool_status = 'public',
      public_released_at = now(),
      public_released_by = p_actor,
      public_release_source = p_source,
      public_released_from_user_id = c.created_by,
      public_released_from_name = coalesce(
        public.profile_display_name(c.created_by),
        c.public_released_from_name
      ),
      public_release_reason = nullif(btrim(coalesce(p_reason, '')), '')
  where c.id = any(v_ids)
    and c.deleted_at is null
    and c.pool_status = 'private';
  get diagnostics v_count = row_count;
  perform set_config('app.customer_owner_rpc', '', true);

  delete from public.customer_collaborators cc
  where cc.customer_id = any(v_ids);

  return v_count;
end;
$$;
revoke all on function public.customer_release_to_public_internal(uuid[], text, text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.release_departed_user_customers()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer_id uuid;
  v_next uuid;
  v_release_ids uuid[] := '{}'::uuid[];
begin
  if new.status::text = 'disabled' and old.status::text is distinct from 'disabled' then
    -- 有共同跟进人的客户优先交接给顺位第一的共同跟进人，不自动进公海。
    for v_customer_id in
      select c.id
      from public.customers c
      where c.created_by = new.id
        and c.deleted_at is null
        and c.merged_into_id is null
        and c.pool_status = 'private'
      order by c.id
    loop
      select cc.user_id into v_next
      from public.customer_collaborators cc
      join public.profiles p on p.id = cc.user_id
      where cc.customer_id = v_customer_id
        and p.status::text = 'approved'
      order by cc.created_at asc, cc.id asc
      limit 1;

      if v_next is not null then
        perform set_config('app.customer_owner_rpc', 'transfer', true);
        update public.customers
        set created_by = v_next,
            updated_at = now()
        where id = v_customer_id;
        perform set_config('app.customer_owner_rpc', '', true);

        delete from public.customer_collaborators
        where customer_id = v_customer_id and user_id = v_next;

        insert into public.customer_collaboration_audit_logs (customer_id, event, actor_id, detail)
        values (
          v_customer_id, 'departure_transfer', new.id,
          jsonb_build_object(
            'from_user_id', new.id,
            'to_user_id', v_next,
            'to_user_name', public.profile_display_name(v_next)
          )
        );
      else
        v_release_ids := array_append(v_release_ids, v_customer_id);
      end if;
    end loop;

    if cardinality(v_release_ids) > 0 then
      perform public.customer_release_to_public_internal(
        v_release_ids,
        'departure',
        '离职账号名下未分配客户自动移入公海',
        (select auth.uid())
      );
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.release_departed_user_customers()
  from public, anon, authenticated, service_role;

-- 回收站不处理已合并隐藏的源记录。
create or replace function public.soft_delete_customers(p_customer_ids uuid[])
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_count int;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  if p_customer_ids is null or cardinality(p_customer_ids) = 0 then
    return 0;
  end if;
  if cardinality(p_customer_ids) > 500 then
    raise exception 'Too many customers in one request';
  end if;

  update public.customers c
  set deleted_at = now(),
      deleted_by = v_uid,
      updated_at = now()
  where c.id = any (p_customer_ids)
    and c.deleted_at is null
    and c.merged_into_id is null
    and (c.created_by = v_uid or v_actor.role::text = 'admin');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.soft_delete_customers(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.soft_delete_customers(uuid[]) to authenticated;

create or replace function public.restore_customers(p_customer_ids uuid[])
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_count int;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  if p_customer_ids is null or cardinality(p_customer_ids) = 0 then
    return 0;
  end if;
  if cardinality(p_customer_ids) > 500 then
    raise exception 'Too many customers in one request';
  end if;

  update public.customers c
  set deleted_at = null,
      deleted_by = null,
      updated_at = now()
  where c.id = any (p_customer_ids)
    and c.deleted_at is not null
    and c.merged_into_id is null
    and (c.created_by = v_uid or v_actor.role::text = 'admin');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.restore_customers(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.restore_customers(uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. 共同跟进人管理 RPC
-- ---------------------------------------------------------------------------
create or replace function public.add_customer_collaborator(
  p_customer_id uuid,
  p_user_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_customer public.customers%rowtype;
  v_target public.profiles%rowtype;
  v_id uuid;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  select * into v_actor from public.profiles where id = v_uid;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  if p_customer_id is null or p_user_id is null then raise exception '参数不完整'; end if;

  select * into v_customer from public.customers where id = p_customer_id for update;
  if not found or v_customer.deleted_at is not null or v_customer.merged_into_id is not null then
    raise exception '客户不存在或已合并';
  end if;
  if v_customer.pool_status <> 'private' then
    raise exception '公海客户请先捡入私海，再添加共同跟进人';
  end if;
  if v_actor.role::text <> 'admin' and v_customer.created_by is distinct from v_uid then
    raise exception '只有主负责人或管理员可以管理共同跟进人';
  end if;
  if v_customer.created_by = p_user_id then
    raise exception '该账号已是主负责人';
  end if;

  select * into v_target from public.profiles where id = p_user_id;
  if not found or v_target.status::text <> 'approved' then
    raise exception '共同跟进人必须是已通过审核的账号';
  end if;

  insert into public.customer_collaborators (customer_id, user_id, added_by)
  values (p_customer_id, p_user_id, v_uid)
  on conflict (customer_id, user_id) do update set added_by = excluded.added_by
  returning id into v_id;

  insert into public.customer_collaboration_audit_logs (customer_id, event, actor_id, detail)
  values (p_customer_id, 'add_collaborator', v_uid,
          jsonb_build_object('user_id', p_user_id, 'user_name', public.profile_display_name(p_user_id)));
  return v_id;
end;
$$;
revoke all on function public.add_customer_collaborator(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.add_customer_collaborator(uuid, uuid) to authenticated;

create or replace function public.remove_customer_collaborator(
  p_customer_id uuid,
  p_user_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_customer public.customers%rowtype;
  v_deleted int := 0;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  select * into v_actor from public.profiles where id = v_uid;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  if p_customer_id is null or p_user_id is null then raise exception '参数不完整'; end if;

  select * into v_customer from public.customers where id = p_customer_id for update;
  if not found or v_customer.deleted_at is not null or v_customer.merged_into_id is not null then
    raise exception '客户不存在或已合并';
  end if;
  if v_actor.role::text <> 'admin' and v_customer.created_by is distinct from v_uid then
    raise exception '只有主负责人或管理员可以管理共同跟进人';
  end if;

  delete from public.customer_collaborators
  where customer_id = p_customer_id and user_id = p_user_id;
  get diagnostics v_deleted = row_count;

  if v_deleted > 0 then
    insert into public.customer_collaboration_audit_logs (customer_id, event, actor_id, detail)
    values (p_customer_id, 'remove_collaborator', v_uid,
            jsonb_build_object('user_id', p_user_id, 'user_name', public.profile_display_name(p_user_id)));
  end if;
  return v_deleted > 0;
end;
$$;
revoke all on function public.remove_customer_collaborator(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.remove_customer_collaborator(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 8. 合并重复客户
-- ---------------------------------------------------------------------------
create or replace function public.merge_customers(
  p_master_id uuid,
  p_source_ids uuid[]
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_master public.customers%rowtype;
  v_source public.customers%rowtype;
  v_ids uuid[];
  v_source_id uuid;
  v_order_count int;
  v_collab_count int;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  select * into v_actor from public.profiles where id = v_uid;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  if p_master_id is null or p_source_ids is null or cardinality(p_source_ids) = 0 then
    raise exception '请选择要合并的重复客户';
  end if;
  if exists (select 1 from unnest(p_source_ids) x(id) where x.id is null) then
    raise exception '客户 ID 不能为空';
  end if;

  select coalesce(array_agg(distinct x.id order by x.id), '{}'::uuid[])
    into v_ids
  from unnest(p_source_ids) x(id);

  if p_master_id = any(v_ids) then
    raise exception '主客户不能同时作为被合并记录';
  end if;

  perform c.id
  from public.customers c
  where c.id = p_master_id or c.id = any(v_ids)
  order by c.id
  for update;

  select * into v_master from public.customers where id = p_master_id;
  if not found or v_master.deleted_at is not null then
    raise exception '主客户不存在';
  end if;
  if v_master.merged_into_id is not null then
    raise exception '主客户已被合并到其他客户，请刷新后重试';
  end if;
  if v_master.pool_status <> 'private' then
    raise exception '公海客户不能合并，请先捡入私海';
  end if;

  if v_actor.role::text <> 'admin' then
    if v_master.created_by is distinct from v_uid then
      raise exception '只有主负责人或管理员可以合并客户';
    end if;
    if exists (
      select 1 from public.customers c
      where c.id = any(v_ids)
        and c.pool_status = 'private'
        and c.deleted_at is null
        and c.merged_into_id is null
        and (c.created_by is distinct from v_uid)
    ) then
      raise exception '跨负责人合并仅管理员可以发起';
    end if;
  end if;

  perform set_config('app.customer_merge', 'true', true);
  perform set_config('app.customer_merge_rpc', 'true', true);

  foreach v_source_id in array v_ids loop
    select * into v_source from public.customers where id = v_source_id;
    if not found or v_source.deleted_at is not null then
      raise exception '被合并的客户不存在或已删除';
    end if;
    if v_source.merged_into_id is not null then
      raise exception '客户「%」已被合并，请刷新后重试', v_source.name;
    end if;
    if v_source.pool_status <> 'private' then
      raise exception '公海客户「%」不能合并，请先捡入私海', v_source.name;
    end if;

    -- 订单与收付款按订单维度改挂，业务员 / 业绩 / 提成归属不变。
    update public.business_customer_transfers t
    set customer_id = p_master_id
    where t.customer_id = v_source_id;

    update public.business_orders bo
    set customer_id = p_master_id
    where bo.customer_id = v_source_id;
    get diagnostics v_order_count = row_count;

    update public.business_custom_products p
    set customer_id = p_master_id
    where p.customer_id = v_source_id;

    update public.proforma_invoices pi
    set customer_id = p_master_id
    where pi.customer_id = v_source_id;

    update public.shipment_tracks st
    set customer_id = p_master_id,
        customer_name = v_master.name,
        customer_tag_color = v_master.tag_color
    where st.customer_id = v_source_id;

    update public.business_lifecycle_audit_logs l
    set customer_id = p_master_id
    where l.customer_id = v_source_id;

    -- 源共同跟进人与源主负责人并入主客户共同跟进人。
    insert into public.customer_collaborators (customer_id, user_id, added_by)
    select p_master_id, cc.user_id, v_uid
    from public.customer_collaborators cc
    join public.profiles p on p.id = cc.user_id
    where cc.customer_id = v_source_id
      and cc.user_id is distinct from v_master.created_by
      and p.status::text = 'approved'
    on conflict (customer_id, user_id) do nothing;

    if v_source.created_by is not null
       and v_source.created_by is distinct from v_master.created_by
       and exists (
         select 1 from public.profiles p
         where p.id = v_source.created_by and p.status::text = 'approved'
       ) then
      insert into public.customer_collaborators (customer_id, user_id, added_by)
      values (p_master_id, v_source.created_by, v_uid)
      on conflict (customer_id, user_id) do nothing;
    end if;

    delete from public.customer_collaborators where customer_id = v_source_id;
    get diagnostics v_collab_count = row_count;

    update public.customers
    set merged_into_id = p_master_id,
        merged_at = now(),
        merged_by = v_uid,
        updated_at = now()
    where id = v_source_id;

    insert into public.customer_collaboration_audit_logs (customer_id, event, actor_id, detail)
    values (
      p_master_id, 'merge', v_uid,
      jsonb_build_object(
        'master_id', p_master_id,
        'master_name', v_master.name,
        'source_id', v_source_id,
        'source_name', v_source.name,
        'source_owner_id', v_source.created_by,
        'source_owner_name', public.profile_display_name(v_source.created_by),
        'moved_orders', v_order_count,
        'cleared_source_collaborators', v_collab_count,
        'source_snapshot', to_jsonb(v_source) - 'merged_into_id'
      )
    );
  end loop;

  perform set_config('app.customer_merge_rpc', '', true);
  perform set_config('app.customer_merge', '', true);

  return p_master_id;
end;
$$;
revoke all on function public.merge_customers(uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.merge_customers(uuid, uuid[]) to authenticated;

-- ---------------------------------------------------------------------------
-- 9. 查重：排除已合并记录，返回是否已是共同跟进人 / 主负责人
-- ---------------------------------------------------------------------------
create or replace function public.check_customer_duplicates(
  p_name text default '',
  p_email text default '',
  p_phone text default '',
  p_exclude_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_name text;
  v_email text;
  v_phone text;
  v_result jsonb;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;

  v_name := lower(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'));
  v_email := lower(btrim(coalesce(p_email, '')));
  v_phone := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  if v_name = '' and v_email = ''
     and (v_phone = '' or char_length(v_phone) < 3) then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(item order by match_score desc, created_at desc), '[]'::jsonb)
    into v_result
  from (
    select
      jsonb_build_object(
        'id', c.id,
        'name', c.name,
        'company', c.company,
        'country', c.country,
        'email', case
          when v_can_see then c.email
          when nullif(btrim(coalesce(c.email, '')), '') is null then null
          when position('@' in c.email) > 1 then
            left(c.email, 1) || '***' || substring(c.email from position('@' in c.email))
          else '***'
        end,
        'phone', case
          when v_can_see then c.phone
          when nullif(btrim(coalesce(c.phone, '')), '') is null then null
          when char_length(regexp_replace(c.phone, '[^0-9]', '', 'g')) >= 4 then
            '***' || right(regexp_replace(c.phone, '[^0-9]', '', 'g'), 4)
          else '***'
        end,
        'pool_status', c.pool_status,
        'owner_id', c.created_by,
        'owner_name', public.profile_display_name(c.created_by),
        'released_from_name', c.public_released_from_name,
        'created_at', c.created_at,
        'match_types', to_jsonb(array_remove(array[
          case when c.name_match then 'name' end,
          case when c.email_match then 'email' end,
          case when c.phone_match then 'phone' end
        ]::text[], null)),
        'can_view_contact', v_can_see,
        'can_claim', c.pool_status = 'public',
        'is_owner', c.created_by = v_uid,
        'is_collaborator', c.is_collab
      ) as item,
      (c.name_match::int + c.email_match::int + c.phone_match::int) as match_score,
      c.created_at
    from (
      select
        c0.*,
        (v_name <> '' and (
          lower(regexp_replace(btrim(c0.name), '\s+', ' ', 'g')) = v_name
          or (char_length(v_name) >= 2 and position(v_name in lower(c0.name)) > 0)
        )) as name_match,
        (v_email <> '' and lower(btrim(coalesce(c0.email, ''))) = v_email) as email_match,
        (v_phone <> '' and regexp_replace(coalesce(c0.phone, ''), '[^0-9]', '', 'g') = v_phone) as phone_match,
        exists (
          select 1 from public.customer_collaborators cc
          where cc.customer_id = c0.id and cc.user_id = v_uid
        ) as is_collab
      from public.customers c0
      where c0.deleted_at is null
        and c0.merged_into_id is null
        and (p_exclude_id is null or c0.id <> p_exclude_id)
    ) c
    cross join lateral (
      select (
        c.pool_status = 'public'
        or c.created_by = v_uid
        or v_actor.role::text = 'admin'
        or public.is_my_subordinate(c.created_by)
        or c.is_collab
      ) as v_can_see
    ) vis
    where c.email_match or c.phone_match or c.name_match
    order by match_score desc, c.created_at desc
    limit 20
  ) ranked;

  return v_result;
end;
$$;
revoke all on function public.check_customer_duplicates(text, text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.check_customer_duplicates(text, text, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 10. 审批：新动作 + 决策参数 + 加入共同跟进执行
-- ---------------------------------------------------------------------------
alter table public.approval_requests
  add column if not exists decision_payload jsonb;

insert into public.approval_rules (
  action_key, name, enabled, conditions, approver_roles, approver_ids, mode, allow_self_approval
) values (
  'customer.join_collaborator', '客户共同跟进申请', true, '{}'::jsonb,
  '{admin}'::public.user_role[], '{}'::uuid[], 'any', true
)
on conflict (action_key) do nothing;

create or replace function public.approval_request_create(
  p_action_key text,
  p_entity_type text,
  p_entity_id uuid,
  p_payload jsonb,
  p_summary text,
  p_amount numeric default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_rule public.approval_rules%rowtype;
  v_order public.business_orders%rowtype;
  v_target public.customers%rowtype;
  v_request_id uuid;
  v_role public.user_role;
  v_id uuid;
  v_step int := 0;
  v_total int;
  v_email text;
  v_phone text;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then raise exception 'Approved account required'; end if;

  select * into v_rule from public.approval_rule_for(p_action_key);
  if v_rule.id is null then raise exception '该动作未启用审批规则'; end if;
  if jsonb_typeof(p_payload) <> 'object' or nullif(btrim(coalesce(p_summary, '')), '') is null then
    raise exception '审批内容无效';
  end if;

  if p_action_key = 'customer.create_exception' then
    raise exception '邮箱和电话至少填写一项即可，无需提交联系方式例外审批';
  end if;

  if p_action_key = 'customer.create_duplicate' then
    if p_entity_type <> 'customer_creation' or p_entity_id is null then
      raise exception '审批对象无效';
    end if;
    if nullif(btrim(coalesce(p_payload->>'name', '')), '') is null then
      raise exception '客户名称不能为空';
    end if;
    if nullif(btrim(coalesce(p_payload->>'country', '')), '') is null then
      raise exception '请填写国家/地区';
    end if;
    v_email := public.normalize_customer_email(p_payload->>'email');
    v_phone := public.normalize_customer_phone(p_payload->>'phone');
    if v_email = '' and v_phone = '' then
      raise exception '邮箱和电话至少填写一项';
    end if;
    if v_email <> '' and not public.customer_email_is_valid(v_email) then
      raise exception '客户邮箱格式无效，或属于占位/示例/临时邮箱';
    end if;
    if v_phone <> '' and not public.customer_phone_is_valid(v_phone) then
      raise exception '客户电话无效或为占位号码，请填写真实电话';
    end if;
    if exists (select 1 from public.customers c where c.id = p_entity_id) then
      raise exception '客户已存在';
    end if;
    p_amount := null;
  elsif p_action_key = 'customer.join_collaborator' then
    if p_entity_type <> 'customer_join' or p_entity_id is null then
      raise exception '审批对象无效';
    end if;
    select * into v_target from public.customers c where c.id = p_entity_id;
    if not found or v_target.deleted_at is not null or v_target.merged_into_id is not null then
      raise exception '目标客户不存在或已合并';
    end if;
    if v_target.pool_status <> 'private' then
      raise exception '公海客户不能申请共同跟进，请直接捡入私海';
    end if;
    if v_target.created_by = v_uid then
      raise exception '你已是该客户的主负责人';
    end if;
    if public.is_customer_collaborator(p_entity_id) then
      raise exception '你已是该客户的共同跟进人';
    end if;
    p_amount := null;
  elsif p_action_key in ('order_edit', 'item_adjust', 'void_order') then
    select * into v_order from public.business_orders bo where bo.id = p_entity_id;
    if not found then raise exception '业务订单不存在'; end if;
    if v_actor.role::text not in ('admin', 'finance') and v_order.salesperson_id <> v_uid then
      raise exception '只能对本人负责的订单发起审批';
    end if;
    if p_action_key = 'void_order' and v_actor.role::text not in ('admin', 'finance') then
      raise exception '订单作废需管理员或财务发起';
    end if;
    -- 金额以库内订单为准，不信任客户端传入值，保证与闸门判定口径一致。
    p_amount := coalesce(v_order.total_sales_amount, 0);
  elsif p_action_key = 'cost_override' then
    if v_actor.role::text not in ('admin', 'finance') then
      raise exception '成本覆盖需财务或管理员发起';
    end if;
  else
    raise exception '不支持的审批动作';
  end if;

  if not public.approval_condition_met(v_rule.conditions, p_amount) then
    raise exception '该动作未达到审批条件，可直接执行';
  end if;

  if exists (
    select 1 from public.approval_requests r
    where r.action_key = p_action_key and r.entity_id = p_entity_id and r.status = 'pending'
      and (p_action_key <> 'customer.join_collaborator' or r.requested_by = v_uid)
  ) then
    raise exception '该对象已有待审批申请，请先处理';
  end if;

  insert into public.approval_requests (
    action_key, entity_type, entity_id, rule_id, rule_snapshot,
    payload, summary, requested_by
  ) values (
    p_action_key, p_entity_type, p_entity_id, v_rule.id, to_jsonb(v_rule) - 'id' - 'created_at' - 'updated_at',
    p_payload, btrim(p_summary), v_uid
  ) returning id into v_request_id;

  if v_rule.mode = 'any' then
    insert into public.approval_steps (request_id, step_no, approver_roles, approver_ids)
    values (v_request_id, 1, v_rule.approver_roles, v_rule.approver_ids);
  else
    foreach v_role in array v_rule.approver_roles loop
      v_step := v_step + 1;
      insert into public.approval_steps (request_id, step_no, approver_roles)
      values (v_request_id, v_step, array[v_role]);
    end loop;
    foreach v_id in array v_rule.approver_ids loop
      v_step := v_step + 1;
      insert into public.approval_steps (request_id, step_no, approver_ids)
      values (v_request_id, v_step, array[v_id]);
    end loop;
  end if;

  select count(*) into v_total from public.approval_steps where request_id = v_request_id;
  if v_total = 0 then
    raise exception '审批规则没有可用审核人';
  end if;

  insert into public.approval_events (request_id, event, actor_id, detail)
  values (v_request_id, 'submitted', v_uid, jsonb_build_object('summary', p_summary));

  return v_request_id;
end;
$$;

create or replace function public.approval_apply(p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_request public.approval_requests%rowtype;
  v_payload jsonb;
  v_order public.business_orders%rowtype;
  v_edit record;
  v_json jsonb;
  v_logo_urls text[];
  v_target public.customers%rowtype;
  v_target_id uuid;
begin
  select * into v_request from public.approval_requests where id = p_request_id for update;
  if not found then raise exception '审批请求不存在'; end if;
  if v_request.status not in ('approved', 'apply_failed') then
    raise exception '审批请求当前状态不可执行';
  end if;
  v_payload := v_request.payload;
  perform set_config('app.approval_request_id', p_request_id::text, true);

  case v_request.action_key
    when 'customer.create_duplicate', 'customer.create_exception' then
      if v_request.action_key = 'customer.create_duplicate'
         and lower(coalesce(v_request.decision_payload->>'mode', '')) = 'join' then
        -- 通过并加入共同跟进：不新建客户，申请人加入目标客户共同跟进，
        -- 申请资料仅补全目标客户为空的字段。
        v_target_id := nullif(btrim(coalesce(v_request.decision_payload->>'target_customer_id', '')), '')::uuid;
        if v_target_id is null then
          raise exception '通过并加入共同跟进时必须选择目标客户';
        end if;
        select * into v_target from public.customers where id = v_target_id for update;
        if not found or v_target.deleted_at is not null or v_target.merged_into_id is not null then
          raise exception '目标客户不存在或已被合并';
        end if;
        if v_target.pool_status <> 'private' then
          raise exception '目标客户已进入公海，无法加入共同跟进';
        end if;
        if not exists (
          select 1 from public.profiles p
          where p.id = v_request.requested_by and p.status::text = 'approved'
        ) then
          raise exception '申请人账号已停用，无法加入共同跟进';
        end if;

        if v_target.created_by is not null and v_target.created_by <> v_request.requested_by then
          insert into public.customer_collaborators (customer_id, user_id, added_by)
          values (v_target_id, v_request.requested_by, v_request.requested_by)
          on conflict (customer_id, user_id) do nothing;
        end if;

        v_logo_urls := case
          when jsonb_typeof(v_payload->'logo_urls') = 'array' then
            coalesce((
              select array_agg(value order by ordinality)
              from jsonb_array_elements_text(v_payload->'logo_urls') with ordinality as t(value, ordinality)
            ), '{}'::text[])
          else '{}'::text[]
        end;
        update public.customers c
        set company = coalesce(nullif(btrim(coalesce(c.company, '')), ''), nullif(btrim(coalesce(v_payload->>'company', '')), '')),
            email = coalesce(nullif(btrim(coalesce(c.email, '')), ''), nullif(public.normalize_customer_email(v_payload->>'email'), '')),
            phone = coalesce(nullif(btrim(coalesce(c.phone, '')), ''), nullif(public.normalize_customer_phone(v_payload->>'phone'), '')),
            address = coalesce(nullif(btrim(coalesce(c.address, '')), ''), nullif(btrim(coalesce(v_payload->>'address', '')), '')),
            city = coalesce(nullif(btrim(coalesce(c.city, '')), ''), nullif(btrim(coalesce(v_payload->>'city', '')), '')),
            state = coalesce(nullif(btrim(coalesce(c.state, '')), ''), nullif(btrim(coalesce(v_payload->>'state', '')), '')),
            postal_code = coalesce(nullif(btrim(coalesce(c.postal_code, '')), ''), nullif(btrim(coalesce(v_payload->>'postal_code', '')), '')),
            country = coalesce(nullif(btrim(coalesce(c.country, '')), ''), nullif(btrim(coalesce(v_payload->>'country', '')), '')),
            contact_person = coalesce(nullif(btrim(coalesce(c.contact_person, '')), ''), nullif(btrim(coalesce(v_payload->>'contact_person', '')), '')),
            brand_name = coalesce(nullif(btrim(coalesce(c.brand_name, '')), ''), nullif(btrim(coalesce(v_payload->>'brand_name', '')), '')),
            remarks = coalesce(nullif(btrim(coalesce(c.remarks, '')), ''), nullif(btrim(coalesce(v_payload->>'remarks', '')), '')),
            logo_url = coalesce(nullif(btrim(coalesce(c.logo_url, '')), ''), v_logo_urls[1]),
            logo_urls = case
              when coalesce(cardinality(c.logo_urls), 0) = 0 and cardinality(v_logo_urls) > 0 then v_logo_urls
              else c.logo_urls
            end,
            updated_at = now()
        where c.id = v_target_id;

        insert into public.customer_collaboration_audit_logs (customer_id, event, actor_id, detail)
        values (v_target_id, 'approval_join', v_request.requested_by,
                jsonb_build_object('approval_request_id', p_request_id, 'mode', 'join'));
        perform set_config('app.approval_request_id', '', true);
        return;
      end if;

      if exists (select 1 from public.customers c where c.id = v_request.entity_id) then
        raise exception '客户已存在，无法重复创建';
      end if;
      if not exists (
        select 1 from public.profiles p
        where p.id = v_request.requested_by and p.status::text = 'approved'
      ) then
        raise exception '申请人账号已停用，无法创建客户';
      end if;
      v_logo_urls := case
        when jsonb_typeof(v_payload->'logo_urls') = 'array' then
          coalesce((
            select array_agg(value order by ordinality)
            from jsonb_array_elements_text(v_payload->'logo_urls') with ordinality as t(value, ordinality)
          ), '{}'::text[])
        else '{}'::text[]
      end;
      perform set_config(
        'app.customer_contact_exception',
        case when v_request.action_key = 'customer.create_exception' then 'approval' else '' end,
        true
      );
      insert into public.customers (
        id, name, company, email, phone, address, city, state, postal_code,
        country, contact_person, brand_name, logo_url, logo_urls, remarks,
        group_id, created_by, pool_status
      ) values (
        v_request.entity_id,
        btrim(v_payload->>'name'),
        nullif(btrim(coalesce(v_payload->>'company', '')), ''),
        nullif(btrim(coalesce(v_payload->>'email', '')), ''),
        nullif(btrim(coalesce(v_payload->>'phone', '')), ''),
        nullif(btrim(coalesce(v_payload->>'address', '')), ''),
        nullif(btrim(coalesce(v_payload->>'city', '')), ''),
        nullif(btrim(coalesce(v_payload->>'state', '')), ''),
        nullif(btrim(coalesce(v_payload->>'postal_code', '')), ''),
        nullif(btrim(coalesce(v_payload->>'country', '')), ''),
        nullif(btrim(coalesce(v_payload->>'contact_person', '')), ''),
        nullif(btrim(coalesce(v_payload->>'brand_name', '')), ''),
        v_logo_urls[1],
        v_logo_urls,
        nullif(btrim(coalesce(v_payload->>'remarks', '')), ''),
        nullif(btrim(coalesce(v_payload->>'group_id', '')), '')::uuid,
        v_request.requested_by,
        'private'
      );
      perform set_config('app.customer_contact_exception', '', true);
    when 'customer.join_collaborator' then
      select * into v_target from public.customers where id = v_request.entity_id for update;
      if not found or v_target.deleted_at is not null or v_target.merged_into_id is not null then
        raise exception '目标客户不存在或已被合并';
      end if;
      if v_target.pool_status <> 'private' then
        raise exception '目标客户已进入公海，无法加入共同跟进';
      end if;
      if not exists (
        select 1 from public.profiles p
        where p.id = v_request.requested_by and p.status::text = 'approved'
      ) then
        raise exception '申请人账号已停用，无法加入共同跟进';
      end if;
      if v_target.created_by is not null and v_target.created_by <> v_request.requested_by then
        insert into public.customer_collaborators (customer_id, user_id, added_by)
        values (v_request.entity_id, v_request.requested_by, v_request.requested_by)
        on conflict (customer_id, user_id) do nothing;
      end if;
      insert into public.customer_collaboration_audit_logs (customer_id, event, actor_id, detail)
      values (v_request.entity_id, 'approval_join', v_request.requested_by,
              jsonb_build_object('approval_request_id', p_request_id, 'mode', 'join_request'));
    when 'order_edit' then
      select * into v_edit from public.update_business_order_v6(
        (v_payload->>'order_id')::uuid,
        (v_payload->>'expected_version')::int,
        nullif(v_payload->>'customer_id', '')::uuid,
        (v_payload->>'order_date')::date,
        (v_payload->>'fulfillment_type')::public.business_fulfillment_type,
        (v_payload->>'currency')::public.currency_code,
        (v_payload->>'exchange_rate_to_cny')::numeric,
        (v_payload->>'shipping_fee')::numeric,
        nullif(v_payload->>'tracking_number', ''),
        nullif(v_payload->>'sales_notes', ''),
        v_payload->'items',
        nullif(v_payload->>'payment_due_date', '')::date,
        nullif(v_payload->>'reason', ''),
        nullif(v_payload->>'shop_id', '')::uuid,
        nullif(v_payload->>'salesperson_id', '')::uuid,
        nullif(v_payload->>'external_order_number', ''),
        nullif(v_payload->>'daily_shipping_date', '')::date,
        nullif(v_payload->>'daily_shipping_number', ''),
        nullif(v_payload->>'daily_payment_category', '')::public.daily_order_payment_category,
        (v_payload->>'total_product_received_amount')::numeric,
        (v_payload->>'total_product_received_overridden')::boolean,
        (v_payload->>'total_shipping_received_amount')::numeric,
        (v_payload->>'total_shipping_received_overridden')::boolean,
        (v_payload->>'total_sales_amount')::numeric,
        (v_payload->>'total_sales_overridden')::boolean,
        nullif(v_payload->>'receivable_received_difference_reason', ''),
        nullif(v_payload->>'payment_account', ''),
        nullif(v_payload->>'order_fee', '')::numeric
      );
      if v_edit.id is null then raise exception '订单编辑未返回结果'; end if;
    when 'item_adjust' then
      v_json := public.adjust_business_order_items(
        (v_payload->>'order_id')::uuid,
        (v_payload->>'expected_version')::int,
        v_payload->'items',
        nullif(v_payload->>'reason_type', ''),
        nullif(v_payload->>'reason', ''),
        nullif(v_payload->>'idempotency_key', '')
      );
    when 'void_order' then
      select * into v_order from public.void_business_order(
        (v_payload->>'order_id')::uuid,
        (v_payload->>'expected_version')::int,
        v_payload->>'reason',
        v_payload->>'idempotency_key'
      );
    when 'cost_override' then
      if nullif(v_payload->>'cost', '') is null then
        delete from public.finance_business_order_item_cost_overrides
        where business_order_item_id in (
          select (value)::uuid from jsonb_array_elements_text(v_payload->'item_ids')
        );
      else
        insert into public.finance_business_order_item_cost_overrides (
          business_order_item_id, cost, updated_by
        )
        select (value)::uuid, (v_payload->>'cost')::numeric, v_request.requested_by
        from jsonb_array_elements_text(v_payload->'item_ids')
        on conflict (business_order_item_id) do update set
          cost = excluded.cost,
          updated_by = excluded.updated_by,
          updated_at = now();
      end if;
    else
      raise exception '不支持的审批动作：%', v_request.action_key;
  end case;

  perform set_config('app.approval_request_id', '', true);
end;
$$;

create or replace function public.approval_inbox(p_scope text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_result jsonb;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  if p_scope not in ('pending', 'mine', 'done') then raise exception '审批范围无效'; end if;

  select coalesce(jsonb_agg(item order by requested_at desc), '[]'::jsonb)
  into v_result
  from (
    select
      jsonb_build_object(
        'id', r.id,
        'action_key', r.action_key,
        'action_name', coalesce(r.rule_snapshot->>'name', r.action_key),
        'entity_type', r.entity_type,
        'entity_id', r.entity_id,
        'summary', r.summary,
        'status', r.status,
        'requested_by', r.requested_by,
        'requester_name', coalesce(nullif(btrim(p.chinese_name), ''), nullif(btrim(p.full_name), ''), p.email, '未知账号'),
        'requested_at', r.requested_at,
        'decided_at', r.decided_at,
        'applied_at', r.applied_at,
        'note', r.note,
        'apply_error', r.apply_error,
        'current_step', r.current_step,
        'order_number', o.order_number,
        'decision_payload', r.decision_payload,
        'detail', case when r.action_key in ('customer.create_duplicate', 'customer.create_exception', 'customer.join_collaborator') then r.payload else null end,
        'can_decide', public.approval_is_eligible_for_request(r.id, v_uid),
        'steps', coalesce((
          select jsonb_agg(jsonb_build_object(
            'step_no', s.step_no,
            'status', s.status,
            'approver_roles', s.approver_roles,
            'approver_ids', s.approver_ids,
            'decided_by', s.decided_by,
            'decided_at', s.decided_at,
            'note', s.note
          ) order by s.step_no)
          from public.approval_steps s
          where s.request_id = r.id
        ), '[]'::jsonb)
      ) as item,
      r.requested_at
    from public.approval_requests r
    left join public.profiles p on p.id = r.requested_by
    left join public.business_orders o on r.entity_type = 'business_order' and o.id = r.entity_id
    where case p_scope
      when 'pending' then r.status = 'pending' and public.approval_is_eligible_for_request(r.id, v_uid)
      when 'mine' then r.requested_by = v_uid
      else r.status <> 'pending' and (
        r.requested_by = v_uid
        or exists (
          select 1 from public.approval_steps s2
          where s2.request_id = r.id and s2.decided_by = v_uid
        )
      )
    end
    order by r.requested_at desc
    limit 200
  ) t;

  return v_result;
end;
$$;

create or replace function public.approval_decide_v2(
  p_request_id uuid,
  p_decision text,
  p_note text,
  p_decision_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_request public.approval_requests%rowtype;
  v_step public.approval_steps%rowtype;
  v_next public.approval_steps%rowtype;
  v_decision text := lower(btrim(coalesce(p_decision, '')));
begin
  if v_decision not in ('approve', 'reject') then raise exception '审批决定无效'; end if;
  if char_length(coalesce(p_note, '')) > 1000 then raise exception '审批说明不能超过 1000 字'; end if;
  if p_decision_payload is not null and jsonb_typeof(p_decision_payload) <> 'object' then
    raise exception '审批决策参数无效';
  end if;

  select * into v_request from public.approval_requests where id = p_request_id for update;
  if not found then raise exception '审批请求不存在'; end if;
  if v_request.status <> 'pending' then raise exception '该申请已处理'; end if;
  if not public.approval_is_eligible_for_request(p_request_id, v_uid) then
    raise exception '当前账号无权审批该申请';
  end if;

  if p_decision_payload is not null then
    if v_request.action_key = 'customer.create_duplicate' then
      if lower(coalesce(p_decision_payload->>'mode', '')) not in ('join', 'independent') then
        raise exception '请选择通过方式：加入共同跟进或新建独立客户';
      end if;
      if lower(p_decision_payload->>'mode') = 'join' then
        if nullif(btrim(coalesce(p_decision_payload->>'target_customer_id', '')), '') is null then
          raise exception '通过并加入共同跟进时必须选择目标客户';
        end if;
        if not exists (
          select 1 from public.customers c
          where c.id = nullif(btrim(p_decision_payload->>'target_customer_id'), '')::uuid
            and c.deleted_at is null
            and c.merged_into_id is null
            and c.pool_status = 'private'
        ) then
          raise exception '目标客户不存在、已合并或已进入公海';
        end if;
      end if;
    elsif v_request.action_key <> 'customer.join_collaborator' then
      raise exception '该审批动作不接受决策参数';
    end if;
  elsif v_request.action_key = 'customer.create_duplicate' then
    -- 未传参数时默认按「新建独立客户」保持旧行为（旧客户端兼容）。
    p_decision_payload := jsonb_build_object('mode', 'independent');
  end if;

  select * into v_step
  from public.approval_steps
  where request_id = p_request_id and step_no = v_request.current_step
  for update;
  if not found then raise exception '审批步骤不存在'; end if;

  if v_decision = 'reject' then
    if nullif(btrim(coalesce(p_note, '')), '') is null then raise exception '驳回时必须填写原因'; end if;
    update public.approval_steps
    set status = 'rejected', decided_by = v_uid, decided_at = now(), note = btrim(p_note)
    where id = v_step.id;
    update public.approval_requests
    set status = 'rejected', decided_at = now(), note = btrim(p_note)
    where id = p_request_id;
    insert into public.approval_events (request_id, event, actor_id, detail)
    values (p_request_id, 'rejected', v_uid, jsonb_build_object('note', btrim(p_note)));
    return jsonb_build_object('status', 'rejected');
  end if;

  update public.approval_steps
  set status = 'approved', decided_by = v_uid, decided_at = now(), note = nullif(btrim(coalesce(p_note, '')), '')
  where id = v_step.id;

  select * into v_next
  from public.approval_steps
  where request_id = p_request_id and step_no > v_request.current_step
  order by step_no
  limit 1;

  if found and v_request.rule_snapshot->>'mode' = 'sequential' then
    update public.approval_requests
    set current_step = v_next.step_no,
        decision_payload = coalesce(p_decision_payload, decision_payload)
    where id = p_request_id;
    insert into public.approval_events (request_id, event, actor_id, detail)
    values (p_request_id, 'step_approved', v_uid, jsonb_build_object('step_no', v_step.step_no));
    return jsonb_build_object('status', 'pending', 'current_step', v_next.step_no);
  end if;

  update public.approval_requests
  set status = 'approved',
      decided_at = now(),
      note = nullif(btrim(coalesce(p_note, '')), ''),
      decision_payload = coalesce(p_decision_payload, decision_payload)
  where id = p_request_id;
  insert into public.approval_events (request_id, event, actor_id, detail)
  values (p_request_id, 'approved', v_uid, jsonb_build_object('note', nullif(btrim(coalesce(p_note, '')), '')));

  begin
    perform public.approval_apply(p_request_id);
  exception when others then
    perform set_config('app.approval_request_id', '', true);
    update public.approval_requests
    set status = 'apply_failed', apply_error = sqlerrm
    where id = p_request_id;
    insert into public.approval_events (request_id, event, actor_id, detail)
    values (p_request_id, 'apply_failed', v_uid, jsonb_build_object('error', sqlerrm));
    return jsonb_build_object('status', 'apply_failed', 'error', sqlerrm);
  end;

  update public.approval_requests set status = 'applied', applied_at = now() where id = p_request_id;
  insert into public.approval_events (request_id, event, actor_id)
  values (p_request_id, 'applied', v_uid);
  return jsonb_build_object('status', 'applied');
end;
$$;

-- 旧签名保留原语义，转调 v2。
create or replace function public.approval_decide(
  p_request_id uuid,
  p_decision text,
  p_note text default null
)
returns jsonb
language sql
security definer
set search_path = public
as $$
  select public.approval_decide_v2(p_request_id, p_decision, p_note, null);
$$;

create or replace function public.admin_save_approval_rule(
  p_action_key text,
  p_name text,
  p_enabled boolean,
  p_conditions jsonb,
  p_approver_roles public.user_role[],
  p_approver_ids uuid[],
  p_mode text,
  p_allow_self_approval boolean
)
returns public.approval_rules
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old jsonb;
  v_row public.approval_rules%rowtype;
begin
  perform public.permission_require_admin();
  if p_action_key not in (
    'business_order.review', 'order_edit', 'item_adjust', 'void_order',
    'cost_override', 'customer.create_duplicate', 'customer.create_exception',
    'customer.join_collaborator'
  ) then
    raise exception '不支持的审批动作';
  end if;
  if nullif(btrim(coalesce(p_name, '')), '') is null or char_length(btrim(p_name)) > 80 then
    raise exception '请输入规则名称（80 字以内）';
  end if;
  if p_mode not in ('any', 'sequential') then raise exception '通过方式无效'; end if;
  if p_conditions is null or jsonb_typeof(p_conditions) <> 'object' then raise exception '审批条件无效'; end if;
  if p_conditions ? 'amount_gte' and (
    jsonb_typeof(p_conditions->'amount_gte') <> 'number' or (p_conditions->>'amount_gte')::numeric < 0
  ) then
    raise exception '金额阈值必须是不小于 0 的数字';
  end if;
  if p_enabled and coalesce(cardinality(p_approver_roles), 0) = 0 and coalesce(cardinality(p_approver_ids), 0) = 0 then
    raise exception '启用规则时必须指定至少一位审核人';
  end if;
  if exists (
    select 1 from unnest(coalesce(p_approver_ids, '{}'::uuid[])) reviewer_id
    where not exists (select 1 from public.profiles where id = reviewer_id and status::text = 'approved')
  ) then
    raise exception '审核人必须是已通过审核的账号';
  end if;

  select to_jsonb(ar) into v_old from public.approval_rules ar where ar.action_key = p_action_key;

  insert into public.approval_rules (
    action_key, name, enabled, conditions, approver_roles, approver_ids, mode, allow_self_approval, updated_by
  ) values (
    p_action_key, btrim(p_name), p_enabled,
    coalesce(p_conditions, '{}'::jsonb),
    coalesce(p_approver_roles, '{}'::public.user_role[]),
    coalesce(p_approver_ids, '{}'::uuid[]),
    p_mode, p_allow_self_approval, (select auth.uid())
  )
  on conflict (action_key) do update set
    name = excluded.name,
    enabled = excluded.enabled,
    conditions = excluded.conditions,
    approver_roles = excluded.approver_roles,
    approver_ids = excluded.approver_ids,
    mode = excluded.mode,
    allow_self_approval = excluded.allow_self_approval,
    updated_at = now(),
    updated_by = excluded.updated_by
  returning * into v_row;

  perform public.write_permission_audit(
    'order_edit_approval_rule', v_row.id,
    case when v_old is null then 'create' else 'update' end,
    v_old, to_jsonb(v_row)
  );
  return v_row;
end;
$$;

-- 授权保持原样：审批引擎相关函数仍只对 authenticated 开放。
revoke all on function public.approval_request_create(text, text, uuid, jsonb, text, numeric)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_request_create(text, text, uuid, jsonb, text, numeric)
  to authenticated;

revoke all on function public.approval_apply(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.approval_inbox(text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_inbox(text) to authenticated;

revoke all on function public.approval_decide(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_decide(uuid, text, text) to authenticated;

revoke all on function public.approval_decide_v2(uuid, text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_decide_v2(uuid, text, text, jsonb) to authenticated;

revoke all on function public.admin_save_approval_rule(
  text, text, boolean, jsonb, public.user_role[], uuid[], text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.admin_save_approval_rule(
  text, text, boolean, jsonb, public.user_role[], uuid[], text, boolean
) to authenticated;

commit;
