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
    .replace(/^create extension[^;]+;\s*$/gim, '')
    .replace(/^create index[^;]*gin_trgm_ops[^;]*;\s*$/gim, '')
    .replace(/create index concurrently if not exists/gi, 'create index if not exists')
    .replace(/create index concurrently/gi, 'create index')
  await db.exec(sql)
}

for (const file of files) await apply(file)
console.log(`APPLY PASS ${files.length} migrations`)

const migration = '0193_shipment_track_number_update.sql'
assert(files.includes(migration), '0193 is included in the replay chain')
await apply(migration)
console.log('PASS 0193 is idempotent')

async function scalar(sql, params) {
  const result = await db.query(sql, params)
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
    const text = String(error?.message ?? error)
    assert.match(text, pattern, `${message}: ${text}`)
    return
  }
  throw new Error(`FAIL ${message}: expected an error`)
}

const ids = {
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  salesA: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  salesB: 'cccccccc-3333-4333-8333-cccccccccccc',
  customerA: '11111111-7777-4777-8777-111111111111',
  orderA: '33333333-9999-4999-8999-333333333333',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin@example.com'),
    ('${ids.salesA}', 'a@example.com'),
    ('${ids.salesB}', 'b@example.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务A' where id = '${ids.salesA}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务B' where id = '${ids.salesB}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;
  insert into public.customers (id, name, created_by)
  values ('${ids.customerA}', '客户A', '${ids.salesA}');
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    fulfillment_type, currency, exchange_rate_to_cny, tracking_number
  ) values (
    '${ids.orderA}', 'LOG-0193-A', '${ids.customerA}',
    '{"name":"客户A","tag_color":"#1e88e5"}',
    '${ids.salesA}', current_date, 'stock', 'USD', 1, '385040682589'
  );
  insert into public.business_order_shipments (order_id, shipped_at, tracking_number)
  values ('${ids.orderA}', now(), '3850-4068-2589');
`)

// 自动匹配订单的运单：改单号后按新单号重新匹配，原字段保留并清空旧轨迹
await setUser(ids.salesA)
const trackId = await scalar(
  `select public.upsert_shipment_track('3850-4068-2589', '保留备注')`,
)
assert.equal(
  await scalar(`select order_id from public.shipment_tracks where id = '${trackId}'`),
  ids.orderA,
  'auto link binds to matching order shipment',
)
const oldUpdatedAt = await scalar(
  `select updated_at::text from public.shipment_tracks where id = '${trackId}'`,
)
await asSuper()
await db.query(
  `update public.shipment_tracks
   set latest_status = '旧状态', events = '[{"date":"2026-01-01","loc":"x","text":"旧轨迹"}]'::jsonb,
       local_status = 'delivered', fetch_error = '旧错误', freight_cost = 88.5
   where id = '${trackId}'`,
)

await setUser(ids.salesA)
const secondTrackId = await scalar(
  `select public.upsert_shipment_track('SECOND0193001', null)`,
)
await expectError(
  () => db.query(`select public.update_shipment_track_number('${trackId}', 'bad number!', null)`),
  /Invalid tracking number/,
  'invalid tracking number is rejected',
)
await expectError(
  () =>
    db.query(
      `select public.update_shipment_track_number('${trackId}', 'SECOND-0193001', '${oldUpdatedAt}')`,
    ),
  /Tracking number already exists/,
  'duplicate tracking number is rejected',
)
await expectError(
  () =>
    db.query(
      `select public.update_shipment_track_number('${trackId}', 'NEW0193000001', '2000-01-01T00:00:00Z')`,
    ),
  /modified by someone else/,
  'stale expected_updated_at is rejected',
)

const updated = await scalar(
  `select public.update_shipment_track_number('${trackId}', 'new-0193 000001', '${oldUpdatedAt}')`,
)
assert.equal(updated, 'NEW0193000001', 'new tracking number is normalized and returned')
const row = (await db.query(
  `select tracking_number, local_note, freight_cost, order_id, customer_id, customer_name,
          events, latest_status, local_status, fetch_error, last_fetched_at,
          updated_at > $2::timestamptz as bumped
   from public.shipment_tracks where id = $1`,
  [trackId, oldUpdatedAt],
)).rows[0]
assert.equal(row.tracking_number, 'NEW0193000001')
assert.equal(row.local_note, '保留备注', 'local note is preserved')
assert.equal(Number(row.freight_cost), 88.5, 'freight cost is preserved')
assert.equal(row.order_id, null, 'auto link re-evaluates against the new number')
assert.deepEqual(row.events, [], 'old events are cleared')
assert.equal(row.latest_status, null, 'old latest status is cleared')
assert.equal(row.local_status, '', 'old local delivered mark is cleared')
assert.equal(row.fetch_error, null, 'old fetch error is cleared')
assert.equal(row.last_fetched_at, null, 'old fetch time is cleared')
assert.equal(row.bumped, true, 'updated_at advances for optimistic locking')

// 手动关联订单保持不变
await db.query(
  `select public.update_shipment_track_number('${secondTrackId}', 'THIRD01930001', null)`,
)
await asSuper()
await db.query(
  `update public.shipment_tracks set order_id = '${ids.orderA}', link_source = 'manual' where id = '${secondTrackId}'`,
)
await setUser(ids.salesA)
await db.query(
  `select public.update_shipment_track_number('${secondTrackId}', 'FOURTH0193001', null)`,
)
assert.equal(
  await scalar(`select order_id from public.shipment_tracks where id = '${secondTrackId}'`),
  ids.orderA,
  'manual order link is preserved after changing tracking number',
)

// 不可见运单不能修改
await setUser(ids.salesB)
await expectError(
  () =>
    db.query(
      `select public.update_shipment_track_number('${trackId}', 'OTHER01930001', null)`,
    ),
  /does not exist/,
  'invisible track cannot be updated',
)

console.log('ALL PASS 0193_shipment_track_number_update')
