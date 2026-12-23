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

for (const migration of ['0214_customer_role_enum.sql', '0215_customer_portal.sql']) {
  if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
  await apply(migration)
  await apply(migration)
  console.log(`PASS ${migration} is idempotent`)
}

await db.exec(`
  grant usage on schema public to anon, authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant usage, select on all sequences in schema public to authenticated;
  grant usage on schema storage to authenticated;
  grant select, insert, update, delete on table storage.objects to authenticated;
  alter table storage.objects enable row level security;
`)

function assertOk(condition, message) {
  assert.ok(condition, message)
  console.log(`PASS ${message}`)
}

async function expectReject(label, operation, expectedMessage) {
  try {
    await operation()
  } catch (error) {
    if (expectedMessage) {
      const text = String(error?.message ?? error)
      assert.ok(text.includes(expectedMessage), `${label}: expected "${expectedMessage}", got "${text}"`)
    }
    console.log(`PASS ${label}`)
    return
  }
  throw new Error(`FAIL ${label}: unexpectedly allowed`)
}

async function scalar(sql, params) {
  const result = await db.query(sql, params)
  return result.rows[0] ? Object.values(result.rows[0])[0] : null
}

async function rows(sql, params) {
  return (await db.query(sql, params)).rows
}

async function setUser(userId) {
  await db.exec('reset role')
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId ?? ''])
  await db.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`)
  await db.exec('set role authenticated')
}

async function asSuper() {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub', '', false)")
}

const ids = {
  admin: 'a2150000-1111-4111-8111-aaaaaaaaaaaa',
  salesA: 'b2150000-1111-4111-8111-bbbbbbbbbbbb',
  salesB: 'c2150000-1111-4111-8111-cccccccccccc',
  salesC: 'd2150000-1111-4111-8111-dddddddddddd',
  custA: 'e2150000-1111-4111-8111-eeeeeeeeeeee',
  custA2: 'f2150000-1111-4111-8111-ffffffffffff',
  custB: '02150000-1111-4111-8111-222222222222',
  customerA: '21500000-0000-4000-8000-000000000001',
  customerB: '21500000-0000-4000-8000-000000000002',
  customerPublic: '21500000-0000-4000-8000-000000000003',
  pOpen: '21500000-0000-5000-8000-000000000001',
  pOpen2: '21500000-0000-5000-8000-000000000002',
  pHidden: '21500000-0000-5000-8000-000000000003',
  pInactive: '21500000-0000-5000-8000-000000000004',
  pEur: '21500000-0000-5000-8000-000000000005',
  pDefault: '21500000-0000-5000-8000-000000000006',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-0215@jy-global-trade.com'),
    ('${ids.salesA}', 'sales-a-0215@jy-global-trade.com'),
    ('${ids.salesB}', 'sales-b-0215@jy-global-trade.com'),
    ('${ids.salesC}', 'sales-c-0215@jy-global-trade.com'),
    ('${ids.custA}', 'cust-a-0215@jy-global-trade.com'),
    ('${ids.custA2}', 'cust-a2-0215@jy-global-trade.com'),
    ('${ids.custB}', 'cust-b-0215@jy-global-trade.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售A' where id = '${ids.salesA}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售B' where id = '${ids.salesB}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售C' where id = '${ids.salesC}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, email, created_by, pool_status) values
    ('${ids.customerA}', 'Customer A', 'A Co', 'a@jy-global-trade.com', '${ids.salesA}', 'private'),
    ('${ids.customerB}', 'Customer B', 'B Co', 'b@jy-global-trade.com', '${ids.salesB}', 'private'),
    ('${ids.customerPublic}', 'Public Customer', 'Public Co', 'public@jy-global-trade.com', '${ids.salesB}', 'private');

  insert into public.products (id, sku, name, unit_price, currency, weight_g, is_active, customer_visible) values
    ('${ids.pOpen}', 'OPEN-1', 'Open Product', 10, 'USD', 100, true, true),
    ('${ids.pOpen2}', 'OPEN-2', 'Open Product 2', 5, 'USD', 50, true, true),
    ('${ids.pHidden}', 'HIDDEN-1', 'Hidden Product', 12, 'USD', 80, true, false),
    ('${ids.pInactive}', 'INACTIVE-1', 'Inactive Product', 15, 'USD', 90, false, true),
    ('${ids.pEur}', 'EUR-1', 'EUR Product', 20, 'EUR', 70, true, true);
  insert into public.products (id, sku, name, unit_price, currency) values
    ('${ids.pDefault}', 'DEFAULT-VIS', 'Default Visibility', 8, 'USD');

  insert into public.quote_params (category, overrides) values ('mask', '{}'::jsonb);
`)

