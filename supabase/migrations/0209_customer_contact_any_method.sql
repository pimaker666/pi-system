-- 0209 客户联系方式规则调整为「邮箱和电话至少填写一项」
--
-- 目标：
--   1. 新建客户（含查重审批）只要邮箱、电话至少一项有效即可直接创建，不再要求两项齐全；
--   2. 取消「客户联系方式例外审批」：不再提供该审批入口，规则行保留但停用，历史待审批仍可正常处理；
--   3. 数据库触发器与 approval_request_create 同步放宽为至少一项。
-- 幂等：create or replace / drop trigger if exists / update，可重复执行。

begin;

-- ---------------------------------------------------------------------------
-- 1. 联系方式触发器：至少一项即可，删除例外审批分支
-- ---------------------------------------------------------------------------
create or replace function public.protect_customer_contact_fields()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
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
  return new;
end;
$$;

drop trigger if exists trg_customers_validate_contact_fields on public.customers;
create trigger trg_customers_validate_contact_fields
  before insert on public.customers
  for each row
  execute function public.protect_customer_contact_fields();

revoke all on function public.protect_customer_contact_fields()
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. 停用并保留历史「客户联系方式例外审批」规则；新的创建请求直接按至少一项校验
-- ---------------------------------------------------------------------------
update public.approval_rules
set enabled = false, updated_at = now()
where action_key = 'customer.create_exception';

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

revoke all on function public.approval_request_create(text, text, uuid, jsonb, text, numeric)
  from public, anon, authenticated, service_role;
grant execute on function public.approval_request_create(text, text, uuid, jsonb, text, numeric)
  to authenticated;

commit;
