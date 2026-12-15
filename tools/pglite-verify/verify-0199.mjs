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

const migration = '0199_profit_commission_attribution.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
if (files.at(-1) === migration) {
  await apply(migration)
  console.log('PASS 0199 is idempotent')
} else {
  console.log('PASS 0199 applied in order (later migrations own final definitions)')
}

function approx(actual, expected, message) {
  assert.ok(
    Math.abs(Number(actual) - expected) < 1e-6,
    `${message}: expected ${expected}, got ${actual}`,
  )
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
  supervisor: 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee',
  customer: '11111111-7777-4777-8777-111111111111',
  shop: '88888888-8888-4888-8888-888888888888',
  groupStock: '55555555-1111-4111-8111-111111111111',
  groupCustom: '55555555-2222-4222-8222-222222222222',
  product: '66666666-1111-4111-8111-111111111111',
  customProduct: '66666666-2222-4222-8222-222222222222',
  customVersion: '66666666-3333-4333-8333-333333333333',
  orderA: '33333333-aaaa-4aaa-8aaa-333333333333',
  itemAStock: 'a1111111-1111-4111-8111-111111111111',
  itemACustom: 'a2222222-2222-4222-8222-222222222222',
  orderB: '33333333-bbbb-4bbb-8bbb-333333333333',
  itemBStock: 'b1111111-1111-4111-8111-111111111111',
  itemBCustom: 'b2222222-2222-4222-8222-222222222222',
  orderC: '33333333-cccc-4ccc-8ccc-333333333333',
  itemC: 'c1111111-1111-4111-8111-111111111111',
  transferA: '44444444-aaaa-4aaa-8aaa-444444444444',
  transferB: '44444444-bbbb-4bbb-8bbb-444444444444',
  transferVoid: '44444444-cccc-4ccc-8ccc-444444444444',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.finance}', 'finance-item@example.com'),
    ('${ids.sales}', 'sales-item@example.com'),
    ('${ids.supervisor}', 'supervisor-item@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${ids.finance}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务' where id = '${ids.sales}';
  update public.profiles set role = 'supervisor', status = 'approved', full_name = '主管甲', chinese_name = '主管甲' where id = '${ids.supervisor}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, created_by)
  values ('${ids.customer}', 'Item Profit Customer', 'Item Profit LLC', '${ids.sales}');

  insert into public.finance_daily_order_shops (id, name, created_by)
  values ('${ids.shop}', '商品行利润店铺', '${ids.sales}');

  insert into public.product_groups (id, name, created_by) values
    ('${ids.groupStock}', '现货分组', '${ids.sales}'),
    ('${ids.groupCustom}', '定制分组', '${ids.sales}');

  insert into public.products (id, sku, name, group_id, created_by)
  values ('${ids.product}', 'IP-001', '现货测试商品', '${ids.groupStock}', '${ids.sales}');

  insert into public.business_custom_products (id, customer_id, created_by)
  values ('${ids.customProduct}', '${ids.customer}', '${ids.sales}');

  insert into public.business_custom_product_versions (
    id, custom_product_id, version_no, code, name, unit, product_group_id,
    default_unit_price, default_currency
  ) values (
    '${ids.customVersion}', '${ids.customProduct}', 1, 'IP-CUSTOM-1', '定制测试商品', 'pcs',
    '${ids.groupCustom}', 100, 'CNY'
  );

  insert into public.business_customer_transfers (
    id, customer_id, currency, amount, exchange_rate_to_cny, received_at,
    payment_type, proof_path, created_by
  ) values
    (
      '${ids.transferA}', '${ids.customer}', 'CNY', 800, 1, now(), 'full',
      'aaaaaaaa-1111-4111-8111-111111111111/customer/${ids.customer}/aaaaaaaa-1111-4111-8111-111111111111.png',
      '${ids.sales}'
    ),
    (
      '${ids.transferB}', '${ids.customer}', 'CNY', 150, 1, now(), 'full',
      'aaaaaaaa-2222-4222-8222-222222222222/customer/${ids.customer}/aaaaaaaa-2222-4222-8222-222222222222.png',
      '${ids.sales}'
    ),
    (
      '${ids.transferVoid}', '${ids.customer}', 'CNY', 999, 1, now(), 'full',
      'aaaaaaaa-3333-4333-8333-333333333333/customer/${ids.customer}/aaaaaaaa-3333-4333-8333-333333333333.png',
      '${ids.sales}'
    );

  -- 订单 A：静态实收为 0，全部依靠产品行分摊入账；现货结算在 10 月，定制 12 月才结算。
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '${ids.orderA}', 'IPS-A', '${ids.customer}',
    '{"name":"Item Profit Customer","company":"Item Profit LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1,
    '${ids.shop}', '商品行利润店铺', 'full',
    0, 0, 0, 16
  );

  insert into public.business_order_items (
    id, order_id, source_type, product_id, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount, daily_shipping_category,
    logistics_fee_amount, sales_total_amount
  ) values (
    '${ids.itemAStock}', '${ids.orderA}', 'catalog', '${ids.product}', 'IP-001', '现货测试商品', 'pcs',
    6, 100, 0, 'stock', 0, 600
  );

  insert into public.business_order_items (
    id, order_id, source_type, custom_product_id, custom_product_version_id,
    sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount, daily_shipping_category,
    logistics_fee_amount, sales_total_amount
  ) values (
    '${ids.itemACustom}', '${ids.orderA}', 'custom', '${ids.customProduct}', '${ids.customVersion}',
    'IP-CUSTOM-1', '定制测试商品', 'pcs',
    2, 100, 0, 'custom', 0, 200
  );

  insert into public.business_order_payment_allocations (
    transfer_id, order_id, amount, payment_type, allocation_target, order_item_id
  ) values
    ('${ids.transferA}', '${ids.orderA}', 600, 'full', 'item', '${ids.itemAStock}'),
    ('${ids.transferA}', '${ids.orderA}', 200, 'full', 'item', '${ids.itemACustom}'),
    ('${ids.transferVoid}', '${ids.orderA}', 999, 'full', 'order', null);

  update public.business_order_payment_allocations
     set voided_at = now(), voided_by = '${ids.finance}'
   where transfer_id = '${ids.transferVoid}';

  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values ('${ids.itemAStock}', '2026-10-01', 50, 6, '${ids.finance}');

  insert into public.finance_business_order_item_commissions (
    business_order_item_id, commission_rate, updated_by
  ) values ('${ids.itemAStock}', 10, '${ids.finance}');

  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot
  ) values
    ('${ids.itemAStock}', '2026-10-01', 'confirmed', '${ids.finance}', 0),
    ('${ids.itemACustom}', '2026-12-01', 'confirmed', '${ids.finance}', 0);

  -- 订单 B：整单已双结清，带整单/运费分摊与作废分摊，用于验证合计与旧口径一致。
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '${ids.orderB}', 'IPS-B', '${ids.customer}',
    '{"name":"Item Profit Customer","company":"Item Profit LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1,
    '${ids.shop}', '商品行利润店铺', 'full',
    800, 200, 1000, 40
  );

  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount, daily_shipping_category,
    logistics_fee_amount, sales_total_amount
  ) values
    (
      '${ids.itemBStock}', '${ids.orderB}', 'legacy', 'IPS-B-1', '整单现货行', 'pcs',
      1, 600, 600, 'stock', 0, 600
    ),
    (
      '${ids.itemBCustom}', '${ids.orderB}', 'legacy', 'IPS-B-2', '整单定制行', 'pcs',
      1, 200, 200, 'custom', 0, 200
    );

  insert into public.business_order_payment_allocations (
    transfer_id, order_id, amount, payment_type, allocation_target, order_item_id
  ) values
    ('${ids.transferB}', '${ids.orderB}', 100, 'full', 'order', null),
    ('${ids.transferB}', '${ids.orderB}', 50, 'full', 'shipping', null);

  insert into public.finance_business_order_commissions (
    business_order_id, freight_cost, freight_commission_rate, settlement_exchange_rate_to_cny
  ) values ('${ids.orderB}', 50, 20, 1);

  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values
    ('${ids.itemBStock}', '2026-11-01', 300, 1, '${ids.finance}'),
    ('${ids.itemBCustom}', '2026-11-01', 100, 1, '${ids.finance}');

  insert into public.finance_business_order_item_commissions (
    business_order_item_id, commission_rate, updated_by
  ) values
    ('${ids.itemBStock}', 10, '${ids.finance}'),
    ('${ids.itemBCustom}', 10, '${ids.finance}');

  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot,
    supervisor_id, supervisor_mode, supervisor_rate, supervisor_amount, salesperson_amount
  ) values
    ('${ids.itemBStock}', '2026-11-01', 'confirmed', '${ids.finance}', 60,
     '${ids.supervisor}', 'split', 100, 60, 0),
    ('${ids.itemBCustom}', '2026-11-01', 'confirmed', '${ids.finance}', 20,
     null, null, null, null, null);

  -- 订单 C：美元订单，验证汇率折算与单商品行分摊。
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '${ids.orderC}', 'IPS-C', '${ids.customer}',
    '{"name":"Item Profit Customer","company":"Item Profit LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'USD', 7,
    '${ids.shop}', '商品行利润店铺', 'full',
    900, 100, 1000, 10
  );

  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount, daily_shipping_category,
    logistics_fee_amount, sales_total_amount
  ) values (
    '${ids.itemC}', '${ids.orderC}', 'legacy', 'IPS-C-1', '美元商品行', 'pcs',
    1, 1000, 900, 'stock', 100, 1000
  );

  insert into public.finance_business_order_commissions (
    business_order_id, freight_cost, freight_commission_rate, settlement_exchange_rate_to_cny
  ) values ('${ids.orderC}', 70, 10, 7);

  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values ('${ids.itemC}', '2026-11-01', 300, 1, '${ids.finance}');

  insert into public.finance_business_order_item_commissions (
    business_order_item_id, commission_rate, updated_by
  ) values ('${ids.itemC}', 10, '${ids.finance}');

  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot,
    supervisor_id, supervisor_mode, supervisor_rate, supervisor_amount, salesperson_amount
  ) values ('${ids.itemC}', '2026-11-01', 'confirmed', '${ids.finance}', 90,
    '${ids.supervisor}', 'split', 33.3333, 30, 60);

  -- 业务员设置为不提成；后续订单验证快照 0 优先于任何规则/覆盖成本。
  insert into public.finance_salesperson_commission_settings (
    salesperson_id, mode, fixed_rate
  ) values ('${ids.sales}', 'none', null);

  -- 提成规则：定制订单 ≤2 单 6%（priority 201），分类 stock 5%（priority 300）。
  insert into public.finance_commission_rules (
    line, name, priority, shipping_category, custom_order_count_max, product_commission_rate
  ) values
    ('business', '定制订单 ≤ 10 单', 201, 'custom', 10, 6),
    ('business', '现货 5%', 300, 'stock', null, 5);

  -- 订单 D：业务员 none，但分类默认/覆盖提点为 10%，结清快照 0 应优先。
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '33333333-dddd-4ddd-8ddd-333333333333', 'IPS-D', '${ids.customer}',
    '{"name":"Item Profit Customer","company":"Item Profit LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1,
    '${ids.shop}', '商品行利润店铺', 'full',
    1000, 0, 1000, 0
  );
  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount, daily_shipping_category,
    logistics_fee_amount, sales_total_amount
  ) values (
    'd1111111-1111-4111-8111-111111111111',
    '33333333-dddd-4ddd-8ddd-333333333333', 'legacy', 'IPS-D-1', '不提成快照零商品', 'pcs',
    1, 1000, 1000, 'stock', 0, 1000
  );
  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values ('d1111111-1111-4111-8111-111111111111', '2026-11-01', 100, 1, '${ids.finance}');
  insert into public.finance_business_order_item_commissions (
    business_order_item_id, commission_rate, updated_by
  ) values ('d1111111-1111-4111-8111-111111111111', 10, '${ids.finance}');
  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot,
    supervisor_id, supervisor_mode, supervisor_rate, supervisor_amount, salesperson_amount
  ) values ('d1111111-1111-4111-8111-111111111111', '2026-11-01', 'confirmed', '${ids.finance}', 0,
    '${ids.supervisor}', 'split', 100, 0, 0);

  -- 订单 E：历史空快照 + 定制商品行，应按规则命中定制订单 ≤2 单的 6%（不是分类 5%）。
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '33333333-eeee-4eee-8eee-333333333333', 'IPS-E', '${ids.customer}',
    '{"name":"Item Profit Customer","company":"Item Profit LLC"}',
    '${ids.sales}', current_date, 'approved', 'custom', 'CNY', 1,
    '${ids.shop}', '商品行利润店铺', 'full',
    1000, 0, 1000, 0
  );
  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount, daily_shipping_category,
    logistics_fee_amount, sales_total_amount
  ) values (
    'e1111111-1111-4111-8111-111111111111',
    '33333333-eeee-4eee-8eee-333333333333', 'legacy', 'IPS-E-1', '历史空快照定制商品', 'pcs',
    1, 1000, 1000, 'custom', 0, 1000
  );
  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values ('e1111111-1111-4111-8111-111111111111', '2026-11-01', 100, 1, '${ids.finance}');
  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot
  ) values ('e1111111-1111-4111-8111-111111111111', '2026-11-01', 'confirmed', '${ids.finance}', null);

  -- 订单 G：历史空快照 + 现货商品行，命中分类规则 5%。
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '33333333-9999-4999-8999-333333333333', 'IPS-G', '${ids.customer}',
    '{"name":"Item Profit Customer","company":"Item Profit LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1,
    '${ids.shop}', '商品行利润店铺', 'full',
    1000, 0, 1000, 0
  );
  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount, daily_shipping_category,
    logistics_fee_amount, sales_total_amount
  ) values (
    '91111111-1111-4111-8111-111111111111',
    '33333333-9999-4999-8999-333333333333', 'legacy', 'IPS-G-1', '历史空快照现货商品', 'pcs',
    1, 1000, 1000, 'stock', 0, 1000
  );
  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values ('91111111-1111-4111-8111-111111111111', '2026-11-01', 100, 1, '${ids.finance}');
  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot
  ) values ('91111111-1111-4111-8111-111111111111', '2026-11-01', 'confirmed', '${ids.finance}', null);

  -- 订单 H：美元历史空快照，规则提成原币金额需按结清汇率换算人民币。
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    shop_id, shop_name_snapshot, daily_payment_category,
    total_product_received_amount, total_shipping_received_amount, total_sales_amount, order_fee
  ) values (
    '33333333-8888-4888-8888-333333333333', 'IPS-H', '${ids.customer}',
    '{"name":"Item Profit Customer","company":"Item Profit LLC"}',
    '${ids.sales}', current_date, 'approved', 'stock', 'USD', 7,
    '${ids.shop}', '商品行利润店铺', 'full',
    1000, 0, 1000, 0
  );
  insert into public.finance_business_order_commissions (
    business_order_id, freight_cost, freight_commission_rate, settlement_exchange_rate_to_cny
  ) values ('33333333-8888-4888-8888-333333333333', 0, 0, 7);
  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot,
    quantity, unit_price, product_received_amount, daily_shipping_category,
    logistics_fee_amount, sales_total_amount
  ) values (
    '81111111-1111-4111-8111-111111111111',
    '33333333-8888-4888-8888-333333333333', 'legacy', 'IPS-H-1', '美元历史空快照商品', 'pcs',
    1, 1000, 1000, 'stock', 0, 1000
  );
  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values ('81111111-1111-4111-8111-111111111111', '2026-11-01', 100, 1, '${ids.finance}');
  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot
  ) values ('81111111-1111-4111-8111-111111111111', '2026-11-01', 'confirmed', '${ids.finance}', null);
