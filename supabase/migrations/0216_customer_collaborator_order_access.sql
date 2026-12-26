-- 0216 客户共同跟进人可开单/改单/绑定订单 + 业务客户辅助权限补齐
--
-- 背景：0212 已让 customer_collaborators 能看客户、看订单与 PI，并在
-- guard_current_customer_assignment_insert 中放行共同跟进人；但建单、改单、
-- 绑定客户等 RPC 仍保留旧的「sales/supervisor 必须是客户 created_by」校验，
-- 导致共同跟进人选择共享客户时被拒：
--   Customer does not exist or is not manageable by current user
--
-- 本迁移补齐：
--   1. can_access_business_customer / can_manage_business_customer 纳入共同跟进人，
--      使客户预收款、转账、定制产品、相关存储策略与订单权限一致。
--   2. create_business_order / update_business_order /
--      set_business_order_customer / bind_workflow_customer 的客户校验放行
--      该客户的共同跟进人（sales/supervisor），非共同跟进人仍保持拒绝。
--   3. get_business_daily_order_ledger / _v2 可见范围纳入共同跟进人，
--      使其在订单日报能看到共享客户的订单。
--   4. 旧日报工作流与日报明细的 SELECT RLS 同步纳入共同跟进人。
--   5. 不改负责人、公海、删除、合并、添加/移除共同跟进人等既有边界。
--
-- 幂等：create or replace function / drop policy if exists + create policy，
-- 可重复执行。函数体取自全量重放后的线上最终定义，避免旧迁移覆盖新逻辑。

begin;

-- ---------------------------------------------------------------------------
-- 1. 业务客户访问 / 管理辅助函数
-- ---------------------------------------------------------------------------
create or replace function public.can_access_business_customer(p_customer_id uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.customers c
    join public.profiles p on p.id = (select auth.uid())
    where c.id = p_customer_id
      and p.status::text = 'approved'
      and (
        p.role::text in ('admin', 'finance')
        or c.created_by = p.id
        or (p.role::text = 'supervisor' and public.is_my_subordinate(c.created_by))
        or (
          p.role::text in ('sales', 'supervisor')
          and public.is_customer_collaborator(c.id)
        )
      )
  );
$function$;

