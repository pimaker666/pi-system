-- 0181 物流看板：快递单轨迹与订单/客户关联
--
-- 背景：跨境包裹的头程轨迹只在货代系统里，订单表虽然记了 tracking_number，
-- 但无法回答「这批货现在到哪了、给谁发的、有没有停住」。
-- 方案：
--   1. 新增 public.shipment_tracks，一票（一个运单号）一行，保存货代返回的
--      汇总状态与全程轨迹（jsonb）、末端手工备注与签收标记。
--   2. 录入时按规范化后的单号回查 business_order_shipments，自动绑定订单，
--      并从订单的客户快照里带出客户名与标签色。
--   3. 写入全部走 security definer RPC，表只给 authenticated 开放 select。
--   4. 可见范围：业务员看本人创建的运单及本人可见订单关联的运单；主管额外
--      包含递归下属；管理员、财务看全部。写入（备注、签收、改关联、删除）与
--      可见范围一致；security definer RPC 内部必须自行校验，不能依赖 RLS。
-- 幂等：create ... if not exists / create or replace，可重复执行。

begin;

create table if not exists public.shipment_tracks (
  id                  uuid primary key default uuid_generate_v4(),
  tracking_number     text not null,
  carrier             text,
  forwarder_ref       text,
  destination_country text,
  pieces              integer,
  recipient           text,
  latest_status       text,
  latest_event_at     timestamptz,
  events              jsonb not null default '[]'::jsonb,
  local_note          text,
  local_status        text not null default '',
  order_id            uuid references public.business_orders(id) on delete set null,
  customer_id         uuid references public.customers(id) on delete set null,
  customer_name       text,
  customer_tag_color  text,
  link_source         text not null default 'auto',
  last_fetched_at     timestamptz,
  fetch_error         text,
  created_by          uuid references public.profiles(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint shipment_tracks_tracking_number_key unique (tracking_number),
  constraint shipment_tracks_pieces_check
    check (pieces is null or (pieces > 0 and pieces <= 100000)),
  constraint shipment_tracks_local_note_check
    check (local_note is null or char_length(local_note) <= 1000),
  constraint shipment_tracks_local_status_check
    check (local_status in ('', 'delivered')),
  constraint shipment_tracks_link_source_check
    check (link_source in ('auto', 'manual')),
  constraint shipment_tracks_fetch_error_check
    check (fetch_error is null or char_length(fetch_error) <= 500)
);

create index if not exists idx_shipment_tracks_created_at
  on public.shipment_tracks (created_at desc);
create index if not exists idx_shipment_tracks_order
  on public.shipment_tracks (order_id);
create index if not exists idx_shipment_tracks_latest_event_at
  on public.shipment_tracks (latest_event_at);
create index if not exists idx_shipment_tracks_created_by
  on public.shipment_tracks (created_by);

comment on table public.shipment_tracks is
  '物流看板：一票一行，保存货代轨迹、末端备注与订单/客户关联';
comment on column public.shipment_tracks.events is
  '货代轨迹快照，元素形如 {"date":"2026-11-24 18:10:11","loc":"广州","text":"货物离开操作中心"}';
comment on column public.shipment_tracks.local_status is
  '末端签收标记，空串表示按货代状态自动判断';

-- ---------------------------------------------------------------------------
-- 读取权限：只有通过审核的员工能看到物流看板
-- ---------------------------------------------------------------------------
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
  );
$$;
revoke all on function public.is_approved_user()
  from public, anon, authenticated, service_role;
grant execute on function public.is_approved_user() to authenticated;

-- 单票可见性：已关联订单的运单跟随订单可见范围；未关联的按创建人及主管下属。
-- 管理员/财务始终可见。RPC 为 security definer，必须显式调用本函数校验。
create or replace function public.shipment_track_visible(
  p_created_by uuid,
  p_order_id uuid
)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1
    from public.profiles me
    where me.id = (select auth.uid())
      and me.status::text = 'approved'
      and me.role::text in ('sales', 'supervisor', 'admin', 'finance')
      and (
        me.role::text in ('admin', 'finance')
        or (
          p_order_id is not null
          and public.can_view_business_order(p_order_id)
        )
        or (
          -- 未关联订单的运单按创建人归属；一旦关联订单，可见范围跟随订单，
          -- 避免录入他人单号后把别人的客户信息留在自己名下。
          p_order_id is null
          and (
            p_created_by = me.id
            or (
              me.role::text = 'supervisor'
              and public.is_my_subordinate(p_created_by)
            )
          )
        )
      )
  );