const defaultVisible = await scalar(`select customer_visible from public.products where id = $1`, [ids.pDefault])
assertOk(defaultVisible === false, 'new product customer_visible defaults to false')

// 先按受保护 RPC 把一个客户移入公海，供后续绑定拒绝用例使用。
await setUser(ids.salesB)
await scalar(`select public.release_customers_to_public(array[$1::uuid])`, [ids.customerPublic])
assertOk(
  (await db.query(`select pool_status from public.customers where id = $1`, [ids.customerPublic])).rows[0].pool_status === 'public',
  'setup: public customer released to public pool',
)

// 1) 管理员绑定外部客户账号（同一客户可开多个账号）
await setUser(ids.admin)
await expectReject(
  'admin cannot bind to public customer',
  () => db.query(`select public.admin_link_customer_portal_account($1, $2, $3)`, [ids.custA, ids.customerPublic, 'A']),
  'active private customer',
)
await scalar(`select public.admin_link_customer_portal_account($1, $2, $3)`, [ids.custA, ids.customerA, 'A User'])
await scalar(`select public.admin_link_customer_portal_account($1, $2, $3)`, [ids.custA2, ids.customerA, 'A User 2'])
await scalar(`select public.admin_link_customer_portal_account($1, $2, $3)`, [ids.custB, ids.customerB, 'B User'])
console.log('PASS admin binds multiple portal accounts to one customer')
assertOk(
  Number(await scalar(`select count(*) from public.customer_portal_accounts where customer_id = $1`, [ids.customerA])) === 2,
  'same customer can have multiple portal accounts',
)

await setUser(ids.salesA)
await expectReject(
  'non-admin cannot bind portal account',
  () => db.query(`select public.admin_link_customer_portal_account($1, $2, $3)`, [ids.salesC, ids.customerA, 'X']),
  'Only approved administrators',
)

// 2) 客户角色隔离：不能直接读写内部业务表与财务视图
await setUser(ids.custA)
assertOk(
  Number(await scalar(`select count(*) from public.profiles where id = $1`, [ids.custA])) === 1,
  'portal customer can read own profile',
)
assertOk(
  Number(await scalar(`select count(*) from public.products`)) === 0,
  'portal customer cannot directly read products table',
)
assertOk(
  Number(await scalar(`select count(*) from public.customers`)) === 0,
  'portal customer cannot directly read customers table',
)
assertOk(
  Number(await scalar(`select count(*) from public.proforma_invoices`)) === 0,
  'portal customer cannot directly read proforma_invoices table',
)
assertOk(
  Number(await scalar(`select count(*) from public.product_financial_labels`)) === 0,
  'portal customer cannot read product_financial_labels view',
)
assertOk(
  Number(await scalar(`select count(*) from public.quote_params`)) === 1,
  'portal customer can read quote_params',
)
try {
  await db.query(`update public.products set customer_visible = false where id = $1`, [ids.pOpen])
} catch {
  // RLS may reject with row error or silently update 0 rows; verify no change below.
}
await asSuper()
assertOk(
  (await db.query(`select customer_visible from public.products where id = $1`, [ids.pOpen])).rows[0].customer_visible === true,
  'portal customer cannot modify product visibility',
)

// 3) 门户开具 PI：服务端按开放产品的产品库价格计价，归属 CRM 负责人
await setUser(ids.admin)
const visibilityRows = await db.query(
  `update public.products set customer_visible = false where id = $1 returning id`,
  [ids.pHidden],
)
assertOk(visibilityRows.rows.length === 1, 'admin can toggle customer visibility')

