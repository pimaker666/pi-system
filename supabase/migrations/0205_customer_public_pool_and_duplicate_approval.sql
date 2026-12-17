-- 0205_customer_public_pool_and_duplicate_approval.sql
-- 客户公海 / 私海：
-- 1) 客户增加公海状态与移入来源，历史未分配客户自动归入公海；
-- 2) 公海客户所有已通过审核账号可见；捡入私海 / 移入公海走受控 RPC；
-- 3) 账号停用时，名下仍未交接的客户自动移入公海；
-- 4) 客户名称 / 邮箱 / 电话查重（对他人私海客户联系方式做脱敏）；
-- 5) 查重命中后继续新建客户需走审批引擎，管理员审批通过后才真正创建。

begin;

-- -----------------------------------------------------------------------------
-- 1. 字段与索引
-- -----------------------------------------------------------------------------
alter table public.customers
  add column if not exists pool_status text not null default 'private',
  add column if not exists public_released_at timestamptz,
  add column if not exists public_released_by uuid references public.profiles(id) on delete set null,
  add column if not exists public_release_source text,
  add column if not exists public_released_from_user_id uuid references public.profiles(id) on delete set null,
  add column if not exists public_released_from_name text,
  add column if not exists public_release_reason text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'customers_pool_status_check'
      and conrelid = 'public.customers'::regclass
  ) then
    alter table public.customers
      add constraint customers_pool_status_check
      check (pool_status in ('private', 'public'));
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'customers_public_release_source_check'
      and conrelid = 'public.customers'::regclass
  ) then
    alter table public.customers
      add constraint customers_public_release_source_check
      check (public_release_source is null or public_release_source in ('manual', 'departure'));
  end if;
end;
$$;

create index if not exists idx_customers_pool_status
  on public.customers (pool_status, created_at desc)
  where deleted_at is null;

-- 历史遗留的未分配客户直接进入公海，避免归属为空却不可见。
update public.customers
set pool_status = 'public',
    public_released_at = coalesce(updated_at, created_at),
    public_release_source = 'departure',
    public_release_reason = '历史未分配客户自动归入公海'
where created_by is null
  and deleted_at is null
  and pool_status = 'private';

-- -----------------------------------------------------------------------------
-- 2. 可见性：公海客户所有已审核账号可见；私海保持原有归属 / 上下级 / 管理员口径
-- -----------------------------------------------------------------------------
drop policy if exists "customers_select_own" on public.customers;
create policy "customers_select_own" on public.customers
  for select to authenticated using (
    public.is_approved_user()
    and (
      (pool_status = 'public' and deleted_at is null)
      or created_by = (select auth.uid())
      or public.is_admin()
      or public.is_my_subordinate(created_by)
    )
  );

-- -----------------------------------------------------------------------------
-- 3. 客户归属保护扩展 + 公海字段保护
-- -----------------------------------------------------------------------------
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
      to_regprocedure('public.customer_claim_public_internal(uuid,uuid)')
    )
      and owner_role.rolname = current_user
  );
$$;
grant execute on function public.customer_owner_rpc_trusted() to authenticated;

create or replace function public.protect_customer_owner_change()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_rpc_mode text := current_setting('app.customer_owner_rpc', true);
begin
  if new.created_by is distinct from old.created_by then
    if not public.customer_owner_rpc_trusted()
       or (
         not (v_rpc_mode = 'transfer' and old.pool_status = 'private' and new.pool_status = 'private')
         and not (v_rpc_mode = 'pool' and new.pool_status = 'public' and new.created_by is null)
         and not (v_rpc_mode = 'claim' and old.pool_status = 'public' and new.pool_status = 'private' and new.created_by is not null)
       ) then
      raise exception 'Customer ownership changes must use the protected transfer RPC';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_customer_owner_change()
  from public, anon, authenticated, service_role;

