-- 0208_freeze_custom_order_item_snapshots.sql
-- 编辑订单时不再用订单行引用的旧版本覆盖已同步的定制产品快照。
--
-- 背景：0124/0156 在定制产品新增版本时，会把最新名称/图片同步到进行中订单行，
-- 但按设计不改订单行上的 custom_product_version_id。旧版 replace_business_order_items
-- 每次保存都按该版本 id 重写 name/sku/描述/规格/单位/图片快照，于是订单行名称会在
-- 「旧版本名称」和「最新版本名称」之间来回跳。
--
-- 新口径：已存在且 custom_product_id + custom_product_version_id 都未变的定制行，
-- 保存订单时只更新数量、单价和排序，快照保持原样；新增行或用户明确切换到其他版本时，
-- 才从所选版本刷新快照。普通产品行维持原有行为。

create or replace function public.replace_business_order_items(p_order_id uuid, p_items jsonb)
 returns numeric
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_item jsonb;
  v_order public.business_orders%rowtype;
  v_existing public.business_order_items%rowtype;
  v_dead public.business_order_payment_allocations%rowtype;
  v_product public.products%rowtype;
  v_custom_product public.business_custom_products%rowtype;
  v_custom_version public.business_custom_product_versions%rowtype;
  v_source_type text;
  v_requested_id uuid;
  v_product_id uuid;
  v_custom_product_id uuid;
  v_custom_version_id uuid;
  v_quantity numeric;
  v_unit_price numeric;
  v_sort_order int := 0;
  v_subtotal numeric(18,4) := 0;
  v_matched_ids uuid[] := array[]::uuid[];
  v_is_existing boolean;
