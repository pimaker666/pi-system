-- 0191 物流看板：手动绑定订单时归属业务默认跟随订单业务员
--
-- 财务在添加运单时绑定订单，记账归属默认应为该订单的业务员；
-- 在 set_shipment_track_order 里同步把 owner_id 指向订单 salesperson_id（仅当
-- 该业务员仍是已审核的业务角色，订单未设置业务员时保留原归属）。
-- 恢复自动匹配（p_order_id is null）不改归属。

begin;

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
  v_salesperson_id uuid;
  v_owner_id uuid;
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

  select bo.customer_id, bo.customer_snapshot, bo.salesperson_id
  into v_customer_id, v_snapshot, v_salesperson_id
  from public.business_orders bo
  where bo.id = p_order_id
    and public.can_view_business_order(bo.id);

  if not found then
    raise exception 'Business order does not exist' using errcode = 'P0002';
  end if;

  v_owner_id := null;
  if v_salesperson_id is not null then
    select p.id into v_owner_id
    from public.profiles p
    where p.id = v_salesperson_id
      and p.status::text = 'approved'
      and p.role::text in ('sales', 'supervisor', 'admin');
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
    link_source = 'manual',
    owner_id = coalesce(v_owner_id, owner_id)
  where id = p_id;
end;
$$;
revoke all on function public.set_shipment_track_order(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.set_shipment_track_order(uuid, uuid) to authenticated;

commit;