create or replace function public.protect_customer_pool_fields()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_rpc_mode text := current_setting('app.customer_owner_rpc', true);
begin
  if tg_op = 'INSERT' then
    if new.pool_status is distinct from 'private'
       or new.public_released_at is not null
       or new.public_released_by is not null
       or new.public_release_source is not null
       or new.public_released_from_user_id is not null
       or new.public_released_from_name is not null
       or new.public_release_reason is not null then
      raise exception 'Customer pool fields must use the protected pool RPC';
    end if;
    return new;
  end if;

  if new.pool_status is distinct from old.pool_status
     or new.public_released_at is distinct from old.public_released_at
     or new.public_released_by is distinct from old.public_released_by
     or new.public_release_source is distinct from old.public_release_source
     or new.public_released_from_user_id is distinct from old.public_released_from_user_id
     or new.public_released_from_name is distinct from old.public_released_from_name
     or new.public_release_reason is distinct from old.public_release_reason then
    if not public.customer_owner_rpc_trusted() or v_rpc_mode not in ('pool', 'claim') then
      raise exception 'Customer pool fields must use the protected pool RPC';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.protect_customer_pool_fields()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_customers_protect_pool_fields on public.customers;
create trigger trg_customers_protect_pool_fields
  before insert or update on public.customers
  for each row execute function public.protect_customer_pool_fields();

-- -----------------------------------------------------------------------------
-- 4. 公海内部写入 + 对外 RPC
-- -----------------------------------------------------------------------------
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
  return v_count;
