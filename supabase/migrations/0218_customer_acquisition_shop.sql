-- 客户获客渠道引用每日订单店铺；无需同步维护第二份渠道目录。
begin;
-- 避免繁忙时一直等待客户表的 DDL 锁；超时会回滚整次迁移，稍后可重试。
set local lock_timeout = '5s';

alter table public.customers
  add column if not exists acquisition_shop_id uuid
    references public.finance_daily_order_shops(id) on delete set null;

create index if not exists customers_acquisition_shop_id_idx
  on public.customers (acquisition_shop_id)
  where acquisition_shop_id is not null;

-- 单独提供窄字典，不改变财务店铺表及关联业务员、订单的 RLS。
create or replace function public.list_customer_acquisition_shops()
returns table (id uuid, name text, group_id uuid, group_name text, is_active boolean)
language sql stable security definer
set search_path = ''
as $$
  select s.id, s.name, g.id, g.name, s.is_active and s.deleted_at is null
  from public.finance_daily_order_shops s
  left join public.finance_daily_order_shop_groups g on g.id = s.group_id
  where (select public.is_approved_user())
  order by g.name nulls last, s.name, s.id;
$$;

revoke all on function public.list_customer_acquisition_shops()
  from public, anon, authenticated, service_role;
grant execute on function public.list_customer_acquisition_shops() to authenticated;

-- 审批请求可以由 RPC 直接创建，因此在数据库校验提交时的渠道。
create or replace function public.guard_customer_acquisition_shop_request()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_shop_id text := nullif(new.payload->>'acquisition_shop_id', '');
begin
  if v_shop_id is null then return new; end if;

  perform 1 from public.finance_daily_order_shops s
  where s.id = v_shop_id::uuid and s.is_active and s.deleted_at is null
  for share;
  if not found then
    raise exception '所选获客渠道已停用或不存在，请重新选择';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_customer_acquisition_shop_request()
  from public, anon, authenticated, service_role;

drop trigger if exists customer_acquisition_shop_request on public.approval_requests;
create trigger customer_acquisition_shop_request
  before insert on public.approval_requests
  for each row when (new.action_key = 'customer.create_duplicate' and new.entity_type = 'customer_creation')
  execute function public.guard_customer_acquisition_shop_request();

-- 审批引擎已设置局部请求 ID。只在该请求确实创建了对应客户时带入渠道，
-- 不修改「通过并加入共同跟进」或其他客户审批的行为。
create or replace function public.set_customer_acquisition_shop()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_request_id text;
  v_approved_shop text;
  v_is_active boolean;
begin
  if tg_op = 'UPDATE' then
    if new.acquisition_shop_id is not distinct from old.acquisition_shop_id then
      return new;
    end if;
  elsif new.acquisition_shop_id is null then
    v_request_id := nullif(current_setting('app.approval_request_id', true), '');
    if v_request_id is not null then
      select nullif(r.payload->>'acquisition_shop_id', '') into v_approved_shop
      from public.approval_requests r
      where r.id = v_request_id::uuid
        and r.entity_type = 'customer_creation'
        and r.entity_id = new.id
        and r.requested_by = new.created_by
        and r.action_key = 'customer.create_duplicate'
        and r.status in ('approved', 'apply_failed');
      new.acquisition_shop_id := v_approved_shop::uuid;
    end if;
  end if;

  if new.acquisition_shop_id is null then
    return new;
  end if;

  select s.is_active and s.deleted_at is null into v_is_active
  from public.finance_daily_order_shops s
  where s.id = new.acquisition_shop_id
  for share;

  if v_approved_shop is not null then
    -- 等待审批时店铺停用仍保留已提交的渠道；删除则不阻塞客户获批。
    if not found then
      new.acquisition_shop_id := null;
    end if;
  elsif v_is_active is distinct from true then
    raise exception '所选获客渠道已停用或不存在，请重新选择';
  end if;
  return new;
end;
$$;

revoke all on function public.set_customer_acquisition_shop()
  from public, anon, authenticated, service_role;

drop trigger if exists customers_acquisition_shop_write on public.customers;
create trigger customers_acquisition_shop_write
  before insert or update of acquisition_shop_id on public.customers
  for each row execute function public.set_customer_acquisition_shop();

notify pgrst, 'reload schema';
commit;
