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

// This harness re-applies 0212 to test the old approval contract. 0217 tests the new one separately.
const files = (await readdir(migrationsDir))
  .filter((name) => /^\d{4}.*\.sql$/.test(name) && name !== '0217_customer_duplicate_match_precision.sql')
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

const migration = '0212_customer_collaboration_and_merge.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
await apply(migration)
console.log('PASS 0212 is idempotent')

await db.exec(`
  grant usage on schema public to anon, authenticated;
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

async function asSuperWithUser(userId) {
  await db.exec('reset role')
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId])
}

const ids = {
  admin: 'a2120000-1111-4111-8111-aaaaaaaaaaaa',
  salesA: 'b2120000-1111-4111-8111-bbbbbbbbbbbb',
  salesB: 'c2120000-1111-4111-8111-cccccccccccc',
  salesC: 'd2120000-1111-4111-8111-dddddddddddd',
  salesD: 'e2120000-1111-4111-8111-eeeeeeeeeeee',
  salesE: 'f2120000-1111-4111-8111-ffffffffffff',
  salesDeparted: '07212000-1111-4111-8111-aaaaaaaaaaaa',
  master: '21200000-0000-4000-8000-000000000001',
  sourceA: '21200000-0000-4000-8000-000000000002',
  sourceB: '21200000-0000-4000-8000-000000000003',
  other: '21200000-0000-4000-8000-000000000004',
  publicC: '21200000-0000-4000-8000-000000000005',
  departing: '21200000-0000-4000-8000-000000000006',
  departingOwner: '21200000-0000-4000-8000-000000000007',
  orderA1: '21200000-0000-5000-8000-000000000011',
  orderA2: '21200000-0000-5000-8000-000000000012',
  orderB1: '21200000-0000-5000-8000-000000000013',
  orderC1: '21200000-0000-5000-8000-000000000014',
  approvalCustomer: '21200000-0000-6000-8000-000000000021',
  approvalCustomer2: '21200000-0000-6000-8000-000000000022',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-0212@example.com'),
    ('${ids.salesA}', 'sales-a-0212@example.com'),
    ('${ids.salesB}', 'sales-b-0212@example.com'),
    ('${ids.salesC}', 'sales-c-0212@example.com'),
    ('${ids.salesD}', 'sales-d-0212@example.com'),
    ('${ids.salesE}', 'sales-e-0212@example.com'),
    ('${ids.salesDeparted}', 'sales-departed-0212@example.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员', chinese_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售A', chinese_name = '销售A' where id = '${ids.salesA}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售B', chinese_name = '销售B' where id = '${ids.salesB}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售C', chinese_name = '销售C' where id = '${ids.salesC}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售D', chinese_name = '销售D' where id = '${ids.salesD}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售E', chinese_name = '销售E' where id = '${ids.salesE}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '离职销售', chinese_name = '离职销售' where id = '${ids.salesDeparted}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, email, phone, country, created_by, remarks) values
    ('${ids.master}', 'Sylvie Kengue', 'Kengue Trading', 'sylvie@kengue-trading.com', '+242 06 731 1660', '刚果（布）', '${ids.salesA}', '主客户资料'),
    ('${ids.sourceA}', 'Sylvie Kengue Dup', null, 'sylvie.dup@kengue-trading.com', '+242 06 731 1661', '刚果（布）', '${ids.salesA}', null),
    ('${ids.sourceB}', 'Sylvie Kengue Other', 'Kengue B', 'sylvie.b@kengue-trading.com', '+242 06 731 1662', '刚果（布）', '${ids.salesB}', null),
    ('${ids.other}', 'NordSkin GmbH', 'NordSkin', 'einkauf@nordskin-212.de', '+49 30 555 0142', '德国', '${ids.salesB}', null),
    ('${ids.publicC}', 'Public Customer', 'Public Co', 'public-212@publiccustomer.com', '+1 202 555 0114', '美国', '${ids.salesB}', null),
    ('${ids.departing}', 'Departing Customer', 'Dep Co', 'depart-212@departingcustomer.com', '+1 202 555 0115', '美国', '${ids.salesDeparted}', null);
  insert into public.customer_collaborators (customer_id, user_id, added_by)
  values ('${ids.departing}', '${ids.salesD}', '${ids.salesDeparted}');
`)