create or replace function public.can_manage_business_customer(p_customer_id uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select exists (
    select 1
    from public.customers c
    join public.profiles p on p.id = (select auth.uid())
    where c.id = p_customer_id
      and p.status::text = 'approved'
      and (
        p.role::text in ('admin', 'finance')
        or (
          p.role::text in ('sales', 'supervisor')
          and (c.created_by = p.id or public.is_customer_collaborator(c.id))
        )
      )
  );
$function$;

-- ---------------------------------------------------------------------------
-- 2. 订单客户校验：放行共同跟进人
-- ---------------------------------------------------------------------------
create or replace function public.bind_workflow_customer(
  p_workflow_id uuid,
  p_expected_version integer,
  p_customer_id uuid
)
 returns table(id uuid, version integer)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_workflow public.finance_daily_order_workflows%rowtype;
  v_customer public.customers%rowtype;
  v_old jsonb;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Approved business role required';
  end if;

  select * into v_workflow
  from public.finance_daily_order_workflows wf
  where wf.id = p_workflow_id
  for update;
  if not found then raise exception 'Workflow does not exist'; end if;
  if v_workflow.version <> p_expected_version then
    raise exception 'Workflow version conflict';
  end if;
  if v_workflow.customer_id is not null then
    raise exception 'Workflow already has a customer';
  end if;

  select * into v_customer from public.customers c where c.id = p_customer_id;
  if not found or (
    v_actor.role::text in ('sales', 'supervisor')
    and v_customer.created_by is distinct from v_uid
    and not public.is_customer_collaborator(v_customer.id)
  ) then
    raise exception 'Customer does not exist or is not manageable by current user';
  end if;

  v_old := jsonb_build_object(
    'customer_id', v_workflow.customer_id,
    'customer_name_snapshot', v_workflow.customer_name_snapshot,
    'customer_tag_color', v_workflow.customer_tag_color
  );

  update public.finance_daily_order_workflows wf
  set
    customer_id = v_customer.id,
    customer_name_snapshot = left(coalesce(
      nullif(btrim(v_customer.name), ''),
      nullif(btrim(v_customer.company), ''),
      '客户'
    ), 300),
    customer_tag_color = v_customer.tag_color,
    version = wf.version + 1
  where wf.id = p_workflow_id
  returning * into v_workflow;

  perform public.write_daily_order_workflow_audit(
    v_workflow.id, 'update', v_old,
    jsonb_build_object(
      'customer_id', v_workflow.customer_id,
      'customer_name_snapshot', v_workflow.customer_name_snapshot,
      'customer_tag_color', v_workflow.customer_tag_color
    ),
    'Bound customer ' || coalesce(v_customer.name, v_customer.company, v_customer.id::text),
    v_uid
  );

  return query select v_workflow.id, v_workflow.version;
end;
$function$;

create or replace function public.create_business_order(
  p_customer_id uuid,
  p_order_date date,
  p_fulfillment_type business_fulfillment_type,
  p_currency currency_code,
  p_exchange_rate_to_cny numeric,
  p_shipping_fee numeric,
  p_tracking_number text,
  p_sales_notes text,
  p_items jsonb
)
 returns table(id uuid, order_number text, version integer)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_customer public.customers%rowtype;
  v_customer_snapshot jsonb := '{}'::jsonb;
  v_order public.business_orders%rowtype;
  v_subtotal numeric(18,4);
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Only approved sales, supervisor, admin, or finance users can create business orders';
  end if;
  if p_customer_id is null and v_actor.role::text not in ('admin', 'finance') then
    raise exception 'Business order customer is required';
  end if;
  if p_order_date is null then raise exception 'Order date is required'; end if;
  if p_exchange_rate_to_cny is not null
     and (p_exchange_rate_to_cny <= 0 or p_exchange_rate_to_cny > 1000000) then
    raise exception 'Exchange rate is invalid';
  end if;
  if p_currency::text = 'CNY' and p_exchange_rate_to_cny is not null
     and p_exchange_rate_to_cny <> 1 then
    raise exception 'CNY exchange rate must equal one';
  end if;
  if p_shipping_fee is null or p_shipping_fee < 0 or p_shipping_fee > 999999999999 then
    raise exception 'Shipping fee is invalid';
  end if;
  if char_length(coalesce(p_tracking_number, '')) > 200
     or char_length(coalesce(p_sales_notes, '')) > 2000 then
    raise exception 'Business order text exceeds maximum length';
  end if;

  if p_customer_id is not null then
    select * into v_customer from public.customers c where c.id = p_customer_id;
    if not found or (
      v_actor.role::text in ('sales', 'supervisor') and v_customer.created_by is distinct from v_uid
      and not public.is_customer_collaborator(v_customer.id)
    ) then
      raise exception 'Customer does not exist or is not manageable by current user';
    end if;
    v_customer_snapshot := jsonb_build_object(
      'name', v_customer.name, 'company', v_customer.company,
      'email', v_customer.email, 'phone', v_customer.phone,
      'address', v_customer.address, 'city', v_customer.city,
      'state', v_customer.state, 'postal_code', v_customer.postal_code,
      'country', v_customer.country, 'contact_person', v_customer.contact_person,
      'tag_color', v_customer.tag_color
    );
  end if;

  insert into public.business_orders (
    order_number, customer_id, customer_snapshot, salesperson_id,
    salesperson_name_snapshot, order_date, fulfillment_type, currency,
    exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount,
    tracking_number, sales_notes
  ) values (
    public.next_business_order_number(), p_customer_id, v_customer_snapshot,
    v_uid, coalesce(
      nullif(btrim(v_actor.chinese_name), ''),
      nullif(btrim(v_actor.full_name), ''),
      v_actor.email
    ),
    p_order_date, p_fulfillment_type, p_currency, p_exchange_rate_to_cny,
    0, p_shipping_fee, p_shipping_fee,
    nullif(btrim(p_tracking_number), ''), nullif(btrim(p_sales_notes), '')
  ) returning * into v_order;

  v_subtotal := public.replace_business_order_items(v_order.id, p_items);
  update public.business_orders bo
  set items_subtotal = v_subtotal, total_amount = v_subtotal + p_shipping_fee
  where bo.id = v_order.id returning * into v_order;

  perform public.write_business_order_audit(
    v_order.id, 'order', v_order.id, 'create', null, v_order.status, null,
    jsonb_build_object(
      'order', to_jsonb(v_order),
      'items', coalesce((select jsonb_agg(to_jsonb(i) order by i.sort_order)
                         from public.business_order_items i
                         where i.order_id = v_order.id), '[]'::jsonb)
    ), null, v_uid
  );
  return query select v_order.id, v_order.order_number, v_order.version;
end;
$function$;

create or replace function public.update_business_order(
  p_order_id uuid,
  p_expected_version integer,
  p_customer_id uuid,
  p_order_date date,
  p_fulfillment_type business_fulfillment_type,
  p_currency currency_code,
  p_exchange_rate_to_cny numeric,
  p_shipping_fee numeric,
  p_tracking_number text,
  p_sales_notes text,
  p_items jsonb,
  p_reason text
)
 returns table(id uuid, order_number text, version integer)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_order public.business_orders%rowtype;
  v_customer public.customers%rowtype;
  v_customer_snapshot jsonb := '{}'::jsonb;
  v_old jsonb;
  v_subtotal numeric(18,4);
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Approved sales, supervisor, admin, or finance account required';
  end if;
  select * into v_order from public.business_orders bo where bo.id = p_order_id for update;
  if not found then raise exception 'Business order does not exist'; end if;
  if v_order.version <> p_expected_version then raise exception 'Business order version conflict'; end if;
  if v_order.status::text = 'completed' or v_order.closed_at is not null then
    raise exception 'Completed or closed business order cannot be edited';
  end if;
  if v_order.status::text not in ('draft', 'rejected') then
    if v_actor.role::text not in ('admin', 'finance')
       or v_order.status::text <> 'approved' then
      raise exception 'Business order cannot be edited in current status';
    end if;
  end if;
  if v_actor.role::text in ('sales', 'supervisor') and v_order.salesperson_id is distinct from v_uid then
    raise exception 'Sales user cannot edit another owner business order';
  end if;
  if p_customer_id is null and v_actor.role::text not in ('admin', 'finance') then
    raise exception 'Business order customer is required';
  end if;
  if p_order_date is null then raise exception 'Order date is required'; end if;
  if p_exchange_rate_to_cny is not null
     and (p_exchange_rate_to_cny <= 0 or p_exchange_rate_to_cny > 1000000) then
    raise exception 'Exchange rate is invalid';
  end if;
  if p_currency::text = 'CNY' and p_exchange_rate_to_cny is not null
     and p_exchange_rate_to_cny <> 1 then
    raise exception 'CNY exchange rate must equal one';
  end if;
  if p_shipping_fee is null or p_shipping_fee < 0 or p_shipping_fee > 999999999999 then
    raise exception 'Shipping fee is invalid';
  end if;
  if char_length(coalesce(p_tracking_number, '')) > 200
     or char_length(coalesce(p_sales_notes, '')) > 2000
     or char_length(coalesce(p_reason, '')) > 1000 then
    raise exception 'Business order text exceeds maximum length';
  end if;

  if p_customer_id is not null then
    select * into v_customer from public.customers c where c.id = p_customer_id;
    if not found or (
      v_actor.role::text in ('sales', 'supervisor') and v_customer.created_by is distinct from v_uid
      and not public.is_customer_collaborator(v_customer.id)
    ) then
      raise exception 'Customer does not exist or is not manageable by current user';
    end if;
    v_customer_snapshot := jsonb_build_object(
      'name', v_customer.name, 'company', v_customer.company,
      'email', v_customer.email, 'phone', v_customer.phone,
      'address', v_customer.address, 'city', v_customer.city,
      'state', v_customer.state, 'postal_code', v_customer.postal_code,
      'country', v_customer.country, 'contact_person', v_customer.contact_person,
      'tag_color', v_customer.tag_color
    );
  end if;

  v_old := jsonb_build_object(
    'order', to_jsonb(v_order),
    'items', coalesce((select jsonb_agg(to_jsonb(i) order by i.sort_order)
                       from public.business_order_items i
                       where i.order_id = v_order.id), '[]'::jsonb)
  );

  update public.business_orders bo set
    customer_id = p_customer_id,
    customer_snapshot = v_customer_snapshot
  where bo.id = v_order.id;

  v_subtotal := public.replace_business_order_items(v_order.id, p_items);

  if round(v_subtotal + p_shipping_fee, 4) < (
    select coalesce(round(sum(a.amount), 4), 0)
    from public.business_order_payment_allocations a
    join public.business_customer_transfers t on t.id = a.transfer_id
    where a.order_id = v_order.id
      and a.voided_at is null
      and t.voided_at is null
  ) then
    raise exception 'Order total cannot be lower than active allocated payments; void allocations first';
  end if;

  update public.business_orders bo set
    customer_id = p_customer_id,
    customer_snapshot = v_customer_snapshot,
    order_date = p_order_date, fulfillment_type = p_fulfillment_type,
    currency = p_currency, exchange_rate_to_cny = p_exchange_rate_to_cny,
    items_subtotal = v_subtotal, shipping_fee = p_shipping_fee,
    total_amount = v_subtotal + p_shipping_fee,
    tracking_number = nullif(btrim(p_tracking_number), ''),
    sales_notes = nullif(btrim(p_sales_notes), ''), version = bo.version + 1
  where bo.id = v_order.id returning * into v_order;

  perform public.write_business_order_audit(
    v_order.id, 'order', v_order.id, 'update', v_order.status, v_order.status,
    v_old,
    jsonb_build_object(
      'order', to_jsonb(v_order),
      'items', coalesce((select jsonb_agg(to_jsonb(i) order by i.sort_order)
                         from public.business_order_items i
                         where i.order_id = v_order.id), '[]'::jsonb)
    ), p_reason, v_uid
  );
  return query select v_order.id, v_order.order_number, v_order.version;
end;
$function$;

create or replace function public.set_business_order_customer(
  p_order_id uuid,
  p_customer_id uuid
)
 returns table(id uuid, order_number text, version integer)
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_order public.business_orders%rowtype;
  v_customer public.customers%rowtype;
  v_snapshot jsonb;
  v_old jsonb;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Approved business role required';
  end if;

  select * into v_order
  from public.business_orders bo
  where bo.id = p_order_id
  for update;
  if not found then raise exception 'Business order does not exist'; end if;
  if v_order.voided_at is not null then raise exception 'Voided business order records are immutable'; end if;
  if v_actor.role::text in ('sales', 'supervisor')
     and v_order.salesperson_id is distinct from v_uid then
    raise exception 'Sales user cannot set customer for another owner business order';
  end if;

  if p_customer_id is not null then
    select * into v_customer from public.customers c where c.id = p_customer_id;
    if not found or (
      v_actor.role::text in ('sales', 'supervisor')
      and v_customer.created_by is distinct from v_uid
      and not public.is_customer_collaborator(v_customer.id)
    ) then
      raise exception 'Customer does not exist or is not manageable by current user';
    end if;

    v_snapshot := jsonb_build_object(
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
  else
    v_snapshot := '{}'::jsonb;
  end if;

  v_old := jsonb_build_object(
    'customer_id', v_order.customer_id,
    'customer_snapshot', v_order.customer_snapshot
  );

  update public.business_orders bo
  set customer_id = p_customer_id,
      customer_snapshot = v_snapshot,
      version = bo.version + 1
  where bo.id = v_order.id
  returning bo.* into v_order;

  perform public.write_business_order_audit(
    v_order.id,
    'order',
    v_order.id,
    'update',
    v_order.status,
    v_order.status,
    v_old,
    jsonb_build_object(
      'customer_id', v_order.customer_id,
      'customer_snapshot', v_order.customer_snapshot
    ),
    null,
    v_uid
  );

  return query select v_order.id, v_order.order_number, v_order.version;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. 订单日报可见范围：纳入共同跟进人
-- ---------------------------------------------------------------------------
create or replace function public.get_business_daily_order_ledger(
  p_date_from date default null,
  p_date_to date default null,
  p_shops uuid[] default '{}'::uuid[],
  p_shop_groups uuid[] default '{}'::uuid[],
  p_salespeople uuid[] default '{}'::uuid[],
  p_record_statuses text[] default '{}'::text[],
  p_payments text[] default '{}'::text[],
  p_customer_bindings text[] default '{}'::text[],
  p_fulfillments text[] default '{}'::text[],
  p_completions text[] default '{}'::text[],
  p_balance_statuses text[] default '{}'::text[],
  p_settlement_statuses text[] default '{}'::text[],
  p_commission_statuses text[] default '{}'::text[],
  p_categories text[] default '{}'::text[],
  p_marked_only boolean default false,
  p_keyword text default null,
  p_page integer default 1,
  p_page_size integer default 50
)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
with viewer as (
  select p.id, p.status::text as status, p.role::text as role
  from public.profiles p
  where p.id = (select auth.uid())
),
f as (
  select
    coalesce(p_shops, '{}'::uuid[]) as shops,
    coalesce(p_shop_groups, '{}'::uuid[]) as shop_groups,
    coalesce(p_salespeople, '{}'::uuid[]) as salespeople,
    coalesce(p_record_statuses, '{}'::text[]) as record_statuses,
    coalesce(p_payments, '{}'::text[]) as payments,
    coalesce(p_customer_bindings, '{}'::text[]) as customer_bindings,
    coalesce(p_fulfillments, '{}'::text[]) as fulfillments,
    coalesce(p_completions, '{}'::text[]) as completions,
    coalesce(p_balance_statuses, '{}'::text[]) as balance_statuses,
    coalesce(p_settlement_statuses, '{}'::text[]) as settlement_statuses,
    coalesce(p_commission_statuses, '{}'::text[]) as commission_statuses,
    coalesce(p_categories, '{}'::text[]) as categories,
    coalesce(p_marked_only, false) as marked_only,
    nullif(btrim(coalesce(p_keyword, '')), '') as keyword,
    -- 「完成」基础条件下推：旧查询只在唯一勾选「已完成」时加 fulfillment_status='fully_shipped'
    (coalesce(array_length(p_completions, 1), 0) = 1
      and (coalesce(p_completions, '{}'::text[]))[1] = 'completed') as only_completed,
    ('completed' = any(coalesce(p_completions, '{}'::text[]))) as want_completed,
    ('incomplete' = any(coalesce(p_completions, '{}'::text[]))) as want_incomplete,
    ('settled' = any(coalesce(p_balance_statuses, '{}'::text[]))) as balance_want_settled,
    ('unsettled' = any(coalesce(p_balance_statuses, '{}'::text[]))) as balance_want_unsettled,
    ('settled' = any(coalesce(p_settlement_statuses, '{}'::text[]))) as settlement_want_settled,
    ('unsettled' = any(coalesce(p_settlement_statuses, '{}'::text[]))) as settlement_want_unsettled,
    ('cleared' = any(coalesce(p_commission_statuses, '{}'::text[]))) as clearance_want_cleared,
    ('uncleared' = any(coalesce(p_commission_statuses, '{}'::text[]))) as clearance_want_uncleared,
    ('bound' = any(coalesce(p_customer_bindings, '{}'::text[]))) as want_bound,
    ('unbound' = any(coalesce(p_customer_bindings, '{}'::text[]))) as want_unbound
),
scored as (
  select
    bo.id,
    bo.order_date,
    bo.created_at,
    bo.currency::text as currency,
    bo.fulfillment_status as fulfillment_status,
    bo.total_amount as receivable,
    round(
      coalesce(bo.total_product_received_amount, bo.items_subtotal) + pay.item_alloc,
      4
    ) as product_received,
    round(
      coalesce(bo.total_shipping_received_amount, bo.shipping_fee) + pay.shipping_alloc,
      4
    ) as shipping_received,
    round(
      coalesce(bo.total_sales_amount, bo.total_amount) + pay.item_alloc + pay.shipping_alloc,
      4
    ) as sales_total,
    greatest(
      bo.total_amount - coalesce(bo.total_sales_amount, 0) - pay.total_alloc,
      0
    ) as outstanding
  from public.business_orders bo
  cross join viewer v
  cross join f
  left join public.customers c on c.id = bo.customer_id
  left join lateral (
    select
      coalesce(sum(a.amount) filter (
        where a.allocation_target = 'item' and a.order_item_id is not null
      ), 0) as item_alloc,
      coalesce(sum(a.amount) filter (
        where a.allocation_target = 'shipping'
      ), 0) as shipping_alloc,
      coalesce(sum(a.amount), 0) as total_alloc
    from public.business_order_payment_allocations a
    join public.business_customer_transfers t on t.id = a.transfer_id
    where a.order_id = bo.id
      and a.voided_at is null
      and t.voided_at is null
  ) pay on true
  where v.status = 'approved'
    and (
      v.role in ('admin', 'finance')
      or bo.salesperson_id = v.id
      or public.is_my_subordinate(bo.salesperson_id)
      or c.created_by = v.id
      or public.is_my_subordinate(c.created_by)
      or (v.role in ('sales', 'supervisor') and public.is_customer_collaborator(c.id))
    )
    and (p_date_from is null or bo.order_date >= p_date_from)
    and (p_date_to is null or bo.order_date <= p_date_to)
    and (array_length(f.shops, 1) is null or bo.shop_id = any(f.shops))
    and (array_length(f.shop_groups, 1) is null or bo.shop_group_id = any(f.shop_groups))
    and (array_length(f.salespeople, 1) is null or bo.salesperson_id = any(f.salespeople))
    -- 记录状态：正常（含特殊关闭）/ 仅特殊关闭 / 仅已作废，多选取并集
    and (
      array_length(f.record_statuses, 1) is null
      or (('active' = any(f.record_statuses)) and ('voided' = any(f.record_statuses)))
      or (('active' = any(f.record_statuses)) and bo.voided_at is null)
      or (('special_closed' = any(f.record_statuses)) and ('voided' = any(f.record_statuses))
          and not ('active' = any(f.record_statuses))
          and (bo.closed_at is not null or bo.voided_at is not null))
      or (('special_closed' = any(f.record_statuses)) and not ('active' = any(f.record_statuses))
          and not ('voided' = any(f.record_statuses))
          and bo.voided_at is null and bo.closed_at is not null)
      or (not ('active' = any(f.record_statuses))
          and not ('special_closed' = any(f.record_statuses))
          and bo.voided_at is not null)
    )
    and (array_length(f.payments, 1) is null
         or bo.daily_payment_category::text = any(f.payments))
    and (
      f.want_bound = f.want_unbound
      or (f.want_bound and bo.customer_id is not null)
      or (f.want_unbound and bo.customer_id is null)
    )
    and (array_length(f.fulfillments, 1) is null
         or bo.fulfillment_status = any(f.fulfillments))
    and (not f.only_completed or bo.fulfillment_status = 'fully_shipped')
    and (array_length(f.categories, 1) is null
         or exists (
           select 1 from public.business_order_items i
           where i.order_id = bo.id
             and i.daily_shipping_category::text = any(f.categories)
         ))
    and (not f.marked_only
         or exists (
           select 1 from public.business_order_marks m
           where m.order_id = bo.id and m.user_id = v.id
         ))
    and (
      f.keyword is null
      or bo.order_number ilike '%' || f.keyword || '%'
      or bo.external_order_number ilike '%' || f.keyword || '%'
      or bo.daily_shipping_number ilike '%' || f.keyword || '%'
      or bo.payment_account ilike '%' || f.keyword || '%'
      or bo.tracking_number ilike '%' || f.keyword || '%'
      or exists (
        select 1 from public.business_order_items i
        where i.order_id = bo.id
          and (i.name_snapshot ilike '%' || f.keyword || '%'
               or i.sku_snapshot ilike '%' || f.keyword || '%')
      )
    )
),
filtered as (
  select s.*
  from scored s
  cross join f
  where
    -- 完成：全部发货且已收齐；两选项都选或都不选视为不过滤
    (f.want_completed = f.want_incomplete
      or (s.fulfillment_status = 'fully_shipped' and s.outstanding <= 0) = f.want_completed)
    -- 尾款：已收齐 outstanding = 0
    and (f.balance_want_settled = f.balance_want_unsettled
         or (s.outstanding = 0) = f.balance_want_settled)
    -- 结算：订单全部明细行都已结算
    and (f.settlement_want_settled = f.settlement_want_unsettled
         or (
           exists (select 1 from public.business_order_items i where i.order_id = s.id)
           and not exists (
             select 1 from public.business_order_items i
             where i.order_id = s.id
               and not exists (
                 select 1 from public.finance_business_order_item_settlements st
                 where st.business_order_item_id = i.id
               )
           )
         ) = f.settlement_want_settled)
    -- 提成结清：订单全部明细行都已 confirmed
    and (f.clearance_want_cleared = f.clearance_want_uncleared
         or (
           exists (select 1 from public.business_order_items i where i.order_id = s.id)
           and not exists (
             select 1 from public.business_order_items i
             where i.order_id = s.id
               and not exists (
                 select 1 from public.finance_business_order_item_commission_clearances cc
                 where cc.business_order_item_id = i.id and cc.status = 'confirmed'
               )
           )
         ) = f.clearance_want_cleared)
),
limited as (
  -- 展示上限 500 单，与 BUSINESS_DAILY_LEDGER_LIMIT 保持一致
  select *
  from filtered
  order by order_date desc, created_at desc, id desc
  limit 500
),
counted as (
  select count(*)::int as total_count from limited
),
page_params as (
  -- 页码收敛到 [1, 总页数]，与页面把越界 page 夹到末页的行为一致
  select
    c.total_count,
    least(
      greatest(coalesce(p_page, 1), 1),
      greatest(
        ceil(c.total_count::numeric
          / least(greatest(coalesce(p_page_size, 50), 1), 200)),
        1
      )
    )::int as page,
    least(greatest(coalesce(p_page_size, 50), 1), 200) as page_size
  from counted c
)
select jsonb_build_object(
  'totalCount', (select total_count from page_params),
  'page', (select page from page_params),
  'pageSize', (select page_size from page_params),
  'orderIds', coalesce(
    (
      select jsonb_agg(page.id)
      from (
        select id
        from limited
        order by order_date desc, created_at desc, id desc
        offset ((select page from page_params) - 1) * (select page_size from page_params)
        limit (select page_size from page_params)
      ) page
    ),
    '[]'::jsonb
  ),
  'currencies', coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'currency', t.currency,
          'receivable', t.receivable,
          'productReceived', t.product_received,
          'shippingReceived', t.shipping_received,
          'salesTotal', t.sales_total,
          'outstanding', t.outstanding
        )
        order by t.currency
      )
      from (
        select
          currency,
          sum(receivable) as receivable,
          sum(product_received) as product_received,
          sum(shipping_received) as shipping_received,
          sum(sales_total) as sales_total,
          sum(outstanding) as outstanding
        from limited
        group by currency
      ) t
    ),
    '[]'::jsonb
  )
);
$function$;