begin
  select * into v_order from public.business_orders bo where bo.id = p_order_id for update;
  if not found then raise exception 'Business order does not exist'; end if;
  if v_order.status::text = 'completed' or v_order.closed_at is not null then
    raise exception 'Completed or closed order items cannot be replaced';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 500 then
    raise exception 'Order items count must be between 1 and 500';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_items) as x(id uuid)
    where x.id is not null
    group by x.id having count(*) > 1
  ) then
    raise exception 'Each order item id must be unique';
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_item) <> 'object' then raise exception 'Each item must be an object'; end if;
    v_requested_id := nullif(v_item->>'id', '')::uuid;
    v_product_id := nullif(v_item->>'product_id', '')::uuid;
    v_custom_product_id := nullif(v_item->>'custom_product_id', '')::uuid;
    v_custom_version_id := nullif(v_item->>'custom_product_version_id', '')::uuid;
    v_source_type := coalesce(nullif(v_item->>'source_type', ''),
      case when v_custom_product_id is not null or v_custom_version_id is not null
           then 'custom' else 'catalog' end);
    v_quantity := round((v_item->>'quantity')::numeric, 4);
    v_unit_price := round((v_item->>'unit_price')::numeric, 4);
    if v_quantity is null or v_quantity <= 0 or v_quantity > 999999999999 then
      raise exception 'Quantity is invalid';
    end if;
    if v_unit_price is null or v_unit_price < 0 or v_unit_price > 999999999999 then
      raise exception 'Unit price is invalid';
    end if;

    v_existing := null;
    if v_requested_id is not null then
      select * into v_existing from public.business_order_items
      where id = v_requested_id and order_id = p_order_id;
      if not found then raise exception 'Order item id does not belong to order'; end if;
    elsif v_source_type = 'catalog' then
      select * into v_existing from public.business_order_items
      where order_id = p_order_id and source_type = 'catalog'
        and product_id = v_product_id and not (id = any(v_matched_ids))
      order by sort_order, id limit 1;
    elsif v_source_type = 'custom' then
      select * into v_existing from public.business_order_items
      where order_id = p_order_id and source_type = 'custom'
        and custom_product_id = v_custom_product_id
        and custom_product_version_id = v_custom_version_id
        and not (id = any(v_matched_ids))
      order by sort_order, id limit 1;
    end if;
    v_is_existing := v_existing.id is not null;

    if v_source_type = 'catalog' then
      if v_product_id is null or v_custom_product_id is not null or v_custom_version_id is not null then
        raise exception 'Catalog item requires only product_id';
      end if;
      select * into v_product from public.products where id = v_product_id;
      if not found then
        raise exception 'Product does not exist';
      end if;

      if v_is_existing then
        update public.business_order_items set
          source_type = 'catalog', product_id = v_product.id,
          custom_product_id = null, custom_product_version_id = null,
          sku_snapshot = v_product.sku, name_snapshot = v_product.name,
          description_snapshot = v_product.description,
          specification_snapshot = v_product.specification,
          unit_snapshot = v_product.unit, image_url_snapshot = v_product.image_url,
          quantity = v_quantity, unit_price = v_unit_price, sort_order = v_sort_order
        where id = v_existing.id returning * into v_existing;
      else
        insert into public.business_order_items (
          order_id, source_type, product_id, sku_snapshot, name_snapshot,
          description_snapshot, specification_snapshot, unit_snapshot,
          image_url_snapshot, quantity, unit_price, sort_order
        ) values (
          p_order_id, 'catalog', v_product.id, v_product.sku, v_product.name,
          v_product.description, v_product.specification, v_product.unit,
          v_product.image_url, v_quantity, v_unit_price, v_sort_order
        ) returning * into v_existing;
      end if;
    elsif v_source_type = 'custom' then
      if v_product_id is not null or v_custom_product_id is null or v_custom_version_id is null then
        raise exception 'Custom item requires only custom_product_id and custom_product_version_id';
      end if;
      select * into v_custom_product from public.business_custom_products
      where id = v_custom_product_id;
      if not found then raise exception 'Custom product does not exist'; end if;
      select * into v_custom_version from public.business_custom_product_versions
      where id = v_custom_version_id and custom_product_id = v_custom_product.id;
      if not found then raise exception 'Custom product version does not belong to custom product'; end if;
      if v_custom_product.is_archived and (
        not v_is_existing
        or v_existing.source_type <> 'custom'
        or v_existing.custom_product_id is distinct from v_custom_product_id
        or v_existing.custom_product_version_id is distinct from v_custom_version_id
      ) then
        raise exception 'Custom product is archived';
      end if;

      if v_is_existing then
        if v_existing.source_type = 'custom'
           and v_existing.custom_product_id = v_custom_product.id
           and v_existing.custom_product_version_id = v_custom_version.id
           and v_existing.name_snapshot is not null then
          -- 版本未变：只改数量/单价/排序，保留改名同步后的名称/编码/规格/图片快照
          update public.business_order_items set
            source_type = 'custom', product_id = null,
            quantity = v_quantity, unit_price = v_unit_price, sort_order = v_sort_order
          where id = v_existing.id returning * into v_existing;
        else
          update public.business_order_items set
            source_type = 'custom', product_id = null,
            custom_product_id = v_custom_product.id,
            custom_product_version_id = v_custom_version.id,
            sku_snapshot = v_custom_version.code, name_snapshot = v_custom_version.name,
            description_snapshot = v_custom_version.description,
            specification_snapshot = v_custom_version.specification,
            unit_snapshot = v_custom_version.unit, image_url_snapshot = v_custom_version.image_url,
            quantity = v_quantity, unit_price = v_unit_price, sort_order = v_sort_order
          where id = v_existing.id returning * into v_existing;
        end if;
      else
        insert into public.business_order_items (
          order_id, source_type, custom_product_id, custom_product_version_id,
          sku_snapshot, name_snapshot, description_snapshot, specification_snapshot,
          unit_snapshot, image_url_snapshot, quantity, unit_price, sort_order
        ) values (
          p_order_id, 'custom', v_custom_product.id, v_custom_version.id,
          v_custom_version.code, v_custom_version.name, v_custom_version.description,
          v_custom_version.specification, v_custom_version.unit, v_custom_version.image_url,
          v_quantity, v_unit_price, v_sort_order
        ) returning * into v_existing;
      end if;
    else
      raise exception 'Invalid order item source_type';
    end if;

    v_matched_ids := array_append(v_matched_ids, v_existing.id);
    v_subtotal := v_subtotal + round(v_quantity * v_unit_price, 4);
    v_sort_order := v_sort_order + 1;
  end loop;

  if exists (
    select 1
    from public.business_order_shipment_items si
    join public.business_order_shipments s on s.id = si.shipment_id
    where s.order_id = p_order_id
      and s.voided_at is null
      and not (si.order_item_id = any(v_matched_ids))
  ) then
    raise exception 'Shipped items cannot be removed; void the shipment batch first';
  end if;

  -- 清理指向被删除行的失效分摊（转账已作废或分摊已作废），否则外键 RESTRICT 会拦住删除。
  -- 仍有效（转账未作废且分摊未作废）的分摊保留，由明细守卫拦截删除。
  for v_dead in
    select a.*
    from public.business_order_payment_allocations a
    join public.business_customer_transfers t on t.id = a.transfer_id
    where a.order_id = p_order_id
      and a.order_item_id is not null
      and not (a.order_item_id = any(v_matched_ids))
      and (a.voided_at is not null or t.voided_at is not null)
  loop
    if v_uid is not null then
      perform public.write_business_order_audit(
        p_order_id, 'payment', v_dead.id, 'payment_void',
        v_order.status, v_order.status,
        to_jsonb(v_dead),
        jsonb_build_object('reason', 'Order item removed; inactive allocation cleaned'),
        'Order item removed', v_uid
      );
    end if;
    delete from public.business_order_payment_allocations a where a.id = v_dead.id;
  end loop;

  delete from public.business_order_items
  where order_id = p_order_id and not (id = any(v_matched_ids));
  return v_subtotal;
end;
$function$;