end;
$$;
revoke all on function public.customer_release_to_public_internal(uuid[], text, text, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.release_customers_to_public(p_customer_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.profiles%rowtype;
  v_ids uuid[];
  v_valid int := 0;
begin
  select * into v_actor
  from public.profiles
  where id = (select auth.uid())
  for update;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  if p_customer_ids is null or cardinality(p_customer_ids) = 0 then
    raise exception '请选择要移入公海的客户';
  end if;
  if exists (select 1 from unnest(p_customer_ids) requested(id) where requested.id is null) then
    raise exception '客户 ID 不能为空';
  end if;

  select coalesce(array_agg(distinct requested.id order by requested.id), '{}'::uuid[])
    into v_ids
  from unnest(p_customer_ids) as requested(id);

  select count(*)::int into v_valid
  from public.customers c
  where c.id = any(v_ids)
    and c.deleted_at is null
    and c.pool_status = 'private'
    and (v_actor.role::text = 'admin' or c.created_by = v_actor.id);

  if v_valid <> cardinality(v_ids) then
    if exists (
      select 1 from public.customers c
      where c.id = any(v_ids) and c.deleted_at is null and c.pool_status = 'public'
    ) then
      raise exception '所选客户中包含已在公海的客户，请刷新后重试';
    end if;
    raise exception '客户不存在或无权移入公海';
  end if;

  perform pg_advisory_xact_lock(hashtext('account_handover')::bigint);
  return public.customer_release_to_public_internal(v_ids, 'manual', '手动移入公海', v_actor.id);
end;
$$;
revoke all on function public.release_customers_to_public(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.release_customers_to_public(uuid[]) to authenticated;

create or replace function public.customer_claim_public_internal(
  p_customer_id uuid,
  p_actor uuid
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform c.id
  from public.customers c
  where c.id = p_customer_id
  for update;

  perform set_config('app.customer_owner_rpc', 'claim', true);
  update public.customers c
  set created_by = p_actor,
      pool_status = 'private',
      public_released_at = null,
      public_released_by = null,
      public_release_source = null,
      public_released_from_user_id = null,
      public_released_from_name = null,
      public_release_reason = null
  where c.id = p_customer_id
    and c.deleted_at is null
    and c.pool_status = 'public'
  returning c.id into v_id;
  perform set_config('app.customer_owner_rpc', '', true);

  if v_id is null then
    raise exception '该客户已被其他业务员捡入私海或已下架';
  end if;
  return v_id;
end;
$$;
revoke all on function public.customer_claim_public_internal(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.claim_public_customer(p_customer_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor public.profiles%rowtype;
  v_id uuid;
begin
  if p_customer_id is null then raise exception '客户 ID 不能为空'; end if;
  perform pg_advisory_xact_lock(hashtext('account_handover')::bigint);
  select * into v_actor
  from public.profiles
  where id = (select auth.uid())
  for update;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  v_id := public.customer_claim_public_internal(p_customer_id, v_actor.id);
  return v_id;
end;
$$;
revoke all on function public.claim_public_customer(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.claim_public_customer(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 5. 离职自动回收：账号状态变为 disabled 后，名下未交接的私海客户自动进公海
-- -----------------------------------------------------------------------------
create or replace function public.release_departed_user_customers()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[];
begin
  if new.status::text = 'disabled' and old.status::text is distinct from 'disabled' then
    select coalesce(array_agg(c.id order by c.id), '{}'::uuid[])
      into v_ids
    from public.customers c
    where c.created_by = new.id
      and c.deleted_at is null
      and c.pool_status = 'private';
    if cardinality(v_ids) > 0 then
      perform public.customer_release_to_public_internal(
        v_ids,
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

drop trigger if exists trg_profiles_release_customers_on_disable on public.profiles;
create trigger trg_profiles_release_customers_on_disable
  after update of status on public.profiles
  for each row
  when (new.status = 'disabled'::public.user_status and old.status is distinct from 'disabled'::public.user_status)
  execute function public.release_departed_user_customers();

-- -----------------------------------------------------------------------------
-- 6. 查重：名称相似 / 邮箱相同 / 电话相同；他人私海客户联系方式脱敏
-- -----------------------------------------------------------------------------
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
        'can_claim', c.pool_status = 'public'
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
        (v_phone <> '' and regexp_replace(coalesce(c0.phone, ''), '[^0-9]', '', 'g') = v_phone) as phone_match
      from public.customers c0
      where c0.deleted_at is null
        and (p_exclude_id is null or c0.id <> p_exclude_id)
    ) c
    cross join lateral (
      select (
        c.pool_status = 'public'
        or c.created_by = v_uid
        or v_actor.role::text = 'admin'
        or public.is_my_subordinate(c.created_by)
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

-- -----------------------------------------------------------------------------
-- 7. 重复客户新建审批：规则 + 校验 + 执行 + 审批箱返回明细
-- -----------------------------------------------------------------------------
insert into public.approval_rules (
  action_key, name, enabled, conditions, approver_roles, approver_ids, mode, allow_self_approval
) values (
  'customer.create_duplicate', '重复客户新建审批', true, '{}'::jsonb,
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
  v_request_id uuid;
  v_role public.user_role;
  v_id uuid;
  v_step int := 0;
  v_total int;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then raise exception 'Approved account required'; end if;

  select * into v_rule from public.approval_rule_for(p_action_key);
  if v_rule.id is null then raise exception '该动作未启用审批规则'; end if;
  if jsonb_typeof(p_payload) <> 'object' or nullif(btrim(coalesce(p_summary, '')), '') is null then
    raise exception '审批内容无效';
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
    if nullif(btrim(coalesce(p_payload->>'email', '')), '') is null
       and nullif(btrim(coalesce(p_payload->>'phone', '')), '') is null then
      raise exception '邮箱和电话至少填写一项';
    end if;
    if exists (select 1 from public.customers c where c.id = p_entity_id) then
      raise exception '客户已存在';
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
begin
  select * into v_request from public.approval_requests where id = p_request_id for update;
  if not found then raise exception '审批请求不存在'; end if;
  if v_request.status not in ('approved', 'apply_failed') then
    raise exception '审批请求当前状态不可执行';
  end if;
  v_payload := v_request.payload;
  perform set_config('app.approval_request_id', p_request_id::text, true);

  case v_request.action_key
    when 'customer.create_duplicate' then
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
        'detail', case when r.action_key = 'customer.create_duplicate' then r.payload else null end,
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
    'cost_override', 'customer.create_duplicate'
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

revoke all on function public.admin_save_approval_rule(
  text, text, boolean, jsonb, public.user_role[], uuid[], text, boolean
) from public, anon, authenticated, service_role;
grant execute on function public.admin_save_approval_rule(
  text, text, boolean, jsonb, public.user_role[], uuid[], text, boolean
) to authenticated;

commit;