create or replace function public.get_business_daily_order_ledger_v2(
  p_date_from date default null,
  p_date_to date default null,
  p_shipping_from date default null,
  p_shipping_to date default null,
  p_shops uuid[] default '{}'::uuid[],
  p_shop_groups uuid[] default '{}'::uuid[],
  p_salespeople uuid[] default '{}'::uuid[],
  p_record_statuses text[] default '{}'::text[],
  p_payments text[] default '{}'::text[],
  p_customer_bindings text[] default '{}'::text[],
  p_fulfillments text[] default '{}'::text[],
  p_completions text[] default '{}'::text[],
  p_balance_statuses text[] default '{}'::text[],
  p_settlement_statuses text[] default '{}'::text[],
  p_commission_statuses text[] default '{}'::text[],
  p_categories text[] default '{}'::text[],
  p_marked_only boolean default false,
  p_keyword text default null,
  p_page integer default 1,
  p_page_size integer default 50
)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
with viewer as (
  select p.id, p.status::text as status, p.role::text as role
  from public.profiles p
  where p.id = (select auth.uid())
),
f as (
  select
    coalesce(p_shops, '{}'::uuid[]) as shops,
    coalesce(p_shop_groups, '{}'::uuid[]) as shop_groups,
    coalesce(p_salespeople, '{}'::uuid[]) as salespeople,
    coalesce(p_record_statuses, '{}'::text[]) as record_statuses,
    coalesce(p_payments, '{}'::text[]) as payments,
    coalesce(p_customer_bindings, '{}'::text[]) as customer_bindings,
    coalesce(p_fulfillments, '{}'::text[]) as fulfillments,
    coalesce(p_completions, '{}'::text[]) as completions,
    coalesce(p_balance_statuses, '{}'::text[]) as balance_statuses,
    coalesce(p_settlement_statuses, '{}'::text[]) as settlement_statuses,
    coalesce(p_commission_statuses, '{}'::text[]) as commission_statuses,
    coalesce(p_categories, '{}'::text[]) as categories,
    coalesce(p_marked_only, false) as marked_only,
    nullif(btrim(coalesce(p_keyword, '')), '') as keyword,
    -- 「完成」基础条件下推：旧查询只在唯一勾选「已完成」时加 fulfillment_status='fully_shipped'
    (coalesce(array_length(p_completions, 1), 0) = 1
      and (coalesce(p_completions, '{}'::text[]))[1] = 'completed') as only_completed,
    ('completed' = any(coalesce(p_completions, '{}'::text[]))) as want_completed,
    ('incomplete' = any(coalesce(p_completions, '{}'::text[]))) as want_incomplete,
    ('settled' = any(coalesce(p_balance_statuses, '{}'::text[]))) as balance_want_settled,
    ('unsettled' = any(coalesce(p_balance_statuses, '{}'::text[]))) as balance_want_unsettled,
    ('settled' = any(coalesce(p_settlement_statuses, '{}'::text[]))) as settlement_want_settled,
    ('unsettled' = any(coalesce(p_settlement_statuses, '{}'::text[]))) as settlement_want_unsettled,
    ('cleared' = any(coalesce(p_commission_statuses, '{}'::text[]))) as clearance_want_cleared,
    ('uncleared' = any(coalesce(p_commission_statuses, '{}'::text[]))) as clearance_want_uncleared,
    ('bound' = any(coalesce(p_customer_bindings, '{}'::text[]))) as want_bound,
    ('unbound' = any(coalesce(p_customer_bindings, '{}'::text[]))) as want_unbound
),
scored as (
  select
    bo.id,
    bo.order_date,
    bo.created_at,
    bo.currency::text as currency,
    bo.fulfillment_status as fulfillment_status,
    bo.total_amount as receivable,
    round(
      coalesce(bo.total_product_received_amount, bo.items_subtotal) + pay.item_alloc,
      4
    ) as product_received,
    round(
      coalesce(bo.total_shipping_received_amount, bo.shipping_fee) + pay.shipping_alloc,
      4
    ) as shipping_received,
    round(
      coalesce(bo.total_sales_amount, bo.total_amount) + pay.item_alloc + pay.shipping_alloc,
      4
    ) as sales_total,
    greatest(
      bo.total_amount - coalesce(bo.total_sales_amount, 0) - pay.total_alloc,
      0
    ) as outstanding
  from public.business_orders bo
  cross join viewer v
  cross join f
  left join public.customers c on c.id = bo.customer_id
  left join lateral (
    select
      coalesce(sum(a.amount) filter (
        where a.allocation_target = 'item' and a.order_item_id is not null
      ), 0) as item_alloc,
      coalesce(sum(a.amount) filter (
        where a.allocation_target = 'shipping'
      ), 0) as shipping_alloc,
      coalesce(sum(a.amount), 0) as total_alloc
    from public.business_order_payment_allocations a
    join public.business_customer_transfers t on t.id = a.transfer_id
    where a.order_id = bo.id
      and a.voided_at is null
      and t.voided_at is null
  ) pay on true
  where v.status = 'approved'
    and (
      v.role in ('admin', 'finance')
      or bo.salesperson_id = v.id
      or public.is_my_subordinate(bo.salesperson_id)
      or c.created_by = v.id
      or public.is_my_subordinate(c.created_by)
      or (v.role in ('sales', 'supervisor') and public.is_customer_collaborator(c.id))
    )
    and (p_date_from is null or bo.order_date >= p_date_from)
    and (p_date_to is null or bo.order_date <= p_date_to)
    -- 发货日期：登记日期与有效发货批次取并集，任一日期落在区间内即命中。
    and (
      (p_shipping_from is null and p_shipping_to is null)
      or exists (
        select 1
        from (
          select bo.daily_shipping_date as shipping_date
          where bo.daily_shipping_date is not null
          union
          select (s.shipped_at at time zone 'Asia/Shanghai')::date as shipping_date
          from public.business_order_shipments s
          where s.order_id = bo.id
            and s.voided_at is null
        ) d
        where (p_shipping_from is null or d.shipping_date >= p_shipping_from)
          and (p_shipping_to is null or d.shipping_date <= p_shipping_to)
      )
    )
    and (array_length(f.shops, 1) is null or bo.shop_id = any(f.shops))
    and (array_length(f.shop_groups, 1) is null or bo.shop_group_id = any(f.shop_groups))
    and (array_length(f.salespeople, 1) is null or bo.salesperson_id = any(f.salespeople))
    -- 记录状态：正常（含特殊关闭）/ 仅特殊关闭 / 仅已作废，多选取并集
    and (
      array_length(f.record_statuses, 1) is null
      or (('active' = any(f.record_statuses)) and ('voided' = any(f.record_statuses)))
      or (('active' = any(f.record_statuses)) and bo.voided_at is null)
      or (('special_closed' = any(f.record_statuses)) and ('voided' = any(f.record_statuses))
          and not ('active' = any(f.record_statuses))
          and (bo.closed_at is not null or bo.voided_at is not null))
      or (('special_closed' = any(f.record_statuses)) and not ('active' = any(f.record_statuses))
          and not ('voided' = any(f.record_statuses))
          and bo.voided_at is null and bo.closed_at is not null)
      or (not ('active' = any(f.record_statuses))
          and not ('special_closed' = any(f.record_statuses))
          and bo.voided_at is not null)
    )
    and (array_length(f.payments, 1) is null
         or bo.daily_payment_category::text = any(f.payments))
    and (
      f.want_bound = f.want_unbound
      or (f.want_bound and bo.customer_id is not null)
      or (f.want_unbound and bo.customer_id is null)
    )
    and (array_length(f.fulfillments, 1) is null
         or bo.fulfillment_status = any(f.fulfillments))
    and (not f.only_completed or bo.fulfillment_status = 'fully_shipped')
    and (array_length(f.categories, 1) is null
         or exists (
           select 1 from public.business_order_items i
           where i.order_id = bo.id
             and i.daily_shipping_category::text = any(f.categories)
         ))
    and (not f.marked_only
         or exists (
           select 1 from public.business_order_marks m
           where m.order_id = bo.id and m.user_id = v.id
         ))
    and (
      f.keyword is null
      or bo.order_number ilike '%' || f.keyword || '%'
      or bo.external_order_number ilike '%' || f.keyword || '%'
      or bo.daily_shipping_number ilike '%' || f.keyword || '%'
      or bo.payment_account ilike '%' || f.keyword || '%'
      or bo.tracking_number ilike '%' || f.keyword || '%'
      or exists (
        select 1 from public.business_order_items i
        where i.order_id = bo.id
          and (i.name_snapshot ilike '%' || f.keyword || '%'
               or i.sku_snapshot ilike '%' || f.keyword || '%')
      )
    )
),
filtered as (
  select s.*
  from scored s
  cross join f
  where
    -- 完成：全部发货且已收齐；两选项都选或都不选视为不过滤
    (f.want_completed = f.want_incomplete
      or (s.fulfillment_status = 'fully_shipped' and s.outstanding <= 0) = f.want_completed)
    -- 尾款：已收齐 outstanding = 0
    and (f.balance_want_settled = f.balance_want_unsettled
         or (s.outstanding = 0) = f.balance_want_settled)
    -- 结算：订单全部明细行都已结算
    and (f.settlement_want_settled = f.settlement_want_unsettled
         or (
           exists (select 1 from public.business_order_items i where i.order_id = s.id)
           and not exists (
             select 1 from public.business_order_items i
             where i.order_id = s.id
               and not exists (
                 select 1 from public.finance_business_order_item_settlements st
                 where st.business_order_item_id = i.id
               )
           )
         ) = f.settlement_want_settled)
    -- 提成结清：订单全部明细行都已 confirmed
    and (f.clearance_want_cleared = f.clearance_want_uncleared
         or (
           exists (select 1 from public.business_order_items i where i.order_id = s.id)
           and not exists (
             select 1 from public.business_order_items i
             where i.order_id = s.id
               and not exists (
                 select 1 from public.finance_business_order_item_commission_clearances cc
                 where cc.business_order_item_id = i.id and cc.status = 'confirmed'
               )
           )
         ) = f.clearance_want_cleared)
),
limited as (
  -- 展示上限 500 单，与 BUSINESS_DAILY_LEDGER_LIMIT 保持一致
  select *
  from filtered
  order by order_date desc, created_at desc, id desc
  limit 500
),
counted as (
  select count(*)::int as total_count from limited
),
page_params as (
  -- 页码收敛到 [1, 总页数]，与页面把越界 page 夹到末页的行为一致
  select
    c.total_count,
    least(
      greatest(coalesce(p_page, 1), 1),
      greatest(
        ceil(c.total_count::numeric
          / least(greatest(coalesce(p_page_size, 50), 1), 200)),
        1
      )
    )::int as page,
    least(greatest(coalesce(p_page_size, 50), 1), 200) as page_size
  from counted c
)
select jsonb_build_object(
  'totalCount', (select total_count from page_params),
  'page', (select page from page_params),
  'pageSize', (select page_size from page_params),
  'orderIds', coalesce(
    (
      select jsonb_agg(page.id)
      from (
        select id
        from limited
        order by order_date desc, created_at desc, id desc
        offset ((select page from page_params) - 1) * (select page_size from page_params)
        limit (select page_size from page_params)
      ) page
    ),
    '[]'::jsonb
  ),
  'currencies', coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'currency', t.currency,
          'receivable', t.receivable,
          'productReceived', t.product_received,
          'shippingReceived', t.shipping_received,
          'salesTotal', t.sales_total,
          'outstanding', t.outstanding
        )
        order by t.currency
      )
      from (
        select
          currency,
          sum(receivable) as receivable,
          sum(product_received) as product_received,
          sum(shipping_received) as shipping_received,
          sum(sales_total) as sales_total,
          sum(outstanding) as outstanding
        from limited
        group by currency
      ) t
    ),
    '[]'::jsonb
  )
);
$function$;

