-- 0207 客户联系方式防伪校验与联系方式例外审批
--
-- 目标：减少业务员新建客户时随意填写 / 伪造邮箱和电话。
--   1. 新建客户（含查重审批、联系方式例外审批、复制客户）必须同时填写真实邮箱与真实电话；
--      如客户确实缺少其中一项，必须填写原因并提交管理员审批，且仍至少保留一种联系方式。
--   2. 邮箱规范化（去空格、小写）并拦截格式错误、占位词、示例/临时域名、常见拼写错误域名。
--   3. 电话规范化为仅保留 + 与数字，校验长度、重复/规律/占位号码；应用层还会按国家/地区做严格校验。
--   4. 已有历史客户仍可编辑（只校验本次新插入）；直接绕过应用写入同样会被触发器拦截。
-- 幂等：create or replace / drop trigger if exists / on conflict do nothing，可重复执行。

begin;

-- ---------------------------------------------------------------------------
-- 1. 联系方式规范化与校验函数（数据库兜底，防止绕过应用直接写入）
-- ---------------------------------------------------------------------------
create or replace function public.normalize_customer_email(p_email text)
returns text
language sql
immutable
as $$
  select lower(btrim(coalesce(p_email, '')))
$$;

create or replace function public.customer_email_is_valid(p_email text)
returns boolean
language plpgsql
immutable
as $$
declare
  v_email text := public.normalize_customer_email(p_email);
  v_local text;
  v_local_base text;
  v_domain text;
  v_item text;
begin
  if v_email = '' then return false; end if;
  if char_length(v_email) > 254 then return false; end if;
  if v_email !~ '^[a-z0-9][a-z0-9._%+-]*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$' then
    return false;
  end if;
  v_local := split_part(v_email, '@', 1);
  v_domain := split_part(v_email, '@', 2);
  if char_length(v_local) > 64 or left(v_local, 1) = '.' or right(v_local, 1) = '.' then
    return false;
  end if;
  if position('..' in v_email) > 0 then return false; end if;

  v_local_base := split_part(v_local, '+', 1);
  if v_local = any (array[
    'test','tests','testing','demo','sample','fake','dummy','abc','abcd','asdf','asdfg',
    'qwerty','placeholder','noemail','no-email','none','null','na','n/a','xxx','xxxx',
    'temp','temporary','123','1234','12345','123456','1234567','12345678','user','username'
  ]) or v_local_base = any (array[
    'test','tests','testing','demo','sample','fake','dummy','abc','abcd','asdf','asdfg',
    'qwerty','placeholder','noemail','no-email','none','null','na','n/a','xxx','xxxx',
    'temp','temporary','123','1234','12345','123456','1234567','12345678','user','username'
  ]) then
    return false;
  end if;
  if char_length(v_local) >= 3 and length(replace(v_local, left(v_local, 1), '')) = 0 then
    return false;
  end if;

  foreach v_item in array array[
    'example.com','example.org','example.net','test.com','test.org','test.local','localhost',
    'mailinator.com','tempmail.com','temp-mail.org','10minutemail.com','guerrillamail.com',
    'yopmail.com','trashmail.com','sharklasers.com','dispostable.com','throwawaymail.com',
    'fakeinbox.com','maildrop.cc','getnada.com','mohmal.com','emailondeck.com','mintemail.com',
    'mytrashmail.com','spam4.me','grr.la','mailnesia.com','tempr.email','discard.email',
    'getairmail.com'
  ] loop
    if v_domain = v_item or right(v_domain, char_length(v_item) + 1) = '.' || v_item then
      return false;
    end if;
  end loop;

  if v_domain = any (array[
    'gmail.con','gmail.cmo','gmail.comm','gmial.com','gmai.com','hotmail.con','hotmial.com',
    'hotmai.com','outlook.con','outlok.com','outllok.com','yahoo.con','yahho.com','yaho.com'
  ]) then
    return false;
  end if;
  return true;
end;
$$;

create or replace function public.normalize_customer_phone(p_phone text)
returns text
language sql
immutable
as $$
  select case
    when p_phone is null then ''
    else regexp_replace(btrim(p_phone), '[[:space:]()./-]', '', 'g')
  end
$$;

create or replace function public.customer_phone_is_valid(p_phone text)
returns boolean
language plpgsql
immutable
as $$
declare
  v_phone text := public.normalize_customer_phone(p_phone);
  v_digits text;
  v_item text;
  v_period int;
  v_header text;
