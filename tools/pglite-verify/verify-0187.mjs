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

const migration = '0187_profit_freight_clearance_snapshot.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
if (!files.includes('0186_business_order_freight_clearance.sql')) {
  throw new Error('FAIL missing 0186_business_order_freight_clearance.sql')
}
if (files.indexOf('0186_business_order_freight_clearance.sql') > files.indexOf(migration)) {
  throw new Error('FAIL 0186 must run before 0187')
}
// 0187 已不是最新迁移时不再单独重放，避免把后续迁移重定义的函数回退。
if (files.at(-1) === migration) {
  await apply(migration)
  console.log('PASS 0187 is idempotent')
} else {
  console.log('PASS 0187 applied in order (later migrations own final definitions)')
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

const ids = {
  finance: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  sales: 'dddddddd-4444-4444-8444-dddddddddddd',
  customer: '11111111-7777-4777-8777-111111111111',
  shop: '88888888-8888-4888-8888-888888888888',
  order: '33333333-9999-4999-8999-333333333333',
  item: 'a1111111-1111-4111-8111-111111111111',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.finance}', 'finance@example.com'),
    ('${ids.sales}', 'sales@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${ids.finance}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务' where id = '${ids.sales}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, created_by)
  values ('${ids.customer}', 'Profit Snapshot Customer', 'Profit Snapshot LLC', '${ids.sales}');

  insert into public.finance_daily_order_shops (id, name, created_by)
  values ('${ids.shop}', '利润快照店铺', '${ids.sales}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '${ids.order}', 'PFS-001', '${ids.customer}',
    '{"name":"Profit Snapshot Customer","company":"Profit Snapshot LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1,
    '${ids.shop}', '利润快照店铺', 'full',
    800, 200, 1000, 0
  );

  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount,
    daily_shipping_category, logistics_fee_amount, sales_total_amount
  ) values (
    '${ids.item}', '${ids.order}', 'legacy', 'PFS-001-1', '利润快照商品', 'pcs',
    1, 1000, 1000, 'stock', 200, 1000
  );

  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values ('${ids.item}', '2026-11-01', 100, 1, '${ids.finance}');

  insert into public.finance_business_order_item_commissions (
    business_order_item_id, commission_rate, updated_by
  ) values ('${ids.item}', 10, '${ids.finance}');

  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot
  ) values ('${ids.item}', '2026-11-01', 'confirmed', '${ids.finance}', 100);

  insert into public.finance_business_order_commissions (
    business_order_id, freight_cost, freight_commission_rate, settlement_exchange_rate_to_cny
  ) values ('${ids.order}', 100, 10, 1);
`)

async function profit() {
  await setUser(ids.finance)
  return (await db.query(
    `select commission_amount, freight_commission_amount, profit_amount
       from public.get_business_order_profit_rows('2026-11-01'::date, null, null)`,
  )).rows[0]
}

// 无运费结清：保持实时估算 (200 - 100) * 10% = 10。
let row = await profit()
assert.equal(Number(row.freight_commission_amount), 10, 'live freight commission before clearance')
assert.equal(Number(row.commission_amount), 110, 'total commission before clearance')
assert.equal(Number(row.profit_amount), 690, 'profit before clearance')

// pending 快照：利润页与提成页一致，取快照 7 而不是实时 10。
await asSuper()
await db.query(`
  insert into public.finance_business_order_commission_freight_clearances (
    business_order_id, period, status, freight_received_amount, freight_cost,
    freight_commission_rate, freight_commission_amount, settlement_exchange_rate_to_cny,
    submitted_by
  ) values (
    '${ids.order}', '2026-12-01', 'pending', 200, 100, 10, 7, 1, '${ids.finance}'
  )
`)
row = await profit()
assert.equal(Number(row.freight_commission_amount), 7, 'pending clearance snapshot is used')
assert.equal(Number(row.commission_amount), 107, 'total commission uses pending snapshot')
assert.equal(Number(row.profit_amount), 693, 'profit uses pending snapshot')

// filtered 版本同口径。
await setUser(ids.finance)
const filtered = (await db.query(
  `select freight_commission_amount, profit_amount
     from public.get_business_order_profit_rows_filtered(
       '2026-11-01'::date, '2026-11-01'::date, null, null, null, null
     )`,
)).rows[0]
assert.equal(Number(filtered.freight_commission_amount), 7, 'filtered rows use pending snapshot')
assert.equal(Number(filtered.profit_amount), 693, 'filtered profit uses pending snapshot')

// confirmed 同样取快照；快照金额变化后利润随之变化。
await asSuper()
await db.query(`
  update public.finance_business_order_commission_freight_clearances
     set status = 'confirmed', freight_commission_amount = 8,
         confirmed_by = '${ids.finance}', confirmed_at = now()
   where business_order_id = '${ids.order}'
`)
row = await profit()
assert.equal(Number(row.freight_commission_amount), 8, 'confirmed clearance snapshot is used')
assert.equal(Number(row.profit_amount), 692, 'profit uses confirmed snapshot')

// rejected 回退实时估算，与提成页“已驳回不锁定”一致。
await asSuper()
await db.query(`
  update public.finance_business_order_commission_freight_clearances
     set status = 'rejected', rejected_reason = 'test'
   where business_order_id = '${ids.order}'
`)
row = await profit()
assert.equal(Number(row.freight_commission_amount), 10, 'rejected clearance falls back to live estimate')
assert.equal(Number(row.commission_amount), 110, 'rejected clearance restores total commission')

await asSuper()
await db.query(`delete from public.finance_business_order_commission_freight_clearances where business_order_id = '${ids.order}'`)
row = await profit()
assert.equal(Number(row.freight_commission_amount), 10, 'deleting clearance falls back to live estimate')

console.log('ALL PASS 0187_profit_freight_clearance_snapshot')
