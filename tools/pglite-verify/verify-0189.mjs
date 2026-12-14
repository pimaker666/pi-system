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

const migration = '0189_daily_sales_total_scale4.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
if (!files.includes('0096_fix_adjusted_daily_order_sales_total.sql')) {
  throw new Error('FAIL missing 0096_fix_adjusted_daily_order_sales_total.sql')
}
if (files.indexOf('0096_fix_adjusted_daily_order_sales_total.sql') > files.indexOf(migration)) {
  throw new Error('FAIL 0096 must run before 0189')
}
if (files.at(-1) === migration) {
  await apply(migration)
  console.log('PASS 0189 is idempotent')
} else {
  console.log('PASS 0189 applied in order (later migrations own final definitions)')
}

async function scalar(sql) {
  const result = await db.query(sql)
  return result.rows[0] ? Object.values(result.rows[0])[0] : null
}

const ids = {
  finance: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  sales: 'dddddddd-4444-4444-8444-dddddddddddd',
  customer: '11111111-7777-4777-8777-111111111111',
  shop: '88888888-8888-4888-8888-888888888888',
  order: 'f84e0069-eaec-432c-8698-52147406e726',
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
  values ('${ids.customer}', 'Balance Customer', 'Balance LLC', '${ids.sales}');

  insert into public.finance_daily_order_shops (id, name, created_by)
  values ('${ids.shop}', '余额店铺', '${ids.sales}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount,
    order_fee, items_subtotal, shipping_fee, total_amount
  ) values (
    '${ids.order}', 'BO-2026-0448', '${ids.customer}',
    '{"name":"Balance Customer","company":"Balance LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1,
    '${ids.shop}', '余额店铺', 'full',
    226587.81, 0, 226587.81, 1221.46, 226587.81, 0, 226587.81
  );

  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount,
    daily_shipping_category, logistics_fee_amount, sales_total_amount
  ) values (
    '${ids.item}', '${ids.order}', 'legacy', 'BAL-1', '余额商品', 'pcs',
    1, 226587.81, 226587.81, 'stock', 0, 226587.81
  );
`)

async function dailyTotalsUpdate(product, shipping, sales) {
  await db.exec('begin')
  await db.query(`select set_config('app.adjust_business_order_items_rpc', 'true', true)`)
  await db.query(`
    update public.business_orders
       set total_product_received_amount = ${product},
           total_shipping_received_amount = ${shipping},
           total_sales_amount = ${sales}
     where id = '${ids.order}'
  `)
  const row = (
    await db.query(
      `select total_product_received_amount::text as product,
              total_shipping_received_amount::text as shipping,
              total_sales_amount::text as sales,
              total_sales_overridden
         from public.business_orders where id = '${ids.order}'`,
    )
  ).rows[0]
  await db.exec('commit')
  return row
}

// 回归：4 位小数金额在日订单 RPC 事务内更新，不再被 2 位取整打散。
let row = await dailyTotalsUpdate('226589.6512', '0', '226589.6512')
assert.equal(Number(row.product), 226589.6512, '4dp product total is stored as-is')
assert.equal(Number(row.sales), 226589.6512, '4dp sales total is no longer rounded to 2dp')
assert.equal(row.total_sales_overridden, false, 'normalization clears the override flag')
console.log('PASS 4dp daily totals update keeps the 4th decimal (no balance violation)')

// 归一化语义保留：即使前端传错应收，也按 product + shipping 重算（4 位）。
row = await dailyTotalsUpdate('100.5', '0.25', '999')
assert.equal(Number(row.sales), 100.75, 'sales total is recomputed from product + shipping')
console.log('PASS sales total is still normalized from product + shipping')

// 第 4 位小数参与计算时不被抹掉。
row = await dailyTotalsUpdate('0.3333', '0.0001', '0')
assert.equal(Number(row.sales), 0.3334, '4th decimal is preserved in normalization')
console.log('PASS 4th decimal survives normalization')

// 历史 2 位小数数据行为不变。
row = await dailyTotalsUpdate('100.1', '0.2', '0')
assert.equal(Number(row.sales), 100.3, '2dp amounts still normalize as before')
console.log('PASS 2dp amounts keep their previous behavior')

console.log('ALL PASS 0189_daily_sales_total_scale4')
