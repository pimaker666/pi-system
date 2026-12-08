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

for (const file of files) {
  let sql = await readFile(join(migrationsDir, file), 'utf8')
  sql = sql
    .replace(/^create extension if not exists .*;\s*$/gim, '')
    .replace(/^create index[^;]*gin_trgm_ops\);\s*$/gim, '')
    .replace(/create index concurrently if not exists/gi, 'create index if not exists')
    .replace(/create index concurrently/gi, 'create index')
  await db.exec(sql)
}
console.log(`APPLY PASS ${files.length} migrations`)

async function scalar(sql) {
  const result = await db.query(sql)
  return result.rows[0] ? Object.values(result.rows[0])[0] : null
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

async function expectError(promise, pattern, message) {
  try {
    await promise
  } catch (error) {
    const text = String(error?.message ?? error)
    assert.match(text, pattern, `${message}: ${text}`)
    return
  }
  throw new Error(`FAIL ${message}: expected an error`)
}

const table = 'finance_business_order_operator_commission_item_rates'

assert.equal(
  await scalar(`
    select count(*)::int from information_schema.columns
    where table_schema = 'public' and table_name = '${table}'
      and column_name in ('business_order_item_id', 'operator_id', 'product_commission_rate')
  `),
  3,
  '0170 creates the per-product-line rate columns',
)

const finance = '11111111-1111-4111-8111-111111111111'
const operator = '22222222-2222-4222-8222-222222222222'
const otherOperator = '33333333-3333-4333-8333-333333333333'
const salesperson = '44444444-4444-4444-8444-444444444444'

await db.exec(`
  insert into auth.users (id, email) values
    ('${finance}', 'finance@example.com'),
    ('${operator}', 'operator@example.com'),
    ('${otherOperator}', 'other@example.com'),
    ('${salesperson}', 'sales@example.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${finance}';
  update public.profiles set role = 'operations', status = 'approved', full_name = '运营甲' where id = '${operator}';
  update public.profiles set role = 'operations', status = 'approved', full_name = '运营乙' where id = '${otherOperator}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务' where id = '${salesperson}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;
`)

const orderId = await scalar(`
  insert into public.business_orders
    (order_number, status, customer_snapshot, salesperson_id, order_date,
     fulfillment_type, currency, exchange_rate_to_cny,
     items_subtotal, shipping_fee, total_amount, created_at, updated_at)
  values
    ('0170-TEST-ORDER', 'approved', '{}'::jsonb, '${salesperson}', current_date,
     'stock', 'CNY', 1, 100, 0, 100, now(), now())
  returning id
`)

await db.exec(`
  insert into public.business_order_items
    (order_id, sku_snapshot, name_snapshot, unit_snapshot, quantity, unit_price, source_type, origin, created_at)
  values
    ('${orderId}', 'SKU-0170-A', 'Product A', 'pcs', 10, 5, 'legacy', 'original', now()),
    ('${orderId}', 'SKU-0170-B', 'Product B', 'pcs', 10, 5, 'legacy', 'original', now());
`)
const itemA = await scalar(`select id from public.business_order_items where order_id = '${orderId}' and sku_snapshot = 'SKU-0170-A'`)
const itemB = await scalar(`select id from public.business_order_items where order_id = '${orderId}' and sku_snapshot = 'SKU-0170-B'`)

await expectError(
  db.query(
    `insert into public.${table}
       (business_order_id, operator_id, business_order_item_id, product_commission_rate)
     values ('${orderId}', '${operator}', '${itemA}', 101)`,
  ),
  /bo_operator_item_rate_valid/,
  'per-line rate must stay within 0-100',
)

// 财务可写入，其他运营不可写；本人只看到自己的产品行提点。
await setUser(finance)
await db.query(
  `insert into public.${table}
     (business_order_id, operator_id, business_order_item_id, product_commission_rate, created_by, updated_by)
   values ('${orderId}', '${operator}', '${itemA}', 2.5, '${finance}', '${finance}')`,
)
await db.query(
  `insert into public.${table}
     (business_order_id, operator_id, business_order_item_id, product_commission_rate, created_by, updated_by)
   values ('${orderId}', '${operator}', '${itemB}', 2.5, '${finance}', '${finance}')`,
)
console.log('PASS finance can write per-product-line rates')

await setUser(otherOperator)
await expectError(
  db.query(
    `insert into public.${table}
       (business_order_id, operator_id, business_order_item_id, product_commission_rate)
     values ('${orderId}', '${operator}', '${itemB}', 1)`,
  ),
  /row-level security|permission denied/i,
  'non-finance cannot write per-line rates',
)
assert.equal(
  await scalar(`select count(*)::int from public.${table}`),
  0,
  'other operator cannot see someone else rate',
)

await setUser(operator)
assert.equal(
  await scalar(`select count(*)::int from public.${table}`),
  2,
  'operator can see own per-line rates',
)

await setUser(salesperson)
assert.equal(
  await scalar(`select count(*)::int from public.${table}`),
  2,
  'salesperson can see per-line rates on own order',
)
await asSuper()

await db.query(
  `insert into public.finance_business_order_operator_commission_clearances
     (business_order_id, operator_id, period, status, submitted_by)
   values ('${orderId}', '${operator}', date_trunc('month', current_date)::date, 'pending', '${finance}')`,
)

await setUser(finance)
await expectError(
  db.query(`update public.${table} set product_commission_rate = 3 where business_order_item_id = '${itemA}'`),
  /locked by an active clearance/,
  'pending clearance locks per-line rates',
)

await asSuper()
await db.query(
  `update public.finance_business_order_operator_commission_clearances
      set status = 'rejected'
    where business_order_id = '${orderId}' and operator_id = '${operator}'`,
)
await setUser(finance)
await db.query(`update public.${table} set product_commission_rate = 3 where business_order_item_id = '${itemA}'`)
console.log('PASS rejected clearance allows editing again')

await asSuper()
await db.query(
  `update public.finance_business_order_operator_commission_clearances
      set status = 'confirmed'
    where business_order_id = '${orderId}' and operator_id = '${operator}'`,
)
await setUser(finance)
await expectError(
  db.query(`delete from public.${table} where business_order_id = '${orderId}'`),
  /locked by an active clearance/,
  'confirmed clearance locks deletes',
)
await asSuper()

const before = await scalar(`select count(*)::int from public.${table}`)
await db.exec(await readFile(join(migrationsDir, '0170_operator_commission_item_rates.sql'), 'utf8'))
const after = await scalar(`select count(*)::int from public.${table}`)
assert.equal(after, before, '0170 is repeatable')

await db.close()
console.log('VERIFY 0170 PASS')
