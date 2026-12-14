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

const migration = '0185_shipment_track_freight_cost.sql'
if (!files.includes(migration)) throw new Error(`FAIL ${migration} is missing from replay`)
// 0185 已不是最新迁移时不再单独重放，否则会把 0186 之后重定义的成本/结清函数回退。
if (files.at(-1) === migration) {
  await apply(migration)
  console.log('PASS 0185 is idempotent')
} else {
  console.log('PASS 0185 applied in order (later migrations own final function definitions)')
}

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

async function expectError(operation, pattern, message) {
  try {
    await operation()
  } catch (error) {
    assert.match(String(error?.message ?? error), pattern, `${message}`)
    console.log(`PASS ${message}`)
    return
  }
  throw new Error(`FAIL ${message}: expected an error`)
}

const ids = {
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  finance: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  sales: 'dddddddd-4444-4444-8444-dddddddddddd',
  customer: '11111111-7777-4777-8777-111111111111',
  orderA: '33333333-9999-4999-8999-333333333333',
  orderB: '44444444-aaaa-4aaa-8aaa-444444444444',
  orderC: '55555555-bbbb-4bbb-8bbb-555555555555',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin@example.com'),
    ('${ids.finance}', 'finance@example.com'),
    ('${ids.sales}', 'sales@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${ids.finance}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务' where id = '${ids.sales}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, created_by)
  values ('${ids.customer}', 'Freight Customer', 'Freight LLC', '${ids.sales}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    fulfillment_type, currency, exchange_rate_to_cny
  ) values
    (
      '${ids.orderA}', 'FREIGHT-A', '${ids.customer}',
      '{"name":"Freight Customer","company":"Freight LLC"}',
      '${ids.sales}', current_date, 'stock', 'USD', 1
    ),
    (
      '${ids.orderB}', 'FREIGHT-B', '${ids.customer}',
      '{"name":"Freight Customer","company":"Freight LLC"}',
      '${ids.sales}', current_date, 'stock', 'USD', 1
    ),
    (
      '${ids.orderC}', 'FREIGHT-C', '${ids.customer}',
      '{"name":"Freight Customer","company":"Freight LLC"}',
      '${ids.sales}', current_date, 'stock', 'USD', 1
    );

  insert into public.business_order_shipments (order_id, shipped_at, tracking_number)
  values
    ('${ids.orderA}', now(), 'FREIGHTA001'),
    ('${ids.orderA}', now(), 'FREIGHTA002'),
    ('${ids.orderB}', now(), 'FREIGHTB001');
`)

// 管理员录入三票，两票自动关联 A，一票关联 B。
await setUser(ids.admin)
const trackA1 = await scalar(`select public.upsert_shipment_track('FREIGHTA001', null)`)
const trackA2 = await scalar(`select public.upsert_shipment_track('FREIGHTA002', null)`)
const trackB1 = await scalar(`select public.upsert_shipment_track('FREIGHTB001', null)`)
assert.ok(trackA1 && trackA2 && trackB1, 'tracks created')

// 业务员不能维护运费成本。
await setUser(ids.sales)
await expectError(
  () => db.query(`select public.set_shipment_track_freight_cost('${trackA1}', 100)`),
  /Only finance or admin/,
  'sales cannot edit shipment freight cost',
)

// 财务录入两票 A 的成本，订单 A 自动合计。
await setUser(ids.finance)
await db.query(`select public.set_shipment_track_freight_cost('${trackA1}', 100.5)`)
await db.query(`select public.set_shipment_track_freight_cost('${trackA2}', 200.25)`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`)),
  300.75,
  'two tracks of the same order are summed into commission freight cost',
)
assert.equal(
  await scalar(`select freight_cost_source from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`),
  'shipment',
  'commission freight cost is marked as shipment sourced',
)
assert.equal(
  await scalar(`select count(*)::int from public.finance_business_order_commissions where business_order_id = '${ids.orderB}'`),
  0,
  'an order without recorded shipment cost keeps no automatic commission row',
)

// 管理员也可以维护另一单。
await setUser(ids.admin)
await db.query(`select public.set_shipment_track_freight_cost('${trackB1}', 50)`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderB}'`)),
  50,
  'admin can edit freight cost and sync the order total',
)

// 把 A 的一票改到 B，两个订单都重算。
await asSuper()
await db.query(`update public.shipment_tracks set order_id = '${ids.orderB}' where id = '${trackA2}'`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`)),
  100.5,
  'moving a track out recalculates the old order',
)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderB}'`)),
  250.25,
  'moving a track in recalculates the new order',
)

// 清空 A 最后一票成本，订单 A 归零且来源仍为物流。
await setUser(ids.finance)
await db.query(`select public.set_shipment_track_freight_cost('${trackA1}', 0)`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`)),
  0,
  'clearing all shipment costs sets the order total to zero',
)
assert.equal(
  await scalar(`select freight_cost_source from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`),
  'shipment',
  'shipment source is retained after clearing costs',
)

// 删除成本票后 B 重算。
await asSuper()
await db.query(`delete from public.shipment_tracks where id = '${trackB1}'`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderB}'`)),
  200.25,
  'deleting a costed track recalculates the order total',
)

// 人工维护的订单成本不会被新关联的 0 成本运单覆盖。
await asSuper()
await db.query(`
  insert into public.finance_business_order_commissions (
    business_order_id, freight_cost, freight_commission_rate, freight_cost_source
  ) values ('${ids.orderC}', 888, 10, 'manual')
`)
await setUser(ids.admin)
const trackC1 = await scalar(`select public.upsert_shipment_track('FREIGHTC001', null)`)
await db.query(`select public.set_shipment_track_order('${trackC1}', '${ids.orderC}')`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderC}'`)),
  888,
  'linking a zero-cost track does not overwrite a manual freight cost',
)
await db.query(`select public.set_shipment_track_freight_cost('${trackC1}', 12)`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderC}'`)),
  12,
  'first recorded shipment cost replaces manual cost with the shipment total',
)

console.log('ALL PASS 0185_shipment_track_freight_cost')
