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

const migration = '0216_customer_collaborator_order_access.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
await apply(migration)
console.log('PASS 0216 is idempotent')

await db.exec(`
  grant usage on schema public to anon, authenticated;
  grant usage on schema auth to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant usage, select on all sequences in schema public to authenticated;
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
  await db.exec('set role authenticated')
}

async function asSuper() {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub', '', false)")
}

const ids = {
  admin: 'a2160000-1111-4111-8111-aaaaaaaaaaaa',
  owner: 'b2160000-1111-4111-8111-bbbbbbbbbbbb',
  collab: 'c2160000-1111-4111-8111-cccccccccccc',
  outsider: 'd2160000-1111-4111-8111-dddddddddddd',
  sharedCustomer: '21600000-0000-4000-8000-000000000001',
  collabCustomer: '21600000-0000-4000-8000-000000000002',
  outsiderCustomer: '21600000-0000-4000-8000-000000000003',
  shop: '21600000-0000-4000-8000-000000000010',
  product: '21600000-0000-4000-8000-000000000020',
  ownerOrder: '21600000-0000-5000-8000-000000000031',
  outsiderWorkflow: '21600000-0000-6000-8000-000000000042',
  ownerWorkflow: '21600000-0000-6000-8000-000000000043',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-0216@example.com'),
    ('${ids.owner}', 'owner-0216@example.com'),
    ('${ids.collab}', 'collab-0216@example.com'),
    ('${ids.outsider}', 'outsider-0216@example.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员', chinese_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '演练主负责人', chinese_name = '演练主负责人' where id = '${ids.owner}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '演练共同跟进人', chinese_name = '演练共同跟进人' where id = '${ids.collab}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '其他业务', chinese_name = '其他业务' where id = '${ids.outsider}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, email, country, created_by) values
    ('${ids.sharedCustomer}', '演练共享客户', '演练共享公司', 'shared-customer@pi-fixtures.example', '中国', '${ids.owner}'),
    ('${ids.collabCustomer}', '共同跟进人自建客户', '演练协作公司', 'collab-customer@pi-fixtures.example', '中国', '${ids.collab}'),
    ('${ids.outsiderCustomer}', '其他业务客户', '演练独立公司', 'outsider-customer@pi-fixtures.example', '中国', '${ids.outsider}');
  insert into public.customer_collaborators (customer_id, user_id, added_by)
    values ('${ids.sharedCustomer}', '${ids.collab}', '${ids.owner}');

  insert into public.finance_daily_order_shops (id, name, is_active, created_by)
    values ('${ids.shop}', '演练店铺', true, '${ids.admin}');
  insert into public.finance_daily_order_shop_salespeople (shop_id, salesperson_id, is_active, created_by)
    values ('${ids.shop}', '${ids.owner}', true, '${ids.admin}'),
           ('${ids.shop}', '${ids.collab}', true, '${ids.admin}'),
           ('${ids.shop}', '${ids.outsider}', true, '${ids.admin}');
  insert into public.products (id, sku, name, unit, unit_price, currency, created_by)
    values ('${ids.product}', 'P-0216-A', '洁面乳', '瓶', 10, 'USD', '${ids.admin}');

  -- 历史订单（负责人演练主负责人、绑定共享客户），用于验证共同跟进人日报可见性
  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, salesperson_name_snapshot,
    order_date, fulfillment_type, currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount
  ) values (
    '${ids.ownerOrder}', 'BO-216-OWNER', '${ids.sharedCustomer}',
    jsonb_build_object('name', '演练共享客户', 'company', '演练共享公司'),
    '${ids.owner}', '演练主负责人', current_date, 'stock', 'USD', 7, 100, 0, 100
  );

  -- 旧日报工作流 fixture（customer 为空的用于绑定测试；已绑定的用于 RLS 可见性测试）
  alter table public.finance_daily_order_workflows disable trigger user;
  insert into public.finance_daily_order_workflows (
    id, salesperson_id, salesperson_name_snapshot, order_number,
    customer_id, customer_name_snapshot, status
  ) values
    ('${ids.outsiderWorkflow}', '${ids.outsider}', '其他业务', 'LEGACY-216-OUT', null, null, 'unclaimed'),
    ('${ids.ownerWorkflow}', '${ids.owner}', '演练主负责人', 'LEGACY-216-OWNER', '${ids.sharedCustomer}', '演练共享客户', 'approved');
  alter table public.finance_daily_order_workflows enable trigger user;

  -- 关闭改单审批，专注验证客户权限修复（审批引擎另有测试）
  update public.approval_rules set enabled = false where action_key = 'order_edit';
`)