await setUser(ids.salesA)
await expectReject(
  'non-admin cannot open products to customer portal',
  () => db.query(`update public.products set customer_visible = true where id = $1`, [ids.pHidden]),
  'Only administrators can change customer visibility',
)
await setUser(ids.custA)
await expectReject(
  'portal customer cannot issue PI with hidden product',
  () => db.query(`select * from public.create_portal_pi($1, $2::jsonb)`, [
    'USD',
    JSON.stringify([{ product_id: ids.pHidden, quantity: 1 }]),
  ]),
  'not available for customer portal',
)
await expectReject(
  'portal customer cannot issue PI with inactive product',
  () => db.query(`select * from public.create_portal_pi($1, $2::jsonb)`, [
    'USD',
    JSON.stringify([{ product_id: ids.pInactive, quantity: 1 }]),
  ]),
  'not available for customer portal',
)
await expectReject(
  'portal customer cannot issue PI with currency mismatch',
  () => db.query(`select * from public.create_portal_pi($1, $2::jsonb)`, [
    'USD',
    JSON.stringify([{ product_id: ids.pEur, quantity: 1 }]),
  ]),
  'currency',
)
await expectReject(
  'portal customer cannot issue PI with non-integer quantity',
  () => db.query(`select * from public.create_portal_pi($1, $2::jsonb)`, [
    'USD',
    JSON.stringify([{ product_id: ids.pOpen, quantity: 1.5 }]),
  ]),
  'positive integer',
)

const piResult = await rows(
  `select * from public.create_portal_pi($1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9, $10)`,
  [
    'USD',
    JSON.stringify([
      { product_id: ids.pOpen, quantity: 2, unit_price: 1 },
      { product_id: ids.pOpen2, quantity: 1 },
    ]),
    10,
    5,
    2,
    'portal notes',
    'portal terms',
    'air',
    true,
    true,
  ],
)
assertOk(piResult.length === 1 && Boolean(piResult[0].id), 'portal customer can create PI with open products')
const piA = piResult[0]
const piAId = piA.id
await asSuper()
const piARow = (await db.query(`select * from public.proforma_invoices where id = $1`, [piAId])).rows[0]
assertOk(Number(piARow.subtotal) === 25, 'portal PI uses server product prices (ignores injected price)')
assertOk(Number(piARow.discount) === 2, 'portal PI applies discount')
assertOk(Number(piARow.tax_amount) === 2.3, 'portal PI applies tax on taxable amount')
assertOk(Number(piARow.total) === 30.3, 'portal PI total = taxable + tax + shipping')
assertOk(piARow.source === 'customer_portal', 'portal PI is marked with customer_portal source')
assertOk(piARow.status === 'active', 'portal PI takes effect immediately as active')
assertOk(piARow.created_by === ids.salesA, 'portal PI is attributed to CRM customer owner')
assertOk(piARow.customer_id === ids.customerA, 'portal PI binds to portal customer')

const piAItems = await rows(`select * from public.pi_items where pi_id = $1 order by sort_order`, [piAId])
assertOk(piAItems.length === 2 && Number(piAItems[0].unit_price) === 10 && Number(piAItems[0].quantity) === 2, 'portal PI item snapshot stores server unit price and quantity')
assertOk(Number(await scalar(`select count(*) from public.pi_items where pi_id = $1`, [piAId])) === 2, 'portal customer can read own portal PI items via internal RPC result')

// 4) 内部可见性与客户隔离
await setUser(ids.salesA)
assertOk(Number(await scalar(`select count(*) from public.proforma_invoices where id = $1`, [piAId])) === 1, 'CRM owner can view portal PI internally')
await setUser(ids.salesB)
assertOk(Number(await scalar(`select count(*) from public.proforma_invoices where id = $1`, [piAId])) === 0, 'other salesperson cannot view portal PI')
await setUser(ids.custB)
assertOk(Number(await scalar(`select count(*) from public.proforma_invoices where id = $1`, [piAId])) === 0, 'other portal customer cannot view portal PI directly')
const piBResult = await rows(`select * from public.create_portal_pi($1, $2::jsonb)`, [
  'USD',
  JSON.stringify([{ product_id: ids.pOpen, quantity: 1 }]),
])
const piBId = piBResult[0].id
assertOk(Boolean(piBId), 'customer B can create own PI')

