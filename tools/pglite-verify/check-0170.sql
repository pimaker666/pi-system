\pset pager off
select 'table' as item, count(*)::text as value
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname = 'finance_business_order_operator_commission_item_rates'
union all
select 'columns', count(*)::text
from information_schema.columns
where table_schema = 'public' and table_name = 'finance_business_order_operator_commission_item_rates'
union all
select 'check_constraint', count(*)::text
from pg_constraint
where conname = 'bo_operator_item_rate_valid'
union all
select 'pk', coalesce(string_agg(a.attname, ',' order by array_position(i.indkey, a.attnum)), '')
from pg_index i
join pg_class c on c.oid = i.indrelid
join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
where c.relname = 'finance_business_order_operator_commission_item_rates' and i.indisprimary
union all
select 'triggers', coalesce(string_agg(tgname, ',' order by tgname), '')
from pg_trigger
where tgrelid = 'public.finance_business_order_operator_commission_item_rates'::regclass and not tgisinternal
union all
select 'rls', relrowsecurity::text
from pg_class
where oid = 'public.finance_business_order_operator_commission_item_rates'::regclass
union all
select 'policies', coalesce(string_agg(policyname, ',' order by policyname), '')
from pg_policies
where schemaname = 'public' and tablename = 'finance_business_order_operator_commission_item_rates'
union all
select 'rows', count(*)::text
from public.finance_business_order_operator_commission_item_rates
union all
select 'legacy_override_rows', count(*)::text
from public.finance_business_order_operator_commission_overrides
order by item;
