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

const migration = '0198_workbench_dual_currency.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
console.log('PASS 0198 is idempotent')

async function setUser(userId) {
  await db.exec('reset role')
  await db.query(`select set_config('request.jwt.claim.sub', '${userId}', false)`)
  await db.exec('set role authenticated')
}

async function asSuper() {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub', '', false)")
}

const ids = {
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  salesCny: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  salesUsd: 'cccccccc-3333-4333-8333-cccccccccccc',
  salesPending: 'dddddddd-4444-4444-8444-dddddddddddd',
  customer: '11111111-7777-4777-8777-111111111111',
  orderCny1: '33333333-0001-4001-8001-333333333331',
  orderCny2: '33333333-0002-4002-8002-333333333332',
  orderUsdMixed: '33333333-0003-4003-8003-333333333333',
  orderUsd1: '33333333-0004-4004-8004-333333333334',
  orderUsd2: '33333333-0005-4005-8005-333333333335',
  orderUsd3: '33333333-0006-4006-8006-333333333336',
  orderUsdVoid: '33333333-0007-4007-8007-333333333337',
  orderUsdOtherMonth: '33333333-0008-4008-8008-333333333338',
  orderPending: '33333333-0009-4009-8009-333333333339',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-wb@example.com'),
    ('${ids.salesCny}', 'sales-cny@example.com'),
    ('${ids.salesUsd}', 'sales-usd@example.com'),
    ('${ids.salesPending}', 'sales-pending@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '人民币业务' where id = '${ids.salesCny}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '美元业务' where id = '${ids.salesUsd}';
  update public.profiles set role = 'sales', status = 'pending', full_name = '待审业务' where id = '${ids.salesPending}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, created_by)
  values ('${ids.customer}', '双币种测试客户', '${ids.admin}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    items_subtotal, shipping_fee, total_amount
  ) values
    (
      '${ids.orderCny1}', 'WB-CNY-1', '${ids.customer}', '{"name":"双币种测试客户"}',
      '${ids.salesCny}', '2026-12-05', 'approved', 'stock', 'CNY', 1, 1200, 0, 1200
    ),
    (
      '${ids.orderCny2}', 'WB-CNY-2', '${ids.customer}', '{"name":"双币种测试客户"}',
      '${ids.salesCny}', '2026-12-08', 'approved', 'stock', 'CNY', 1, 800, 0, 800
    ),
    (
      '${ids.orderUsdMixed}', 'WB-USD-MIX', '${ids.customer}', '{"name":"双币种测试客户"}',
      '${ids.salesCny}', '2026-12-09', 'approved', 'stock', 'USD', 7.1, 100, 0, 100
    ),
    (
      '${ids.orderUsd1}', 'WB-USD-1', '${ids.customer}', '{"name":"双币种测试客户"}',
      '${ids.salesUsd}', '2026-12-10', 'approved', 'stock', 'USD', 7.1, 1000, 0, 1000
    ),
    (
      '${ids.orderUsd2}', 'WB-USD-2', '${ids.customer}', '{"name":"双币种测试客户"}',
      '${ids.salesUsd}', '2026-12-11', 'approved', 'stock', 'USD', 7.1, 250.50, 0, 250.50
    ),
    (
      '${ids.orderUsd3}', 'WB-USD-3', '${ids.customer}', '{"name":"双币种测试客户"}',
      '${ids.salesUsd}', '2026-12-12', 'approved', 'stock', 'USD', 7.1, 49.50, 0, 49.50
    ),
    (
      '${ids.orderUsdVoid}', 'WB-USD-VOID', '${ids.customer}', '{"name":"双币种测试客户"}',
      '${ids.salesUsd}', '2026-12-12', 'approved', 'stock', 'USD', 7.1, 9999, 0, 9999
    ),
    (
      '${ids.orderUsdOtherMonth}', 'WB-USD-NOV', '${ids.customer}', '{"name":"双币种测试客户"}',
      '${ids.salesUsd}', '2026-11-20', 'approved', 'stock', 'USD', 7.1, 888, 0, 888
    );

  select set_config('app.void_business_order_rpc', 'true', false);
  update public.business_orders
  set voided_at = now(), voided_by = '${ids.admin}', void_reason = 'test void'
  where id = '${ids.orderUsdVoid}';
  select set_config('app.void_business_order_rpc', 'false', false);

  insert into public.business_performance_targets (
    period_type, period_key, salesperson_id, target_amount_cny
  ) values
    ('month', '2026-12', '${ids.salesCny}', 5000),
    ('month', '2026-12', '${ids.salesUsd}', 10000);
`)

const grants = await db.query(`
  select
    has_function_privilege('authenticated', 'public.get_business_performance_target_breakdown(text, text)', 'execute') as auth_breakdown,
    has_function_privilege('anon', 'public.get_business_performance_target_breakdown(text, text)', 'execute') as anon_breakdown,
    has_function_privilege('service_role', 'public.get_business_performance_target_breakdown(text, text)', 'execute') as service_breakdown,
    has_function_privilege('authenticated', 'public.get_business_performance_summary(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[])', 'execute') as auth_summary,
    has_function_privilege('anon', 'public.get_business_performance_summary(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[])', 'execute') as anon_summary,
    has_function_privilege('service_role', 'public.get_business_performance_summary(date, date, date, date, date, date, uuid[], uuid[], uuid[], text[])', 'execute') as service_summary
`)
assert.deepEqual(grants.rows[0], {
  auth_breakdown: true,
  anon_breakdown: false,
  service_breakdown: true,
  auth_summary: true,
  anon_summary: false,
  service_summary: true,
})

// 管理员：两个 RPC 均返回分币种金额与订单数
await setUser(ids.admin)
const breakdown = (await db.query(
  `select salesperson_id, actual_amount_cny, actual_amount_cny_native, actual_amount_usd,
          order_count, order_count_cny, order_count_usd
   from public.get_business_performance_target_breakdown('month', '2026-12')`,
)).rows
assert.equal(breakdown.length, 3, '仅包含 approved 的 sales/supervisor/admin')
const cnyRow = breakdown.find((row) => row.salesperson_id === ids.salesCny)
const usdRow = breakdown.find((row) => row.salesperson_id === ids.salesUsd)
assert.ok(cnyRow && usdRow)
assert.equal(Number(cnyRow.actual_amount_cny), 2710, '目标口径 total_cny 含美元订单折算')
assert.equal(Number(cnyRow.actual_amount_cny_native), 2000, '人民币榜只统计人民币原币订单')
assert.equal(Number(cnyRow.actual_amount_usd), 100, '同一业务员同时出现在人民币榜和美元榜')
assert.equal(Number(cnyRow.order_count), 3)
assert.equal(Number(cnyRow.order_count_cny), 2)
assert.equal(Number(cnyRow.order_count_usd), 1)
assert.equal(Number(usdRow.actual_amount_cny), 9230)
assert.equal(Number(usdRow.actual_amount_cny_native), 0)
assert.equal(Number(usdRow.actual_amount_usd), 1300, '纯美元业务员不再被人民币口径过滤')
assert.equal(Number(usdRow.order_count), 3)
assert.equal(Number(usdRow.order_count_cny), 0)
assert.equal(Number(usdRow.order_count_usd), 3)

const summary = (await db.query(
  `select * from public.get_business_performance_summary(
     p_date_from => '2026-12-01'::date,
     p_date_to => '2026-12-31'::date
   )`,
)).rows[0]
assert.equal(Number(summary.order_count), 6)
assert.equal(Number(summary.order_count_cny), 2)
assert.equal(Number(summary.order_count_usd), 4)
assert.equal(Number(summary.order_total_cny), 11940)
assert.equal(Number(summary.order_total_usd), 1400)
assert.equal(Number(summary.order_total_cny_native), 2000)

// 业务员：只能看到本人，且汇总按可见范围过滤
await setUser(ids.salesCny)
const ownBreakdown = (await db.query(
  `select salesperson_id, actual_amount_cny, actual_amount_cny_native, actual_amount_usd, order_count_cny, order_count_usd
   from public.get_business_performance_target_breakdown('month', '2026-12')`,
)).rows
assert.equal(ownBreakdown.length, 1)
assert.equal(ownBreakdown[0].salesperson_id, ids.salesCny)
assert.equal(Number(ownBreakdown[0].actual_amount_cny), 2710)
assert.equal(Number(ownBreakdown[0].actual_amount_cny_native), 2000)
assert.equal(Number(ownBreakdown[0].actual_amount_usd), 100)
assert.equal(Number(ownBreakdown[0].order_count_cny), 2)
assert.equal(Number(ownBreakdown[0].order_count_usd), 1)

const ownSummary = (await db.query(
  `select * from public.get_business_performance_summary(
     p_date_from => '2026-12-01'::date,
     p_date_to => '2026-12-31'::date
   )`,
)).rows[0]
assert.equal(Number(ownSummary.order_count), 3)
assert.equal(Number(ownSummary.order_count_cny), 2)
assert.equal(Number(ownSummary.order_count_usd), 1)
assert.equal(Number(ownSummary.order_total_cny), 2710)
assert.equal(Number(ownSummary.order_total_cny_native), 2000)
assert.equal(Number(ownSummary.order_total_usd), 100)

// 未审批用户不可见其他数据
await setUser(ids.salesPending)
const pendingBreakdown = (await db.query(
  `select * from public.get_business_performance_target_breakdown('month', '2026-12')`,
)).rows
assert.equal(pendingBreakdown.length, 0)

await asSuper()
const columns = await db.query(`
  select proname, pg_get_function_result(oid) as result
  from pg_proc
  where proname in (
    'get_business_performance_target_breakdown',
    'get_business_performance_summary'
  )
  order by proname
`)
for (const row of columns.rows) {
  assert.match(row.result, /order_count_cny/, `${row.proname} returns order_count_cny`)
  assert.match(row.result, /order_count_usd/, `${row.proname} returns order_count_usd`)
}
assert.match(
  columns.rows.find((row) => row.proname === 'get_business_performance_target_breakdown').result,
  /actual_amount_cny_native/,
  'target breakdown returns actual_amount_cny_native',
)
assert.match(
  columns.rows.find((row) => row.proname === 'get_business_performance_target_breakdown').result,
  /actual_amount_usd/,
  'target breakdown returns actual_amount_usd',
)

await db.close()
console.log('ALL PASS 0198_workbench_dual_currency')
