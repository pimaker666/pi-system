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

const migration = '0211_finance_query_rls_performance.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
await apply(migration)
console.log('PASS 0211 is idempotent')

const rows = await db.query(`
  select tablename, policyname, qual
  from pg_policies
  where schemaname = 'public'
    and (tablename || '.' || policyname) in (
      'business_orders.business_orders_select',
      'business_order_items.business_order_items_select',
      'finance_business_order_item_commission_clearances.business_order_item_commission_clearances_select',
      'finance_business_order_item_settlements.business_order_item_settlements_select'
    )
  order by tablename
`)
assert.equal(rows.rows.length, 4)
for (const row of rows.rows) {
  assert.ok(
    /is_finance_or_admin/i.test(row.qual ?? ''),
    `${row.tablename}.${row.policyname} 缺少财务短路判定`,
  )
}
console.log('PASS finance/admin short-circuit policies present')

const indexRows = await db.query(`
  select 1 from pg_indexes
  where schemaname = 'public'
    and indexname = 'idx_finance_business_order_item_commission_clearances_item'
`)
assert.equal(indexRows.rows.length, 1)
console.log('PASS commission clearance item index exists')

const fn = await db.query(`
  select pg_get_functiondef(p.oid) as def
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'can_view_business_order_item'
`)
assert.ok(fn.rows[0]?.def?.includes('is_finance_or_admin'))
assert.ok(!fn.rows[0]?.def?.includes('public.can_view_business_order('))
console.log('PASS can_view_business_order_item inlined without nested order function call')

const noUser = await db.query('select public.can_view_business_order_item(gen_random_uuid()) as visible')
assert.equal(noUser.rows[0]?.visible, false)
console.log('PASS can_view_business_order_item rejects anonymous')

console.log('ALL 0211 CHECKS PASSED')
await db.close()
