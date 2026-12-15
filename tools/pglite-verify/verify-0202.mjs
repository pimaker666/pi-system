import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const migrationsDir = resolve(here, '../../supabase/migrations')
const db = new PGlite({ extensions: { uuid_ossp, pgcrypto, pg_trgm } })

await db.exec(`
  create schema auth;
  create schema extensions;
  create schema storage;
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create role supabase_admin nologin;
  create extension if not exists pgcrypto;
  create function public.uuid_generate_v4() returns uuid language sql volatile as $$ select gen_random_uuid() $$;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon')
  $$;
  create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now());
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, owner_id text, created_at timestamptz default now(), updated_at timestamptz default now(), metadata jsonb);
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
  create function extensions.digest(data text, type text) returns bytea language sql immutable as $$ select public.digest(data, type) $$;
`)

const files = (await readdir(migrationsDir))
  .filter((name) => /^\d{4}.*\.sql$/.test(name))
  .sort()

async function apply(file) {
  let sql = await readFile(join(migrationsDir, file), 'utf8')
  sql = sql
    .replace(/^create extension if not exists .*;\s*$/gim, '')
    .replace(/^create index[^;]*gin_trgm_ops\);\s*$/gim, '')
    .replace(/create index concurrently if not exists/gi, 'create index if not exists')
    .replace(/create index concurrently/gi, 'create index')
  await db.exec(sql)
}

for (const file of files) await apply(file)
console.log(`APPLY PASS ${files.length} migrations`)

const migration = '0202_shop_group_performance_filters.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
console.log('PASS 0202 is idempotent')

async function setUser(userId) {
  await db.exec('reset role')
  await db.query(`select set_config('request.jwt.claim.sub', '${userId}', false)`)
  await db.exec('set role authenticated')
}

