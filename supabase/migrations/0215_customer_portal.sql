-- 0215: 外部客户专属门户（角色 customer）
-- 1) 产品增加「可对客户开放」标记（默认关闭，历史产品保持关闭）
-- 2) 账号与 CRM 客户一对一绑定（同一客户可开多个账号）
-- 3) 全面收紧内部 RLS：is_approved_user() 排除 customer，客户不直接读写任何内部表
-- 4) 门户所需的开 PI / 克重计算 / 管理员绑定账号走受控 SECURITY DEFINER RPC
-- 可重复执行。

begin;

-- -----------------------------------------------------------------------------
-- 1. 结构与列
-- -----------------------------------------------------------------------------
alter table public.products
  add column if not exists customer_visible boolean not null default false;

comment on column public.products.customer_visible is
  '是否开放给外部客户角色（/portal 产品库与开 PI 选择）；默认 false，仅管理员可改';

-- 客户开放范围仅管理员可改（直接 PostgREST 也必须拦住，避免前端门禁被绕过）。
create or replace function public.guard_product_customer_visibility()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- 系统/服务角色（无登录会话）与迁移种子不受限；登录账号必须是管理员。
  if (select auth.uid()) is null then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if coalesce(new.customer_visible, false) and not coalesce(public.is_admin(), false) then
      raise exception 'Only administrators can open products to customer portal';
    end if;
  elsif new.customer_visible is distinct from old.customer_visible then
    if not coalesce(public.is_admin(), false) then
      raise exception 'Only administrators can change customer visibility';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_product_customer_visibility()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_products_guard_customer_visibility on public.products;
create trigger trg_products_guard_customer_visibility
  before insert or update of customer_visible on public.products
  for each row execute function public.guard_product_customer_visibility();

alter table public.proforma_invoices
  add column if not exists source text not null default 'internal';

comment on column public.proforma_invoices.source is
  'PI 来源：internal 内部开具；customer_portal 客户门户自助开具';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.proforma_invoices'::regclass
      and conname = 'proforma_invoices_source_check'
  ) then
    alter table public.proforma_invoices
      add constraint proforma_invoices_source_check
      check (source in ('internal', 'customer_portal'));
  end if;
end
$$;

create table if not exists public.customer_portal_accounts (
  user_id     uuid primary key references public.profiles(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete restrict,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.customer_portal_accounts is
  '外部客户账号与 CRM 客户（私海）的一对一绑定；一个客户可绑定多个账号';

create index if not exists idx_customer_portal_accounts_customer
  on public.customer_portal_accounts (customer_id);

drop trigger if exists trg_customer_portal_accounts_touch on public.customer_portal_accounts;
create trigger trg_customer_portal_accounts_touch
  before update on public.customer_portal_accounts
  for each row execute function public.touch_updated_at();

alter table public.customer_portal_accounts enable row level security;

drop policy if exists "customer_portal_accounts_admin_select" on public.customer_portal_accounts;
create policy "customer_portal_accounts_admin_select" on public.customer_portal_accounts
  for select to authenticated
  using (public.is_admin());

revoke all on public.customer_portal_accounts from public, anon, authenticated;
grant select on public.customer_portal_accounts to authenticated;

-- -----------------------------------------------------------------------------
-- 2. 角色判定函数
-- -----------------------------------------------------------------------------
-- 内部已审批账号：明确排除 customer（customer 一律不进入内部 RLS 体系）。
create or replace function public.is_approved_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = (select auth.uid())
      and p.status::text = 'approved'
      and p.role::text <> 'customer'
  );
$$;
revoke all on function public.is_approved_user()
  from public, anon, authenticated, service_role;
grant execute on function public.is_approved_user() to authenticated;

-- 当前登录者是否为「有效门户客户」：角色 customer + 已审批 + 绑定到有效私海客户。
create or replace function public.current_portal_customer_id()
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select a.customer_id
  from public.customer_portal_accounts a
  join public.profiles p on p.id = a.user_id
  join public.customers c on c.id = a.customer_id
  where a.user_id = (select auth.uid())
    and p.status::text = 'approved'
    and p.role::text = 'customer'
    and c.deleted_at is null
    and c.merged_into_id is null
    and c.pool_status = 'private'
  limit 1;
$$;
revoke all on function public.current_portal_customer_id()
  from public, anon, authenticated, service_role;
grant execute on function public.current_portal_customer_id() to authenticated;

create or replace function public.is_customer_portal_user()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_portal_customer_id() is not null;
$$;
revoke all on function public.is_customer_portal_user()
  from public, anon, authenticated, service_role;
grant execute on function public.is_customer_portal_user() to authenticated;

-- -----------------------------------------------------------------------------
-- 3. 收紧既有对象：客户仅能读报价参数和自身 profile，不能读内部视图/业务表
-- -----------------------------------------------------------------------------
-- 3.1 PI / 订单可见性函数：明确排除 customer（门户由服务端校验绑定后用 admin client 读取）。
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
      and me.role::text <> 'customer'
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

create or replace function public.can_manage_pi(p_pi_id uuid)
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
    where pi.id = p_pi_id
      and me.status::text = 'approved'
      and me.role::text <> 'customer'
      and (
        me.role::text = 'admin'
        or pi.created_by = me.id
      )
  );
