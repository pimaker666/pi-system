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

const migration = '0200_dashboard_monthly_currency.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
if (files.includes('0201_profile_shop_groups.sql')) {
  // 0201 已用 4 参数签名替换 0200 的 3 参数版本；重放旧迁移会重新产生重载歧义。
  await apply('0201_profile_shop_groups.sql')
  console.log('PASS 0200 superseded by 0201 (idempotent)')
} else {
  await apply(migration)
  console.log('PASS 0200 is idempotent')
}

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
  salesA: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  salesB: 'cccccccc-3333-4333-8333-cccccccccccc',
  salesPending: 'dddddddd-4444-4444-8444-dddddddddddd',
  customer: '11111111-7777-4777-8777-111111111111',
  orderA1: '33333333-0001-4001-8001-333333333331',
  orderA2: '33333333-0002-4002-8002-333333333332',
  orderAUsd: '33333333-0003-4003-8003-333333333333',
  orderBUsd: '33333333-0004-4004-8004-333333333334',
  orderBVoid: '33333333-0005-4005-8005-333333333335',
  orderBNov: '33333333-0006-4006-8006-333333333336',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-month@example.com'),
    ('${ids.salesA}', 'sales-a-month@example.com'),
    ('${ids.salesB}', 'sales-b-month@example.com'),
    ('${ids.salesPending}', 'sales-pending-month@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务甲' where id = '${ids.salesA}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务乙' where id = '${ids.salesB}';
  update public.profiles set role = 'sales', status = 'pending', full_name = '待审业务' where id = '${ids.salesPending}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, created_by)
  values ('${ids.customer}', '月度双币种测试客户', '${ids.admin}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    items_subtotal, shipping_fee, total_amount
  ) values
    (
      '${ids.orderA1}', 'MON-CNY-1', '${ids.customer}', '{"name":"月度双币种测试客户"}',
      '${ids.salesA}', '2026-12-05', 'approved', 'stock', 'CNY', 1, 1200, 0, 1200
    ),
    (
      '${ids.orderA2}', 'MON-CNY-2', '${ids.customer}', '{"name":"月度双币种测试客户"}',
      '${ids.salesA}', '2026-12-08', 'approved', 'stock', 'CNY', 1, 800, 0, 800
    ),
    (
      '${ids.orderAUsd}', 'MON-USD-A', '${ids.customer}', '{"name":"月度双币种测试客户"}',
      '${ids.salesA}', '2026-12-09', 'approved', 'stock', 'USD', 7.1, 100, 0, 100
    ),
    (
      '${ids.orderBUsd}', 'MON-USD-B', '${ids.customer}', '{"name":"月度双币种测试客户"}',
      '${ids.salesB}', '2026-12-10', 'approved', 'stock', 'USD', 7.1, 500, 0, 500
    ),
    (
      '${ids.orderBVoid}', 'MON-USD-VOID', '${ids.customer}', '{"name":"月度双币种测试客户"}',
      '${ids.salesB}', '2026-12-12', 'approved', 'stock', 'USD', 7.1, 9999, 0, 9999
    ),
    (
      '${ids.orderBNov}', 'MON-USD-NOV', '${ids.customer}', '{"name":"月度双币种测试客户"}',
      '${ids.salesB}', '2026-11-20', 'approved', 'stock', 'USD', 7.1, 300, 0, 300
    );

  select set_config('app.void_business_order_rpc', 'true', false);
  update public.business_orders
  set voided_at = now(), voided_by = '${ids.admin}', void_reason = 'test void'
  where id = '${ids.orderBVoid}';
  select set_config('app.void_business_order_rpc', 'false', false);
`)

const grants = await db.query(`
  select
    has_function_privilege('authenticated', 'public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])', 'execute') as auth_fn,
    has_function_privilege('anon', 'public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])', 'execute') as anon_fn,
    has_function_privilege('service_role', 'public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])', 'execute') as service_fn
`)
assert.deepEqual(grants.rows[0], { auth_fn: true, anon_fn: false, service_fn: true })

const selectSql = `select month_key, currency, order_count, total_amount
  from public.get_business_performance_monthly_currency(
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date
  )
  order by month_key, currency`

await setUser(ids.admin)
const adminRows = (await db.query(selectSql)).rows
assert.deepEqual(
  adminRows.map((row) => [row.month_key, row.currency, Number(row.order_count), Number(row.total_amount)]),
  [
    ['2026-11', 'USD', 1, 300],
    ['2026-12', 'CNY', 2, 2000],
    ['2026-12', 'USD', 2, 600],
  ],
  '管理员看到全部未作废订单，按月份与币种分组',
)

const filteredRows = (await db.query(
  `select month_key, currency, order_count, total_amount
   from public.get_business_performance_monthly_currency(
     p_date_from => '2026-01-01'::date,
     p_date_to => '2026-12-31'::date,
     p_salesperson_ids => array['${ids.salesA}']::uuid[]
   )
   order by month_key, currency`,
)).rows
assert.deepEqual(
  filteredRows.map((row) => [row.month_key, row.currency, Number(row.order_count), Number(row.total_amount)]),
  [
    ['2026-12', 'CNY', 2, 2000],
    ['2026-12', 'USD', 1, 100],
  ],
  '按业务员过滤只汇总指定人员订单',
)

await setUser(ids.salesA)
const salesARows = (await db.query(selectSql)).rows
assert.deepEqual(
  salesARows.map((row) => [row.month_key, row.currency, Number(row.order_count), Number(row.total_amount)]),
  [
    ['2026-12', 'CNY', 2, 2000],
    ['2026-12', 'USD', 1, 100],
  ],
  '业务员未传过滤参数时仍只看到本人订单',
)

await setUser(ids.salesB)
const salesBRows = (await db.query(selectSql)).rows
assert.deepEqual(
  salesBRows.map((row) => [row.month_key, row.currency, Number(row.order_count), Number(row.total_amount)]),
  [
    ['2026-11', 'USD', 1, 300],
    ['2026-12', 'USD', 1, 500],
  ],
  '作废订单不计入',
)

await setUser(ids.salesPending)
const pendingRows = (await db.query(selectSql)).rows
assert.equal(pendingRows.length, 0, '待审用户不可见')

await asSuper()
const columns = await db.query(`
  select pg_get_function_result(oid) as result
  from pg_proc
  where proname = 'get_business_performance_monthly_currency'
`)
assert.equal(columns.rows.length, 1)
assert.match(columns.rows[0].result, /month_key/)
assert.match(columns.rows[0].result, /currency/)
assert.match(columns.rows[0].result, /order_count/)
assert.match(columns.rows[0].result, /total_amount/)

await db.close()
console.log('ALL PASS 0200_dashboard_monthly_currency')