-- ---------------------------------------------------------------------------
-- 4. 旧日报工作流 / 明细 SELECT RLS：纳入共同跟进人
-- ---------------------------------------------------------------------------
drop policy if exists "daily_order_workflows_select" on public.finance_daily_order_workflows;
create policy "daily_order_workflows_select" on public.finance_daily_order_workflows
  for select to authenticated using (
    public.is_approved_user()
    and (
      public.is_finance_or_admin()
      or salesperson_id = (select auth.uid())
      or public.is_my_subordinate(salesperson_id)
      or exists (
        select 1 from public.customers c
        where c.id = finance_daily_order_workflows.customer_id
          and (
            c.created_by = (select auth.uid())
            or public.is_my_subordinate(c.created_by)
            or public.is_customer_collaborator(c.id)
          )
      )
    )
  );

drop policy if exists "daily_orders_select" on public.finance_daily_orders;
create policy "daily_orders_select" on public.finance_daily_orders
  for select to authenticated using (
    public.is_approved_user()
    and (
      public.is_finance_or_admin()
      or salesperson_id = (select auth.uid())
      or public.is_my_subordinate(salesperson_id)
      or exists (
        select 1
        from public.finance_daily_order_workflows wf
        join public.customers c on c.id = wf.customer_id
        where wf.id = finance_daily_orders.workflow_id
          and (
            c.created_by = (select auth.uid())
            or public.is_my_subordinate(c.created_by)
            or public.is_customer_collaborator(c.id)
          )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 5. 函数权限（遵循项目约定：先 revoke all，再仅授 authenticated）
-- ---------------------------------------------------------------------------
revoke all on function public.can_access_business_customer(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.can_access_business_customer(uuid) to authenticated;

revoke all on function public.can_manage_business_customer(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.can_manage_business_customer(uuid) to authenticated;

revoke all on function public.bind_workflow_customer(uuid, integer, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.bind_workflow_customer(uuid, integer, uuid) to authenticated;

revoke all on function public.create_business_order(
  uuid, date, business_fulfillment_type, currency_code, numeric, numeric,
  text, text, jsonb
) from public, anon, authenticated, service_role;
grant execute on function public.create_business_order(
  uuid, date, business_fulfillment_type, currency_code, numeric, numeric,
  text, text, jsonb
) to authenticated;

revoke all on function public.update_business_order(
  uuid, integer, uuid, date, business_fulfillment_type, currency_code,
  numeric, numeric, text, text, jsonb, text
) from public, anon, authenticated, service_role;
grant execute on function public.update_business_order(
  uuid, integer, uuid, date, business_fulfillment_type, currency_code,
  numeric, numeric, text, text, jsonb, text
) to authenticated;

revoke all on function public.set_business_order_customer(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.set_business_order_customer(uuid, uuid) to authenticated;

revoke all on function public.get_business_daily_order_ledger(
  date, date, uuid[], uuid[], uuid[], text[], text[], text[], text[], text[],
  text[], text[], text[], text[], boolean, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.get_business_daily_order_ledger(
  date, date, uuid[], uuid[], uuid[], text[], text[], text[], text[], text[],
  text[], text[], text[], text[], boolean, text, integer, integer
) to authenticated;

revoke all on function public.get_business_daily_order_ledger_v2(
  date, date, date, date, uuid[], uuid[], uuid[], text[], text[], text[],
  text[], text[], text[], text[], text[], text[], boolean, text, integer, integer
) from public, anon, authenticated, service_role;
grant execute on function public.get_business_daily_order_ledger_v2(
  date, date, date, date, uuid[], uuid[], uuid[], text[], text[], text[],
  text[], text[], text[], text[], text[], text[], boolean, text, integer, integer
) to authenticated;

commit;