const dailyFields = (quantity, unitPrice) => ({
  daily_shipping_category: 'stock',
  product_received_amount: Math.round(quantity * unitPrice * 100) / 100,
  product_received_overridden: false,
  logistics_fee_amount: 0,
  sales_total_amount: Math.round(quantity * unitPrice * 100) / 100,
  sales_total_overridden: false,
})

const orderItem = (quantity = 10, unitPrice = 10) => ({
  source_type: 'catalog',
  product_id: ids.product,
  quantity,
  unit_price: unitPrice,
  ...dailyFields(quantity, unitPrice),
})

async function createOrderViaV6(customerId, salespersonId, extra = {}) {
  const qty = extra.quantity ?? 10
  const price = extra.unitPrice ?? 10
  const total = qty * price
  return (await db.query(
    `select * from public.create_business_order_v6(
      $1, current_date, 'stock', 'USD', 7, 0, null, null,
      $2::jsonb, null, $3, $4, $5, current_date, null, 'full',
      $6, false, 0, false, $6, false, '', '', null
    )`,
    [
      customerId,
      JSON.stringify([orderItem(qty, price)]),
      ids.shop,
      salespersonId,
      extra.externalNumber ?? 'EXT-0216',
      total,
    ],
  )).rows[0]
}

// 1) 辅助函数权限：共同跟进人可访问/管理共享客户，非共同跟进人不可
await setUser(ids.collab)
assertOk(await scalar(`select public.can_access_business_customer($1)`, [ids.sharedCustomer]), '共同跟进人 can_access_business_customer = true')
assertOk(await scalar(`select public.can_manage_business_customer($1)`, [ids.sharedCustomer]), '共同跟进人 can_manage_business_customer = true')

await setUser(ids.outsider)
assertOk(!(await scalar(`select public.can_access_business_customer($1)`, [ids.sharedCustomer])), '非共同跟进人 can_access_business_customer = false')
assertOk(!(await scalar(`select public.can_manage_business_customer($1)`, [ids.sharedCustomer])), '非共同跟进人 can_manage_business_customer = false')

await setUser(ids.owner)
assertOk(await scalar(`select public.can_access_business_customer($1)`, [ids.sharedCustomer]), '主负责人 can_access_business_customer 保持 true')
assertOk(await scalar(`select public.can_manage_business_customer($1)`, [ids.sharedCustomer]), '主负责人 can_manage_business_customer 保持 true')

// 2) 建单：共同跟进人可用共享客户开单；非共同跟进人仍被拒
await setUser(ids.collab)
const collabOrder = await createOrderViaV6(ids.sharedCustomer, ids.collab, { externalNumber: 'EXT-216-COLLAB' })
assertOk(Boolean(collabOrder?.id), '共同跟进入用共享客户建单成功')
const collabOrderRow = (await rows(`select * from public.business_orders where id = $1`, [collabOrder.id]))[0]
assertOk(collabOrderRow.customer_id === ids.sharedCustomer, '共同跟进人建单绑定到共享客户')
assertOk(collabOrderRow.salesperson_id === ids.collab, '共同跟进人建单业绩归属自己')
assertOk(collabOrderRow.customer_snapshot?.name === '演练共享客户', '建单快照写入共享客户名称')