// 0) 公海客户不可合并、不可添加共同跟进人
await setUser(ids.salesB)
await scalar(`select public.release_customers_to_public(array[$1::uuid])`, [ids.publicC])
await expectReject(
  'public customer cannot be merged',
  () => db.query(`select public.merge_customers($1::uuid, array[$2::uuid])`, [ids.other, ids.publicC]),
  '公海客户',
)
await expectReject(
  'public customer cannot add collaborator',
  () => db.query(`select public.add_customer_collaborator($1::uuid, $2::uuid)`, [ids.publicC, ids.salesC]),
  '公海客户',
)

// 1) 添加 / 移除共同跟进人：仅主负责人或管理员
await setUser(ids.salesB)
await expectReject(
  'non-owner cannot add collaborator',
  () => db.query(`select public.add_customer_collaborator($1::uuid, $2::uuid)`, [ids.master, ids.salesD]),
  '只有主负责人或管理员',
)

await setUser(ids.salesA)
{
  const collabId = await scalar(`select public.add_customer_collaborator($1::uuid, $2::uuid)`, [ids.master, ids.salesD])
  assertOk(Boolean(collabId), 'owner adds collaborator to own customer')
  const dup = await scalar(`select public.add_customer_collaborator($1::uuid, $2::uuid)`, [ids.master, ids.salesD])
  assertOk(dup === collabId, 'adding existing collaborator is idempotent')
}
await expectReject(
  'owner cannot add self as collaborator',
  () => db.query(`select public.add_customer_collaborator($1::uuid, $2::uuid)`, [ids.master, ids.salesA]),
  '已是主负责人',
)

// 2) 共同跟进人权限：能看、能编辑资料、能开单，不能改负责/公海/合并/删除/管理团队
await setUser(ids.salesD)
{
  const seen = await rows(`select id from public.customers where id = $1`, [ids.master])
  assertOk(seen.length === 1, 'collaborator can view shared customer')
  const collabs = await rows(`select user_id from public.customer_collaborators where customer_id = $1`, [ids.master])
  assertOk(collabs.length === 1 && collabs[0].user_id === ids.salesD, 'collaborator can view follow-up team')

  await db.query(`update public.customers set remarks = '共同跟进人补充备注' where id = $1`, [ids.master])
  const remark = await scalar(`select remarks from public.customers where id = $1`, [ids.master])
  assertOk(remark === '共同跟进人补充备注', 'collaborator can edit customer profile')

  await expectReject(
    'collaborator cannot change owner',
    () => db.query(`update public.customers set created_by = $1 where id = $2`, [ids.salesD, ids.master]),
    'must use the protected transfer RPC',
  )
  await expectReject(
    'collaborator cannot release to public directly',
    () => db.query(`update public.customers set pool_status = 'public' where id = $1`, [ids.master]),
    'must use the protected pool RPC',
  )
  await expectReject(
    'collaborator cannot delete customer directly',
    () => db.query(`update public.customers set deleted_at = now() where id = $1`, [ids.master]),
    'Only customer owner or admin',
  )
  await expectReject(
    'collaborator cannot forge merge fields',
    () => db.query(`update public.customers set merged_into_id = $1 where id = $2`, [ids.other, ids.master]),
    'protected merge RPC',
  )
  await expectReject(
    'collaborator cannot add collaborator',
    () => db.query(`select public.add_customer_collaborator($1::uuid, $2::uuid)`, [ids.master, ids.salesC]),
    '只有主负责人或管理员',
  )
  await expectReject(
    'collaborator cannot merge customer',
    () => db.query(`select public.merge_customers($1::uuid, array[$2::uuid])`, [ids.master, ids.sourceA]),
    '只有主负责人或管理员',
  )
  const delCount = await scalar(`select public.soft_delete_customers(array[$1::uuid])`, [ids.master])
  assertOk(Number(delCount) === 0, 'soft delete RPC ignores collaborator')
}