`)

await setUser(ids.finance)

async function rows(sql, params = []) {
  return (await db.query(sql, params)).rows
}

// 1) 订单 A：10 月只进入已双结清的现货行，分摊忽略作废记录。
let octRows = await rows(
  `select * from public.get_business_order_profit_rows('2026-10-01'::date, null, null)`,
)
assert.equal(octRows.length, 1, 'only the settled stock item enters October')
assert.equal(octRows[0].order_id, ids.orderA, 'order id kept on item row')
assert.equal(octRows[0].item_id, ids.itemAStock, 'stock item id returned')
assert.equal(octRows[0].product_name, '现货测试商品', 'product name returned')
assert.equal(octRows[0].product_sku, 'IP-001', 'product sku returned')
assert.equal(octRows[0].shipping_category, 'stock', 'shipping category returned')
approx(octRows[0].received_amount, 600, 'stock row received = allocated share 600/800')
approx(octRows[0].product_received_amount, 600, 'stock row product received share')
approx(octRows[0].product_cost, 300, 'stock row settlement cost')
approx(octRows[0].product_commission_amount, 0, 'allocation-paid raw item commission stays 0')
approx(octRows[0].fee_amount, 12, 'order fee allocated 16 * 0.75')
approx(octRows[0].profit_amount, 288, 'stock row profit = 600 - 300 - 12')

// 2) 定制行 12 月尚未结算，不进入利润；分组过滤只命中对应商品行。
let decRows = await rows(
  `select * from public.get_business_order_profit_rows('2026-12-01'::date, null, null)`,
)
assert.equal(decRows.length, 0, 'custom item without cost settlement is excluded')

const groupStockRows = await rows(
  `select item_id from public.get_business_order_profit_rows_filtered(
     null, null, null, null, array['${ids.groupStock}']::uuid[], null
   )`,
)
assert.deepEqual(groupStockRows.map((r) => r.item_id), [ids.itemAStock], 'ordinary product group filter works')

const groupCustomBefore = await rows(
  `select item_id from public.get_business_order_profit_rows_filtered(
     null, null, null, null, array['${ids.groupCustom}']::uuid[], null
   )`,
)
assert.equal(groupCustomBefore.length, 0, 'custom group item excluded before settlement')

const customCategoryBefore = await rows(
  `select item_id from public.get_business_order_profit_rows_filtered(
     '2026-10-01'::date, '2026-10-01'::date, null, null, null, array['custom']::text[]
   )`,
)
assert.equal(customCategoryBefore.length, 0, 'custom category item excluded before settlement')

// 3) 补上定制行成本结清后，定制行在 12 月独立进入，权重为 200/800。
await asSuper()
await db.query(`
  insert into public.finance_business_order_item_settlements (
    business_order_item_id, period, unit_cost, quantity, settled_by
  ) values ('${ids.itemACustom}', '2026-12-01', 50, 2, '${ids.finance}')
