import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const db = new PGlite()

await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role;
  grant usage on schema public to authenticated, anon;

  create type public.business_order_status as enum (
    'draft', 'submitted', 'rejected', 'approved', 'completed'
  );
  create type public.currency_code as enum ('USD', 'EUR', 'CNY', 'GBP', 'JPY');

  create table public.business_orders (
    id uuid primary key default gen_random_uuid(),
    customer_id uuid,
    order_date date not null,
    status public.business_order_status not null,
    fulfillment_type text not null default 'stock',
    voided_at timestamptz,
    total_amount numeric not null default 0,
    total_cny numeric,
    currency public.currency_code not null default 'USD',
    exchange_rate_to_cny numeric
  );

  create table public.business_order_items (
    id uuid primary key default gen_random_uuid(),
    order_id uuid not null,
    daily_shipping_category text
  );
`)

const migration = await readFile(
  join(here, '../../supabase/migrations/0195_customer_order_stats_currency_total.sql'),
  'utf8',
)
await db.exec(migration)
await db.exec(migration)

const customers = {
  usdMixedRate: '10000000-0000-4000-8000-000000000001',
  mixedCurrency: '10000000-0000-4000-8000-000000000002',
  otherCurrencies: '10000000-0000-4000-8000-000000000003',
  noOrders: '10000000-0000-4000-8000-000000000004',
}

await db.exec(`
  insert into public.business_orders
    (id, customer_id, order_date, status, fulfillment_type, voided_at,
     total_amount, total_cny, currency, exchange_rate_to_cny) values
    -- 同一客户全部是 USD 订单，但部分填写了汇率、部分未填：展示应按订单币种汇总为 USD 2436
    ('20000000-0000-4000-8000-000000000001', '${customers.usdMixedRate}', current_date - 400, 'approved', 'stock', null, 999, 6656, 'USD', 6.65),
    ('20000000-0000-4000-8000-000000000002', '${customers.usdMixedRate}', current_date - 100, 'approved', 'stock', null, 604, 4016.6, 'USD', 6.65),
    ('20000000-0000-4000-8000-000000000003', '${customers.usdMixedRate}', current_date - 60, 'approved', 'stock', null, 614, null, 'USD', null),
    ('20000000-0000-4000-8000-000000000004', '${customers.usdMixedRate}', current_date - 50, 'completed', 'stock', null, 614, null, 'USD', null),
    ('20000000-0000-4000-8000-000000000005', '${customers.usdMixedRate}', current_date - 10, 'approved', 'custom', null, 604, 4016.6, 'USD', 6.65),
    ('20000000-0000-4000-8000-000000000006', '${customers.usdMixedRate}', current_date - 30, 'approved', 'stock', '2026-01-01T00:00:00Z', 500, 500, 'USD', 1),
    ('20000000-0000-4000-8000-000000000007', '${customers.usdMixedRate}', current_date - 20, 'submitted', 'stock', null, 700, 700, 'USD', 1),

    -- 真正存在两种订单币种：各币种分别汇总
    ('20000000-0000-4000-8000-000000000008', '${customers.mixedCurrency}', current_date - 30, 'approved', 'stock', null, 200, null, 'USD', null),
    ('20000000-0000-4000-8000-000000000009', '${customers.mixedCurrency}', current_date - 20, 'completed', 'stock', null, 1000, 1000, 'CNY', 1),

    -- 非 CNY/USD 的币种也按原币汇总
    ('20000000-0000-4000-8000-00000000000a', '${customers.otherCurrencies}', current_date - 40, 'approved', 'stock', null, 50, null, 'EUR', null),
    ('20000000-0000-4000-8000-00000000000b', '${customers.otherCurrencies}', current_date - 15, 'approved', 'stock', null, 75, 675, 'GBP', 9);

  insert into public.business_order_items (order_id, daily_shipping_category) values
    ('20000000-0000-4000-8000-000000000002', 'stock'),
    ('20000000-0000-4000-8000-000000000003', 'sample'),
    ('20000000-0000-4000-8000-000000000004', 'stock'),
    ('20000000-0000-4000-8000-000000000005', 'stock'),
    ('20000000-0000-4000-8000-000000000009', 'stock'),
    ('20000000-0000-4000-8000-00000000000a', 'custom_sample');
`)

const { rows } = await db.query(`
  select * from public.get_customer_order_stats(
    array[
      '${customers.usdMixedRate}',
      '${customers.mixedCurrency}',
      '${customers.otherCurrencies}',
      '${customers.noOrders}'
    ]::uuid[]
  )
`)
assert.equal(rows.length, 3, '没有订单的客户不返回行')

const usdMixed = rows.find((row) => row.customer_id === customers.usdMixedRate)
assert.ok(usdMixed, 'usdMixedRate 客户有统计行')
assert.deepEqual(usdMixed.last_year_amounts, { USD: 2436 }, '同币种不同汇率状态合并为 USD 原币总额')
assert.equal(Number(usdMixed.last_year_amount_cny), 8033.2, '兼容旧列 CNY 口径不变')
assert.equal(Number(usdMixed.last_year_amount_usd), 1228, '兼容旧列 USD 口径不变')
assert.equal(Number(usdMixed.last_year_order_count), 4, '近一年有效 4 单')
assert.equal(Number(usdMixed.custom_order_count), 1, '定制单数不受金额口径影响')
assert.equal(Number(usdMixed.deal_order_count), 3, '成交单数不受金额口径影响')

const mixed = rows.find((row) => row.customer_id === customers.mixedCurrency)
assert.ok(mixed)
assert.deepEqual(mixed.last_year_amounts, { CNY: 1000, USD: 200 }, '真实多币种订单分别按原币汇总')

const other = rows.find((row) => row.customer_id === customers.otherCurrencies)
assert.ok(other)
assert.deepEqual(other.last_year_amounts, { EUR: 50, GBP: 75 }, '其他币种同样按订单币种汇总，不折算')

const grants = await db.query(`
  select
    has_function_privilege('authenticated', 'public.get_customer_order_stats(uuid[])', 'execute') as auth,
    has_function_privilege('anon', 'public.get_customer_order_stats(uuid[])', 'execute') as anon,
    has_function_privilege('service_role', 'public.get_customer_order_stats(uuid[])', 'execute') as service
`)
assert.equal(grants.rows[0].auth, true)
assert.equal(grants.rows[0].anon, false)
assert.equal(grants.rows[0].service, false)

await db.close()
console.log('ALL PASS 0195_customer_order_stats_currency_total')