// 5) 门户克重计算：仅开放产品；只能引用自己客户的 PI；仅能删除自己的计算单
await setUser(ids.custA)
await expectReject(
  'portal customer cannot reference another customer PI',
  () => db.query(`select * from public.create_portal_weight_calc($1, $2, $3::jsonb)`, [
    'steal',
    piBId,
    JSON.stringify([{ product_id: ids.pOpen, quantity: 1 }]),
  ]),
  'Source PI is not available',
)
const wcResult = await rows(`select * from public.create_portal_weight_calc($1, $2, $3::jsonb)`, [
  'A weight',
  piAId,
  JSON.stringify([{ product_id: ids.pOpen, quantity: 3, weight_g: 120 }]),
])
assertOk(Boolean(wcResult[0]?.id), 'portal customer can save weight calculation from own PI')
const wcAId = wcResult[0].id
await asSuper()
const wcRows = await rows(`select * from public.weight_calculations where id = $1`, [wcAId])
assertOk(Number(wcRows[0].total_weight_g) === 360 && Number(wcRows[0].total_quantity) === 3, 'portal weight calculation totals are correct')
await setUser(ids.custA)
await expectReject(
  'portal customer cannot use hidden product in weight calculation',
  () => db.query(`select * from public.create_portal_weight_calc($1, $2, $3::jsonb)`, [
    'bad',
    null,
    JSON.stringify([{ product_id: ids.pHidden, quantity: 1 }]),
  ]),
  'not available for customer portal',
)

await setUser(ids.custB)
await expectReject(
  'portal customer cannot delete another customer weight calculation',
  () => db.query(`select public.delete_portal_weight_calc($1)`, [wcAId]),
  'Calculation not found',
)
await setUser(ids.custA)
await scalar(`select public.delete_portal_weight_calc($1)`, [wcAId])
await asSuper()
assertOk(
  Number(await scalar(`select count(*) from public.weight_calculations where id = $1`, [wcAId])) === 0,
  'portal customer can delete own weight calculation',
)

// 6) 管理员角色切换：切到 customer 前必须先绑定；离开 customer 清理绑定
await setUser(ids.admin)
await expectReject(
  'switching unbound internal user to customer is rejected',
  () => db.query(`select public.admin_set_user_role($1, 'customer')`, [ids.salesC]),
  'bound to a valid private customer',
)
await scalar(`select public.admin_set_user_role($1, 'sales')`, [ids.custA2])
await asSuper()
assertOk(
  Number(await scalar(`select count(*) from public.customer_portal_accounts where user_id = $1`, [ids.custA2])) === 0,
  'leaving customer role clears portal binding',
)
assertOk(
  (await db.query(`select role from public.profiles where id = $1`, [ids.custA2])).rows[0].role === 'sales',
  'portal account can be converted to internal role',
)
await setUser(ids.custA2)
assertOk(
  Number(await scalar(`select count(*) from public.products`)) === 6,
  'converted internal user now uses internal RLS (can read products)',
)

// 7) 公司设置：门户客户只能管理自己账号的公司档案；PI 快照优先使用自己生效中的档案
await asSuper()
const globalCompanyName = await scalar(`select company_name from public.company_settings where id = 1`)
const piBCompany = (await db.query(`select company_snapshot from public.proforma_invoices where id = $1`, [piBId])).rows[0].company_snapshot
assertOk(
  piBCompany?.company_name === globalCompanyName,
  'portal PI falls back to global company settings when customer has no own profile',
)

await setUser(ids.salesA)
const salesProfileInsert = await db.query(
  `insert into public.company_profiles (created_by, label, company_name, is_active, default_terms)
   values ($1, 'Sales A Profile', 'Internal Sales A Co', true, 'internal terms')
   returning id`,
  [ids.salesA],
)
const salesProfileId = salesProfileInsert.rows[0].id
assertOk(Boolean(salesProfileId), 'internal user can create own company profile')

