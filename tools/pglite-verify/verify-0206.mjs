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

const migration = '0206_shipment_freight_received.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
await apply(migration)
console.log('PASS 0206 is idempotent')

const ids = {
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  sales: 'bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb',
  customer: '11111111-7777-4777-8777-111111111111',
  order1: '33333333-0001-4001-8001-333333333331',
  order2: '33333333-0002-4002-8002-333333333332',
  trackA: '55555555-0001-4001-8001-555555555551',
  trackB: '55555555-0002-4002-8002-555555555552',
  trackC: '55555555-0003-4003-8003-555555555553',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-freight@example.com'),
    ('${ids.sales}', 'sales-freight@example.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务员' where id = '${ids.sales}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, email, phone, created_by)
  values ('${ids.customer}', '运费收款测试客户', 'freight-test@oceanlogistics.com', '+1 202 555 0115', '${ids.admin}');
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount
  ) values
    ('${ids.order1}', 'FRT-ORDER-1', '${ids.customer}', '{"name":"运费收款测试客户"}', '${ids.admin}', '2026-12-01', 'approved', 'stock', 'USD', 7.1, 100, 0, 100),
    ('${ids.order2}', 'FRT-ORDER-2', '${ids.customer}', '{"name":"运费收款测试客户"}', '${ids.admin}', '2026-12-01', 'approved', 'stock', 'CNY', 1, 100, 0, 100);

  insert into public.shipment_tracks (id, tracking_number, created_by) values
    ('${ids.trackA}', 'FRTTRACKA0001', '${ids.admin}'),
    ('${ids.trackB}', 'FRTTRACKB0002', '${ids.admin}'),
    ('${ids.trackC}', 'FRTTRACKC0003', '${ids.admin}');
`)

async function overrides() {
  const res = await db.query(`
    select order_id, track_id, amount, updated_by
    from public.shipment_freight_received_overrides
    order by created_at
  `)
  return res.rows
}

async function expectError(sql, pattern) {
  try {
    await db.exec(sql)
  } catch (err) {
    assert.match(err.message, pattern)
    return
  }
  throw new Error(`expected error matching ${pattern}`)
}

// 1) 非财务/管理员不可改
await db.exec(`select set_config('request.jwt.claim.sub', '${ids.sales}', false);`)
await expectError(
  `select public.set_shipment_track_freight_received('${ids.trackA}', 100)`,
  /Only finance or admin/,
)
assert.equal((await overrides()).length, 0)

// 2) 未关联订单：按 track_id 保存、四舍五入；重复保存覆盖同一行
await db.exec(`select set_config('request.jwt.claim.sub', '${ids.admin}', false);`)
await db.exec(`select public.set_shipment_track_freight_received('${ids.trackA}', 123.456)`)
let rows = await overrides()
assert.equal(rows.length, 1)
assert.equal(rows[0].track_id, ids.trackA)
assert.equal(rows[0].order_id, null)
assert.equal(Number(rows[0].amount), 123.46)
assert.equal(rows[0].updated_by, ids.admin)

await db.exec(`select public.set_shipment_track_freight_received('${ids.trackA}', 200)`)
rows = await overrides()
assert.equal(rows.length, 1)
assert.equal(Number(rows[0].amount), 200)

// 3) 关联订单时，按票覆盖被清理；同一订单多票共用一份订单级覆盖
await db.exec(`update public.shipment_tracks set order_id = '${ids.order1}' where id in ('${ids.trackA}', '${ids.trackB}')`)
assert.equal((await overrides()).length, 0, '切换订单时清理旧按票覆盖')

await db.exec(`select public.set_shipment_track_freight_received('${ids.trackA}', 88.5)`)
rows = await overrides()
assert.equal(rows.length, 1)
assert.equal(rows[0].order_id, ids.order1)
assert.equal(rows[0].track_id, null)
assert.equal(Number(rows[0].amount), 88.5)

await db.exec(`select public.set_shipment_track_freight_received('${ids.trackB}', 99)`)
rows = await overrides()
assert.equal(rows.length, 1, '同一订单多票不重复保存')
assert.equal(rows[0].order_id, ids.order1)
assert.equal(Number(rows[0].amount), 99)

// 4) 清除覆盖 → 恢复自动取订单值；另一订单未受影响
await db.exec(`select public.set_shipment_track_freight_received('${ids.trackC}', 66)`)
await db.exec(`select public.set_shipment_track_freight_received('${ids.trackA}', null)`)
rows = await overrides()
assert.equal(rows.length, 1)
assert.equal(rows[0].track_id, ids.trackC)
assert.equal(Number(rows[0].amount), 66)

// 5) 越界与不存在
await expectError(
  `select public.set_shipment_track_freight_received('${ids.trackA}', -1)`,
  /between 0 and 999999999/,
)
await expectError(
  `select public.set_shipment_track_freight_received('${ids.trackA}', 1000000000)`,
  /between 0 and 999999999/,
)
await expectError(
  `select public.set_shipment_track_freight_received('77777777-7777-4777-8777-777777777777', 1)`,
  /Shipment track not found/,
)

// 6) 取消关联订单时不会复活旧按票覆盖（由触发器清理）
await db.exec(`select public.set_shipment_track_freight_received('${ids.trackC}', 66)`)
assert.equal((await overrides()).length, 1)
await db.exec(`update public.shipment_tracks set order_id = '${ids.order2}' where id = '${ids.trackC}'`)
assert.equal((await overrides()).length, 0)
await db.exec(`update public.shipment_tracks set order_id = null where id = '${ids.trackC}'`)
assert.equal((await overrides()).length, 0)

// 7) 权限与 RLS
const priv = await db.query(`
  select
    has_function_privilege('anon', 'public.set_shipment_track_freight_received(uuid, numeric)', 'execute') as fn_anon,
    has_function_privilege('authenticated', 'public.set_shipment_track_freight_received(uuid, numeric)', 'execute') as fn_auth,
    has_table_privilege('authenticated', 'public.shipment_freight_received_overrides', 'select') as tbl_select,
    has_table_privilege('authenticated', 'public.shipment_freight_received_overrides', 'insert') as tbl_insert,
    has_table_privilege('anon', 'public.shipment_freight_received_overrides', 'select') as tbl_anon,
    (select relrowsecurity from pg_class where oid = 'public.shipment_freight_received_overrides'::regclass) as rls,
    (select count(*)::int from pg_trigger where tgname = 'trg_clear_track_scoped_freight_received_override' and not tgisinternal) as trigger_count
`)
assert.equal(priv.rows[0].fn_anon, false)
assert.equal(priv.rows[0].fn_auth, true)
assert.equal(priv.rows[0].tbl_select, true)
assert.equal(priv.rows[0].tbl_insert, false)
assert.equal(priv.rows[0].tbl_anon, false)
assert.equal(priv.rows[0].rls, true)
assert.equal(priv.rows[0].trigger_count, 1)

console.log('ALL 0206 VERIFICATIONS PASSED')
