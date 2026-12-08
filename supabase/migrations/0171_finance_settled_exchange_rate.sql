-- 0171_finance_settled_exchange_rate.sql
-- 已结算订单汇总页的批量汇率维护：财务可给已完成归档的美元订单补录/修正订单汇率。
-- 普通订单编辑（update_business_order）会拒绝 completed/closed 订单，这里单独开财务通道：
-- 只改 exchange_rate_to_cny，写审计日志，已作废/已特别关闭的订单跳过。

create or replace function public.finance_set_business_order_exchange_rate(
  p_order_ids uuid[],
  p_exchange_rate_to_cny numeric
)
returns table(out_order_id uuid, out_outcome text)
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_order public.business_orders%rowtype;
  v_old_rate numeric(18,8);
  v_id uuid;
begin
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then
    raise exception 'Approved account required';
  end if;
  if not public.has_current_permission('finance.exchange_rate') then
    raise exception 'finance.exchange_rate permission required';
  end if;
  if p_order_ids is null or cardinality(p_order_ids) = 0 then
    raise exception 'At least one business order is required';
  end if;
  if p_exchange_rate_to_cny is null
     or p_exchange_rate_to_cny <= 0
     or p_exchange_rate_to_cny > 1000000 then
    raise exception 'Exchange rate is invalid';
  end if;
  if p_exchange_rate_to_cny <> round(p_exchange_rate_to_cny, 8) then
    raise exception 'Exchange rate supports at most 8 decimals';
  end if;

  foreach v_id in array p_order_ids loop
    select * into v_order from public.business_orders bo where bo.id = v_id for update;
    if not found then
      out_order_id := v_id;
      out_outcome := 'not_found';
      return next;
      continue;
    end if;
    if v_order.voided_at is not null then
      out_order_id := v_id;
      out_outcome := 'voided';
      return next;
      continue;
    end if;
    if v_order.closed_at is not null then
      out_order_id := v_id;
      out_outcome := 'closed';
      return next;
      continue;
    end if;
    if v_order.currency::text = 'CNY' then
      out_order_id := v_id;
      out_outcome := 'cny';
      return next;
      continue;
    end if;
    if v_order.exchange_rate_to_cny is not distinct from p_exchange_rate_to_cny then
      out_order_id := v_id;
      out_outcome := 'unchanged';
      return next;
      continue;
    end if;

    v_old_rate := v_order.exchange_rate_to_cny;
    update public.business_orders bo
    set exchange_rate_to_cny = p_exchange_rate_to_cny,
        version = bo.version + 1
    where bo.id = v_id
    returning * into v_order;

    perform public.write_business_order_audit(
      v_order.id,
      'order',
      v_order.id,
      'update',
      v_order.status,
      v_order.status,
      jsonb_build_object('exchange_rate_to_cny', v_old_rate),
      jsonb_build_object('exchange_rate_to_cny', p_exchange_rate_to_cny),
      '已结算订单汇总批量维护订单汇率',
      v_uid
    );

    out_order_id := v_id;
    out_outcome := 'applied';
    return next;
  end loop;
end;
$function$;

comment on function public.finance_set_business_order_exchange_rate(uuid[], numeric)
  is '财务批量维护订单汇率（含已结算/已完成订单），只改汇率并写审计；返回每单结果。';

revoke all on function public.finance_set_business_order_exchange_rate(uuid[], numeric)
  from public, anon, authenticated, service_role;
grant execute on function public.finance_set_business_order_exchange_rate(uuid[], numeric)
  to authenticated;