const ids = {
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  salesA: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  salesB: 'cccccccc-3333-4333-8333-cccccccccccc',
  customer: '11111111-7777-4777-8777-111111111111',
  group1: '99999999-0001-4001-8001-999999999991',
  group2: '99999999-0002-4002-8002-999999999992',
  group3: '99999999-0003-4003-8003-999999999993',
  shop1: '88888888-0001-4001-8001-888888888881',
  shop2: '88888888-0002-4002-8002-888888888882',
  shop3: '88888888-0003-4003-8003-888888888883',
  o1: '33333333-0001-4001-8001-333333333331',
  o2: '33333333-0002-4002-8002-333333333332',
  o3: '33333333-0003-4003-8003-333333333333',
  o4: '33333333-0004-4004-8004-333333333334',
  o5: '33333333-0005-4005-8005-333333333335',
  oVoid: '33333333-0006-4006-8006-333333333336',
  t1: '44444444-0001-4001-8001-444444444441',
  t2: '44444444-0002-4002-8002-444444444442',
  t3: '44444444-0003-4003-8003-444444444443',
  proof1: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa/customer/11111111-7777-4777-8777-111111111111/44444444-0001-4001-8001-444444444441.png',
  proof2: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa/customer/11111111-7777-4777-8777-111111111111/44444444-0002-4002-8002-444444444442.png',
  proof3: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa/customer/11111111-7777-4777-8777-111111111111/44444444-0003-4003-8003-444444444443.png',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-pg@example.com'),
    ('${ids.salesA}', 'sales-a-pg@example.com'),
    ('${ids.salesB}', 'sales-b-pg@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务甲' where id = '${ids.salesA}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务乙' where id = '${ids.salesB}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, created_by)
  values ('${ids.customer}', '分组业绩测试客户', '${ids.admin}');

  insert into public.finance_daily_order_shop_groups (id, name, created_by) values
    ('${ids.group1}', '1688部', '${ids.admin}'),
    ('${ids.group2}', '外贸部', '${ids.admin}'),
    ('${ids.group3}', '其他部门', '${ids.admin}');

  insert into public.finance_daily_order_shops (id, name, group_id, is_active, default_currency, created_by) values
    ('${ids.shop1}', '1688店铺', '${ids.group1}', true, 'CNY', '${ids.admin}'),
    ('${ids.shop2}', '外贸店铺', '${ids.group2}', true, 'USD', '${ids.admin}'),
    ('${ids.shop3}', '其他店铺', '${ids.group3}', true, 'CNY', '${ids.admin}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    items_subtotal, shipping_fee, total_amount
  ) values
    ('${ids.o1}', 'PG-1', '${ids.customer}', '{"name":"分组业绩测试客户"}', '${ids.salesA}', '2026-01-15', 'approved', 'stock', 'CNY', 1, 1000, 0, 1000),
    ('${ids.o2}', 'PG-2', '${ids.customer}', '{"name":"分组业绩测试客户"}', '${ids.salesB}', '2026-02-20', 'approved', 'stock', 'USD', 7.1, 100, 0, 100),
    ('${ids.o3}', 'PG-3', '${ids.customer}', '{"name":"分组业绩测试客户"}', '${ids.salesA}', '2025-12-10', 'approved', 'stock', 'CNY', 1, 500, 0, 500),
    ('${ids.o4}', 'PG-4', '${ids.customer}', '{"name":"分组业绩测试客户"}', '${ids.salesB}', '2026-01-20', 'approved', 'stock', 'CNY', 1, 300, 0, 300),
    ('${ids.o5}', 'PG-5', '${ids.customer}', '{"name":"分组业绩测试客户"}', '${ids.salesA}', '2026-01-05', 'approved', 'stock', 'CNY', 1, 50, 0, 50),
    ('${ids.oVoid}', 'PG-VOID', '${ids.customer}', '{"name":"分组业绩测试客户"}', '${ids.salesA}', '2026-01-10', 'approved', 'stock', 'CNY', 1, 9999, 0, 9999);

  update public.business_orders set
    shop_id = '${ids.shop1}', shop_name_snapshot = '1688店铺',
    shop_group_id = '${ids.group1}', shop_group_name_snapshot = '1688部',
    external_order_number = 'EXT-1', daily_shipping_date = '2026-01-16',
    daily_payment_category = 'full',
    total_product_received_amount = total_amount, total_shipping_received_amount = 0,
    total_sales_amount = total_amount
  where id in ('${ids.o1}', '${ids.o3}', '${ids.oVoid}');

  update public.business_orders set
    shop_id = '${ids.shop2}', shop_name_snapshot = '外贸店铺',
    shop_group_id = '${ids.group2}', shop_group_name_snapshot = '外贸部',
    external_order_number = 'EXT-2', daily_shipping_date = '2026-02-21',
    daily_payment_category = 'full',
    total_product_received_amount = total_amount, total_shipping_received_amount = 0,
    total_sales_amount = total_amount
  where id = '${ids.o2}';

  update public.business_orders set
    shop_id = '${ids.shop1}', shop_name_snapshot = '1688店铺',
    shop_group_id = '${ids.group1}', shop_group_name_snapshot = '1688部',
    external_order_number = 'EXT-4', daily_shipping_date = '2026-01-21',
    daily_payment_category = 'full',
    total_product_received_amount = total_amount, total_shipping_received_amount = 0,
    total_sales_amount = total_amount
  where id = '${ids.o4}';

  update public.business_orders set
    shop_id = '${ids.shop3}', shop_name_snapshot = '其他店铺',
    shop_group_id = '${ids.group3}', shop_group_name_snapshot = '其他部门',
    external_order_number = 'EXT-5', daily_shipping_date = '2026-01-06',
    daily_payment_category = 'full',
    total_product_received_amount = 0, total_shipping_received_amount = 0,
    total_sales_amount = 0
  where id = '${ids.o5}';

  -- o1: 建单实收 800，追加行 200（2 月）=> 1 月建单实收 600、2 月追加实收 200
  update public.business_orders set total_sales_amount = 800, total_product_received_amount = 800 where id = '${ids.o1}';
  -- o2: 建单实收 0，后续转账分摊
  update public.business_orders set total_sales_amount = 0, total_product_received_amount = 0 where id = '${ids.o2}';
  -- o3: 2025 年订单建单实收 0，2026-01 到账 120
  update public.business_orders set total_sales_amount = 0, total_product_received_amount = 0 where id = '${ids.o3}';

  select set_config('app.void_business_order_rpc', 'true', false);
  update public.business_orders
  set voided_at = now(), voided_by = '${ids.admin}', void_reason = 'test void'
  where id = '${ids.oVoid}';
  select set_config('app.void_business_order_rpc', 'false', false);

  insert into public.business_order_items
    (order_id, sku_snapshot, name_snapshot, unit_snapshot, quantity, unit_price, source_type, origin, created_at)
  values
    ('${ids.o1}', 'SKU-1', '产品一', 'pcs', 1, 1000, 'legacy', 'original', '2026-01-15 10:00:00+08'),
    ('${ids.o1}', 'SKU-1A', '产品一追加', 'pcs', 1, 200, 'legacy', 'append', '2026-02-10 10:00:00+08'),
    ('${ids.o2}', 'SKU-2', '产品二', 'pcs', 1, 100, 'legacy', 'original', '2026-02-20 10:00:00+08'),
    ('${ids.o4}', 'SKU-4', '产品四', 'pcs', 1, 300, 'legacy', 'original', '2026-01-20 10:00:00+08'),
    ('${ids.o5}', 'SKU-5', '产品五', 'pcs', 1, 50, 'legacy', 'original', '2026-01-05 10:00:00+08');

  update public.business_order_items
    set daily_shipping_category = 'stock', product_received_amount = 0, logistics_fee_amount = 0,
        sales_total_amount = case when origin = 'append' then 200 else 0 end
    where order_id = '${ids.o1}';

  insert into public.business_customer_transfers
    (id, customer_id, currency, amount, exchange_rate_to_cny, received_at, payment_type, proof_path, created_by)
  values
    ('${ids.t1}', '${ids.customer}', 'USD', 50, 7, '2026-03-15 10:00:00+08', 'full', '${ids.proof1}', '${ids.admin}'),
    ('${ids.t2}', '${ids.customer}', 'CNY', 71, 1, '2026-04-15 10:00:00+08', 'full', '${ids.proof2}', '${ids.admin}'),
    ('${ids.t3}', '${ids.customer}', 'CNY', 120, 1, '2026-01-20 10:00:00+08', 'full', '${ids.proof3}', '${ids.admin}');

  insert into public.business_order_payment_allocations (transfer_id, order_id, amount, payment_type, created_by) values
    ('${ids.t1}', '${ids.o2}', 50, 'full', '${ids.admin}'),
    ('${ids.t2}', '${ids.o2}', 71, 'full', '${ids.admin}'),
    ('${ids.t3}', '${ids.o3}', 120, 'full', '${ids.admin}');
`)

// 签名与权限
const grants = await db.query(`
  select
    to_regprocedure('public.get_business_performance_summary(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[])') as old_summary,
    to_regprocedure('public.get_business_performance_summary(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])') as new_summary,
    to_regprocedure('public.get_business_performance_by_group(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[])') as old_group,
    to_regprocedure('public.get_business_performance_by_group(text, date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])') as new_group,
    to_regprocedure('public.get_business_performance_customer_cohorts(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[])') as old_cohort,
    to_regprocedure('public.get_business_performance_customer_cohorts(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[], uuid[])') as new_cohort,
    to_regprocedure('public.get_business_performance_new_customer_first_year(date, date, uuid[], uuid[], uuid[], text[])') as old_first_year,
    to_regprocedure('public.get_business_performance_new_customer_first_year(date, date, uuid[], uuid[], uuid[], text[], uuid[])') as new_first_year,
    to_regprocedure('public.get_business_performance_monthly_overview(date, date, uuid[], uuid[])') as monthly_overview,
    to_regprocedure('public.get_business_performance_shop_groups()') as shop_groups,
    has_function_privilege('authenticated', 'public.get_business_performance_monthly_overview(date, date, uuid[], uuid[])', 'execute') as overview_auth,
    has_function_privilege('anon', 'public.get_business_performance_monthly_overview(date, date, uuid[], uuid[])', 'execute') as overview_anon,
    has_function_privilege('authenticated', 'public.get_business_performance_shop_groups()', 'execute') as groups_auth,
    has_function_privilege('anon', 'public.get_business_performance_shop_groups()', 'execute') as groups_anon
`)
assert.equal(grants.rows[0].old_summary, null)
assert.equal(grants.rows[0].old_group, null)
assert.equal(grants.rows[0].old_cohort, null)
assert.equal(grants.rows[0].old_first_year, null)
assert.ok(grants.rows[0].new_summary && grants.rows[0].new_group && grants.rows[0].new_cohort && grants.rows[0].new_first_year)
assert.ok(grants.rows[0].monthly_overview && grants.rows[0].shop_groups)
assert.equal(grants.rows[0].overview_auth, true)
assert.equal(grants.rows[0].overview_anon, false)
assert.equal(grants.rows[0].groups_auth, true)
assert.equal(grants.rows[0].groups_anon, false)

await setUser(ids.admin)

// 分组选项及币种
const groups = await db.query(`select shop_group_id, shop_group_name, currency from public.get_business_performance_shop_groups() order by shop_group_name`)
assert.deepEqual(
  groups.rows.map((row) => [row.shop_group_name, row.currency]),
  [
    ['1688部', 'CNY'],
    ['其他部门', 'CNY'],
    ['外贸部', 'USD'],
  ],
  '分组选项含币种推断',
)

// summary 店铺分组过滤
const summarySql = (groupWhere) => `select order_count, order_total_cny_native, received_cny_native, outstanding_cny_native
  from public.get_business_performance_summary(
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date${groupWhere ? `,\n    ${groupWhere}` : ''}
  )`
const sAll = (await db.query(summarySql(''))).rows[0]
assert.equal(Number(sAll.order_count), 4, '全部部门排除作废订单')
assert.equal(Number(sAll.order_total_cny_native), 1350)
assert.equal(Number(sAll.received_cny_native), 1100, '区间内订单已收=o1建单800+o4建单300（跨年订单不进入下单区间汇总）')
const sG1 = (await db.query(summarySql(`p_shop_group_ids => array['${ids.group1}']::uuid[]`))).rows[0]
assert.equal(Number(sG1.order_count), 2)
assert.equal(Number(sG1.order_total_cny_native), 1300)
assert.equal(Number(sG1.received_cny_native), 1100)
assert.equal(Number(sG1.outstanding_cny_native), 200)
const sG2 = (await db.query(summarySql(`p_shop_group_ids => array['${ids.group2}']::uuid[]`))).rows[0]
assert.equal(Number(sG2.order_count), 1)
assert.equal(Number(sG2.order_total_cny_native), 0)
assert.equal(Number(sG2.received_cny_native), 0)

// by_group 普通分支与 country 分支
const groupRows = (await db.query(`select group_key, order_count, order_total_cny_native
  from public.get_business_performance_by_group(
    p_group_by => 'salesperson',
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date,
    p_shop_group_ids => array['${ids.group1}']::uuid[]
  ) order by group_key`)).rows
assert.deepEqual(groupRows.map((row) => [row.group_key, Number(row.order_count), Number(row.order_total_cny_native)]), [
  [ids.salesA, 1, 1000],
  [ids.salesB, 1, 300],
])
const countryRows = (await db.query(`select group_label, order_count, order_total_cny_native
  from public.get_business_performance_by_group(
    p_group_by => 'country',
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date,
    p_shop_group_ids => array['${ids.group2}']::uuid[]
  )`)).rows
assert.deepEqual(countryRows.map((row) => [row.group_label, Number(row.order_count)]), [['(未填写)', 1]])

// by_product 与 multi_dimension
const productRows = (await db.query(`select product_sku, sales_amount_cny, sales_amount_usd
  from public.get_business_performance_by_product(
    p_source_type => 'legacy',
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date,
    p_shop_group_ids => array['${ids.group1}']::uuid[]
  ) order by product_sku`)).rows
assert.deepEqual(productRows.map((row) => row.product_sku), ['SKU-1', 'SKU-1A', 'SKU-4'], '产品业绩按店铺分组过滤')
const multiRows = (await db.query(`select dimension_1_key, order_count
  from public.get_business_performance_multi_dimension(
    p_dimension_1 => 'salesperson',
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date,
    p_shop_group_ids => array['${ids.group2}']::uuid[]
  ) order by order_count`)).rows
assert.equal(multiRows.length, 1)
assert.equal(Number(multiRows[0].order_count), 1)

// cohorts 与 new_customer_first_year
const cohortRows = (await db.query(`select count(*)::int as n
  from public.get_business_performance_customer_cohorts(
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date,
    p_shop_group_ids => array['${ids.group2}']::uuid[]
  )`)).rows
assert.ok(cohortRows[0].n > 0)
// 原客户首单在 2025 年，不进入 2026 新客户首年成交；分组过滤在下方新增客户数据后验证

// 年度月度订单额/收款额：5 分组确认
const overviewSql = (extra = '') => `select shop_group_name, month_key, currency, order_count, order_total_amount, received_amount
  from public.get_business_performance_monthly_overview(
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date${extra}
  )
  order by shop_group_name, month_key, currency`
const overviewShape = (rows) => rows.map((row) => [
  row.shop_group_name,
  row.month_key,
  row.currency,
  Number(row.order_count),
  Number(row.order_total_amount),
  Number(row.received_amount),
])
assert.deepEqual(overviewShape((await db.query(overviewSql())).rows), [
  ['1688部', '2026-01', 'CNY', 2, 1300, 1020],
  ['1688部', '2026-02', 'CNY', 0, 0, 200],
  ['其他部门', '2026-01', 'CNY', 1, 50, 0],
  ['外贸部', '2026-02', 'USD', 1, 100, 0],
  ['外贸部', '2026-03', 'USD', 0, 0, 50],
  ['外贸部', '2026-04', 'USD', 0, 0, 10],
], '全部分组月度订单额与收款额（建单实收、追加行、转账分摊、跨年订单到账）')
assert.deepEqual(overviewShape((await db.query(overviewSql(`, p_shop_group_ids => array['${ids.group1}']::uuid[]`))).rows), [
  ['1688部', '2026-01', 'CNY', 2, 1300, 1020],
  ['1688部', '2026-02', 'CNY', 0, 0, 200],
], '单分组过滤')

// 补充新客户（首单 2026，外贸部）验证新客户首年成交分组过滤；放在月度/汇总断言之后避免影响既有期望
await db.exec('reset role')
await db.exec(`
  insert into public.customers (id, name, created_by)
  values ('22222222-7777-4777-8777-222222222222', '新客户分组测试', '${ids.admin}');
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount,
    shop_id, shop_name_snapshot, shop_group_id, shop_group_name_snapshot,
    external_order_number, daily_shipping_date, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount
  ) values (
    '33333333-0007-4007-8007-333333333337', 'PG-6', '22222222-7777-4777-8777-222222222222',
    '{"name":"新客户分组测试"}', '${ids.salesB}', '2026-02-25',
    'approved', 'stock', 'USD', 7.1, 150, 0, 150,
    '${ids.shop2}', '外贸店铺', '${ids.group2}', '外贸部',
    'EXT-6', '2026-02-26', 'full', 0, 0, 0
  );