$$;
revoke all on function public.can_manage_pi(uuid) from public, anon, authenticated, service_role;
grant execute on function public.can_manage_pi(uuid) to authenticated;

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
      and me.role::text <> 'customer'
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
revoke all on function public.can_view_business_order(uuid) from public, anon, authenticated, service_role;
grant execute on function public.can_view_business_order(uuid) to authenticated;

-- 3.2 财务编号视图以 owner 权限绕过 RLS，必须在视图内显式排除 customer。
create or replace view public.product_financial_labels as
select
  product_id,
  financial_number,
  product_name
from public.product_financials
where public.is_approved_user();

revoke all on public.product_financial_labels from public, anon, authenticated;
grant select on public.product_financial_labels to authenticated;

-- 3.3 报价参数：内部已审批账号 + 有效门户客户可读（内部 action 与门户报价都要用）。
drop policy if exists "quote_params_select_all" on public.quote_params;
create policy "quote_params_select_all" on public.quote_params
  for select to authenticated
  using (public.is_approved_user() or public.is_customer_portal_user());

-- 门户客户仍可读取自己的 profile（profiles_select_all 的 id = auth.uid() 分支）。

-- 3.3b 公司设置：门户客户只能管理自己账号（created_by = auth.uid()）的公司档案，
-- 不能读写其他账号档案或系统默认公司设置；Logo 桶同步开放门户客户上传。
drop policy if exists "company_profiles_select_own" on public.company_profiles;
create policy "company_profiles_select_own" on public.company_profiles
  for select to authenticated
  using (
    (public.is_approved_user() or public.is_customer_portal_user())
    and created_by = (select auth.uid())
  );
drop policy if exists "company_profiles_insert_own" on public.company_profiles;
create policy "company_profiles_insert_own" on public.company_profiles
  for insert to authenticated
  with check (
    (public.is_approved_user() or public.is_customer_portal_user())
    and created_by = (select auth.uid())
  );
drop policy if exists "company_profiles_update_own" on public.company_profiles;
create policy "company_profiles_update_own" on public.company_profiles
  for update to authenticated
  using (
    (public.is_approved_user() or public.is_customer_portal_user())
    and created_by = (select auth.uid())
  )
  with check (
    (public.is_approved_user() or public.is_customer_portal_user())
    and created_by = (select auth.uid())
  );
drop policy if exists "company_profiles_delete_own" on public.company_profiles;
create policy "company_profiles_delete_own" on public.company_profiles
  for delete to authenticated
  using (
    (public.is_approved_user() or public.is_customer_portal_user())
    and created_by = (select auth.uid())
  );
grant select, insert, update, delete on public.company_profiles to authenticated;

drop policy if exists "company_assets_write" on storage.objects;
create policy "company_assets_write" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'company-assets'
    and (public.is_approved_user() or public.is_customer_portal_user())
  );
