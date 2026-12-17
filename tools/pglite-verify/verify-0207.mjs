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

const migration = '0207_customer_contact_validation.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
await apply(migration)
console.log('PASS 0207 is idempotent')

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

const ids = {
  admin: 'dddddddd-1111-4111-8111-dddddddddddd',
  salesA: 'eeeeeeee-1111-4111-8111-eeeeeeeeeeee',
  salesB: 'ffffffff-1111-4111-8111-ffffffffffff',
  directCustomer: '20000000-0000-4000-8000-000000000001',
  legacyIncomplete: '20000000-0000-4000-8000-000000000002',
  validSource: '20000000-0000-4000-8000-000000000003',
  duplicateApprovalCustomer: '20000000-0000-4000-8000-000000000004',
  exceptionCustomer: '20000000-0000-4000-8000-000000000005',
  exceptionDuplicateCustomer: '20000000-0000-4000-8000-000000000006',
}

await asSuper()
await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-0207@company-mail.com'),
    ('${ids.salesA}', 'sales-a-0207@company-mail.com'),
    ('${ids.salesB}', 'sales-b-0207@company-mail.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员', chinese_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售A', chinese_name = '销售A' where id = '${ids.salesA}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售B', chinese_name = '销售B' where id = '${ids.salesB}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;
`)

// 1) 校验函数（数据库兜底）
{
  assertOk(await scalar(`select public.normalize_customer_email('  Buyer@OceanBeauty.COM ')`) === 'buyer@oceanbeauty.com', 'email normalization trims and lowercases')
  assertOk(await scalar(`select public.customer_email_is_valid('buyer@oceanbeauty.com')`) === true, 'valid business email accepted')
  assertOk(await scalar(`select public.customer_email_is_valid('first.last+tag@sub.company.co.uk')`) === true, 'valid multi-label email accepted')
  for (const bad of [
    'test@oceanbeauty.com',
    'buyer@example.com',
    'buyer@sub.example.org',
    'abc@mailinator.com',
    'buyer@company',
    'buyer@company.c',
    'buyer..name@company.com',
    '.buyer@company.com',
    'buyer.@company.com',
    'buyer@gmail.con',
    'buyer@gmail.cmo',
    'user@yopmail.com',
    'aaa@company.com',
  ]) {
    assertOk(await scalar(`select public.customer_email_is_valid($1)`, [bad]) === false, `invalid/placeholder email rejected: ${bad}`)
  }

  assertOk(await scalar(`select public.normalize_customer_phone('+1 (212) 555-0123')`) === '+12125550123', 'phone normalization strips formatting and keeps plus')
  assertOk(await scalar(`select public.customer_phone_is_valid('+1 (212) 555-0123')`) === true, 'valid formatted phone accepted')
  for (const bad of [
    '+1 123 456 7890',
    '+1 111 111 1111',
    '+1 (212) 121-2121',
    '13800138000',
    '+8613800138000',
    '+1234567890',
    '123',
    'abc',
    '0000000',
    '+1234567890123456',
  ]) {
    assertOk(await scalar(`select public.customer_phone_is_valid($1)`, [bad]) === false, `invalid/placeholder phone rejected: ${bad}`)
  }
}

// 2) 直接插入触发器（绕过应用也会被拦截）
await setUser(ids.salesA)
await expectReject(
  'direct insert missing phone is blocked',
  () => db.exec(`
    insert into public.customers (id, name, email, country, created_by)
    values ('20000000-0000-4000-8000-0000000000f1', 'No Phone Co', 'buyer@nophone.com', '美国', '${ids.salesA}')
  `),
  '新建客户必须填写真实电话',
)
await expectReject(
  'direct insert missing email is blocked',
  () => db.exec(`
    insert into public.customers (id, name, phone, country, created_by)
    values ('20000000-0000-4000-8000-0000000000f2', 'No Email Co', '+12125550124', '美国', '${ids.salesA}')
  `),
  '新建客户必须填写真实邮箱',
)
await expectReject(
  'direct insert missing both contacts is blocked',
  () => db.exec(`
    insert into public.customers (id, name, country, created_by)
    values ('20000000-0000-4000-8000-0000000000f3', 'No Contact Co', '美国', '${ids.salesA}')
  `),
  '邮箱和电话至少填写一项',
)
await expectReject(
  'direct insert with placeholder email is blocked',
  () => db.exec(`
    insert into public.customers (id, name, email, phone, country, created_by)
    values ('20000000-0000-4000-8000-0000000000f4', 'Fake Email Co', 'test@example.com', '+12125550125', '美国', '${ids.salesA}')
  `),
  '客户邮箱格式无效',
)
await expectReject(
  'direct insert with sequential phone is blocked',
  () => db.exec(`
    insert into public.customers (id, name, email, phone, country, created_by)
    values ('20000000-0000-4000-8000-0000000000f5', 'Fake Phone Co', 'buyer@fakephone.com', '+1 123 456 7890', '美国', '${ids.salesA}')
  `),
  '客户电话无效',
)
{
  await db.exec(`
    insert into public.customers (id, name, email, phone, country, created_by)
    values (
      '${ids.directCustomer}', 'Direct Valid Co', '  Buyer@DirectValid.COM ',
      '+1 (212) 555-0123', '美国', '${ids.salesA}'
    )
  `)
  const row = (await rows(`select email, phone from public.customers where id = $1`, [ids.directCustomer]))[0]
  assertOk(row.email === 'buyer@directvalid.com', 'trigger lowercases/normalizes stored email')
  assertOk(row.phone === '+12125550123', 'trigger normalizes stored phone')
}

// 3) 重复客户新建审批也校验联系方式
await setUser(ids.salesA)
const basePayload = {
  name: 'Ocean Beauty Supply 2',
  company: 'Ocean Beauty LLC',
  email: 'buyer@oceanbeauty.com',
  phone: '+1 212 555 0123',
  country: '美国',
  logo_urls: [],
  duplicate_matches: [{ id: ids.directCustomer, name: 'Direct Valid Co', pool_status: 'private', match_types: ['name'] }],
}
await expectReject(
  'duplicate approval request requires both email and phone',
  () => db.query(
    `select public.approval_request_create('customer.create_duplicate','customer_creation',$1::uuid,$2::jsonb,'重复客户审批',null)`,
    [ids.duplicateApprovalCustomer, JSON.stringify({ ...basePayload, phone: '' })],
  ),
  '必须同时填写真实邮箱和真实电话',
)
await expectReject(
  'duplicate approval request rejects placeholder email',
  () => db.query(
    `select public.approval_request_create('customer.create_duplicate','customer_creation',$1::uuid,$2::jsonb,'重复客户审批',null)`,
    [ids.duplicateApprovalCustomer, JSON.stringify({ ...basePayload, email: 'test@example.com' })],
  ),
  '客户邮箱格式无效',
)
await expectReject(
  'duplicate approval request rejects sequential phone',
  () => db.query(
    `select public.approval_request_create('customer.create_duplicate','customer_creation',$1::uuid,$2::jsonb,'重复客户审批',null)`,
    [ids.duplicateApprovalCustomer, JSON.stringify({ ...basePayload, phone: '+1 123 456 7890' })],
  ),
  '客户电话无效',
)
const dupRequestId = await scalar(
  `select public.approval_request_create('customer.create_duplicate','customer_creation',$1::uuid,$2::jsonb,'新建重复客户：Ocean Beauty Supply 2',null)`,
  [ids.duplicateApprovalCustomer, JSON.stringify(basePayload)],
)
assertOk(Boolean(dupRequestId), 'valid duplicate approval request created')
await setUser(ids.admin)
{
  await db.query(`select public.approval_decide($1::uuid, 'approve', 'ok')`, [dupRequestId])
  const created = (await rows(`select email, phone, pool_status, created_by from public.customers where id = $1`, [ids.duplicateApprovalCustomer]))[0]
  assertOk(Boolean(created), 'duplicate approval creates customer with both contacts')
  assertOk(created.email === 'buyer@oceanbeauty.com' && created.phone === '+12125550123', 'duplicate approval stores normalized contacts')
}

// 4) 联系方式例外审批
await setUser(ids.salesA)
const exceptionPayload = {
  ...basePayload,
  phone: '',
  contact_exception_reason: '客户仅通过 WhatsApp 联系，暂时没有邮箱',
}
await expectReject(
  'exception request cannot omit both contacts',
  () => db.query(
    `select public.approval_request_create('customer.create_exception','customer_creation',$1::uuid,$2::jsonb,'联系方式例外',null)`,
    [ids.exceptionCustomer, JSON.stringify({ ...exceptionPayload, email: '' })],
  ),
  '邮箱和电话至少填写一项',
)
await expectReject(
  'exception request rejected when both contacts are present',
  () => db.query(
    `select public.approval_request_create('customer.create_exception','customer_creation',$1::uuid,$2::jsonb,'联系方式例外',null)`,
    [ids.exceptionCustomer, JSON.stringify({ ...exceptionPayload, phone: '+12125550123' })],
  ),
  '无需提交联系方式例外审批',
)
await expectReject(
  'exception request requires reason',
  () => db.query(
    `select public.approval_request_create('customer.create_exception','customer_creation',$1::uuid,$2::jsonb,'联系方式例外',null)`,
    [ids.exceptionCustomer, JSON.stringify({ ...exceptionPayload, contact_exception_reason: '' })],
  ),
  '请填写缺少邮箱/电话的原因',
)
await expectReject(
  'exception request requires meaningful reason',
  () => db.query(
    `select public.approval_request_create('customer.create_exception','customer_creation',$1::uuid,$2::jsonb,'联系方式例外',null)`,
    [ids.exceptionCustomer, JSON.stringify({ ...exceptionPayload, contact_exception_reason: '无' })],
  ),
  '至少 2 个字',
)
const exceptionRequestId = await scalar(
  `select public.approval_request_create('customer.create_exception','customer_creation',$1::uuid,$2::jsonb,'新建联系方式例外客户：Ocean Beauty Supply 2 · 缺少电话',null)`,
  [ids.exceptionCustomer, JSON.stringify(exceptionPayload)],
)
assertOk(Boolean(exceptionRequestId), 'exception approval request created with reason')
assertOk(
  Number(await scalar(`select count(*)::int from public.customers where id = $1`, [ids.exceptionCustomer])) === 0,
  'customer is not created before exception approval',
)
{
  const inbox = await scalar(`select public.approval_inbox('mine')`)
  const item = inbox.find((entry) => entry.id === exceptionRequestId)
  assertOk(Boolean(item) && item.action_key === 'customer.create_exception', 'inbox exposes exception request')
  assertOk(item.detail?.contact_exception_reason === exceptionPayload.contact_exception_reason, 'inbox detail includes exception reason')
  assertOk(item.detail?.duplicate_matches?.length === 1, 'inbox detail includes duplicate matches for bundled review')
}
await setUser(ids.salesB)
await expectReject(
  'sales user cannot approve exception request',
  () => db.query(`select public.approval_decide($1::uuid, 'approve', 'not allowed')`, [exceptionRequestId]),
  '无权审批',
)
await setUser(ids.admin)
{
  const decision = await scalar(`select public.approval_decide($1::uuid, 'approve', '同意，已核实客户确实没有电话')`, [exceptionRequestId])
  assertOk(decision?.status === 'applied', 'admin approval applies exception customer creation')
  const created = (await rows(
    `select email, phone, country, created_by, pool_status from public.customers where id = $1`,
    [ids.exceptionCustomer],
  ))[0]
  assertOk(Boolean(created), 'exception customer created after approval')
  assertOk(created.email === 'buyer@oceanbeauty.com' && created.phone === null, 'exception customer stores only approved contact')
  assertOk(created.created_by === ids.salesA && created.pool_status === 'private', 'exception customer owned by requester in private pool')
}

// 审批事务结束后 GUC 必须被清理，后续无电话插入仍被拦截
await setUser(ids.salesA)
await expectReject(
  'exception GUC does not leak after approval apply',
  () => db.exec(`
    insert into public.customers (id, name, email, country, created_by)
    values ('20000000-0000-4000-8000-0000000000f6', 'Leak Check Co', 'buyer@leakcheck.com', '美国', '${ids.salesA}')
  `),
  '新建客户必须填写真实电话',
)

// 5) 缺少邮箱（保留电话）的例外路径
await setUser(ids.salesA)
const exceptionEmailRequestId = await scalar(
  `select public.approval_request_create('customer.create_exception','customer_creation',$1::uuid,$2::jsonb,'新建联系方式例外客户：缺少邮箱',null)`,
  [ids.exceptionDuplicateCustomer, JSON.stringify({
    ...basePayload,
    email: '',
    phone: '+1 (212) 555-0130',
    contact_exception_reason: '客户只提供电话，确认没有邮箱',
    duplicate_matches: [{ id: ids.directCustomer, name: 'Direct Valid Co', pool_status: 'private', match_types: ['name'] }],
  })],
)
await setUser(ids.admin)
await db.query(`select public.approval_decide($1::uuid, 'approve', '已核实')`, [exceptionEmailRequestId])
{
  const created = (await rows(`select email, phone from public.customers where id = $1`, [ids.exceptionDuplicateCustomer]))[0]
  assertOk(created.email === null && created.phone === '+12125550130', 'missing-email exception approves phone-only customer')
  await asSuper()
  const rule = (await rows(`select enabled, approver_roles::text[] as roles, allow_self_approval from public.approval_rules where action_key = 'customer.create_exception'`))[0]
  assertOk(rule?.enabled === true && rule.allow_self_approval === true, 'exception rule seeded enabled with self approval')
  assertOk(rule.roles.includes('admin'), 'exception rule approver role is admin')
}

// 6) 复制客户也走同一套校验：历史不完整资料需先补全
await asSuper()
await db.exec(`
  alter table public.customers disable trigger trg_customers_validate_contact_fields;
  insert into public.customers (id, name, email, country, created_by)
  values ('${ids.legacyIncomplete}', 'Legacy Incomplete Co', 'legacy-incomplete@legacycustomer.com', '美国', '${ids.admin}');
  alter table public.customers enable trigger trg_customers_validate_contact_fields;
  insert into public.customers (id, name, email, phone, country, created_by)
  values ('${ids.validSource}', 'Valid Source Co', 'buyer@validsource.com', '+12125550131', '美国', '${ids.admin}');
`)
await setUser(ids.admin)
await expectReject(
  'copying legacy customer with missing phone is blocked until source is completed',
  () => db.query(`select public.copy_customers(array[$1::uuid], $2::uuid)`, [ids.legacyIncomplete, ids.salesB]),
  '先补全源客户资料',
)
await db.query(`update public.customers set phone = '+12125550132' where id = $1`, [ids.legacyIncomplete])
{
  const copied = await scalar(`select public.copy_customers(array[$1::uuid], $2::uuid)`, [ids.validSource, ids.salesB])
  assertOk(Number(copied) === 1, 'copying valid customer still works')
  const source = (await rows(`select email, phone from public.customers where id = $1`, [ids.validSource]))[0]
  assertOk(Boolean(source), 'valid source customer remains')
}

await setUser(ids.salesA)
await expectReject(
  'authenticated role cannot execute internal validation helper directly',
  () => db.query(`select public.customer_email_is_valid('buyer@oceanbeauty.com')`),
)

await asSuper()
await db.close()
console.log('ALL 0207 CHECKS PASSED')