`)
await setUser(ids.finance)
decRows = await rows(
  `select * from public.get_business_order_profit_rows('2026-12-01'::date, null, null)`,
)
assert.equal(decRows.length, 1, 'custom item enters December after settlement')
assert.equal(decRows[0].item_id, ids.itemACustom, 'custom item id returned')
approx(decRows[0].received_amount, 200, 'custom received share 200/800')
approx(decRows[0].product_received_amount, 200, 'custom product received share')
approx(decRows[0].product_cost, 100, 'custom settlement cost')
approx(decRows[0].fee_amount, 4, 'order fee allocated 16 * 0.25')
approx(decRows[0].profit_amount, 96, 'custom profit = 200 - 100 - 4')

const customCategoryAfter = await rows(
  `select item_id from public.get_business_order_profit_rows_filtered(
     '2026-12-01'::date, '2026-12-01'::date, null, null, null, array['custom']::text[]
   )`,
)
assert.deepEqual(
  customCategoryAfter.map((r) => r.item_id),
  [ids.itemACustom],
  'custom category filter returns custom row',
)

const groupCustomAfter = await rows(
  `select item_id from public.get_business_order_profit_rows_filtered(
     null, null, null, null, array['${ids.groupCustom}']::uuid[], null
   )`,
)
assert.deepEqual(
  groupCustomAfter.map((r) => r.item_id),
  [ids.itemACustom],
  'custom version group filter returns custom row',
)

const orderAAll = await rows(
  `select * from public.get_business_order_profit_rows_filtered(
     '2026-10-01'::date, '2026-12-01'::date, null, null, null, null
   ) where order_id = '${ids.orderA}'`,
)
assert.equal(orderAAll.length, 2, 'two item rows in full range')
approx(
  orderAAll.reduce((sum, r) => sum + Number(r.received_amount), 0),
  800,
  'all item received sum equals order received',
)
approx(
  orderAAll.reduce((sum, r) => sum + Number(r.product_cost), 0),
  400,
  'all item product cost sum equals order cost',
)
approx(
  orderAAll.reduce((sum, r) => sum + Number(r.fee_amount), 0),
  16,
  'all item fee sum equals order fee',
)
approx(
  orderAAll.reduce((sum, r) => sum + Number(r.profit_amount), 0),
  384,
  'all item profit sum equals 800 - 400 - 16',
)

// 4) 订单 B：全部商品行都已双结清，合计与旧整单口径完全一致；订单数按订单去重由前端处理。
const orderBRows = await rows(
  `select * from public.get_business_order_profit_rows('2026-11-01'::date, null, null)
    where order_id = '${ids.orderB}' order by item_id`,
)
assert.equal(orderBRows.length, 2, 'fully settled order returns one row per item')
const stockB = orderBRows.find((r) => r.item_id === ids.itemBStock)
const customB = orderBRows.find((r) => r.item_id === ids.itemBCustom)
approx(stockB.received_amount, 862.5, 'stock B received = 1150 * 0.75')
approx(stockB.product_received_amount, 675, 'stock B product received = 900 * 0.75')
approx(stockB.freight_cost, 37.5, 'stock B freight cost share')
approx(stockB.product_commission_amount, 60, 'stock B product commission')
approx(stockB.freight_commission_amount, 30, 'stock B freight commission = 40 * 0.75')
approx(stockB.fee_amount, 30, 'stock B fee share')
approx(stockB.profit_amount, 405, 'stock B profit')
approx(customB.received_amount, 287.5, 'custom B received = 1150 * 0.25')
approx(customB.product_received_amount, 225, 'custom B product received = 900 * 0.25')
approx(customB.freight_cost, 12.5, 'custom B freight cost share')
approx(customB.product_commission_amount, 20, 'custom B product commission')
approx(customB.freight_commission_amount, 10, 'custom B freight commission')
approx(customB.fee_amount, 10, 'custom B fee share')
approx(customB.profit_amount, 135, 'custom B profit')
approx(
  orderBRows.reduce((sum, r) => sum + Number(r.received_amount), 0),
  1150,
  'order B received sum matches old order total',
)
approx(
  orderBRows.reduce((sum, r) => sum + Number(r.profit_amount), 0),
  540,
  'order B profit sum matches old order total',
)

// 5) 订单 C：美元订单按结清汇率折算，运费提成实时估算。
const orderCRows = await rows(
  `select * from public.get_business_order_profit_rows('2026-11-01'::date, null, null)
    where order_id = '${ids.orderC}'`,
)
assert.equal(orderCRows.length, 1, 'USD order item row returned')
approx(orderCRows[0].received_amount, 7000, 'USD received = 1000 * 7')
approx(orderCRows[0].product_received_amount, 6300, 'USD product received = 900 * 7')
approx(orderCRows[0].product_cost, 300, 'USD cost in CNY')
approx(orderCRows[0].product_commission_amount, 630, 'USD product commission = 900 * 10% * 7')
approx(orderCRows[0].freight_commission_amount, 63, 'USD freight commission = (700-70) * 10%')
approx(orderCRows[0].fee_amount, 70, 'USD fee = 10 * 7')
approx(orderCRows[0].profit_amount, 5867, 'USD profit = 7000 - 300 - 70 - 630 - 63 - 70')

// 5b) 产品提成取数：结清快照优先，历史空快照按业务规则回退。
const extraRows = await rows(
  `select * from public.get_business_order_profit_rows('2026-11-01'::date, null, null)
    where order_id in (
      '33333333-dddd-4ddd-8ddd-333333333333',
      '33333333-eeee-4eee-8eee-333333333333',
      '33333333-9999-4999-8999-333333333333',
      '33333333-8888-4888-8888-333333333333'
    ) order by order_number`,
)
assert.equal(extraRows.length, 4, 'snapshot-zero and legacy null-snapshot rows all enter profit')
const rowD = extraRows.find((r) => r.order_number === 'IPS-D')
const rowE = extraRows.find((r) => r.order_number === 'IPS-E')
const rowG = extraRows.find((r) => r.order_number === 'IPS-G')
const rowH = extraRows.find((r) => r.order_number === 'IPS-H')
approx(rowD.product_commission_amount, 0, 'snapshot 0 wins over item override and salesperson none')
approx(rowD.profit_amount, 900, 'snapshot-zero order profit keeps full margin')
approx(rowE.product_commission_amount, 60, 'legacy null snapshot matches custom tier rule 6%')
approx(rowE.profit_amount, 840, 'custom tier profit')
approx(rowG.product_commission_amount, 50, 'legacy null snapshot matches stock category rule 5%')
approx(rowG.profit_amount, 850, 'stock category profit')
approx(rowH.product_commission_amount, 350, 'USD legacy rule commission = 1000 * 5% * 7')
approx(rowH.profit_amount, 6550, 'USD legacy profit')
// 快照行不受后来新增业务员 none 影响。
approx(orderBRows.find((r) => r.item_id === ids.itemBStock).product_commission_amount, 60, 'snapshotted row unchanged by salesperson none')
approx(orderCRows[0].product_commission_amount, 630, 'USD snapshot currency converted by fx')

// 6) 非财务账号不可见。
await setUser(ids.sales)
const salesRows = await rows(
  `select * from public.get_business_order_profit_rows_filtered(
     null, null, null, null, null, null
   )`,
)
assert.equal(salesRows.length, 0, 'sales user cannot see profit rows')
const salesAttrs = await rows(
  `select * from public.get_business_order_profit_commission_attributions(
     array['${ids.itemBStock}']::uuid[]
   )`,
)
assert.equal(salesAttrs.length, 0, 'sales user cannot see commission attributions')

// 7) 产品提成归属拆分：主管 split 分成与业务员实得合计等于全额产品成本。
await setUser(ids.finance)
const attributionItems = [
  ids.itemBStock,
  ids.itemBCustom,
  ids.itemC,
  'd1111111-1111-4111-8111-111111111111',
  'e1111111-1111-4111-8111-111111111111',
]
const attrs = await rows(
  `select * from public.get_business_order_profit_commission_attributions(
     array[${attributionItems.map((id) => `'${id}'`).join(',')}]::uuid[]
   )`,
)
const attrByItem = new Map(attrs.map((row) => [row.item_id, row]))
assert.equal(attrs.length, 4, 'null-snapshot legacy item has no explicit attribution override')
const attrStockB = attrByItem.get(ids.itemBStock)
approx(attrStockB.salesperson_commission_amount, 0, 'split 100% salesperson share is 0')
approx(attrStockB.supervisor_commission_amount, 60, 'split 100% supervisor share equals snapshot')
assert.equal(attrStockB.supervisor_commission_name, '主管甲', 'supervisor name resolved from profile')
approx(
  Number(stockB.product_commission_amount),
  Number(attrStockB.salesperson_commission_amount) +
    Number(attrStockB.supervisor_commission_amount),
  'split attribution sums to product commission total',
)
const attrCustomB = attrByItem.get(ids.itemBCustom)
approx(attrCustomB.salesperson_commission_amount, 20, 'no-supervisor row keeps full commission for salesperson')
approx(attrCustomB.supervisor_commission_amount, 0, 'no-supervisor row has 0 supervisor share')
assert.equal(attrCustomB.supervisor_commission_name, null, 'no-supervisor row has no supervisor name')
const attrC = attrByItem.get(ids.itemC)
approx(attrC.salesperson_commission_amount, 420, 'USD split salesperson share = 60 * 7')
approx(attrC.supervisor_commission_amount, 210, 'USD split supervisor share = 30 * 7')
approx(
  Number(attrC.salesperson_commission_amount) + Number(attrC.supervisor_commission_amount),
  630,
  'USD split attribution sums to converted snapshot commission',
)
assert.equal(attrC.supervisor_commission_name, '主管甲', 'USD supervisor name resolved')
const attrD = attrByItem.get('d1111111-1111-4111-8111-111111111111')
approx(attrD.salesperson_commission_amount, 0, 'zero snapshot salesperson share is 0')
approx(attrD.supervisor_commission_amount, 0, 'zero snapshot supervisor share is 0')
assert.equal(attrD.supervisor_commission_name, null, 'zero supervisor share hides name')
assert.equal(
  attrByItem.has('e1111111-1111-4111-8111-111111111111'),
  false,
  'legacy null-snapshot row is left to frontend fallback',
)

const singleAttr = await rows(
  `select * from public.get_business_order_profit_commission_attributions(
     array['${ids.itemBStock}']::uuid[]
   )`,
)
assert.deepEqual(singleAttr.map((row) => row.item_id), [ids.itemBStock], 'item id filter isolates targets')
const emptyAttr = await rows(
  `select * from public.get_business_order_profit_commission_attributions(array[]::uuid[])`,
)
assert.equal(emptyAttr.length, 0, 'empty item list returns no rows')
const nullAttr = await rows(
  `select * from public.get_business_order_profit_commission_attributions(null::uuid[])`,
)
assert.equal(nullAttr.length, 0, 'null item list returns no rows')

await asSuper()
console.log('PASS per-item settlement, allocation weights, filters, USD and permissions')
console.log('PASS profit commission attribution splits salesperson and supervisor shares')
console.log('ALL PASS 0199_profit_commission_attribution')