$$;
revoke all on function public.shipment_track_visible(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.shipment_track_visible(uuid, uuid) to authenticated;

alter table public.shipment_tracks enable row level security;

revoke all on table public.shipment_tracks from public, anon, authenticated;
grant select on table public.shipment_tracks to authenticated;
-- 定时抓取使用 service_role 直接更新轨迹字段（不经过用户会话）。
grant select, update on table public.shipment_tracks to service_role;

drop policy if exists shipment_tracks_select on public.shipment_tracks;
create policy shipment_tracks_select on public.shipment_tracks
  for select to authenticated
  using (public.shipment_track_visible(created_by, order_id));

-- ---------------------------------------------------------------------------
-- 按单号回查订单，写入订单/客户关联（只在本模块内部调用）
-- ---------------------------------------------------------------------------
create or replace function public.relink_shipment_track(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_no text;
  v_order_id uuid;
  v_customer_id uuid;
  v_snapshot jsonb;
  v_name text;
  v_tag text;
  v_link_source text;
begin
  select tracking_number, link_source into v_no, v_link_source
  from public.shipment_tracks
  where id = p_id;

  -- 手动关联的票不参与自动匹配，避免被后台重关联覆盖
  if v_no is null or v_link_source = 'manual' then
    return;
  end if;

  select s.order_id into v_order_id
  from public.business_order_shipments s
  where s.voided_at is null
    and upper(regexp_replace(coalesce(s.tracking_number, ''), '[\s-]', '', 'g')) = v_no
  order by s.shipped_at desc
  limit 1;

  if v_order_id is null then
    update public.shipment_tracks
    set order_id = null, customer_id = null, customer_name = null, customer_tag_color = null
    where id = p_id;
    return;
  end if;

  -- 用户录入单号时不把其无权查看的订单客户信息带进看板；
  -- 定时任务 / service_role 没有 auth.uid()，仍可为全量运单补关联。
  if v_uid is not null and not public.can_view_business_order(v_order_id) then
    return;
  end if;

  select bo.customer_id, bo.customer_snapshot
  into v_customer_id, v_snapshot
  from public.business_orders bo
  where bo.id = v_order_id;

  v_name := left(coalesce(
    nullif(btrim(v_snapshot ->> 'name'), ''),
    nullif(btrim(v_snapshot ->> 'company'), '')
  ), 300);
  v_tag := v_snapshot ->> 'tag_color';

  -- 关联字段不是用户编辑内容，不动 updated_at，避免冲掉备注编辑的乐观锁版本
  update public.shipment_tracks
  set
    order_id = v_order_id,
    customer_id = v_customer_id,
    customer_name = v_name,
    customer_tag_color = v_tag
  where id = p_id
    and (order_id is distinct from v_order_id
      or customer_id is distinct from v_customer_id
      or customer_name is distinct from v_name
      or customer_tag_color is distinct from v_tag);
end;
$$;
revoke all on function public.relink_shipment_track(uuid)
  from public, anon, authenticated, service_role;

-- 全量重试关联：订单后补发货记录后，刷新时让已有物流单自动挂上订单
create or replace function public.relink_shipment_tracks()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row record;
  v_count integer := 0;
begin
  for v_row in select id from public.shipment_tracks loop
    perform public.relink_shipment_track(v_row.id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.relink_shipment_tracks()
  from public, anon, authenticated, service_role;
-- 全量重关联会修改所有运单，仅允许服务端定时任务使用；普通用户刷新走
-- pollShipmentTracks 的 service_role 通道，不直接调用本函数。
grant execute on function public.relink_shipment_tracks() to service_role;

-- ---------------------------------------------------------------------------
-- 手动关联订单；p_order_id 为 null 表示取消手动关联、恢复自动匹配
-- ---------------------------------------------------------------------------
create or replace function public.set_shipment_track_order(
  p_id uuid,
  p_order_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_customer_id uuid;
  v_snapshot jsonb;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found
     or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Approved business role required';
  end if;

  if not exists (
    select 1
    from public.shipment_tracks
    where id = p_id
      and public.shipment_track_visible(created_by, order_id)
  ) then
    raise exception 'Shipment track does not exist' using errcode = 'P0002';
  end if;

  if p_order_id is null then
    update public.shipment_tracks
    set
      order_id = null,
      customer_id = null,
      customer_name = null,
      customer_tag_color = null,
      link_source = 'auto'
    where id = p_id;
    perform public.relink_shipment_track(p_id);
    return;
  end if;

  select bo.customer_id, bo.customer_snapshot
  into v_customer_id, v_snapshot
  from public.business_orders bo
  where bo.id = p_order_id
    and public.can_view_business_order(bo.id);

  if not found then
    raise exception 'Business order does not exist' using errcode = 'P0002';
  end if;

  update public.shipment_tracks
  set
    order_id = p_order_id,
    customer_id = v_customer_id,
    customer_name = left(coalesce(
      nullif(btrim(v_snapshot ->> 'name'), ''),
      nullif(btrim(v_snapshot ->> 'company'), '')
    ), 300),
    customer_tag_color = v_snapshot ->> 'tag_color',
    link_source = 'manual'
  where id = p_id;
end;
$$;
revoke all on function public.set_shipment_track_order(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.set_shipment_track_order(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 录入单号（重复单号视为存在，可选追加备注）
-- ---------------------------------------------------------------------------
create or replace function public.upsert_shipment_track(
  p_tracking_number text,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_no text;
  v_id uuid;
  v_existing public.shipment_tracks%rowtype;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found
     or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Approved business role required';
  end if;

  v_no := upper(regexp_replace(coalesce(p_tracking_number, ''), '[\s-]', '', 'g'));
  if v_no = '' then
    raise exception 'Tracking number is required';
  end if;
  if char_length(v_no) > 64 then
    raise exception 'Tracking number is too long';
  end if;
  if char_length(coalesce(p_note, '')) > 1000 then
    raise exception 'Note is too long';
  end if;

  -- 同一单号串行处理，避免并发录入时把他人运单当成新增或覆盖备注。
  perform pg_advisory_xact_lock(hashtext(v_no));

  select * into v_existing
  from public.shipment_tracks
  where tracking_number = v_no;

  if found then
    if not public.shipment_track_visible(v_existing.created_by, v_existing.order_id) then
      raise exception '该运单号已存在，且不在你的可见范围' using errcode = '42501';
    end if;

    if nullif(btrim(coalesce(p_note, '')), '') is not null then
      update public.shipment_tracks
      set local_note = btrim(p_note), updated_at = now()
      where id = v_existing.id;
    end if;

    perform public.relink_shipment_track(v_existing.id);
    return v_existing.id;
  end if;

  insert into public.shipment_tracks (tracking_number, local_note, created_by)
  values (v_no, nullif(btrim(coalesce(p_note, '')), ''), v_uid)
  returning id into v_id;

  perform public.relink_shipment_track(v_id);
  return v_id;
end;
$$;
revoke all on function public.upsert_shipment_track(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.upsert_shipment_track(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 改末端备注 / 签收标记（null 表示该字段不变）
-- p_expected_updated_at 为乐观锁版本：传入页面加载时的 updated_at，
-- 若已被他人修改则抛 40001，避免互相覆盖备注或把签收状态改回去。
-- ---------------------------------------------------------------------------
drop function if exists public.update_shipment_track(uuid, text, text);

create or replace function public.update_shipment_track(
  p_id uuid,
  p_local_note text,
  p_local_status text,
  p_expected_updated_at timestamptz default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found
     or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Approved business role required';
  end if;

  if not exists (
    select 1
    from public.shipment_tracks
    where id = p_id
      and public.shipment_track_visible(created_by, order_id)
  ) then
    raise exception 'Shipment track does not exist' using errcode = 'P0002';
  end if;

  if p_local_status is not null and p_local_status not in ('', 'delivered') then
    raise exception 'Invalid local status';
  end if;
  if p_local_note is not null and char_length(p_local_note) > 1000 then
    raise exception 'Note is too long';
  end if;

  update public.shipment_tracks
  set
    local_note = case
      when p_local_note is null then local_note
      else nullif(btrim(p_local_note), '')
    end,
    local_status = coalesce(p_local_status, local_status),
    updated_at = now()
  where id = p_id
    and (p_expected_updated_at is null or updated_at = p_expected_updated_at);

  if not found then
    if exists (select 1 from public.shipment_tracks where id = p_id) then
      raise exception 'Shipment track was modified by someone else' using errcode = '40001';
    end if;
    raise exception 'Shipment track does not exist' using errcode = 'P0002';
  end if;
end;
$$;
revoke all on function public.update_shipment_track(uuid, text, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.update_shipment_track(uuid, text, text, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- 删除一票
-- ---------------------------------------------------------------------------
create or replace function public.delete_shipment_track(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found
     or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Approved business role required';
  end if;

  delete from public.shipment_tracks
  where id = p_id
    and public.shipment_track_visible(created_by, order_id);

  if not found then
    raise exception 'Shipment track does not exist' using errcode = 'P0002';
  end if;
end;
$$;
revoke all on function public.delete_shipment_track(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.delete_shipment_track(uuid) to authenticated;

commit;