// 3) 共同跟进人开单：salesperson 必须是自己，可创建订单；顶部订单可见共享
await asSuperWithUser(ids.salesD)
await db.query(
  `insert into public.business_orders (
     id, order_number, customer_id, customer_snapshot, salesperson_id, salesperson_name_snapshot,
     order_date, fulfillment_type, currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount
   ) values ($1, 'BO-212-COLLAB-1', $2, '{}'::jsonb, $3, '销售D', current_date, 'stock', 'USD', 7, 100, 0, 100)`,
  [ids.orderC1, ids.master, ids.salesD],
)
assertOk(Boolean(await scalar(`select 1 from public.business_orders where id = $1`, [ids.orderC1])), 'collaborator creates order with self as salesperson')
await expectReject(
  'collaborator cannot create order with another salesperson',
  () => db.query(
    `insert into public.business_orders (
       order_number, customer_id, customer_snapshot, salesperson_id, order_date, fulfillment_type,
       currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount
     ) values ('BO-212-COLLAB-2', $1, '{}'::jsonb, $2, current_date, 'stock', 'USD', 7, 100, 0, 100)`,
    [ids.master, ids.salesA],
  ),
  'must match the current customer owner',
)

await setUser(ids.salesC)
{
  const seen = await rows(`select id from public.customers where id = $1`, [ids.master])
  assertOk(seen.length === 0, 'non-collaborator sales cannot see private customer')
  const seenOrder = await rows(`select id from public.business_orders where id = $1`, [ids.orderC1])
  assertOk(seenOrder.length === 0, 'non-collaborator sales cannot see shared order')
}
await setUser(ids.salesD)
{
  const seenOrder = await rows(`select id from public.business_orders where id = $1`, [ids.orderC1])
  assertOk(seenOrder.length === 1, 'collaborator sees shared order via RLS')
}
await setUser(ids.salesA)
{
  const seenOrder = await rows(`select id from public.business_orders where id = $1`, [ids.orderC1])
  assertOk(seenOrder.length === 1, 'owner sees order created by collaborator')
}

// 4) 合并权限与效果
await asSuperWithUser(ids.salesA)
await db.query(
  `insert into public.business_orders (
     id, order_number, customer_id, customer_snapshot, salesperson_id, salesperson_name_snapshot,
     order_date, fulfillment_type, currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount, status
   ) values
     ($1, 'BO-212-A-1', $3, '{}'::jsonb, $4, '销售A', current_date, 'stock', 'USD', 7, 100, 0, 100, 'approved'),
     ($2, 'BO-212-A-2', $3, '{}'::jsonb, $4, '销售A', current_date, 'stock', 'USD', 7, 200, 0, 200, 'approved')`,
  [ids.orderA1, ids.orderA2, ids.sourceA, ids.salesA],
)
await asSuperWithUser(ids.salesB)
await db.query(
  `insert into public.business_orders (
     id, order_number, customer_id, customer_snapshot, salesperson_id, salesperson_name_snapshot,
     order_date, fulfillment_type, currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount
   ) values ($1, 'BO-212-B-1', $2, '{}'::jsonb, $3, '销售B', current_date, 'stock', 'USD', 7, 100, 0, 100)`,
  [ids.orderB1, ids.sourceB, ids.salesB],
)

await setUser(ids.salesA)
await expectReject(
  'owner cannot merge another owner customer',
  () => db.query(`select public.merge_customers($1::uuid, array[$2::uuid])`, [ids.master, ids.sourceB]),
  '跨负责人合并仅管理员',
)
await expectReject(
  'merge rejects public source',
  () => db.query(`select public.merge_customers($1::uuid, array[$2::uuid])`, [ids.master, ids.publicC]),
  '公海客户',
)
await expectReject(
  'master cannot be in sources',
  () => db.query(`select public.merge_customers($1::uuid, array[$1::uuid])`, [ids.master]),
  '主客户不能同时作为被合并记录',
)
{
  const merged = await scalar(`select public.merge_customers($1::uuid, array[$2::uuid])`, [ids.master, ids.sourceA])
  assertOk(merged === ids.master, 'owner merges own duplicate customer')
}

