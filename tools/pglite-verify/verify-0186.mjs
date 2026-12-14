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

// 全量按编号顺序重放：0185 先建运费成本同步，0186 再替换锁与结清口径。
for (const file of files) await apply(file)
console.log(`APPLY PASS ${files.length} migrations`)

const migration185 = '0185_shipment_track_freight_cost.sql'
const migration186 = '0186_business_order_freight_clearance.sql'
if (!files.includes(migration185)) throw new Error(`FAIL missing ${migration185}`)
if (!files.includes(migration186)) throw new Error(`FAIL missing ${migration186}`)
if (files.indexOf(migration185) > files.indexOf(migration186)) {
  throw new Error('FAIL 0185 must run before 0186')
}
// 0186 已不是最新迁移时不再单独重放，避免把后续迁移重定义的函数回退。
if (files.at(-1) === migration186) {
  await apply(migration186)
  console.log('PASS 0186 is idempotent after 0185')
} else {
  console.log('PASS 0186 applied in order (later migrations own final definitions)')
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
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  finance: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  sales: 'dddddddd-4444-4444-8444-dddddddddddd',
  sales2: 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee',
  customer: '11111111-7777-4777-8777-111111111111',
  orderA: '33333333-9999-4999-8999-333333333333',
  orderB: '44444444-aaaa-4aaa-8aaa-444444444444',
  orderC: '55555555-bbbb-4bbb-8bbb-555555555555',
  orderD: '66666666-cccc-4ccc-8ccc-666666666666',
  itemA: 'a1111111-1111-4111-8111-111111111111',
  itemB: 'b2222222-2222-4222-8222-222222222222',
  itemC: 'c3333333-3333-4333-8333-333333333333',
  itemD: 'd4444444-4444-4444-8444-444444444444',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin@example.com'),
    ('${ids.finance}', 'finance@example.com'),
    ('${ids.sales}', 'sales@example.com'),
    ('${ids.sales2}', 'sales2@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${ids.finance}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务一' where id = '${ids.sales}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务二' where id = '${ids.sales2}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, created_by)
  values ('${ids.customer}', 'Freight Clearance Customer', 'Freight Clearance LLC', '${ids.sales}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny
  ) values
    (
      '${ids.orderA}', 'FCLR-A', '${ids.customer}',
      '{"name":"Freight Clearance Customer","company":"Freight Clearance LLC"}',
      '${ids.sales}', current_date, 'approved', 'stock', 'USD', 7
    ),
    (
      '${ids.orderB}', 'FCLR-B', '${ids.customer}',
      '{"name":"Freight Clearance Customer","company":"Freight Clearance LLC"}',
      '${ids.sales2}', current_date, 'approved', 'stock', 'USD', 7
    ),
    (
      '${ids.orderC}', 'FCLR-C', '${ids.customer}',
      '{"name":"Freight Clearance Customer","company":"Freight Clearance LLC"}',
      '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1
    ),
    (
      '${ids.orderD}', 'FCLR-D', '${ids.customer}',
      '{"name":"Freight Clearance Customer","company":"Freight Clearance LLC"}',
      '${ids.sales}', current_date, 'approved', 'stock', 'CNY', 1
    );

  insert into public.business_order_items (
    id, order_id, source_type, sku_snapshot, name_snapshot, unit_snapshot, quantity, unit_price
  ) values
    ('${ids.itemA}', '${ids.orderA}', 'legacy', 'FCLR-A-1', '商品 A', 'pcs', 1, 100),
    ('${ids.itemB}', '${ids.orderB}', 'legacy', 'FCLR-B-1', '商品 B', 'pcs', 1, 100),
    ('${ids.itemC}', '${ids.orderC}', 'legacy', 'FCLR-C-1', '商品 C', 'pcs', 1, 100),
    ('${ids.itemD}', '${ids.orderD}', 'legacy', 'FCLR-D-1', '商品 D', 'pcs', 1, 100);

  insert into public.business_order_shipments (order_id, shipped_at, tracking_number)
  values
    ('${ids.orderA}', now(), 'FCLRA001'),
    ('${ids.orderA}', now(), 'FCLRA002'),
    ('${ids.orderB}', now(), 'FCLRB001');
`)

// 管理员建运单，财务录两票 A 成本，订单 A 自动合计（0185 回归）。
await setUser(ids.admin)
const trackA1 = await scalar(`select public.upsert_shipment_track('FCLRA001', null)`)
const trackA2 = await scalar(`select public.upsert_shipment_track('FCLRA002', null)`)
const trackB1 = await scalar(`select public.upsert_shipment_track('FCLRB001', null)`)
assert.ok(trackA1 && trackA2 && trackB1, 'tracks created')

await setUser(ids.finance)
await db.query(`select public.set_shipment_track_freight_cost('${trackA1}', 100.5)`)
await db.query(`select public.set_shipment_track_freight_cost('${trackA2}', 200.25)`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`)),
  300.75,
  'two tracks are summed into the order freight cost',
)
assert.equal(
  await scalar(`select freight_cost_source from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`),
  'shipment',
  'order freight cost is marked shipment sourced',
)
await db.query(`
  update public.finance_business_order_commissions
     set settlement_exchange_rate_to_cny = 7, updated_by = '${ids.finance}'
   where business_order_id = '${ids.orderA}'
`)