drop policy if exists "company_assets_update" on storage.objects;
create policy "company_assets_update" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'company-assets'
    and (public.is_approved_user() or public.is_customer_portal_user())
  )
  with check (
    bucket_id = 'company-assets'
    and (public.is_approved_user() or public.is_customer_portal_user())
  );

-- 3.4 门户客户新增 PI：仅允许门户 RPC 生成的 customer_portal PI，且客户必须是自己的绑定客户；
-- 其余新增（订单/转移/内部 PI）仍按原保护拒绝。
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

  if v_actor.role::text = 'customer' then
    if tg_table_name = 'proforma_invoices'
       and new.source = 'customer_portal'
       and new.customer_id = public.current_portal_customer_id() then
      return new;
    end if;
    raise exception 'Customer portal account cannot create this record';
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

-- -----------------------------------------------------------------------------
-- 4. 受保护字段触发器：信任新增的绑定 RPC
-- -----------------------------------------------------------------------------
create or replace function public.protect_profile_privileged_fields()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_node uuid;
  v_depth int := 0;
  v_target_ok boolean;
  v_rpc_mode text;
  v_trusted_rpc_owner boolean := false;
  v_lifecycle_write boolean := false;
  v_name_write boolean := false;
  v_role_write boolean := false;
  v_hierarchy_cleanup boolean := false;
begin
  v_rpc_mode := current_setting('app.profile_mutation_rpc', true);
  select exists (
    select 1
    from pg_catalog.pg_proc proc
    join pg_catalog.pg_roles owner_role on owner_role.oid = proc.proowner
    where proc.oid in (
      to_regprocedure('public.admin_set_user_role(uuid,text)'),
      to_regprocedure('public.update_profile_chinese_name(uuid,text)'),
      to_regprocedure('public.admin_set_user_disabled(uuid,boolean,text)'),
      to_regprocedure('public.admin_handover_user(uuid,uuid,uuid[],boolean,boolean,text)'),
      to_regprocedure('public.admin_link_customer_portal_account(uuid,uuid,text)')
    )
      and owner_role.rolname = current_user
  ) into v_trusted_rpc_owner;
  v_lifecycle_write := v_trusted_rpc_owner and v_rpc_mode = 'lifecycle';
  v_name_write := v_trusted_rpc_owner and v_rpc_mode = 'name';
  v_role_write := v_trusted_rpc_owner and v_rpc_mode = 'role';
  v_hierarchy_cleanup := v_trusted_rpc_owner and v_rpc_mode in ('lifecycle', 'role');

  if new.status is distinct from old.status then
    if v_lifecycle_write then
      null;
    elsif old.status::text = 'pending'
          and new.status::text = 'approved'
          and public.is_admin() then
      null;
    else
      raise exception 'Account status changes must use the lifecycle RPC';
    end if;
  end if;

  if (
    new.disabled_at is distinct from old.disabled_at
    or new.disabled_by is distinct from old.disabled_by
  ) and not v_lifecycle_write then
    raise exception 'Disabled account metadata can only be changed by the lifecycle RPC';
  end if;

  if new.role is distinct from old.role then
    if old.status::text = 'disabled' then
      raise exception 'Disabled accounts must be restored before changing roles';
    end if;
    if not v_role_write then
      raise exception 'Roles must be changed through the protected administrator RPC';
    end if;
  end if;

  if new.chinese_name is distinct from old.chinese_name and not v_name_write then
    raise exception 'Chinese names must be changed through the audited RPC';
  end if;

  if new.supervisor_id is distinct from old.supervisor_id then
    if old.status::text = 'disabled'
       and not (v_hierarchy_cleanup and new.supervisor_id is null) then
      raise exception 'Disabled accounts must be restored before changing the reporting manager';
    end if;
    if (select auth.uid()) is not null and not public.is_admin() then
      raise exception 'Only administrators can change the reporting manager';
    end if;

    if new.supervisor_id is not null then
      if new.supervisor_id = new.id then
        raise exception 'A user cannot be their own manager';
      end if;

      select (p.status::text = 'approved' and p.role::text in ('supervisor', 'admin'))
        into v_target_ok
      from public.profiles p
      where p.id = new.supervisor_id;

      if not coalesce(v_target_ok, false) then
        raise exception 'Manager must be an approved supervisor or administrator';
      end if;

      v_node := new.supervisor_id;
      while v_node is not null and v_depth < 100 loop
        if v_node = new.id then
          raise exception 'Reporting hierarchy cannot contain a cycle';
        end if;
        select supervisor_id into v_node from public.profiles where id = v_node;
        v_depth := v_depth + 1;
      end loop;
    end if;
  end if;

  return new;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. 管理员角色 RPC：支持 customer，但必须已绑定有效客户；离开 customer 时清绑定