await asSuper()
{
  const source = (await rows(`select merged_into_id, deleted_at from public.customers where id = $1`, [ids.sourceA]))[0]
  assertOk(source.merged_into_id === ids.master && source.deleted_at === null, 'merged source hidden via merged_into_id without deletion')
  const moved = (await rows(`select distinct customer_id from public.business_orders where id = any($1::uuid[])`, [[ids.orderA1, ids.orderA2]]))
  assertOk(moved.every((r) => r.customer_id === ids.master), 'source orders repointed to master')
  const salespersons = (await rows(`select distinct salesperson_id from public.business_orders where id = any($1::uuid[])`, [[ids.orderA1, ids.orderA2]]))
  assertOk(salespersons.length === 1 && salespersons[0].salesperson_id === ids.salesA, 'order salesperson attribution unchanged after merge')
  const audit = await scalar(`select count(*)::int from public.customer_collaboration_audit_logs where customer_id = $1 and event = 'merge'`, [ids.master])
  assertOk(Number(audit) === 1, 'merge audit log written')
}

// 管理员跨负责人合并：源负责人转为共同跟进人，源订单与订单归属保留
await setUser(ids.admin)
{
  const merged = await scalar(`select public.merge_customers($1::uuid, array[$2::uuid])`, [ids.master, ids.sourceB])
  assertOk(merged === ids.master, 'admin merges cross-owner duplicate')
}
await asSuper()
{
  const collab = await rows(`select user_id from public.customer_collaborators where customer_id = $1 order by user_id`, [ids.master])
  const collabIds = collab.map((r) => r.user_id)
  assertOk(collabIds.includes(ids.salesB), 'source owner becomes collaborator of master')
  assertOk(collabIds.includes(ids.salesD), 'existing master collaborator kept')
  const order = (await rows(`select customer_id, salesperson_id from public.business_orders where id = $1`, [ids.orderB1]))[0]
  assertOk(order.customer_id === ids.master && order.salesperson_id === ids.salesB, 'cross-owner merged order kept salesperson and repointed customer')
  const srcCollabs = await scalar(`select count(*)::int from public.customer_collaborators where customer_id = $1`, [ids.sourceB])
  assertOk(Number(srcCollabs) === 0, 'source collaborators cleared after merge')
}
await setUser(ids.salesB)
{
  const seen = await rows(`select id from public.customers where id = $1`, [ids.master])
  assertOk(seen.length === 1, 'source owner turned collaborator can view master customer')
  const seenOrder = await rows(`select id from public.business_orders where id = $1`, [ids.orderB1])
  assertOk(seenOrder.length === 1, 'source owner turned collaborator can view own moved order')
  const seenSource = await rows(`select id, merged_into_id from public.customers where id = $1`, [ids.sourceB])
  assertOk(seenSource.length === 1 && seenSource[0].merged_into_id === ids.master, 'merged source still readable for old-link redirect')
}
await setUser(ids.admin)
{
  const dup = await rows(`select public.check_customer_duplicates('Sylvie Kengue Dup', '', '') as r`)
  const matches = dup[0].r
  assertOk(!matches.some((m) => m.id === ids.sourceA || m.id === ids.sourceB), 'merged sources excluded from duplicate check')
}

// 5) 查重附带 is_owner / is_collaborator
await setUser(ids.salesD)
{
  const matches = (await rows(`select public.check_customer_duplicates('Sylvie', '', '') as r`))[0].r
  const masterMatch = matches.find((m) => m.id === ids.master)
  assertOk(Boolean(masterMatch), 'collaborator duplicate check finds shared customer')
  assertOk(masterMatch.is_collaborator === true && masterMatch.is_owner === false, 'duplicate check reports collaborator flag')
  assertOk(masterMatch.can_view_contact === true, 'collaborator sees full contact')
}
await setUser(ids.salesA)
{
  const matches = (await rows(`select public.check_customer_duplicates('Sylvie', '', '') as r`))[0].r
  const masterMatch = matches.find((m) => m.id === ids.master)
  assertOk(masterMatch.is_owner === true && masterMatch.is_collaborator === false, 'duplicate check reports owner flag')
}