// 产品行先结清：不再冻结运费成本同步，也不冻结物流看板改成本。
await setUser(ids.finance)
await db.query(`
  insert into public.finance_business_order_item_commission_clearances (
    business_order_item_id, period, status, submitted_by, commission_amount_snapshot
  ) values ('${ids.itemA}', '2026-11-01', 'pending', '${ids.finance}', 100)
`)
await db.query(`select public.set_shipment_track_freight_cost('${trackA1}', 150)`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`)),
  350.25,
  'product clearance no longer blocks shipment freight sync',
)
await db.query(`
  update public.finance_business_order_commissions
     set freight_commission_rate = 10, updated_by = '${ids.finance}'
   where business_order_id = '${ids.orderA}'
`)
console.log('PASS product clearance no longer locks order freight fields')

// 汇率仍被产品结清锁定。
await expectError(
  () => db.query(`
    update public.finance_business_order_commissions
       set settlement_exchange_rate_to_cny = 7.1, updated_by = '${ids.finance}'
     where business_order_id = '${ids.orderA}'
  `),
  /提成已提交结清，结算汇率不可修改/,
  'product clearance locks the settlement exchange rate',
)

// 财务提交订单级运费结清（待业务确认）。
await db.query(`
  insert into public.finance_business_order_commission_freight_clearances (
    business_order_id, period, status, freight_received_amount, freight_cost,
    freight_commission_rate, freight_commission_amount, settlement_exchange_rate_to_cny,
    submitted_by
  ) values (
    '${ids.orderA}', '2026-12-01', 'pending', 500, 350.25, 10, 314.975, 7, '${ids.finance}'
  )
`)
console.log('PASS finance can submit pending freight clearance')

// 待确认运费结清冻结物流改成本与提成表运费字段。
await expectError(
  () => db.query(`select public.set_shipment_track_freight_cost('${trackA1}', 120)`),
  /运费提成已提交结清/,
  'pending freight clearance blocks shipment cost edits',
)
await expectError(
  () => db.query(`
    update public.finance_business_order_commissions
       set freight_cost = 1, updated_by = '${ids.finance}'
     where business_order_id = '${ids.orderA}'
  `),
  /Freight commission is locked/,
  'pending freight clearance blocks commission freight edits',
)
await expectError(
  () => db.query(`
    update public.finance_business_order_commissions
       set settlement_exchange_rate_to_cny = 7.2, updated_by = '${ids.finance}'
     where business_order_id = '${ids.orderA}'
  `),
  /locked|结算汇率不可修改/,
  'pending freight clearance also locks the settlement exchange rate',
)

// RLS：业务员不能插入运费结清，只能看到自己订单，可确认；其他业务员改不动。
await setUser(ids.sales)
await expectError(
  () => db.query(`
    insert into public.finance_business_order_commission_freight_clearances (
      business_order_id, period, status, submitted_by
    ) values ('${ids.orderA}', '2026-12-01', 'pending', '${ids.sales}')
  `),
  /row-level security/,
  'salesperson cannot insert a freight clearance',
)
assert.equal(
  Number(await scalar(`select count(*)::int from public.finance_business_order_commission_freight_clearances`)),
  1,
  'salesperson only sees the freight clearance of their own order',
)
await db.query(`
  update public.finance_business_order_commission_freight_clearances
     set status = 'confirmed', confirmed_by = '${ids.sales}', confirmed_at = now()
   where business_order_id = '${ids.orderA}'
`)
assert.equal(
  await scalar(`select status from public.finance_business_order_commission_freight_clearances where business_order_id = '${ids.orderA}'`),
  'confirmed',
  'salesperson can confirm the freight clearance of their own order',
)

await setUser(ids.sales2)
assert.equal(
  Number(await scalar(`select count(*)::int from public.finance_business_order_commission_freight_clearances`)),
  0,
  'other salespeople cannot even see the freight clearance',
)
await db.query(`
  update public.finance_business_order_commission_freight_clearances
     set status = 'rejected', rejected_reason = 'x'
   where business_order_id = '${ids.orderA}'
`)
await setUser(ids.finance)
assert.equal(
  await scalar(`select status from public.finance_business_order_commission_freight_clearances where business_order_id = '${ids.orderA}'`),
  'confirmed',
  'other salespeople cannot change a confirmed freight clearance',
)

// 已结清同样冻结；财务取消后物流同步恢复。
await setUser(ids.finance)
await expectError(
  () => db.query(`select public.set_shipment_track_freight_cost('${trackA1}', 120)`),
  /运费提成已提交结清/,
  'confirmed freight clearance blocks shipment cost edits',
)
await db.query(`delete from public.finance_business_order_commission_freight_clearances where business_order_id = '${ids.orderA}'`)
await db.query(`select public.set_shipment_track_freight_cost('${trackA1}', 120)`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`)),
  320.25,
  'cancelling the freight clearance resumes shipment freight sync',
)