await setUser(ids.outsider)
await expectReject(
  '非共同跟进人用共享客户建单仍被拒',
  () => createOrderViaV6(ids.sharedCustomer, ids.outsider, { externalNumber: 'EXT-216-OUT' }),
  'Customer does not exist or is not manageable by current user',
)

// 3) 绑定/改绑客户：共同跟进人可把自己的订单绑定到共享客户；非共同跟进人不可
await setUser(ids.collab)
const collabOwnOrder = await createOrderViaV6(ids.collabCustomer, ids.collab, { externalNumber: 'EXT-216-BIND' })
assertOk(Boolean(collabOwnOrder?.id), '共同跟进人用自建客户建单准备改绑')
const rebound = (await db.query(
  `select * from public.set_business_order_customer($1, $2)`,
  [collabOwnOrder.id, ids.sharedCustomer],
)).rows[0]
assertOk(Boolean(rebound?.id), '共同跟进人可将自己订单改绑到共享客户')
const reboundRow = (await rows(`select * from public.business_orders where id = $1`, [collabOwnOrder.id]))[0]
assertOk(reboundRow.customer_id === ids.sharedCustomer, '改绑后 customer_id 指向共享客户')
assertOk(reboundRow.customer_snapshot?.name === '演练共享客户', '改绑后快照刷新为共享客户')

await setUser(ids.outsider)
const outsiderOwnOrder = await createOrderViaV6(ids.outsiderCustomer, ids.outsider, { externalNumber: 'EXT-216-OUT-BIND' })
assertOk(Boolean(outsiderOwnOrder?.id), '非共同跟进人用自建客户建单成功')
await expectReject(
  '非共同跟进人改绑共享客户仍被拒',
  () => db.query(`select * from public.set_business_order_customer($1, $2)`, [outsiderOwnOrder.id, ids.sharedCustomer]),
  'Customer does not exist or is not manageable by current user',
)

// 4) 改单：共同跟进人可编辑自己订单并继续使用共享客户；非共同跟进人不可冒用
await setUser(ids.collab)
const collabBeforeUpdate = (await rows(`select * from public.business_orders where id = $1`, [collabOrder.id]))[0]
const updated = (await db.query(
  `select * from public.update_business_order_v6(
    $1, $2, $3, current_date, 'stock', 'USD', 7, 0, null, $4,
    $5::jsonb, null, '共同跟进人改单', $6, $7, 'EXT-216-COLLAB-EDIT',
    current_date, null, 'full', 120, false, 0, false, 120, false, '', '', null
  )`,
  [
    collabOrder.id,
    collabBeforeUpdate.version,
    ids.sharedCustomer,
    '共同跟进人改单备注',
    JSON.stringify([orderItem(12, 10)]),
    ids.shop,
    ids.collab,
  ],
)).rows[0]
assertOk(Boolean(updated?.id) && updated.version === collabBeforeUpdate.version + 1, '共同跟进人可编辑自己的共享客户订单')
const updatedRow = (await rows(`select * from public.business_orders where id = $1`, [collabOrder.id]))[0]
assertOk(updatedRow.customer_id === ids.sharedCustomer, '改单后仍绑定共享客户')
assertOk(updatedRow.sales_notes === '共同跟进人改单备注', '改单备注成功保存')

// 非共同跟进人改自己的订单为共享客户应被拒
await setUser(ids.outsider)
const outsiderBeforeUpdate = (await rows(`select * from public.business_orders where id = $1`, [outsiderOwnOrder.id]))[0]
await expectReject(
  '非共同跟进人改单冒用共享客户仍被拒',
  () => db.query(
    `select * from public.update_business_order_v6(
      $1, $2, $3, current_date, 'stock', 'USD', 7, 0, null, null,
      $4::jsonb, null, '', $5, $6, 'EXT-216-OUT', current_date, null, 'full',
      100, false, 0, false, 100, false, '', '', null
    )`,
    [
      outsiderOwnOrder.id,
      outsiderBeforeUpdate.version,
      ids.sharedCustomer,
      JSON.stringify([orderItem(10, 10)]),
      ids.shop,
      ids.outsider,
    ],
  ),
  'Customer does not exist or is not manageable by current user',
)

