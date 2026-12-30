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

// This harness re-applies 0205 to test the old approval contract. 0217 tests the new one separately.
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

const migration = '0205_customer_public_pool_and_duplicate_approval.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
await apply(migration)
console.log('PASS 0205 is idempotent')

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
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  salesA: 'bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb',
  salesB: 'cccccccc-1111-4111-8111-cccccccccccc',
  legacy: '10000000-0000-4000-8000-000000000001',
  cA1: '10000000-0000-4000-8000-0000000000a1',
  cB1: '10000000-0000-4000-8000-0000000000b1',
  cB2: '10000000-0000-4000-8000-0000000000b2',
  approvalCustomer: '10000000-0000-4000-8000-0000000000e1',
}

// 历史未分配客户：重跑迁移时自动归入公海
await asSuper()
await db.exec(`
  insert into public.customers (id, name, email, phone, created_by)
  values ('${ids.legacy}', 'Legacy Public Customer', 'legacy-public@legacycustomer.com', '+1 202 555 0114', null);
`)
await apply(migration)
{
  const row = (await rows(`select pool_status, public_release_source, public_release_reason from public.customers where id = $1`, [ids.legacy]))[0]
  assertOk(row.pool_status === 'public', 'legacy unowned customer backfilled into public pool')
  assertOk(row.public_release_source === 'departure', 'legacy unowned customer release source backfilled')
  assertOk(Boolean(row.public_release_reason), 'legacy unowned customer release reason backfilled')
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-0205@example.com'),
    ('${ids.salesA}', 'sales-a-0205@example.com'),
    ('${ids.salesB}', 'sales-b-0205@example.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员', chinese_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售A', chinese_name = '销售A' where id = '${ids.salesA}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '销售B', chinese_name = '销售B' where id = '${ids.salesB}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, company, email, phone, country, created_by) values
    ('${ids.cA1}', 'Ocean Beauty Supply', 'Ocean Beauty LLC', 'buyer@oceanbeauty.com', '+1 415 555 0138', '美国', '${ids.salesA}'),
    ('${ids.cB1}', 'Lumière Paris', 'Lumiere SAS', 'contact@lumiere.fr', '+33 1 42 68 53 00', '法国', '${ids.salesB}'),
    ('${ids.cB2}', 'NordSkin GmbH', 'NordSkin', 'einkauf@nordskin.de', '+49 30 555 0142', '德国', '${ids.salesB}');
`)

// 1) 可见性：私海仅归属/管理员可见；公海所有已审核账号可见
await setUser(ids.salesA)
{
  const visible = (await rows(`select id from public.customers order by id`)).map((row) => row.id)
  assertOk(visible.includes(ids.cA1), 'sales A sees own private customer')
  assertOk(visible.includes(ids.legacy), 'sales A sees public pool customer')
  assertOk(!visible.includes(ids.cB1), 'sales A cannot see sales B private customer')
  assertOk(!visible.includes(ids.cB2), 'sales A cannot see sales B second private customer')
}

await setUser(ids.salesB)
{
  const visible = (await rows(`select id from public.customers order by id`)).map((row) => row.id)
  assertOk(visible.includes(ids.cB1), 'sales B sees own private customer')
  assertOk(visible.includes(ids.legacy), 'sales B sees public pool customer')
  assertOk(!visible.includes(ids.cA1), 'sales B cannot see sales A private customer')
}

await setUser(ids.admin)
{
  const visible = (await rows(`select id from public.customers order by id`)).map((row) => row.id)
  assertOk(
    [ids.cA1, ids.cB1, ids.cB2, ids.legacy].every((id) => visible.includes(id)),
    'admin sees all private and public customers',
  )
}

// 2) 直接改公海字段 / 负责人被触发器拦截
await setUser(ids.salesA)
await expectReject(
  'direct pool status update is blocked',
  () => db.exec(`update public.customers set pool_status = 'public' where id = '${ids.cA1}'`),
  'must use the protected pool RPC',
)
await expectReject(
  'direct pool status + owner update is blocked',
  () => db.exec(`update public.customers set pool_status = 'public', created_by = null where id = '${ids.cA1}'`),
  'must use the protected',
)
await expectReject(
  'direct owner change is blocked',
  () => db.exec(`update public.customers set created_by = '${ids.salesB}' where id = '${ids.cA1}'`),
  'must use the protected transfer RPC',
)
await expectReject(
  'direct release metadata forgery is blocked',
  () => db.exec(`update public.customers set public_release_reason = 'hack' where id = '${ids.cA1}'`),
  'must use the protected pool RPC',
)

// 3) 查重：本人私海可见全联系方式，他人私海脱敏，公海可捡
{
  const ownByName = await scalar(
    `select public.check_customer_duplicates('ocean beauty', '', '')`,
  )
  const ownMatch = ownByName.find((item) => item.id === ids.cA1)
  assertOk(Boolean(ownMatch), 'duplicate check matches own customer name substring')
  assertOk(ownMatch.can_view_contact === true, 'own customer contact is visible')
  assertOk(ownMatch.email === 'buyer@oceanbeauty.com', 'own customer email is unmasked')
  assertOk(ownMatch.match_types.includes('name'), 'name match type is reported')

  const ownByEmail = await scalar(`select public.check_customer_duplicates('', 'BUYER@OceanBeauty.com', '')`)
  const emailMatch = ownByEmail.find((item) => item.id === ids.cA1)
  assertOk(Boolean(emailMatch) && emailMatch.match_types.includes('email'), 'email check is case-insensitive exact')

  const ownByPhone = await scalar(`select public.check_customer_duplicates('', '', '+1 (415) 555-0138')`)
  const phoneMatch = ownByPhone.find((item) => item.id === ids.cA1)
  assertOk(Boolean(phoneMatch) && phoneMatch.match_types.includes('phone'), 'phone check normalizes punctuation')

  const otherByName = await scalar(`select public.check_customer_duplicates('Lumière', '', '')`)
  const otherMatch = otherByName.find((item) => item.id === ids.cB1)
  assertOk(Boolean(otherMatch), 'duplicate check finds another sales private customer')
  assertOk(otherMatch.can_view_contact === false, 'other private contact is hidden')
  assertOk(otherMatch.email === 'c***@lumiere.fr', 'other private email is masked')
  assertOk(otherMatch.phone === '***5300', 'other private phone is masked')
  assertOk(otherMatch.owner_name === '销售B', 'other private owner name is shown')
  assertOk(otherMatch.can_claim === false, 'private match is not claimable')
  assertOk(otherMatch.match_types.includes('name'), 'other private match type reported')

  const multi = await scalar(`select public.check_customer_duplicates('Nord', 'einkauf@nordskin.de', '')`)
  const multiMatch = multi.find((item) => item.id === ids.cB2)
  assertOk(
    Boolean(multiMatch) && multiMatch.match_types.includes('name') && multiMatch.match_types.includes('email'),
    'duplicate check returns combined name + email matches',
  )

  const publicMatch = (await scalar(`select public.check_customer_duplicates('Legacy Public', '', '')`)).find(
    (item) => item.id === ids.legacy,
  )
  assertOk(Boolean(publicMatch) && publicMatch.can_claim === true && publicMatch.can_view_contact === true, 'public duplicate is visible with full contact and claimable')
}

// 4) 移入公海：仅负责人/管理员，且字段与来源正确
await setUser(ids.salesA)
await expectReject(
  'sales A cannot release sales B customer',
  () => db.query(`select public.release_customers_to_public(array[$1::uuid])`, [ids.cB1]),
  '无权移入公海',
)
{
  const released = await scalar(`select public.release_customers_to_public(array[$1::uuid])`, [ids.cA1])
  assertOk(Number(released) === 1, 'sales A releases own customer to public pool')
  const row = (await rows(`select created_by, pool_status, public_release_source, public_released_from_name, public_released_by, public_release_reason from public.customers where id = $1`, [ids.cA1]))[0]
  assertOk(row.created_by === null, 'released customer owner cleared')
  assertOk(row.pool_status === 'public', 'released customer pool_status public')
  assertOk(row.public_release_source === 'manual', 'manual release source recorded')
  assertOk(row.public_released_from_name === '销售A', 'previous owner name snapshotted')
  assertOk(row.public_released_by === ids.salesA, 'releasing actor recorded')
  assertOk(row.public_release_reason === '手动移入公海', 'manual release reason recorded')
}
await expectReject(
  'releasing already public customer reports stale state',
  () => db.query(`select public.release_customers_to_public(array[$1::uuid])`, [ids.cA1]),
  '已在公海',
)

// 5) 捡入私海：所有业务可见时联系方式完整，先到先得
await setUser(ids.salesB)
{
  const matches = await scalar(`select public.check_customer_duplicates('Ocean Beauty', '', '')`)
  const found = matches.find((item) => item.id === ids.cA1)
  assertOk(Boolean(found) && found.pool_status === 'public', 'released customer visible in duplicate check to sales B')
  assertOk(found.can_view_contact === true, 'public customer contact is visible to sales B')
  assertOk(found.can_claim === true, 'public customer is claimable')

  const claimed = await scalar(`select public.claim_public_customer($1::uuid)`, [ids.cA1])
  assertOk(claimed === ids.cA1, 'sales B claims public customer')
  const row = (await rows(`select created_by, pool_status, public_released_at, public_release_source, public_released_from_name from public.customers where id = $1`, [ids.cA1]))[0]
  assertOk(row.created_by === ids.salesB, 'claimed customer owner set to sales B')
  assertOk(row.pool_status === 'private', 'claimed customer pool_status private')
  assertOk(row.public_released_at === null && row.public_release_source === null && row.public_released_from_name === null, 'claim clears release metadata')
}

await setUser(ids.salesA)
{
  const matches = await scalar(`select public.check_customer_duplicates('Ocean Beauty', '', '')`)
  const found = matches.find((item) => item.id === ids.cA1)
  assertOk(!found || found.can_view_contact === false, 'after claim sales A sees masked/not contact')
  await expectReject(
    'second claimant gets concurrency-safe error',
    () => db.query(`select public.claim_public_customer($1::uuid)`, [ids.cA1]),
    '已被其他业务员捡入私海或已下架',
  )
}

// 6) 查重命中后新建：提交审批 -> 管理员通过后才创建
const duplicatePayload = {
  name: 'Ocean Beauty Supply 2',
  company: 'Ocean Beauty LLC',
  email: 'buyer@oceanbeauty.com',
  phone: '+1 415 555 0138',
  country: '美国',
  contact_person: 'Alice',
  brand_name: 'Ocean',
  remarks: 'duplicate confirmed',
  group_id: null,
  logo_urls: ['https://placeholder.invalid/logo1.png', 'https://placeholder.invalid/logo2.png'],
  duplicate_matches: [{ id: ids.cA1, name: 'Ocean Beauty Supply', pool_status: 'private', match_types: ['email'] }],
}

await setUser(ids.salesA)
const requestId = await scalar(
  `select public.approval_request_create(
     'customer.create_duplicate',
     'customer_creation',
     $1::uuid,
     $2::jsonb,
     '新建重复客户：Ocean Beauty Supply 2 · buyer@oceanbeauty.com',
     null
   )`,
  [ids.approvalCustomer, JSON.stringify(duplicatePayload)],
)
assertOk(Boolean(requestId), 'duplicate customer creation request created')
assertOk(
  Number(await scalar(`select count(*)::int from public.customers where id = $1`, [ids.approvalCustomer])) === 0,
  'customer is not inserted before approval',
)

{
  const inbox = await scalar(`select public.approval_inbox('mine')`)
  const item = inbox.find((entry) => entry.id === requestId)
  assertOk(Boolean(item), 'requester sees duplicate creation request in mine inbox')
  assertOk(item.action_key === 'customer.create_duplicate', 'inbox action key is customer.create_duplicate')
  assertOk(item.detail?.name === 'Ocean Beauty Supply 2', 'inbox includes customer creation detail payload')
  assertOk(item.detail?.duplicate_matches?.length === 1, 'inbox detail includes duplicate matches')
}

await setUser(ids.salesB)
await expectReject(
  'sales user cannot approve duplicate creation request',
  () => db.query(`select public.approval_decide($1::uuid, 'approve', 'not allowed')`, [requestId]),
  '无权审批',
)

await setUser(ids.admin)
{
  const inbox = await scalar(`select public.approval_inbox('pending')`)
  const item = inbox.find((entry) => entry.id === requestId)
  assertOk(Boolean(item) && item.can_decide === true, 'admin sees pending duplicate creation request')
  const decision = await scalar(`select public.approval_decide($1::uuid, 'approve', 'ok')`, [requestId])
  assertOk(decision?.status === 'applied', 'admin approval applies customer creation')
  const created = (await rows(
    `select id, name, company, email, phone, country, contact_person, brand_name, remarks, logo_url, logo_urls, created_by, pool_status
     from public.customers where id = $1`,
    [ids.approvalCustomer],
  ))[0]
  assertOk(Boolean(created), 'customer created after admin approval')
  assertOk(created.created_by === ids.salesA, 'created customer owned by requester')
  assertOk(created.pool_status === 'private', 'created customer starts in private pool')
  assertOk(created.logo_url === 'https://placeholder.invalid/logo1.png', 'logo_url uses first logo')
  assertOk(Array.isArray(created.logo_urls) && created.logo_urls.length === 2, 'logo_urls array preserved')
  assertOk(created.email === 'buyer@oceanbeauty.com', 'customer fields copied from approval payload')
  await asSuper()
  const requestStatus = await scalar(`select status from public.approval_requests where id = $1`, [requestId])
  assertOk(requestStatus === 'applied', 'approval request marked applied')
  const rule = (await rows(`select enabled, approver_roles::text[] as roles, allow_self_approval from public.approval_rules where action_key = 'customer.create_duplicate'`))[0]
  assertOk(rule?.enabled === true && rule.allow_self_approval === true, 'duplicate creation rule seeded enabled with self approval')
  assertOk(rule.roles.includes('admin'), 'duplicate creation rule approver role is admin')
}

// 7) 停用人员：名下未交接客户自动进入公海，来源为离职回收
await setUser(ids.admin)
await db.query(`select public.admin_set_user_disabled($1::uuid, true, '测试离职')`, [ids.salesB])
{
  const leftPrivate = Number(await scalar(`select count(*)::int from public.customers where created_by = $1 and deleted_at is null and pool_status = 'private'`, [ids.salesB]))
  assertOk(leftPrivate === 0, 'disabled sales B has no private customers remaining')
  for (const id of [ids.cB1, ids.cB2, ids.cA1]) {
    const row = (await rows(`select pool_status, created_by, public_release_source, public_released_from_name, public_released_by, public_release_reason from public.customers where id = $1`, [id]))[0]
    assertOk(row.pool_status === 'public' && row.created_by === null, `disabled user customer ${id} moved to public pool`)
    assertOk(row.public_release_source === 'departure', `disabled user customer ${id} has departure source`)
    assertOk(row.public_released_from_name === '销售B', `disabled user customer ${id} snapshots previous owner name`)
    assertOk(row.public_released_by === ids.admin, `disabled user customer ${id} records disabling actor`)
    assertOk(row.public_release_reason === '离职账号名下未分配客户自动移入公海', `disabled user customer ${id} records departure reason`)
  }
}

await setUser(ids.salesA)
{
  const visiblePublic = await rows(`select id from public.customers where pool_status = 'public' and deleted_at is null order by id`)
  assertOk(
    [ids.cA1, ids.cB1, ids.cB2, ids.legacy].every((id) => visiblePublic.some((row) => row.id === id)),
    'remaining approved sales user sees all departure-recycled public customers',
  )
}

await setUser(ids.salesB)
await expectReject(
  'disabled user JWT is rejected by duplicate check',
  () => db.query(`select public.check_customer_duplicates('Legacy', '', '')`),
  'Approved account required',
)
await expectReject(
  'disabled user JWT is rejected by claim RPC',
  () => db.query(`select public.claim_public_customer($1::uuid)`, [ids.cB1]),
  'Approved account required',
)

await asSuper()
await db.close()
console.log('ALL 0205 CHECKS PASSED')
