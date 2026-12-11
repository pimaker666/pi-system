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

const migration = '0181_shipment_tracking.sql'
if (files.at(-1) !== migration) throw new Error('FAIL 0181 is not the latest migration')
await apply(migration)
console.log('PASS 0181 is idempotent')

async function scalar(sql) {
  const result = await db.query(sql)
  return result.rows[0] ? Object.values(result.rows[0])[0] : null
}

async function setUser(userId) {
  await db.exec('reset role')
  await db.query(`select set_config('request.jwt.claim.sub', '${userId}', false)`)
  await db.exec('set role authenticated')
}

async function setService() {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub', '', false)")
  await db.exec('set role service_role')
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
  finance: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  supervisor: 'cccccccc-3333-4333-8333-cccccccccccc',
  subSales: 'dddddddd-4444-4444-8444-dddddddddddd',
  otherSales: 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee',
  pending: 'ffffffff-6666-4666-8666-ffffffffffff',
  customerSub: '11111111-7777-4777-8777-111111111111',
  customerOther: '22222222-8888-4888-8888-222222222222',
  orderSub: '33333333-9999-4999-8999-333333333333',
  orderOther: '44444444-aaaa-4aaa-8aaa-444444444444',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin@example.com'),
    ('${ids.finance}', 'finance@example.com'),
    ('${ids.supervisor}', 'supervisor@example.com'),
    ('${ids.subSales}', 'sub@example.com'),
    ('${ids.otherSales}', 'other@example.com'),
    ('${ids.pending}', 'pending@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${ids.finance}';
  update public.profiles set role = 'supervisor', status = 'approved', full_name = '主管' where id = '${ids.supervisor}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '下属业务' where id = '${ids.subSales}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '其他业务' where id = '${ids.otherSales}';
  update public.profiles set role = 'sales', status = 'pending', full_name = '待审核' where id = '${ids.pending}';
  update public.profiles set supervisor_id = '${ids.supervisor}' where id = '${ids.subSales}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, created_by)
  values
    ('${ids.customerSub}', 'Sub Customer', 'Sub LLC', '${ids.subSales}'),
    ('${ids.customerOther}', 'Other Customer', 'Other LLC', '${ids.otherSales}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    fulfillment_type, currency, exchange_rate_to_cny, tracking_number
  ) values
    (
      '${ids.orderSub}', 'LOG-0181-SUB', '${ids.customerSub}',
      '{"name":"Sub Customer","company":"Sub LLC","tag_color":"#1e88e5"}',
      '${ids.subSales}', current_date, 'stock', 'USD', 1, '3850 4068 2589'
    ),
    (
      '${ids.orderOther}', 'LOG-0181-OTHER', '${ids.customerOther}',
      '{"name":"Other Customer","company":"Other LLC","tag_color":"#ef4444"}',
      '${ids.otherSales}', current_date, 'stock', 'USD', 1, '1Z999AA10123456784'
    );

  insert into public.business_order_shipments (order_id, shipped_at, tracking_number)
  values
    ('${ids.orderSub}', now(), '3850-4068-2589'),
    ('${ids.orderOther}', now(), '1Z999AA10123456784');
`)

// Admin 录入两票已关联订单的运单，再加一票未关联运单
await setUser(ids.admin)
const subTrackId = await scalar(
  `select public.upsert_shipment_track('3850-4068-2589', '下属订单')`,
)
const otherTrackId = await scalar(
  `select public.upsert_shipment_track('1Z999AA10123456784', null)`,
)
const adminUnlinkedId = await scalar(
  `select public.upsert_shipment_track('ADMINONLY123', '管理员未关联')`,
)
assert.equal(await scalar('select count(*)::int from public.shipment_tracks'), 3, 'admin sees all tracks')
assert.equal(
  await scalar(`select customer_name from public.shipment_tracks where id = '${subTrackId}'`),
  'Sub Customer',
  'auto relink copies the visible order customer',
)

// 业务员：只看自己订单关联的运单；自己新建未关联运单也只自己可见
await setUser(ids.subSales)
assert.equal(
  await scalar('select count(*)::int from public.shipment_tracks'),
  1,
  'sales sees only tracks linked to their own orders',
)
const subOwnId = await scalar(
  `select public.upsert_shipment_track('SUBONLY98765', '下属自己录入')`,
)
assert.equal(
  await scalar('select count(*)::int from public.shipment_tracks'),
  2,
  'sales sees their own unlinked track as well',
)
assert.equal(
  await scalar(
    `select public.upsert_shipment_track('3850-4068-2589', '下属补充备注')`,
  ),
  subTrackId,
  'sales can update the note of a track linked to their own order',
)
assert.equal(
  await scalar(`select local_note from public.shipment_tracks where id = '${subTrackId}'`),
  '下属补充备注',
  'note update is persisted',
)
await expectError(
  () => db.query(`select public.upsert_shipment_track('1Z999AA10123456784', '越权')`),
  /不在你的可见范围/,
  'sales cannot take over another salesperson tracking number',
)
await expectError(
  () => db.query(`select public.update_shipment_track('${otherTrackId}', '越权', null)`),
  /does not exist/,
  'sales cannot update another salesperson track by id',
)
await expectError(
  () => db.query(`select public.delete_shipment_track('${otherTrackId}')`),
  /does not exist/,
  'sales cannot delete another salesperson track by id',
)
await expectError(
  () => db.query(
    `select public.set_shipment_track_order('${subOwnId}', '${ids.orderOther}')`,
  ),
  /Business order does not exist/,
  'sales cannot link their track to an invisible order',
)
await db.query(`select public.set_shipment_track_order('${subOwnId}', '${ids.orderSub}')`)
assert.equal(
  await scalar(`select order_id from public.shipment_tracks where id = '${subOwnId}'`),
  ids.orderSub,
  'sales can manually link their track to their own order',
)

// 主管：本人 + 递归下属；不能看到其他业务
await setUser(ids.supervisor)
assert.equal(
  await scalar('select count(*)::int from public.shipment_tracks'),
  2,
  'supervisor sees subordinate tracks only',
)
await db.query(`select public.update_shipment_track('${subOwnId}', '主管备注', null)`)
assert.equal(
  await scalar(`select local_note from public.shipment_tracks where id = '${subOwnId}'`),
  '主管备注',
  'supervisor can edit a subordinate track',
)
await expectError(
  () => db.query(`select public.update_shipment_track('${otherTrackId}', '越权', null)`),
  /does not exist/,
  'supervisor cannot edit a non-subordinate track',
)

// 其他业务：只看自己的订单运单
await setUser(ids.otherSales)
assert.equal(
  await scalar('select count(*)::int from public.shipment_tracks'),
  1,
  'other sales sees only their own order track',
)
await db.query(`select public.update_shipment_track('${otherTrackId}', '其他业务备注', null)`)
assert.equal(
  await scalar(`select local_note from public.shipment_tracks where id = '${otherTrackId}'`),
  '其他业务备注',
  'sales can edit a track linked to their own order',
)
await expectError(
  () => db.query(`select public.upsert_shipment_track('SUBONLY98765', '越权')`),
  /不在你的可见范围/,
  'sales cannot claim another salesperson unlinked track',
)
assert.ok(
  await scalar(`select public.upsert_shipment_track('OTHERONLY123', null)`),
  'sales can add their own unlinked track',
)
assert.equal(
  await scalar('select count(*)::int from public.shipment_tracks'),
  2,
  'other sales sees their own two tracks',
)

// 财务：全部可见，可维护任意运单
await setUser(ids.finance)
assert.equal(
  await scalar('select count(*)::int from public.shipment_tracks'),
  5,
  'finance sees every track',
)
await db.query(`select public.update_shipment_track('${adminUnlinkedId}', '财务备注', null)`)
assert.equal(
  await scalar(
    `select local_note from public.shipment_tracks where id = '${adminUnlinkedId}'`,
  ),
  '财务备注',
  'finance can edit any track',
)
assert.equal(
  await scalar(
    `select public.upsert_shipment_track('3850-4068-2589', '财务补充')`,
  ),
  subTrackId,
  'finance can update an existing tracking number',
)

// 待审核：不可见
await setUser(ids.pending)
assert.equal(
  await scalar('select count(*)::int from public.shipment_tracks'),
  0,
  'pending users see no shipment tracks',
)

// 直接写表仍被锁死
await setUser(ids.subSales)
await expectError(
  () => db.query(`delete from public.shipment_tracks where id = '${subTrackId}'`),
  /permission denied|denied/i,
  'direct table deletes stay locked down',
)

// 普通用户不能触发全量重关联
await setUser(ids.subSales)
await expectError(
  () => db.query(`select public.relink_shipment_tracks()`),
  /permission denied|denied/i,
  'only the service role can relink every track',
)

// 用户录入不可见订单的单号时先不泄露；定时任务重关联后，可见权转给订单归属人
await setUser(ids.subSales)
const mislinkId = await scalar(
  `select public.upsert_shipment_track('MISLINK12345', '误录他人单号')`,
)
assert.equal(
  await scalar(
    `select order_id is null and customer_name is null
       from public.shipment_tracks where id = '${mislinkId}'`,
  ),
  true,
  'user-triggered auto relink does not expose an invisible order',
)

await asSuper()
await db.query(`
  insert into public.business_order_shipments (order_id, shipped_at, tracking_number)
  values ('${ids.orderOther}', now() + interval '1 minute', 'MIS-LINK12345')
`)

await setService()
const relinkCount = await scalar(`select public.relink_shipment_tracks()`)
assert.ok(Number(relinkCount) >= 6, 'service role relinks every shipment track')

await setUser(ids.subSales)
assert.equal(
  await scalar(
    `select count(*)::int from public.shipment_tracks where id = '${mislinkId}'`,
  ),
  0,
  'once linked to another order, the mis-entered track leaves the creator view',
)
await setUser(ids.otherSales)
assert.equal(
  await scalar(
    `select order_id = '${ids.orderOther}' and customer_name = 'Other Customer'
       from public.shipment_tracks where id = '${mislinkId}'`,
  ),
  true,
  'the real order owner sees the relinked track',
)

// 管理员删除仍可用
await setUser(ids.admin)
await db.query(`select public.delete_shipment_track('${adminUnlinkedId}')`)
assert.equal(
  await scalar(
    `select count(*)::int from public.shipment_tracks where id = '${adminUnlinkedId}'`,
  ),
  0,
  'admin can delete a shipment track',
)

await db.close()
console.log('VERIFY PASS 0181')