// 6) 订单日报与旧日报 RLS 可见性：共同跟进人可见共享客户相关记录，非共同跟进人不可见
await setUser(ids.owner)
const ownerLedger = await scalar(`select public.get_business_daily_order_ledger_v2()`)
const ownerLedgerIds = new Set((ownerLedger?.orderIds ?? []).map(String))
assertOk(ownerLedgerIds.has(ids.ownerOrder), '主负责人订单日报仍可见自己的订单')
assertOk(ownerLedgerIds.has(collabOrder.id), '主负责人订单日报仍可见共享客户下共同跟进人的订单')

await setUser(ids.collab)
const collabLedger = await scalar(`select public.get_business_daily_order_ledger_v2()`)
const collabLedgerIds = new Set((collabLedger?.orderIds ?? []).map(String))
assertOk(collabLedgerIds.has(ids.ownerOrder), '共同跟进人订单日报可见主负责人共享客户订单')
assertOk(collabLedgerIds.has(collabOrder.id), '共同跟进人订单日报可见自己订单')
const collabLegacyRows = await rows(`select id from public.finance_daily_order_workflows where id = any($1::uuid[])`, [[ids.ownerWorkflow, ids.outsiderWorkflow]])
const collabLegacyIds = new Set(collabLegacyRows.map((r) => r.id))
assertOk(collabLegacyIds.has(ids.ownerWorkflow), '共同跟进人旧日报 RLS 可见共享客户工作流')
assertOk(!collabLegacyIds.has(ids.outsiderWorkflow), '共同跟进人旧日报 RLS 不可见无关工作流')

await setUser(ids.outsider)
const outsiderLedger = await scalar(`select public.get_business_daily_order_ledger_v2()`)
const outsiderLedgerIds = new Set((outsiderLedger?.orderIds ?? []).map(String))
assertOk(!outsiderLedgerIds.has(ids.ownerOrder), '非共同跟进人订单日报不可见他人共享客户订单')
assertOk(!outsiderLedgerIds.has(collabOrder.id), '非共同跟进人订单日报不可见他人订单')
const outsiderLegacyRows = await rows(`select id from public.finance_daily_order_workflows where id = any($1::uuid[])`, [[ids.ownerWorkflow, ids.outsiderWorkflow]])
const outsiderLegacyIds = new Set(outsiderLegacyRows.map((r) => r.id))
assertOk(!outsiderLegacyIds.has(ids.ownerWorkflow), '非共同跟进人旧日报 RLS 不可见他人共享客户工作流')
assertOk(outsiderLegacyIds.has(ids.outsiderWorkflow), '非共同跟进人旧日报 RLS 仍可见自己工作流')

// 7) 原有边界回归：共同跟进人仍不能改负责人、公海、合并、添加共同跟进人
await setUser(ids.collab)
await expectReject(
  '共同跟进人仍不能添加其他共同跟进人',
  () => db.query(`select public.add_customer_collaborator($1, $2)`, [ids.sharedCustomer, ids.outsider]),
  '只有主负责人或管理员',
)
await expectReject(
  '共同跟进人仍不能合并客户',
  () => db.query(`select public.merge_customers($1, array[$2::uuid])`, [ids.sharedCustomer, ids.collabCustomer]),
  '只有主负责人或管理员',
)
await expectReject(
  '共同跟进人仍不能直接改负责人',
  () => db.query(`update public.customers set created_by = $1 where id = $2`, [ids.collab, ids.sharedCustomer]),
  'must use the protected transfer RPC',
)

await db.close()
console.log('VERIFY PASS 0216')
