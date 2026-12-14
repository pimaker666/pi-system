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

const migration = '0188_profit_expense_period_move.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
if (!files.includes('0183_profit_expense_company_scope.sql')) {
  throw new Error('FAIL missing 0183_profit_expense_company_scope.sql')
}
if (
  files.indexOf('0183_profit_expense_company_scope.sql') >
  files.indexOf(migration)
) {
  throw new Error('FAIL 0183 must run before 0188')
}
if (files.at(-1) === migration) {
  await apply(migration)
  console.log('PASS 0188 is idempotent')
} else {
  console.log('PASS 0188 applied in order (later migrations own final definitions)')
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
  finance: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  shop: '88888888-8888-4888-8888-888888888888',
}

await db.exec(`
  insert into auth.users (id, email) values ('${ids.finance}', 'finance@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${ids.finance}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.finance_daily_order_shops (id, name, created_by)
  values ('${ids.shop}', '费用测试店铺', '${ids.finance}');
`)

function allocation(amount) {
  return `'[{"shop_id":"${ids.shop}","shop_name":"费用测试店铺","ratio":1,"amount_cny":${amount},"sort_order":0}]'::jsonb`
}

async function moveExpense(entryId, targetPeriod, title, amount, note) {
  return scalar(`
    select public.save_finance_profit_expense(
      ${entryId ? `'${entryId}'::uuid` : 'null'},
      '${targetPeriod}-01'::date,
      'other',
      '${title}',
      ${amount},
      'shared',
      null,
      'manual',
      ${note ? `'${note}'` : 'null'},
      ${allocation(amount)}
    )
  `)
}

await setUser(ids.finance)

// 新建：归属 2026-10。
const entryId = await moveExpense(null, '2026-10', '十月搬家费', 100, null)
assert.ok(entryId, 'entry is created')
assert.equal(
  String(await scalar(`select period::text from public.finance_profit_expense_entries where id = '${entryId}'`)).slice(0, 10),
  '2026-10-01',
  'entry starts in October',
)

// 编辑：移动到 2026-11，金额与分摊一起更新。
await moveExpense(entryId, '2026-11', '十一月搬家费', 120, '改到十一月')
assert.equal(
  String(await scalar(`select period::text from public.finance_profit_expense_entries where id = '${entryId}'`)).slice(0, 10),
  '2026-11-01',
  'editing can move the entry to November',
)
assert.equal(
  Number(await scalar(`select amount_cny from public.finance_profit_expense_entries where id = '${entryId}'`)),
  120,
  'moved entry keeps the new amount',
)
assert.equal(
  await scalar(`select title from public.finance_profit_expense_entries where id = '${entryId}'`),
  '十一月搬家费',
  'moved entry keeps the new title',
)
assert.equal(
  Number(await scalar(`select amount_cny from public.finance_profit_expense_allocations where entry_id = '${entryId}'`)),
  120,
  'allocations are replaced on move',
)
assert.equal(
  Number(await scalar(`select count(*)::int from public.finance_profit_expense_allocations where entry_id = '${entryId}'`)),
  1,
  'old allocations are removed rather than duplicated',
)

// 原归属月锁定后不能移出。
await scalar(`select public.set_finance_profit_period_lock('2026-11-01'::date, true)`)
await expectError(
  () => moveExpense(entryId, '2026-12', '十二月搬家费', 120, null),
  /原归属月 2026-11 已锁定/,
  'locked source month blocks moving the expense out',
)
await scalar(`select public.set_finance_profit_period_lock('2026-11-01'::date, false)`)

// 目标归属月锁定后不能移入。
await scalar(`select public.set_finance_profit_period_lock('2026-10-01'::date, true)`)
await expectError(
  () => moveExpense(entryId, '2026-10', '十月搬家费', 120, null),
  /该月费用已锁定/,
  'locked target month blocks moving the expense in',
)
await scalar(`select public.set_finance_profit_period_lock('2026-10-01'::date, false)`)

// 两个月都未锁定时可继续移动。
await moveExpense(entryId, '2026-12', '十二月搬家费', 150, '继续顺延')
assert.equal(
  String(await scalar(`select period::text from public.finance_profit_expense_entries where id = '${entryId}'`)).slice(0, 10),
  '2026-12-01',
  'unlocked months allow further moves',
)
assert.equal(
  Number(await scalar(`select amount_cny from public.finance_profit_expense_allocations where entry_id = '${entryId}'`)),
  150,
  'allocations follow the final move',
)

console.log('ALL PASS 0188_profit_expense_period_move')