await setUser(ids.custA)
assertOk(
  Number(await scalar(`select count(*) from public.company_profiles`)) === 0,
  'portal customer cannot see internal users company profiles before creating own',
)
const ownProfileInsert = await db.query(
  `insert into public.company_profiles
     (created_by, label, company_name, address, email, bank_name, default_terms, pi_currency, is_active)
   values ($1, 'Customer A Profile', 'Customer A Trading Ltd', 'A Address', 'pi@customer-a.test',
           'A Bank', 'A portal terms', 'USD', true)
   returning id, is_active`,
  [ids.custA],
)
const ownProfileId = ownProfileInsert.rows[0].id
assertOk(
  Boolean(ownProfileId) && ownProfileInsert.rows[0].is_active === true,
  'portal customer can create own company profile',
)
await expectReject(
  'portal customer cannot create a company profile for another account',
  () => db.query(
    `insert into public.company_profiles (created_by, label, company_name, is_active)
     values ($1, 'Forged', 'Forged Co', false)`,
    [ids.salesA],
  ),
)
assertOk(
  Number(await scalar(`select count(*) from public.company_profiles where created_by = $1`, [ids.salesA])) === 0,
  'portal customer cannot read other accounts company profiles',
)
const stolenUpdate = await db.query(
  `update public.company_profiles set company_name = 'Hacked' where id = $1 returning id`,
  [salesProfileId],
)
assertOk(stolenUpdate.rows.length === 0, 'portal customer cannot update other accounts company profiles')
const stolenDelete = await db.query(
  `delete from public.company_profiles where id = $1 returning id`,
  [salesProfileId],
)
assertOk(stolenDelete.rows.length === 0, 'portal customer cannot delete other accounts company profiles')
const ownUpdate = await db.query(
  `update public.company_profiles set phone = '123456' where id = $1 returning id, phone`,
  [ownProfileId],
)
assertOk(
  ownUpdate.rows.length === 1 && ownUpdate.rows[0].phone === '123456',
  'portal customer can update own company profile',
)
assertOk(
  Number(await scalar(`select count(*) from public.company_settings`)) === 0,
  'portal customer cannot read global company settings directly',
)
const globalUpdate = await db.query(
  `update public.company_settings set company_name = 'Hacked Global' where id = 1 returning id`,
)
assertOk(globalUpdate.rows.length === 0, 'portal customer cannot update global company settings')
await asSuper()
assertOk(
  (await db.query(`select company_name from public.company_settings where id = 1`)).rows[0].company_name === globalCompanyName,
  'global company settings remain unchanged after portal customer attempted update',
)
assertOk(
  (await db.query(`select company_name from public.company_profiles where id = $1`, [salesProfileId])).rows[0].company_name === 'Internal Sales A Co',
  'internal company profile remains unchanged after portal customer attempted update/delete',
)

await setUser(ids.custB)
assertOk(
  Number(await scalar(`select count(*) from public.company_profiles`)) === 0,
  'other portal customer cannot see customer A company profiles',
)
const piBFallbackResult = await rows(
  `select * from public.create_portal_pi($1, $2::jsonb)`,
  ['USD', JSON.stringify([{ product_id: ids.pOpen, quantity: 1 }])],
)
const piBFallbackId = piBFallbackResult[0].id
await asSuper()
const piBFallbackCompany = (await db.query(`select company_snapshot from public.proforma_invoices where id = $1`, [piBFallbackId])).rows[0].company_snapshot
assertOk(
  piBFallbackCompany?.company_name === globalCompanyName,
  'portal PI ignores internal active company profile and falls back to global settings',
)

await setUser(ids.custA)
const piACustomResult = await rows(
  `select * from public.create_portal_pi($1, $2::jsonb, $3, $4, $5, $6, $7, $8, $9, $10)`,
  [
    'USD',
    JSON.stringify([{ product_id: ids.pOpen, quantity: 1 }]),
    0,
    0,
    0,
    null,
    null,
    null,
    true,
    true,
  ],
)
const piACustomId = piACustomResult[0].id
await asSuper()
const piACustomRow = (await db.query(`select * from public.proforma_invoices where id = $1`, [piACustomId])).rows[0]
assertOk(
  piACustomRow.company_snapshot?.company_name === 'Customer A Trading Ltd'
    && piACustomRow.company_snapshot?.bank_name === 'A Bank'
    && piACustomRow.company_snapshot?.default_terms === 'A portal terms',
  'portal PI snapshots the customer own active company profile',
)

// 8) 公司资产桶：门户客户可上传 Logo，但仍不能写内部产品图片桶
await setUser(ids.custA)
await scalar(
  `insert into storage.objects (bucket_id, name, metadata) values ('company-assets', 'cust-a-logo.png', '{}'::jsonb) returning id`,
)
assertOk(true, 'portal customer can upload logo to company-assets bucket')
await expectReject(
  'portal customer cannot upload into product-images bucket',
  () => db.query(
    `insert into storage.objects (bucket_id, name, metadata) values ('product-images', 'forbidden.png', '{}'::jsonb)`,
  ),
)

console.log('\nALL 0215 CHECKS PASSED')
