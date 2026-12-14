-- 0184 物流看板：归属业务与转派
--
-- 背景：0181 用 created_by 表示「谁录入」，但实际业务里运单可能由助理录入、
-- 后续转给跟单业务负责。仅靠创建人无法表达「这票归谁」，也无法转派。
-- 方案：
--   1. 新增 owner_id（归属业务），默认录入人；历史数据回填为 created_by。
--   2. 未关联订单的运单，可见范围从创建人改为归属业务（owner 为空时回退
--      创建人）；已关联订单仍然跟随订单可见范围。RPC 的写入校验同步调整。
--   3. 新增 set_shipment_track_owner：主管/管理员可把运单转派给已审核的
--      业务账号；主管只能转给本人或下属，管理员不限。
-- 幂等：add column if not exists / create or replace / drop policy if exists。

begin;

alter table public.shipment_tracks
  add column if not exists owner_id uuid
    references public.profiles(id) on delete set null;

update public.shipment_tracks
set owner_id = created_by
where owner_id is null
  and created_by is not null;

create index if not exists idx_shipment_tracks_owner_id
  on public.shipment_tracks (owner_id);

comment on column public.shipment_tracks.owner_id is
  '归属业务：运单负责人，默认录入人；转派后由新负责人跟进';

-- ---------------------------------------------------------------------------
-- 读取权限：未关联订单时按归属业务（缺失则回退创建人）
-- ---------------------------------------------------------------------------
drop policy if exists shipment_tracks_select on public.shipment_tracks;
create policy shipment_tracks_select on public.shipment_tracks
  for select to authenticated
  using (
    public.shipment_track_visible(
      coalesce(owner_id, created_by),
      order_id
    )
  );

drop policy if exists shipment_track_images_select on public.shipment_track_images;
create policy shipment_track_images_select on public.shipment_track_images
  for select to authenticated
  using (
    exists (
      select 1
      from public.shipment_tracks t
      where t.id = track_id
        and public.shipment_track_visible(
          coalesce(t.owner_id, t.created_by),
          t.order_id
        )
    )
  );

drop policy if exists "shipment_label_images_select" on storage.objects;
create policy "shipment_label_images_select" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'shipment-label-images'
    and (
      -- 上传者始终能读取自己目录下的图片：录入失败重试时用于判断对象是否已存在。
      (storage.foldername(name))[1] = (select auth.uid())::text
      or exists (
        select 1
        from public.shipment_track_images i
        join public.shipment_tracks t on t.id = i.track_id
        where i.storage_path = storage.objects.name
          and public.shipment_track_visible(
            coalesce(t.owner_id, t.created_by),
            t.order_id
          )
      )
    )
  );

-- ---------------------------------------------------------------------------
-- 绑定原图：可见性改用归属业务
-- ---------------------------------------------------------------------------
create or replace function public.attach_shipment_track_image(
  p_track_id uuid,
  p_storage_path text,
  p_file_name text,
  p_mime_type text,
  p_size_bytes bigint
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_image_id uuid;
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
    where id = p_track_id
      and public.shipment_track_visible(
        coalesce(owner_id, created_by),
        order_id
      )
  ) then
    raise exception 'Shipment track does not exist' using errcode = 'P0002';
  end if;

  if p_storage_path is null
     or p_storage_path !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpe?g|png|webp)$'
     or split_part(p_storage_path, '/', 1) <> v_uid::text then
    raise exception 'Invalid label image path';
  end if;

  if p_mime_type is not null
     and p_mime_type not in ('image/jpeg', 'image/png', 'image/webp') then
    raise exception 'Invalid label image type';
  end if;
  if p_size_bytes is not null
     and (p_size_bytes <= 0 or p_size_bytes > 20971520) then
    raise exception 'Invalid label image size';
  end if;

  insert into public.shipment_track_images (
    track_id, storage_path, file_name, mime_type, size_bytes, created_by
  ) values (
    p_track_id,
    p_storage_path,
    nullif(left(btrim(coalesce(p_file_name, '')), 255), ''),
    p_mime_type,
    p_size_bytes,
    v_uid
  )
  on conflict (track_id, storage_path) do nothing
  returning id into v_image_id;

  if v_image_id is null then
    select id into v_image_id
    from public.shipment_track_images
    where track_id = p_track_id
      and storage_path = p_storage_path;
  end if;

  return v_image_id;
end;
$$;
revoke all on function public.attach_shipment_track_image(uuid, text, text, text, bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.attach_shipment_track_image(uuid, text, text, text, bigint)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 手动关联订单：可见性改用归属业务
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
      and public.shipment_track_visible(
        coalesce(owner_id, created_by),
        order_id
      )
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
-- 录入单号：新运单的归属业务默认是录入人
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
    if not public.shipment_track_visible(
      coalesce(v_existing.owner_id, v_existing.created_by),
      v_existing.order_id
    ) then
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

  insert into public.shipment_tracks (
    tracking_number, local_note, created_by, owner_id
  ) values (
    v_no,
    nullif(btrim(coalesce(p_note, '')), ''),
    v_uid,
    v_uid
  )
  returning id into v_id;

  perform public.relink_shipment_track(v_id);
  return v_id;
end;
$$;
revoke all on function public.upsert_shipment_track(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.upsert_shipment_track(text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 改末端备注 / 签收标记：可见性改用归属业务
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
      and public.shipment_track_visible(
        coalesce(owner_id, created_by),
        order_id
      )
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
-- 删除一票：可见性改用归属业务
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
    and public.shipment_track_visible(
      coalesce(owner_id, created_by),
      order_id
    );

  if not found then
    raise exception 'Shipment track does not exist' using errcode = 'P0002';
  end if;
end;
$$;
revoke all on function public.delete_shipment_track(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.delete_shipment_track(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 转派归属业务：主管只能转给本人/下属，管理员不限
-- ---------------------------------------------------------------------------
create or replace function public.set_shipment_track_owner(
  p_id uuid,
  p_owner_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_owner public.profiles%rowtype;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found
     or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('supervisor', 'admin') then
    raise exception 'Only supervisor or admin can reassign shipment owner'
      using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.shipment_tracks
    where id = p_id
      and public.shipment_track_visible(
        coalesce(owner_id, created_by),
        order_id
      )
  ) then
    raise exception 'Shipment track does not exist' using errcode = 'P0002';
  end if;

  if p_owner_id is null then
    raise exception 'Owner is required';
  end if;

  select * into v_owner from public.profiles p where p.id = p_owner_id;
  if not found
     or v_owner.status::text <> 'approved'
     or v_owner.role::text not in ('sales', 'supervisor', 'admin') then
    raise exception 'Owner must be an approved business user' using errcode = 'P0002';
  end if;

  if v_actor.role::text = 'supervisor'
     and p_owner_id <> v_uid
     and not public.is_my_subordinate(p_owner_id) then
    raise exception 'Supervisor can only assign to self or subordinates'
      using errcode = '42501';
  end if;

  update public.shipment_tracks
  set owner_id = p_owner_id, updated_at = now()
  where id = p_id;
end;
$$;
revoke all on function public.set_shipment_track_owner(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.set_shipment_track_owner(uuid, uuid) to authenticated;

commit;