-- -----------------------------------------------------------------------------
create or replace function public.admin_set_user_role(
  p_user_id uuid,
  p_role text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.profiles%rowtype;
  v_target public.profiles%rowtype;
  v_role text := nullif(btrim(p_role), '');
begin
  if p_user_id is null then raise exception 'User ID is required'; end if;
  if v_role is null or v_role not in ('admin', 'finance', 'sales', 'supervisor', 'operations', 'customer') then
    raise exception 'Invalid user role';
  end if;
  if p_user_id = (select auth.uid()) then raise exception 'You cannot change your own role'; end if;

  perform pg_advisory_xact_lock(hashtext('account_handover')::bigint);
  perform pg_advisory_xact_lock(hashtext('admin_account_status')::bigint);
  perform pg_advisory_xact_lock(hashtext('profiles_supervisor_hierarchy')::bigint);
  select * into v_actor
  from public.profiles
  where id = (select auth.uid())
  for update;
  if not found or v_actor.status::text <> 'approved' or v_actor.role::text <> 'admin' then
    raise exception 'Only approved administrators can change roles';
  end if;

  select * into v_target from public.profiles where id = p_user_id for update;
  if not found then raise exception 'User does not exist'; end if;
  if v_target.status::text = 'disabled' then
    raise exception 'Disabled accounts must be restored before changing roles';
  end if;
  if v_target.role::text = v_role then return v_target.id; end if;

  if v_target.role::text = 'admin' and v_target.status::text = 'approved'
     and v_role <> 'admin' and not exists (
       select 1 from public.profiles p
       where p.id <> v_target.id
         and p.role::text = 'admin'
         and p.status::text = 'approved'
     ) then
    raise exception 'At least one approved administrator must remain';
  end if;

  if v_role = 'customer' then
    if not exists (
      select 1
      from public.customer_portal_accounts a
      join public.customers c on c.id = a.customer_id
      where a.user_id = v_target.id
        and c.deleted_at is null
        and c.merged_into_id is null
        and c.pool_status = 'private'
    ) then
      raise exception 'Customer accounts must be bound to a valid private customer before switching role';
    end if;
  end if;

  perform set_config('app.profile_mutation_rpc', 'role', true);
  if v_target.role::text in ('admin', 'supervisor')
     and v_role not in ('admin', 'supervisor') then
    update public.profiles set supervisor_id = null where supervisor_id = v_target.id;
  end if;

  update public.profiles
  set role = v_role::public.user_role,
      supervisor_id = case
        when v_role in ('admin', 'supervisor', 'sales') then supervisor_id
        else null
      end
  where id = v_target.id;

  if v_target.role::text = 'customer' and v_role <> 'customer' then
    delete from public.customer_portal_accounts where user_id = v_target.id;
  end if;

  return v_target.id;
end;
$$;
revoke all on function public.admin_set_user_role(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_set_user_role(uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. 管理员绑定/重绑外部客户账号 RPC（新建账号后调用，或给已有待审批账号绑定）
-- -----------------------------------------------------------------------------
create or replace function public.admin_link_customer_portal_account(
  p_user_id uuid,
  p_customer_id uuid,
  p_full_name text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.profiles%rowtype;
  v_target public.profiles%rowtype;
  v_customer public.customers%rowtype;
begin
  if p_user_id is null or p_customer_id is null then
    raise exception 'User and customer are required';
  end if;
  if p_user_id = (select auth.uid()) then
    raise exception 'You cannot bind your own account as a customer portal user';
  end if;

  perform pg_advisory_xact_lock(hashtext('account_handover')::bigint);
  perform pg_advisory_xact_lock(hashtext('admin_account_status')::bigint);

  select * into v_actor
  from public.profiles
  where id = (select auth.uid())
  for update;
  if not found or v_actor.status::text <> 'approved' or v_actor.role::text <> 'admin' then
    raise exception 'Only approved administrators can manage customer portal accounts';
  end if;

  select * into v_target from public.profiles where id = p_user_id for update;
  if not found then raise exception 'User does not exist'; end if;
  if v_target.status::text = 'disabled' then
    raise exception 'Disabled accounts must be restored before binding';
  end if;
  if v_target.role::text <> 'customer' and v_target.status::text <> 'pending' then
    raise exception 'Only pending or existing customer accounts can be bound to a customer';
  end if;

  select * into v_customer from public.customers where id = p_customer_id for update;
  if not found
     or v_customer.deleted_at is not null
     or v_customer.merged_into_id is not null
     or v_customer.pool_status <> 'private' then
    raise exception 'Customer must be an active private customer';
  end if;

  insert into public.customer_portal_accounts (user_id, customer_id, created_by)
  values (p_user_id, p_customer_id, (select auth.uid()))
  on conflict (user_id) do update
    set customer_id = excluded.customer_id,
        updated_at = now();

  perform set_config('app.profile_mutation_rpc', 'role', true);
  update public.profiles
  set role = 'customer'::public.user_role,
      status = 'approved'::public.user_status,
      full_name = coalesce(nullif(btrim(coalesce(p_full_name, '')), ''), full_name, v_target.email),
      supervisor_id = null
  where id = p_user_id;

  return p_user_id;
end;
$$;
revoke all on function public.admin_link_customer_portal_account(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.admin_link_customer_portal_account(uuid, uuid, text) to authenticated;

-- -----------------------------------------------------------------------------
-- 7. 门户：客户自助开具 PI（服务端按产品库计价，仅开放且启用的产品）
-- -----------------------------------------------------------------------------
create or replace function public.create_portal_pi(
  p_currency text,
  p_items jsonb,
  p_tax_rate numeric default 0,
  p_shipping_fee numeric default 0,
  p_discount numeric default 0,
  p_notes text default null,
  p_terms text default null,
  p_shipping_method text default null,
  p_show_specification boolean default true,
  p_show_weight boolean default false
)
returns table (id uuid, pi_number text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := (select auth.uid());
  v_customer public.customers%rowtype;
  v_customer_id uuid;
  v_pi_id uuid := pg_catalog.gen_random_uuid();
  v_pi_no text;
  v_item jsonb;
  v_idx integer := 0;
  v_product public.products%rowtype;
  v_qty numeric;
  v_qty_int integer;
  v_unit_price numeric;
  v_line_total numeric;
  v_subtotal numeric := 0;
  v_discount numeric;
  v_taxable numeric;
  v_tax_rate numeric;
  v_tax_amount numeric;
  v_shipping_fee numeric;
  v_total numeric;
  v_customer_snapshot jsonb;
  v_company_snapshot jsonb;
  v_item_count integer;
  v_currency public.currency_code;
  v_item_rows jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  v_customer_id := public.current_portal_customer_id();
  if v_customer_id is null then
    raise exception 'Customer portal access is not enabled for this account';
  end if;

  select * into v_customer from public.customers c where c.id = v_customer_id;
  if not found then
    raise exception 'Bound customer is unavailable';
  end if;

  if p_currency is null or p_currency not in ('USD', 'EUR', 'CNY', 'GBP', 'JPY') then
    raise exception 'Unsupported currency';
  end if;
  v_currency := p_currency::public.currency_code;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'At least one product is required';
  end if;
  v_item_count := jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 100 then
    raise exception 'Product line count must be between 1 and 100';
  end if;

  v_tax_rate := round(coalesce(p_tax_rate, 0), 2);
  v_shipping_fee := round(coalesce(p_shipping_fee, 0), 4);
  if v_tax_rate < 0 or v_tax_rate > 100 then
    raise exception 'Tax rate is out of range';
  end if;
  if v_shipping_fee < 0 or v_shipping_fee > 9999999999 then
    raise exception 'Shipping fee is out of range';
  end if;
  if coalesce(p_discount, 0) < 0 or coalesce(p_discount, 0) > 9999999999 then
    raise exception 'Discount is out of range';
  end if;
  if p_notes is not null and char_length(p_notes) > 2000 then
    raise exception 'Notes are too long';
  end if;
  if p_terms is not null and char_length(p_terms) > 4000 then
    raise exception 'Terms are too long';
  end if;
  if p_shipping_method is not null and char_length(p_shipping_method) > 200 then
    raise exception 'Shipping method is too long';
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    begin
      v_qty := (v_item->>'quantity')::numeric;
    exception when others then
      raise exception 'Invalid quantity';
    end;
    v_qty_int := round(v_qty)::integer;
    if v_qty is null or v_qty <> v_qty_int or v_qty_int < 1 or v_qty_int > 1000000 then
      raise exception 'Quantity must be a positive integer';
    end if;

    select * into v_product
    from public.products p
    where p.id::text = coalesce(v_item->>'product_id', '')
      and p.is_active = true
      and p.customer_visible = true;
    if not found then
      raise exception 'One or more products are not available for customer portal';
    end if;
    if v_product.currency <> v_currency then
      raise exception 'Product % currency % does not match PI currency %',
        v_product.sku, v_product.currency, v_currency;
    end if;

    v_unit_price := round(v_product.unit_price, 4);
    v_line_total := round(v_unit_price * v_qty_int, 4);
    v_subtotal := v_subtotal + v_line_total;

    v_item_rows := v_item_rows || jsonb_build_array(jsonb_build_object(
      'product_id', v_product.id,
      'sku', v_product.sku,
      'name', v_product.name,
      'description', v_product.description,
      'image_url', v_product.image_url,
      'remark_image_url', null,
      'specification', v_product.specification,
      'weight_g', v_product.weight_g,
      'unit', v_product.unit,
      'unit_price', v_unit_price,
      'quantity', v_qty_int,
      'line_total', v_line_total,
      'sort_order', v_idx
    ));
    v_idx := v_idx + 1;
  end loop;

  v_subtotal := round(v_subtotal, 4);
  v_discount := round(least(coalesce(p_discount, 0), v_subtotal), 4);
  v_taxable := round(v_subtotal - v_discount, 4);
  v_tax_amount := round(v_taxable * (v_tax_rate / 100), 4);
  v_total := round(v_taxable + v_tax_amount + v_shipping_fee, 4);

  v_customer_snapshot := jsonb_build_object(
    'name', v_customer.name,
    'company', v_customer.company,
    'email', v_customer.email,
    'phone', v_customer.phone,
    'address', v_customer.address,
    'city', v_customer.city,
    'state', v_customer.state,
    'postal_code', v_customer.postal_code,
    'country', v_customer.country,
    'contact_person', v_customer.contact_person,
    'tag_color', v_customer.tag_color
  );

  select jsonb_build_object(
    'company_name', cp.company_name,
    'address', cp.address,
    'phone', cp.phone,
    'email', cp.email,
    'website', cp.website,
    'logo_url', cp.logo_url,
    'accent_color', cp.accent_color,
    'bank_name', cp.bank_name,
    'bank_account', cp.bank_account,
    'bank_swift', cp.bank_swift,
    'bank_address', cp.bank_address,
    'default_terms', cp.default_terms
  ) into v_company_snapshot
  from public.company_profiles cp
  where cp.is_active = true
    and cp.created_by = v_uid
  limit 1;
  if v_company_snapshot is null then
    select jsonb_build_object(
      'company_name', cs.company_name,
      'address', cs.address,
      'phone', cs.phone,
      'email', cs.email,
      'website', cs.website,
      'logo_url', cs.logo_url,
      'accent_color', cs.accent_color,
      'bank_name', cs.bank_name,
      'bank_account', cs.bank_account,
      'bank_swift', cs.bank_swift,
      'bank_address', cs.bank_address,
      'default_terms', cs.default_terms
    ) into v_company_snapshot
    from public.company_settings cs
    where cs.id = 1;
  end if;

  insert into public.proforma_invoices (
    id,
    customer_id,
    customer_snapshot,
    company_snapshot,
    currency,
    subtotal,
    tax_rate,
    tax_amount,
    shipping_fee,
    discount,
    total,
    notes,
    terms,
    shipping_method,
    show_specification,
    show_weight,
    status,
    source,
    created_by
  ) values (
    v_pi_id,
    v_customer_id,
    v_customer_snapshot,
    v_company_snapshot,
    v_currency,
    v_subtotal,
    v_tax_rate,
    v_tax_amount,
    v_shipping_fee,
    v_discount,
    v_total,
    nullif(btrim(coalesce(p_notes, '')), ''),
    nullif(btrim(coalesce(p_terms, '')), ''),
    nullif(btrim(coalesce(p_shipping_method, '')), ''),
    coalesce(p_show_specification, true),
    coalesce(p_show_weight, false),
    'active',
    'customer_portal',
    coalesce(v_customer.created_by, v_uid)
  );

  select pi.pi_number into strict v_pi_no
  from public.proforma_invoices pi
  where pi.id = v_pi_id;

  for v_item in select value from jsonb_array_elements(v_item_rows)
  loop
    insert into public.pi_items (
      pi_id,
      product_id,
      sku,
      name,
      description,
      image_url,
      remark_image_url,
      specification,
      weight_g,
      unit,
      unit_price,
      quantity,
      line_total,
      sort_order
    ) values (
      v_pi_id,
      nullif(v_item->>'product_id', '')::uuid,
      v_item->>'sku',
      v_item->>'name',
      v_item->>'description',
      nullif(v_item->>'image_url', ''),
      nullif(v_item->>'remark_image_url', ''),
      nullif(v_item->>'specification', ''),
      nullif(v_item->>'weight_g', '')::numeric,
      coalesce(v_item->>'unit', 'pcs'),
      (v_item->>'unit_price')::numeric,
      (v_item->>'quantity')::numeric,
      (v_item->>'line_total')::numeric,
      coalesce((v_item->>'sort_order')::integer, v_idx)
    );
  end loop;

  return query select v_pi_id, v_pi_no;
end;
$$;
revoke all on function public.create_portal_pi(
  text, jsonb, numeric, numeric, numeric, text, text, text, boolean, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.create_portal_pi(
  text, jsonb, numeric, numeric, numeric, text, text, text, boolean, boolean
) to authenticated;

-- -----------------------------------------------------------------------------
-- 8. 门户：保存/删除克重计算单（只用自己的绑定客户 + 开放产品，不回写产品库）
-- -----------------------------------------------------------------------------
create or replace function public.create_portal_weight_calc(
  p_title text,
  p_source_pi_id uuid,
  p_items jsonb
)
returns table (id uuid, calc_number text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := (select auth.uid());
  v_customer_id uuid;
  v_calc_id uuid := pg_catalog.gen_random_uuid();
  v_calc_no text;
  v_item jsonb;
  v_idx integer := 0;
  v_product public.products%rowtype;
  v_qty numeric;
  v_qty_int integer;
  v_weight_g numeric;
  v_line_weight numeric;
  v_total_qty numeric := 0;
  v_total_weight numeric := 0;
  v_item_count integer;
begin
  if v_uid is null then raise exception 'Authentication required'; end if;
  v_customer_id := public.current_portal_customer_id();
  if v_customer_id is null then
    raise exception 'Customer portal access is not enabled for this account';
  end if;

  if p_source_pi_id is not null then
    if not exists (
      select 1 from public.proforma_invoices pi
      where pi.id = p_source_pi_id
        and pi.customer_id = v_customer_id
        and pi.deleted_at is null
        and pi.status = 'active'
    ) then
      raise exception 'Source PI is not available';
    end if;
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'At least one product is required';
  end if;
  v_item_count := jsonb_array_length(p_items);
  if v_item_count < 1 or v_item_count > 200 then
    raise exception 'Product line count must be between 1 and 200';
  end if;
  if p_title is not null and char_length(p_title) > 200 then
    raise exception 'Title is too long';
  end if;

  -- 先把编号生成与主表插入放在明细校验之后，避免校验失败留下孤儿主表。
  create temporary table if not exists pg_temp.portal_weight_rows (
    product_id uuid,
    sku text,
    name text,
    image_url text,
    weight_g numeric,
    quantity numeric,
    line_weight_g numeric,
    sort_order integer
  ) on commit drop;
  delete from pg_temp.portal_weight_rows;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    begin
      v_qty := (v_item->>'quantity')::numeric;
    exception when others then
      raise exception 'Invalid quantity';
    end;
    v_qty_int := round(v_qty)::integer;
    if v_qty is null or v_qty <> v_qty_int or v_qty_int < 1 or v_qty_int > 1000000 then
      raise exception 'Quantity must be a positive integer';
    end if;

    select * into v_product
    from public.products p
    where p.id::text = coalesce(v_item->>'product_id', '')
      and p.is_active = true
      and p.customer_visible = true;
    if not found then
      raise exception 'One or more products are not available for customer portal';
    end if;

    v_weight_g := coalesce(nullif(v_item->>'weight_g', '')::numeric, v_product.weight_g, 0);
    if v_weight_g < 0 or v_weight_g > 100000000 then
      raise exception 'Weight is out of range';
    end if;
    v_weight_g := round(v_weight_g, 4);
    v_line_weight := round(v_weight_g * v_qty_int, 4);

    insert into pg_temp.portal_weight_rows values (
      v_product.id, v_product.sku, v_product.name, v_product.image_url,
      v_weight_g, v_qty_int, v_line_weight, v_idx
    );
    v_total_qty := v_total_qty + v_qty_int;
    v_total_weight := v_total_weight + v_line_weight;
    v_idx := v_idx + 1;
  end loop;

  insert into public.weight_calculations (
    id, title, source_pi_id, total_quantity, total_weight_g, created_by
  ) values (
    v_calc_id,
    nullif(btrim(coalesce(p_title, '')), ''),
    p_source_pi_id,
    v_total_qty,
    round(v_total_weight, 4),
    v_uid
  );

  select wc.calc_number into strict v_calc_no
  from public.weight_calculations wc
  where wc.id = v_calc_id;

  insert into public.weight_calc_items (
    calc_id, product_id, sku, name, image_url, weight_g, quantity, line_weight_g, sort_order
  )
  select v_calc_id, product_id, sku, name, image_url, weight_g, quantity, line_weight_g, sort_order
  from pg_temp.portal_weight_rows
  order by sort_order;

  delete from pg_temp.portal_weight_rows;

  return query select v_calc_id, v_calc_no;
end;
$$;
revoke all on function public.create_portal_weight_calc(text, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.create_portal_weight_calc(text, uuid, jsonb) to authenticated;

create or replace function public.delete_portal_weight_calc(p_calc_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_customer_id uuid;
begin
  if v_uid is null then raise exception 'Authentication required'; end if;
  v_customer_id := public.current_portal_customer_id();
  if v_customer_id is null then
    raise exception 'Customer portal access is not enabled for this account';
  end if;
  if p_calc_id is null then raise exception 'Calculation ID is required'; end if;

  delete from public.weight_calculations
  where id = p_calc_id
    and created_by = v_uid;
  if not found then
    raise exception 'Calculation not found';
  end if;
  return p_calc_id;
end;
$$;
revoke all on function public.delete_portal_weight_calc(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.delete_portal_weight_calc(uuid) to authenticated;

commit;
