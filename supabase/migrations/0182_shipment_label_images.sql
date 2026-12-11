-- 0182 物流看板：保存运单面单原图
--
-- 背景：录入运单时会上传面单图片识别单号，但识别结果可能不准，且原图对账、
-- 售后查件时很有用。原逻辑只把单号写进输入框，图片识别完即丢弃。
-- 方案：
--   1. 新增私有 bucket shipment-label-images，路径 {uid}/{uuid}.{ext}，单张 20MB。
--   2. 新增 public.shipment_track_images，一票可挂多张原图；同一张图含多个
--      单号时，可被多票共享（唯一键是 track_id + storage_path）。
--   3. 表只给 authenticated 开放 select；写入统一走 security definer RPC，
--      路径必须属于当前账号，运单必须在当前账号可见范围内。
--   4. 原图跟随运单删除级联移除元数据；Storage 对象保留，避免误删共享图片。
-- 幂等：create ... if not exists / create or replace / drop policy if exists，可重复执行。

begin;

create table if not exists public.shipment_track_images (
  id            uuid primary key default uuid_generate_v4(),
  track_id      uuid not null references public.shipment_tracks(id) on delete cascade,
  storage_path  text not null,
  file_name     text,
  mime_type     text,
  size_bytes    bigint,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  constraint shipment_track_images_path_key unique (track_id, storage_path),
  constraint shipment_track_images_mime_check
    check (mime_type is null or mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  constraint shipment_track_images_size_check
    check (size_bytes is null or (size_bytes > 0 and size_bytes <= 20971520)),
  constraint shipment_track_images_file_name_check
    check (file_name is null or char_length(file_name) <= 255)
);

create index if not exists idx_shipment_track_images_track
  on public.shipment_track_images (track_id);
create index if not exists idx_shipment_track_images_path
  on public.shipment_track_images (storage_path);
create index if not exists idx_shipment_track_images_created_by
  on public.shipment_track_images (created_by);

comment on table public.shipment_track_images is
  '物流看板：运单面单原图，path 指向私有 bucket shipment-label-images';
comment on column public.shipment_track_images.storage_path is
  'Storage object name：{uid}/{uuid}.{jpg|jpeg|png|webp}，不存公开 URL';

-- ---------------------------------------------------------------------------
-- 读取权限：跟随所属运单的可见范围
-- ---------------------------------------------------------------------------
alter table public.shipment_track_images enable row level security;

revoke all on table public.shipment_track_images from public, anon, authenticated;
grant select on table public.shipment_track_images to authenticated;
grant select, insert, update, delete on table public.shipment_track_images to service_role;

drop policy if exists shipment_track_images_select on public.shipment_track_images;
create policy shipment_track_images_select on public.shipment_track_images
  for select to authenticated
  using (
    exists (
      select 1
      from public.shipment_tracks t
      where t.id = track_id
        and public.shipment_track_visible(t.created_by, t.order_id)
    )
  );

-- ---------------------------------------------------------------------------
-- 私有图片桶：只有本人能上传，只有运单可见的人能读取
-- ---------------------------------------------------------------------------
insert into storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
) values (
  'shipment-label-images',
  'shipment-label-images',
  false,
  20971520,
  array['image/jpeg', 'image/png', 'image/webp']::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "shipment_label_images_insert" on storage.objects;
create policy "shipment_label_images_insert" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'shipment-label-images'
    and array_length(storage.foldername(name), 1) = 1
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpe?g|png|webp)$'
    and exists (
      select 1
      from public.profiles p
      where p.id = (select auth.uid())
        and p.status::text = 'approved'
        and p.role::text in ('sales', 'supervisor', 'admin', 'finance')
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
          and public.shipment_track_visible(t.created_by, t.order_id)
      )
    )
  );

-- 不创建 Storage UPDATE/DELETE policy：客户端不能覆盖或删除面单原图。

-- ---------------------------------------------------------------------------
-- 绑定原图到运单（同一张图可绑定多票）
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
      and public.shipment_track_visible(created_by, order_id)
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

commit;
