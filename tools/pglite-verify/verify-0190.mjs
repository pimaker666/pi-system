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

const migration = '0190_profit_product_margin.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
if (!files.includes('0187_profit_freight_clearance_snapshot.sql')) {
  throw new Error('FAIL missing 0187_profit_freight_clearance_snapshot.sql')
}
if (files.indexOf('0187_profit_freight_clearance_snapshot.sql') > files.indexOf(migration)) {
  throw new Error('FAIL 0187 must run before 0190')
}
if (files.at(-1) === migration) {
  await apply(migration)
  console.log('PASS 0190 is idempotent')
} else {
  console.log('PASS 0190 applied in order (later migrations own final definitions)')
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
  values ('${ids.customer}', 'Profit Margin Customer', 'Profit Margin LLC', '${ids.sales}');

  insert into public.finance_daily_order_shops (id, name, created_by)
  values ('${ids.shop}', '产品利润率店铺', '${ids.sales}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '${ids.order}', 'PMR-001', '${ids.customer}',
    '{"name":"Profit Margin Customer","company":"Profit Margin LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1,
    '${ids.shop}', '产品利润率店铺', 'full',
    800, 200, 1000, 0
  );

  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount,
    daily_shipping_category, logistics_fee_amount, sales_total_amount
  ) values (
    '${ids.item}', '${ids.order}', 'legacy', 'PMR-001-1', '产品利润率商品', 'pcs',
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
`)

await setUser(ids.finance)
const row = (
  await db.query(
    `select received_amount, product_received_amount, product_cost, product_commission_amount,
            freight_cost, profit_amount
       from public.get_business_order_profit_rows('2026-11-01'::date, null, null)`,
  )
).rows[0]

// 订单实收 1000 含运费实收 200，产品实收应为 800。
assert.equal(Number(row.received_amount), 1000, 'order received keeps shipping')
assert.equal(Number(row.product_received_amount), 800, 'product received excludes shipping')
assert.equal(Number(row.product_cost), 100, 'product cost unchanged')
assert.equal(Number(row.product_commission_amount), 100, 'product commission unchanged')
assert.equal(Number(row.profit_amount), 800, 'order profit unchanged')

const filtered = (
  await db.query(
    `select received_amount, product_received_amount, profit_amount
       from public.get_business_order_profit_rows_filtered(
         '2026-11-01'::date, '2026-11-01'::date, null, null, null, null
       )`,
  )
).rows[0]
assert.equal(Number(filtered.received_amount), 1000, 'filtered order received matches')
assert.equal(Number(filtered.product_received_amount), 800, 'filtered product received excludes shipping')
assert.equal(Number(filtered.profit_amount), 800, 'filtered order profit unchanged')

await asSuper()
console.log('PASS product received = order received - freight received in both RPCs')
console.log('ALL PASS 0190_profit_product_margin')