begin
  if v_phone = '' then return false; end if;
  if v_phone !~ '^\+?[0-9]{7,15}$' then return false; end if;
  v_digits := replace(v_phone, '+', '');
  if left(v_phone, 1) = '+' and left(v_digits, 1) = '0' then return false; end if;
  if char_length(v_digits) >= 3 and length(replace(v_digits, left(v_digits, 1), '')) = 0 then
    return false;
  end if;
  -- 拦截 1212121212 / 123123123 这类 1~3 位循环规律号码
  for v_period in 1..3 loop
    if char_length(v_digits) >= v_period * 3 then
      v_header := left(v_digits, v_period);
      if left(repeat(v_header, (char_length(v_digits) / v_period) + 1), char_length(v_digits)) = v_digits then
        return false;
      end if;
    end if;
  end loop;
  if v_digits ~ '(012345|123456|234567|345678|456789|987654|876543|765432|654321|543210)' then
    return false;
  end if;
  foreach v_item in array array[
    '13800138000','13900139000','13000000000','15555555555','18000000000','18888888888',
    '4000000000','1234567','7654321','12345678','87654321','1234567890','0987654321'
  ] loop
    if position(v_item in v_digits) > 0 then return false; end if;
  end loop;
  return true;
end;
$$;

create or replace function public.protect_customer_contact_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exception text := coalesce(current_setting('app.customer_contact_exception', true), '');
begin
  new.email := nullif(public.normalize_customer_email(new.email), '');
  new.phone := nullif(public.normalize_customer_phone(new.phone), '');

  if new.email is not null and not public.customer_email_is_valid(new.email) then
    raise exception '客户邮箱格式无效，或属于占位/示例/临时邮箱，请填写真实邮箱';
  end if;
  if new.phone is not null and not public.customer_phone_is_valid(new.phone) then
    raise exception '客户电话无效或为占位/规律号码，请填写带国家区号的真实电话';
  end if;
  if new.email is null and new.phone is null then
    raise exception '邮箱和电话至少填写一项，请填写真实联系方式';
  end if;
  if v_exception <> 'approval' and (new.email is null or new.phone is null) then
    if new.email is null then
      raise exception '新建客户必须填写真实邮箱；如客户确实没有邮箱，请提交联系方式例外审批或先补全源客户资料';
    end if;
    raise exception '新建客户必须填写真实电话；如客户确实没有电话，请提交联系方式例外审批或先补全源客户资料';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_customers_validate_contact_fields on public.customers;
create trigger trg_customers_validate_contact_fields
  before insert on public.customers
  for each row
  execute function public.protect_customer_contact_fields();

revoke all on function public.normalize_customer_email(text)
  from public, anon, authenticated, service_role;
revoke all on function public.customer_email_is_valid(text)
  from public, anon, authenticated, service_role;
revoke all on function public.normalize_customer_phone(text)
  from public, anon, authenticated, service_role;
revoke all on function public.customer_phone_is_valid(text)
  from public, anon, authenticated, service_role;
revoke all on function public.protect_customer_contact_fields()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. 审批动作：新增「客户联系方式例外审批」规则
-- ---------------------------------------------------------------------------
insert into public.approval_rules (
  action_key, name, enabled, conditions, approver_roles, approver_ids, mode, allow_self_approval
) values (
  'customer.create_exception', '客户联系方式例外审批', true, '{}'::jsonb,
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
  v_email text;
  v_phone text;
  v_reason text;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then raise exception 'Approved account required'; end if;

  select * into v_rule from public.approval_rule_for(p_action_key);
  if v_rule.id is null then raise exception '该动作未启用审批规则'; end if;
  if jsonb_typeof(p_payload) <> 'object' or nullif(btrim(coalesce(p_summary, '')), '') is null then
    raise exception '审批内容无效';
  end if;

  if p_action_key in ('customer.create_duplicate', 'customer.create_exception') then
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
    if p_action_key = 'customer.create_duplicate' then
      if v_email = '' or v_phone = '' then
        raise exception '新建客户必须同时填写真实邮箱和真实电话';
      end if;
    else
      if v_email <> '' and v_phone <> '' then
        raise exception '邮箱和电话齐全时请直接新建，无需提交联系方式例外审批';
      end if;
      v_reason := btrim(coalesce(p_payload->>'contact_exception_reason', ''));
      if v_reason = '' then
        raise exception '请填写缺少邮箱/电话的原因';
      end if;
      if char_length(v_reason) < 2 then
        raise exception '请说明缺少邮箱/电话的原因（至少 2 个字）';
      end if;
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
    when 'customer.create_duplicate', 'customer.create_exception' then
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
        'detail', case when r.action_key in ('customer.create_duplicate', 'customer.create_exception') then r.payload else null end,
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
    'cost_override', 'customer.create_duplicate', 'customer.create_exception'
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
