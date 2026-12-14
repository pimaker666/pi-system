import { PGlite } from '@electric-sql/pglite'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const migrationsDir =
  globalThis.process?.env?.MIGRATIONS_DIR ?? resolve(here, '../../supabase/migrations')
const db = new PGlite()

await db.exec(`
  create schema auth;
  create schema extensions;
  create schema storage;
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin;
  create function public.uuid_generate_v4() returns uuid language sql volatile as $$
    select gen_random_uuid()
  $$;
  create function extensions.digest(value text, algorithm text) returns bytea language sql immutable as $$
    select convert_to(value, 'UTF8')
  $$;
  create function public.digest(value text, algorithm text) returns bytea language sql immutable as $$
    select convert_to(value, 'UTF8')
  $$;
  create table auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb default '{}'::jsonb
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon')
  $$;
  create table storage.buckets (
    id text primary key,
    name text not null,
    public boolean not null default false,
    file_size_limit bigint,
    allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text not null references storage.buckets(id),
    name text not null,
    owner uuid,
    created_at timestamptz default now(),
    updated_at timestamptz default now(),
    unique (bucket_id, name)
  );
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select case
      when strpos(name, '/') = 0 then array[]::text[]
      else string_to_array(regexp_replace(name, '/[^/]+$', ''), '/')
    end
  $$;
`)

const files = (await readdir(migrationsDir))
  .filter((name) => /^\d{4}.*\.sql$/.test(name))
  .sort()

async function apply(file) {
  let sql = await readFile(join(migrationsDir, file), 'utf8')
  sql = sql
    .replace(/^create extension if not exists .*;\s*$/gim, '')
    .replace(/^create index[^;]*gin_trgm_ops\);\s*$/gim, '')
    .replace(/\bcreate index concurrently\b/gim, 'create index')
    .replace(/\bcreate unique index concurrently\b/gim, 'create unique index')
  await db.exec(sql)
}

for (const file of files) await apply(file)
console.log(`APPLY PASS ${files.length} migrations`)

const migration = '0184_shipment_track_owner.sql'
if (!files.includes(migration)) {
  throw new Error(`FAIL ${migration} is missing from replay`)
}
// 0184 已不是最新迁移时不再单独重放，避免覆盖后续迁移对同一对象的定义。
if (files.at(-1) === migration) {
  await apply(migration)
  console.log('PASS 0184 is idempotent')
} else {
  console.log('PASS 0184 applied in order (later migrations own final definitions)')
}

await db.exec(`
  grant usage on schema public to anon, authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant usage, select on all sequences in schema public to authenticated;
`)

function assert(condition, message) {
  if (!condition) throw new Error(`FAIL ${message}`)
  console.log(`PASS ${message}`)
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

async function asSuperuser() {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub', '', false)")
}

async function expectError(operation, pattern, message) {
  try {
    await operation()
  } catch (error) {
    assert(pattern.test(String(error)), message)
    return
  }
  throw new Error(`FAIL ${message}`)
}

const adminId = '11111111-1111-4111-8111-111111111111'
const supervisorId = '22222222-2222-4222-8222-222222222222'
const salesAId = '33333333-3333-4333-8333-333333333333'
const salesBId = '44444444-4444-4444-8444-444444444444'
const salesCId = '55555555-5555-4555-8555-555555555555'

for (const user of [adminId, supervisorId, salesAId, salesBId, salesCId]) {
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [
    user,
    `${user.slice(0, 4)}@example.com`,
  ])
}
await db.exec('alter table public.profiles disable trigger user')
await db.query(
  `update public.profiles
   set role = case
         when id = $1 then 'admin'::public.user_role
         when id = $2 then 'supervisor'::public.user_role
         else 'sales'::public.user_role
       end,
       status = 'approved',
       full_name = case
         when id = $1 then 'Admin'
         when id = $2 then 'Supervisor'
         when id = $3 then 'Sales A'
         when id = $4 then 'Sales B'
         else 'Sales C'
       end
   where id in ($1, $2, $3, $4, $5)`,
  [adminId, supervisorId, salesAId, salesBId, salesCId],
)
await db.exec('alter table public.profiles enable trigger user')
await db.query(`update public.profiles set supervisor_id = $1 where id in ($2, $3)`, [
  supervisorId,
  salesAId,
  salesBId,
])

await setUser(salesAId)
const trackId = await scalar(
  `select public.upsert_shipment_track('TESTOWNER001', null)`,
)
assert(Boolean(trackId), 'sales A can create a shipment track')
assert(
  (await scalar(`select owner_id from public.shipment_tracks where id = '${trackId}'`)) ===
    salesAId,
  'new track defaults owner to the uploader',
)
assert(
  (await scalar(`select count(*)::int from public.shipment_tracks`)) === 1,
  'creator can see an unlinked track',
)

await setUser(salesBId)
assert(
  (await scalar(`select count(*)::int from public.shipment_tracks`)) === 0,
  'other sales cannot see an unlinked track before reassignment',
)
await expectError(
  () =>
    db.query(
      `select public.set_shipment_track_owner('${trackId}', '${salesBId}')`,
    ),
  /Only supervisor or admin/,
  'sales cannot reassign a shipment owner',
)

await setUser(adminId)
await db.query(`select public.set_shipment_track_owner('${trackId}', '${salesBId}')`)
assert(
  (await scalar(`select owner_id from public.shipment_tracks where id = '${trackId}'`)) ===
    salesBId,
  'admin can reassign the shipment owner',
)

await setUser(salesBId)
assert(
  (await scalar(`select count(*)::int from public.shipment_tracks`)) === 1,
  'new owner can see the reassigned track',
)
await setUser(salesAId)
assert(
  (await scalar(`select count(*)::int from public.shipment_tracks`)) === 0,
  'previous owner can no longer see the unlinked track',
)

await setUser(supervisorId)
await expectError(
  () =>
    db.query(
      `select public.set_shipment_track_owner('${trackId}', '${salesCId}')`,
    ),
  /self or subordinates/,
  'supervisor cannot assign to an unrelated salesperson',
)
await db.query(`select public.set_shipment_track_owner('${trackId}', '${salesAId}')`)
assert(
  (await scalar(`select owner_id from public.shipment_tracks where id = '${trackId}'`)) ===
    salesAId,
  'supervisor can assign to a subordinate',
)

await asSuperuser()
await db.query(`update public.shipment_tracks set owner_id = null where id = '${trackId}'`)
await setUser(salesAId)
assert(
  (await scalar(`select count(*)::int from public.shipment_tracks`)) === 1,
  'visibility falls back to creator when owner is empty',
)

console.log('ALL PASS 0184_shipment_track_owner')
