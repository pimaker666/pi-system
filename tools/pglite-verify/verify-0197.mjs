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

const migration = '0197_shop_delete.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
if (files.at(-1) === migration) {
  await apply(migration)
  console.log('PASS 0197 is idempotent')
} else {
  console.log('PASS 0197 applied in order (later migrations own final definitions)')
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

async function expectError(sql, expected, message) {
  let caught = null
  try {
    await db.query(sql)
  } catch (error) {
    caught = error
  }
  assert.ok(caught, `${message}: expected error`)
  assert.ok(
    String(caught.message).includes(expected),
    `${message}: expected "${expected}", got "${caught.message}"`,
  )
}

const ids = {
  finance: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  sales: 'dddddddd-4444-4444-8444-dddddddddddd',
  shopDelete: '88888888-8888-4888-8888-888888888801',
  shopRecreate: '88888888-8888-4888-8888-888888888802',
  shopProfitDirect: '88888888-8888-4888-8888-888888888803',
  shopProfitAlloc: '88888888-8888-4888-8888-888888888804',
  shopNoPermission: '88888888-8888-4888-8888-888888888805',
  expenseDirect: '99999999-1111-4111-8111-111111111111',
  expenseShared: '99999999-2222-4222-8222-222222222222',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.finance}', 'finance-shop-delete@example.com'),
    ('${ids.sales}', 'sales-shop-delete@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${ids.finance}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务' where id = '${ids.sales}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.finance_daily_order_shops (id, name, created_by) values
    ('${ids.shopDelete}', '待删除店铺', '${ids.finance}'),
    ('${ids.shopProfitDirect}', '直归费用店铺', '${ids.finance}'),
    ('${ids.shopProfitAlloc}', '分摊费用店铺', '${ids.finance}'),
    ('${ids.shopNoPermission}', '无权限删除店铺', '${ids.finance}');

  insert into public.finance_profit_expense_entries (
    id, period, category, title, amount_cny, scope, direct_shop_id, created_by
  ) values (
    '${ids.expenseDirect}', '2026-12-01', 'other', '直归测试费用', 100, 'direct',
    '${ids.shopProfitDirect}', '${ids.finance}'
  );

  insert into public.finance_profit_expense_entries (
    id, period, category, title, amount_cny, scope, allocation_basis, created_by
  ) values (
    '${ids.expenseShared}', '2026-12-01', 'other', '分摊测试费用', 200, 'shared', 'manual',
    '${ids.finance}'
  );

  insert into public.finance_profit_expense_allocations (
    entry_id, shop_id, shop_name_snapshot, ratio, amount_cny
  ) values (
    '${ids.expenseShared}', '${ids.shopProfitAlloc}', '分摊费用店铺', 1, 200
  );
`)

const grants = await db.query(`
  select
    has_function_privilege('authenticated', 'public.delete_finance_daily_order_shop(uuid)', 'execute') as auth,
    has_function_privilege('anon', 'public.delete_finance_daily_order_shop(uuid)', 'execute') as anon,
    has_function_privilege('service_role', 'public.delete_finance_daily_order_shop(uuid)', 'execute') as service
`)
assert.equal(grants.rows[0].auth, true)
assert.equal(grants.rows[0].anon, false)
assert.equal(grants.rows[0].service, false)

// 非财务不能删除
await setUser(ids.sales)
await expectError(
  `select public.delete_finance_daily_order_shop('${ids.shopNoPermission}')`,
  'Only approved admin or finance',
  'sales cannot delete shop',
)
await asSuper()
{
  const { rows } = await db.query(
    `select deleted_at from public.finance_daily_order_shops where id = '${ids.shopNoPermission}'`,
  )
  assert.equal(rows[0].deleted_at, null, 'sales delete must not mark deleted')
}

// 财务删除店铺：软删除 + 停用 + 数据保留
await setUser(ids.finance)
await db.query(`select public.delete_finance_daily_order_shop('${ids.shopDelete}')`)
await db.query(`select public.delete_finance_daily_order_shop('${ids.shopDelete}')`) // 幂等
await asSuper()
{
  const { rows } = await db.query(
    `select deleted_at, is_active from public.finance_daily_order_shops where id = '${ids.shopDelete}'`,
  )
  assert.equal(rows.length, 1, 'soft delete keeps row')
  assert.ok(rows[0].deleted_at, 'deleted_at set')
  assert.equal(rows[0].is_active, false, 'deleted shop deactivated')
}

// 已删除店铺不可编辑
await expectError(
  `update public.finance_daily_order_shops set name = '改名' where id = '${ids.shopDelete}'`,
  'Deleted shop cannot be modified',
  'deleted shop cannot be edited',
)

// 删除后允许用同名重新创建
await db.query(
  `insert into public.finance_daily_order_shops (id, name, created_by)
   values ('${ids.shopRecreate}', '待删除店铺', '${ids.finance}')`,
)
{
  const { rows } = await db.query(
    `select count(*)::int as count from public.finance_daily_order_shops where lower(btrim(name)) = '待删除店铺' and deleted_at is null`,
  )
  assert.equal(rows[0].count, 1, 'only active recreated shop with same name')
}

// 被利润直归费用引用 / 分摊费用引用的店铺禁止删除
await setUser(ids.finance)
await expectError(
  `select public.delete_finance_daily_order_shop('${ids.shopProfitDirect}')`,
  'Shop is referenced by profit expenses',
  'direct profit expense blocks delete',
)
await expectError(
  `select public.delete_finance_daily_order_shop('${ids.shopProfitAlloc}')`,
  'Shop is referenced by profit expenses',
  'allocated profit expense blocks delete',
)
await asSuper()
{
  const { rows } = await db.query(
    `select id, deleted_at from public.finance_daily_order_shops
      where id in ('${ids.shopProfitDirect}', '${ids.shopProfitAlloc}')
      order by id`,
  )
  assert.equal(rows.length, 2)
  for (const row of rows) assert.equal(row.deleted_at, null, 'blocked shop stays active')
}

await db.close()
console.log('ALL PASS 0197_shop_delete')