// 6) 审批默认「加入共同跟进」：不新建客户、补全主客户空字段、申请人为共同跟进人
const joinPayload = {
  name: 'Sylvie Kengue New',
  company: 'Kengue 新公司',
  email: 'sylvie.new@kengue-trading.com',
  phone: '+242 06 731 1669',
  country: '刚果（布）',
  contact_person: 'Sylvie',
  remarks: '来自申请资料',
  logo_urls: ['https://placeholder.invalid/logo-new.png'],
  duplicate_matches: [{ id: ids.master, name: 'Sylvie Kengue', pool_status: 'private', match_types: ['name'] }],
}
await setUser(ids.salesC)
const joinRequestId = await scalar(
  `select public.approval_request_create('customer.create_duplicate', 'customer_creation', $1::uuid, $2::jsonb, '新建重复客户：Sylvie Kengue New', null)`,
  [ids.approvalCustomer, JSON.stringify(joinPayload)],
)
assertOk(Boolean(joinRequestId), 'duplicate creation request created by sales C')

await setUser(ids.admin)
await expectReject(
  'approve join without target customer rejected',
  () => db.query(`select public.approval_decide_v2($1::uuid, 'approve', 'ok', '{"mode":"join"}'::jsonb)`, [joinRequestId]),
  '必须选择目标客户',
)
{
  const decision = await scalar(
    `select public.approval_decide_v2($1::uuid, 'approve', '加入共同跟进', $2::jsonb)`,
    [joinRequestId, JSON.stringify({ mode: 'join', target_customer_id: ids.master })],
  )
  assertOk(decision?.status === 'applied', 'admin approves duplicate customer as join collaborator')
}
await asSuper()
{
  const created = await scalar(`select count(*)::int from public.customers where id = $1`, [ids.approvalCustomer])
  assertOk(Number(created) === 0, 'join approval does not create a new customer')
  const target = (await rows(`select company, email, phone, remarks, logo_url, brand_name, created_by, name from public.customers where id = $1`, [ids.master]))[0]
  assertOk(target.name === 'Sylvie Kengue' && target.created_by === ids.salesA, 'master identity and owner unchanged')
  assertOk(target.company === 'Kengue Trading', 'existing non-empty master field not overwritten')
  assertOk(target.email === 'sylvie@kengue-trading.com', 'existing master email not overwritten')
  assertOk(target.remarks === '共同跟进人补充备注', 'existing master remarks not overwritten')
  assertOk(target.logo_url === 'https://placeholder.invalid/logo-new.png', 'empty master logo filled from application')
  const collab = await scalar(`select count(*)::int from public.customer_collaborators where customer_id = $1 and user_id = $2`, [ids.master, ids.salesC])
  assertOk(Number(collab) === 1, 'applicant added as master collaborator')
  const req = (await rows(`select status, decision_payload from public.approval_requests where id = $1`, [joinRequestId]))[0]
  assertOk(req.status === 'applied' && req.decision_payload?.mode === 'join', 'approval request records join decision payload')
}
await setUser(ids.salesC)
{
  const seen = await rows(`select id from public.customers where id = $1`, [ids.master])
  assertOk(seen.length === 1, 'applicant can view master after join approval')
  const seenOrder = await rows(`select id from public.business_orders where id = $1`, [ids.orderA1])
  assertOk(seenOrder.length === 1, 'applicant can view all master orders after join approval')
}

// 7) 保留「通过并新建独立客户」兜底（旧签名兼容）
await setUser(ids.salesC)
const independentRequestId = await scalar(
  `select public.approval_request_create('customer.create_duplicate', 'customer_creation', $1::uuid, $2::jsonb, '新建重复客户：独立客户', null)`,
  [ids.approvalCustomer2, JSON.stringify({ ...joinPayload, name: 'Sylvie Kengue Independent' })],
)
await setUser(ids.admin)
{
  const decision = await scalar(
    `select public.approval_decide_v2($1::uuid, 'approve', '新建独立客户', '{"mode":"independent"}'::jsonb)`,
    [independentRequestId],
  )
  assertOk(decision?.status === 'applied', 'admin approves duplicate customer as independent customer')
}
await asSuper()
{
  const created = (await rows(`select id, name, created_by from public.customers where id = $1`, [ids.approvalCustomer2]))[0]
  assertOk(Boolean(created) && created.name === 'Sylvie Kengue Independent' && created.created_by === ids.salesC, 'independent customer created for requester')
}

