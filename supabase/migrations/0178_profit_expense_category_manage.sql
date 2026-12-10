-- 0178 利润核算：费用科目可维护（新增 / 重命名 / 删除或停用）
-- 科目存字典表，费用记录仍保存稳定的 code；重命名只改显示名，不影响历史记录。
-- 已被历史费用引用的科目删除时改为停用，历史费用继续显示原科目名。

begin;

create table if not exists public.finance_profit_expense_categories (
  code        text primary key,
  name        text not null,
  sort_order  int not null default 0,
  is_active   boolean not null default true,
  created_by  uuid references public.profiles(id) on delete set null,
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint finance_profit_expense_category_code_check
    check (code ~ '^[a-z0-9_]{1,64}$'),
  constraint finance_profit_expense_category_name_check
    check (char_length(btrim(name)) between 1 and 30)
);

comment on table public.finance_profit_expense_categories is '利润核算费用科目字典；code 稳定不变，name 可重命名，停用后不再出现在新增下拉中';

insert into public.finance_profit_expense_categories (code, name, sort_order)
values
  ('other_freight', '其他运费', 10),
  ('salary', '人工工资', 20),
  ('other', '其他费用', 30)
on conflict (code) do nothing;

create unique index if not exists idx_profit_expense_categories_active_name
  on public.finance_profit_expense_categories (lower(name))
  where is_active;
create index if not exists idx_profit_expense_categories_order
  on public.finance_profit_expense_categories (is_active desc, sort_order, name);

alter table public.finance_profit_expense_categories enable row level security;
revoke all on table public.finance_profit_expense_categories from anon, authenticated;
grant select on table public.finance_profit_expense_categories to authenticated;

drop policy if exists "profit_expense_categories_finance" on public.finance_profit_expense_categories;
create policy "profit_expense_categories_finance"
  on public.finance_profit_expense_categories
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

-- 费用记录原先限定三个固定科目，改为允许字典表中的自定义 code。
alter table public.finance_profit_expense_entries
  drop constraint if exists finance_profit_expense_category_check;
alter table public.finance_profit_expense_entries
  add constraint finance_profit_expense_category_check
  check (category ~ '^[a-z0-9_]{1,64}$');

create or replace function public.save_finance_profit_expense_category(
  p_name text,
  p_code text default null,
  p_sort_order int default null,
  p_is_active boolean default null
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_name text := btrim(coalesce(p_name, ''));
  v_code text;
  v_sort int;
  v_existing text;
begin
  if not public.is_finance_or_admin() then
    raise exception '没有权限维护费用科目';
  end if;
  if v_name = '' or char_length(v_name) > 30 then
    raise exception '科目名称需为 1~30 个字符';
  end if;

  if p_code is null then
    select code into v_existing
    from public.finance_profit_expense_categories
    where lower(name) = lower(v_name) and is_active;
    if v_existing is not null then
      raise exception '科目名称已存在';
    end if;

    -- 如果同名科目之前被停用，直接恢复，避免堆积重复科目。
    select code into v_existing
    from public.finance_profit_expense_categories
    where lower(name) = lower(v_name) and not is_active
    order by updated_at desc
    limit 1;
    if v_existing is not null then
      update public.finance_profit_expense_categories
      set is_active = true,
          updated_by = v_actor,
          updated_at = now()
      where code = v_existing;
      return v_existing;
    end if;

    select coalesce(max(sort_order), 0) + 10 into v_sort
    from public.finance_profit_expense_categories;
    v_code := 'custom_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

    insert into public.finance_profit_expense_categories (
      code, name, sort_order, is_active, created_by, updated_by
    ) values (
      v_code, v_name, coalesce(p_sort_order, v_sort), true, v_actor, v_actor
    );
    return v_code;
  end if;

  select code, sort_order into v_code, v_sort
  from public.finance_profit_expense_categories
  where code = p_code
  for update;
  if v_code is null then
    raise exception '费用科目不存在';
  end if;

  select code into v_existing
  from public.finance_profit_expense_categories
  where lower(name) = lower(v_name) and is_active and code <> p_code;
  if v_existing is not null then
    raise exception '科目名称已存在';
  end if;

  update public.finance_profit_expense_categories
  set name = v_name,
      sort_order = coalesce(p_sort_order, v_sort),
      is_active = coalesce(p_is_active, is_active),
      updated_by = v_actor,
      updated_at = now()
  where code = p_code;

  return p_code;
end;
$$;

revoke all on function public.save_finance_profit_expense_category(text, text, int, boolean) from public;
grant execute on function public.save_finance_profit_expense_category(text, text, int, boolean) to authenticated;

create or replace function public.delete_finance_profit_expense_category(p_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := auth.uid();
  v_active boolean;
  v_used boolean;
begin
  if not public.is_finance_or_admin() then
    raise exception '没有权限维护费用科目';
  end if;

  select is_active into v_active
  from public.finance_profit_expense_categories
  where code = p_code
  for update;
  if v_active is null then
    raise exception '费用科目不存在';
  end if;

  select exists (
    select 1 from public.finance_profit_expense_entries where category = p_code
  ) into v_used;

  if v_active and not exists (
    select 1 from public.finance_profit_expense_categories
    where is_active and code <> p_code
  ) then
    raise exception '至少保留一个启用的费用科目';
  end if;

  if v_used then
    update public.finance_profit_expense_categories
    set is_active = false,
        updated_by = v_actor,
        updated_at = now()
    where code = p_code;
    return 'archived';
  end if;

  delete from public.finance_profit_expense_categories where code = p_code;
  return 'deleted';
end;
$$;

revoke all on function public.delete_finance_profit_expense_category(text) from public;
grant execute on function public.delete_finance_profit_expense_category(text) to authenticated;

-- 写入费用时按字典表校验科目，自定义科目同样可用。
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
  if p_scope not in ('direct', 'shared') then
    raise exception '归属类型无效';
  end if;

  if p_scope = 'direct' then
    if p_direct_shop_id is null then
      raise exception '直接费用必须选择店铺';
    end if;
  else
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
