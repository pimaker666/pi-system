-- 0193 物流看板：运单号录入后支持手动调整
--
-- 背景：面单识别或人工粘贴可能把运单号录错，录入后需要能直接在看板修正。
-- 方案：
--   1. 新增 update_shipment_track_number RPC：校验登录角色、已审核状态和运单可见性，
--      新单号按与录入一致的规则归一化（去空格/短横线并转大写）并限制为 6-64 位字母数字。
--   2. 唯一约束冲突返回 23505；乐观锁版本不一致返回 40001；运单不存在或不可见返回 P0002。
--   3. 修改后清空旧单号对应的轨迹/状态/抓取错误并刷新 updated_at，保留备注、面单原图、
--      运费成本、归属业务和订单关联；自动匹配的票按新单号重新匹配，手动关联保持不变。
-- 幂等：create or replace / revoke / grant 可重复执行。

begin;

create or replace function public.update_shipment_track_number(
  p_id uuid,
  p_tracking_number text,
  p_expected_updated_at timestamptz default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_no text;
  v_old_no text;
  v_old_updated_at timestamptz;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found
     or v_actor.status::text <> 'approved'
     or v_actor.role::text not in ('sales', 'supervisor', 'admin', 'finance') then
    raise exception 'Approved business role required' using errcode = '42501';
  end if;

  v_no := upper(regexp_replace(coalesce(p_tracking_number, ''), '[\s-]', '', 'g'));
  if v_no !~ '^[A-Z0-9]{6,64}$' then
    raise exception 'Invalid tracking number' using errcode = '22023';
  end if;

  select tracking_number, updated_at
  into v_old_no, v_old_updated_at
  from public.shipment_tracks
  where id = p_id
    and public.shipment_track_visible(
      coalesce(owner_id, created_by),
      order_id
    )
  for update;

  if not found then
    raise exception 'Shipment track does not exist' using errcode = 'P0002';
  end if;

  if p_expected_updated_at is not null
     and v_old_updated_at is distinct from p_expected_updated_at then
    raise exception 'Shipment track was modified by someone else' using errcode = '40001';
  end if;

  if v_no = v_old_no then
    return v_no;
  end if;

  -- 与录入入口使用同一把单号事务锁，避免并发修改/录入同一新单号时绕过唯一性提示。
  perform pg_advisory_xact_lock(hashtext(v_no));

  if exists (
    select 1
    from public.shipment_tracks
    where tracking_number = v_no
      and id <> p_id
  ) then
    raise exception 'Tracking number already exists' using errcode = '23505';
  end if;

  update public.shipment_tracks
  set
    tracking_number = v_no,
    carrier = null,
    forwarder_ref = null,
    destination_country = null,
    pieces = null,
    recipient = null,
    latest_status = null,
    latest_event_at = null,
    events = '[]'::jsonb,
    local_status = '',
    last_fetched_at = null,
    fetch_error = null,
    updated_at = now()
  where id = p_id;

  perform public.relink_shipment_track(p_id);
  return v_no;
end;
$$;

revoke all on function public.update_shipment_track_number(uuid, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.update_shipment_track_number(uuid, text, timestamptz)
  to authenticated;

commit;