// 财务直接结清（confirmed 插入）必须带确认人；产品结清也能正常撤销。
await setUser(ids.finance)
await db.query(`
  insert into public.finance_business_order_commission_freight_clearances (
    business_order_id, period, status, freight_received_amount, freight_cost,
    freight_commission_rate, freight_commission_amount, settlement_exchange_rate_to_cny,
    submitted_by, confirmed_by, confirmed_at
  ) values (
    '${ids.orderB}', '2026-12-01', 'confirmed', 300, 100, 10, 140, 7,
    '${ids.finance}', '${ids.finance}', now()
  )
`)
console.log('PASS finance can settle a freight clearance directly')
await expectError(
  () => db.query(`select public.set_shipment_track_freight_cost('${trackB1}', 50)`),
  /运费提成已提交结清/,
  'directly settled freight clearance locks its shipment cost too',
)
await db.query(`delete from public.finance_business_order_commission_freight_clearances where business_order_id = '${ids.orderB}'`)

// 撤销产品结清后汇率恢复可改。
await db.query(`delete from public.finance_business_order_item_commission_clearances where business_order_item_id = '${ids.itemA}'`)
await db.query(`
  update public.finance_business_order_commissions
     set settlement_exchange_rate_to_cny = 7.3, updated_by = '${ids.finance}'
   where business_order_id = '${ids.orderA}'
`)
assert.equal(
  Number(await scalar(`select settlement_exchange_rate_to_cny from public.finance_business_order_commissions where business_order_id = '${ids.orderA}'`)),
  7.3,
  'exchange rate is editable once product and freight clearances are cancelled',
)

// 0185 回归：人工成本不被 0 成本运单覆盖，首票正数成本再接管。
await asSuper()
await db.query(`
  insert into public.finance_business_order_commissions (
    business_order_id, freight_cost, freight_commission_rate, freight_cost_source
  ) values ('${ids.orderC}', 888, 10, 'manual')
`)
await setUser(ids.admin)
const trackC1 = await scalar(`select public.upsert_shipment_track('FCLRC001', null)`)
await db.query(`select public.set_shipment_track_order('${trackC1}', '${ids.orderC}')`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderC}'`)),
  888,
  'linking a zero-cost track keeps the manual freight cost',
)
await setUser(ids.finance)
await db.query(`select public.set_shipment_track_freight_cost('${trackC1}', 12)`)
assert.equal(
  Number(await scalar(`select freight_cost from public.finance_business_order_commissions where business_order_id = '${ids.orderC}'`)),
  12,
  'first recorded shipment cost replaces the manual cost',
)

// 约束：金额非负、归属月必须是月初。
await expectError(
  () => db.query(`
    insert into public.finance_business_order_commission_freight_clearances (
      business_order_id, period, status, freight_commission_amount, submitted_by
    ) values ('${ids.orderD}', '2026-12-01', 'pending', -1, '${ids.finance}')
  `),
  /amounts|check constraint/,
  'negative freight commission amount is rejected',
)
await expectError(
  () => db.query(`
    insert into public.finance_business_order_commission_freight_clearances (
      business_order_id, period, status, submitted_by
    ) values ('${ids.orderD}', '2026-12-15', 'pending', '${ids.finance}')
  `),
  /period_month|check constraint/,
  'freight clearance period must be the first day of a month',
)

console.log('ALL PASS 0186_business_order_freight_clearance')