`)
await setUser(ids.admin)
const firstYearRows = async (groupId) => (await db.query(`select coalesce(sum(first_year_order_count), 0)::int as n
  from public.get_business_performance_new_customer_first_year(
    p_window_from => '2026-01-01'::date,
    p_window_to => '2026-12-31'::date,
    p_shop_group_ids => array['${groupId}']::uuid[]
  )`)).rows[0].n
assert.equal(await firstYearRows(ids.group2), 1, '新客户首年成交按店铺分组过滤命中')
assert.equal(await firstYearRows(ids.group1), 0, '新客户首年成交排除其他分组')

// 业务员权限：仅本人可见；传他人 id 无法越权
await setUser(ids.salesA)
assert.deepEqual(overviewShape((await db.query(overviewSql())).rows), [
  ['1688部', '2026-01', 'CNY', 1, 1000, 720],
  ['1688部', '2026-02', 'CNY', 0, 0, 200],
  ['其他部门', '2026-01', 'CNY', 1, 50, 0],
])
assert.deepEqual(
  overviewShape((await db.query(overviewSql(`, p_salesperson_ids => array['${ids.salesB}']::uuid[]`))).rows),
  [],
  '业务员不能通过参数查看他人月度业绩',
)
const salesGroupRows = (await db.query(`select group_key, order_count from public.get_business_performance_by_group(
  p_group_by => 'salesperson',
  p_date_from => '2026-01-01'::date,
  p_date_to => '2026-12-31'::date,
  p_shop_group_ids => array['${ids.group2}']::uuid[]
)`)).rows
assert.equal(salesGroupRows.length, 0, '业务员按不属于自己的分组筛选时无数据')

await setUser(ids.admin)
console.log('PASS 0202 shop-group filters + monthly overview + grants')