// 8) 新动作「客户共同跟进申请」：申请 -> 审批通过 -> 加为共同跟进人
await setUser(ids.salesE)
const joinCollabReqId = await scalar(
  `select public.approval_request_create('customer.join_collaborator', 'customer_join', $1::uuid, $2::jsonb, '申请共同跟进：Sylvie Kengue', null)`,
  [ids.master, JSON.stringify({ customer_id: ids.master, customer_name: 'Sylvie Kengue' })],
)
assertOk(Boolean(joinCollabReqId), 'join collaborator request created')
await setUser(ids.admin)
{
  const inbox = (await rows(`select public.approval_inbox('pending') as r`))[0].r
  const item = inbox.find((i) => i.id === joinCollabReqId)
  assertOk(Boolean(item) && item.action_key === 'customer.join_collaborator', 'inbox shows join collaborator request with detail')
  const decision = await scalar(`select public.approval_decide($1::uuid, 'approve', '同意')`, [joinCollabReqId])
  assertOk(decision?.status === 'applied', 'admin approves join collaborator request via legacy signature')
}
await asSuper()
{
  const collab = await scalar(`select count(*)::int from public.customer_collaborators where customer_id = $1 and user_id = $2`, [ids.master, ids.salesE])
  assertOk(Number(collab) === 1, 'approved join collaborator added to team')
}

// 9) 移除共同跟进人：仅主负责人/管理员
await setUser(ids.salesE)
await expectReject(
  'collaborator cannot remove another collaborator',
  () => db.query(`select public.remove_customer_collaborator($1::uuid, $2::uuid)`, [ids.master, ids.salesD]),
  '只有主负责人或管理员',
)
await setUser(ids.salesA)
{
  const removed = await scalar(`select public.remove_customer_collaborator($1::uuid, $2::uuid)`, [ids.master, ids.salesE])
  assertOk(removed === true, 'owner removes collaborator')
  const left = await scalar(`select count(*)::int from public.customer_collaborators where customer_id = $1 and user_id = $2`, [ids.master, ids.salesE])
  assertOk(Number(left) === 0, 'removed collaborator no longer on team')
}

// 10) 移入公海清空共同跟进人并写审计快照
await setUser(ids.salesA)
await scalar(`select public.release_customers_to_public(array[$1::uuid])`, [ids.master])
await asSuper()
{
  const collabCount = await scalar(`select count(*)::int from public.customer_collaborators where customer_id = $1`, [ids.master])
  assertOk(Number(collabCount) === 0, 'release to public clears collaborators')
  const audit = await scalar(`select count(*)::int from public.customer_collaboration_audit_logs where customer_id = $1 and event = 'released_to_public'`, [ids.master])
  assertOk(Number(audit) === 1, 'release to public writes collaborator snapshot audit')
}

// 11) 主负责人离职：有共同跟进人的客户转给顺位第一共同跟进人，不自动进公海
await setUser(ids.admin)
await db.query(`select public.admin_set_user_disabled($1::uuid, true, '测试离职')`, [ids.salesDeparted])
await asSuper()
{
  const target = (await rows(`select created_by, pool_status from public.customers where id = $1`, [ids.departing]))[0]
  assertOk(target.created_by === ids.salesD && target.pool_status === 'private', 'departed owner customer transferred to first collaborator instead of public pool')
  const collaboratorRows = await scalar(`select count(*)::int from public.customer_collaborators where customer_id = $1`, [ids.departing])
  assertOk(Number(collaboratorRows) === 0, 'promoted collaborator removed from collaborator list')
  const audit = await scalar(`select count(*)::int from public.customer_collaboration_audit_logs where customer_id = $1 and event = 'departure_transfer'`, [ids.departing])
  assertOk(Number(audit) === 1, 'departure transfer audit written')
}

await asSuper()
await db.close()
console.log('ALL 0212 CHECKS PASSED')
