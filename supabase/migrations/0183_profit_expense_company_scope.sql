-- 0183 利润核算：新增「归属公司」费用类型
-- 口径：公司费用不归属任何店铺，也不参与分摊，全额计入月度费用并从总利润扣减；
--       店铺摊后净利不受影响。direct/shared 的既有规则保持不变。

begin;

alter table public.finance_profit_expense_entries
  drop constraint if exists finance_profit_expense_scope_check,
  drop constraint if exists finance_profit_expense_scope_shape_check;

alter table public.finance_profit_expense_entries
  add constraint finance_profit_expense_scope_check
    check (scope in ('direct', 'shared', 'company')),
  add constraint finance_profit_expense_scope_shape_check
    check (
      (scope = 'direct' and direct_shop_id is not null and allocation_basis is null)
      or (scope = 'shared' and direct_shop_id is null and allocation_basis is not null)
      or (scope = 'company' and direct_shop_id is null and allocation_basis is null)
    );

comment on table public.finance_profit_expense_entries is
  '利润核算月度其他费用；scope=direct 直归店铺，scope=shared 按分摊明细分摊，scope=company 公司统一支出';

create or replace function public.save_finance_profit_expense(
  p_entry_id uuid,
  p_period date,
  p_category text,
  p_title text,
  p_amount numeric,
  p_scope text,
  p_direct_shop_id uuid,
  p_allocation_basis text,
  p_note text,
  p_allocations jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_entry_id uuid;
  v_period date;
  v_sum numeric;
  v_count int;
  v_direct_shop uuid;
begin
  if not public.is_finance_or_admin() then
    raise exception '没有权限维护利润费用';
  end if;

  if p_period is null then
    raise exception '归属月份不能为空';
  end if;

  if p_entry_id is null then
    v_period := date_trunc('month', p_period)::date;
  else
    select period into v_period
    from public.finance_profit_expense_entries
    where id = p_entry_id and voided_at is null
    for update;
    if v_period is null then
      raise exception '费用记录不存在或已作废';
    end if;
  end if;

  if public.is_profit_period_locked(v_period) then
    raise exception '该月费用已锁定，请先解锁';
  end if;

  if not exists (
    select 1 from public.finance_profit_expense_categories where code = p_category
  ) then
    raise exception '费用科目无效';
  end if;
  if coalesce(btrim(p_title), '') = '' or char_length(btrim(p_title)) > 200 then
    raise exception '项目名称需为 1~200 个字符';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 999999999999 then
    raise exception '费用金额无效';
  end if;
  if round(p_amount, 2) <> p_amount then
    raise exception '费用金额最多保留两位小数';
  end if;
  if p_scope not in ('direct', 'shared', 'company') then
    raise exception '归属类型无效';
  end if;

  if p_scope = 'direct' then
    if p_direct_shop_id is null then
      raise exception '直接费用必须选择店铺';
    end if;
  elsif p_scope = 'shared' then
    if p_allocation_basis is null or p_allocation_basis not in ('revenue', 'order_count', 'profit', 'manual') then
      raise exception '共同费用必须选择有效分摊方式';
    end if;
  end if;

  if p_allocations is null or jsonb_typeof(p_allocations) <> 'array' then
    raise exception '分摊明细格式无效';
  end if;
  v_count := jsonb_array_length(p_allocations);
  if v_count = 0 then
    raise exception '缺少分摊明细';
  end if;

  select coalesce(sum((item->>'amount_cny')::numeric), 0)
  into v_sum
  from jsonb_array_elements(p_allocations) as item;
  if abs(v_sum - p_amount) > 0.005 then
    raise exception '分摊金额合计必须等于费用金额';
  end if;

  if p_scope = 'direct' then
    if v_count <> 1 then
      raise exception '直接费用只能有一个店铺分摊';
    end if;
    v_direct_shop := nullif(p_allocations->0->>'shop_id', '')::uuid;
    if v_direct_shop is distinct from p_direct_shop_id then
      raise exception '直接费用分摊店铺与所选店铺不一致';
    end if;
  elsif p_scope = 'company' then
    if v_count <> 1 or nullif(p_allocations->0->>'shop_id', '') is not null then
      raise exception '公司费用不能归属或分摊到店铺';
    end if;
  end if;

  if p_entry_id is null then
    insert into public.finance_profit_expense_entries (
      period, category, title, amount_cny, scope, direct_shop_id,
      allocation_basis, note, created_by, updated_by
    ) values (
      v_period, p_category, btrim(p_title), p_amount, p_scope,
      case when p_scope = 'direct' then p_direct_shop_id else null end,
      case when p_scope = 'shared' then p_allocation_basis else null end,
      nullif(btrim(coalesce(p_note, '')), ''), v_actor, v_actor
    )
    returning id into v_entry_id;
  else
    update public.finance_profit_expense_entries
    set category = p_category,
        title = btrim(p_title),
        amount_cny = p_amount,
        scope = p_scope,
        direct_shop_id = case when p_scope = 'direct' then p_direct_shop_id else null end,
        allocation_basis = case when p_scope = 'shared' then p_allocation_basis else null end,
        note = nullif(btrim(coalesce(p_note, '')), ''),
        updated_by = v_actor,
        updated_at = now()
    where id = p_entry_id and voided_at is null
    returning id into v_entry_id;
    if v_entry_id is null then
      raise exception '费用记录不存在或已作废';
    end if;
    delete from public.finance_profit_expense_allocations where entry_id = v_entry_id;
  end if;

  insert into public.finance_profit_expense_allocations (
    entry_id, shop_id, shop_name_snapshot, ratio, amount_cny, sort_order
  )
  select
    v_entry_id,
    nullif(item->>'shop_id', '')::uuid,
    coalesce(nullif(btrim(item->>'shop_name'), ''), '未分摊'),
    coalesce((item->>'ratio')::numeric, 0),
    (item->>'amount_cny')::numeric,
    coalesce((item->>'sort_order')::int, ordinality::int - 1)
  from jsonb_array_elements(p_allocations) with ordinality as t(item, ordinality);

  return v_entry_id;
end;
$$;

revoke all on function public.save_finance_profit_expense(uuid, date, text, text, numeric, text, uuid, text, text, jsonb) from public;
grant execute on function public.save_finance_profit_expense(uuid, date, text, text, numeric, text, uuid, text, text, jsonb) to authenticated;

commit;

notify pgrst, 'reload schema';
