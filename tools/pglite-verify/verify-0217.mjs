import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const migrationsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations')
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
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
  create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now());
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, owner_id text, created_at timestamptz default now(), updated_at timestamptz default now(), metadata jsonb);
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
  create function extensions.digest(data text, type text) returns bytea language sql immutable as $$ select public.digest(data, type) $$;
`)
const migration = '0217_customer_duplicate_match_precision.sql'
const files = (await readdir(migrationsDir)).filter((name) => /^\d{4}.*\.sql$/.test(name)).sort()
assert.ok(files.includes(migration))
async function apply(file) {
  const sql = (await readFile(join(migrationsDir, file), 'utf8'))
    .replace(/^create extension if not exists .*;\s*$/gim, '')
    .replace(/^create index[^;]*gin_trgm_ops\);\s*$/gim, '')
    .replace(/create index concurrently/gi, 'create index')
  await db.exec(sql)
}
async function scalar(sql, values = []) {
  const { rows } = await db.query(sql, values)
  return Object.values(rows[0] ?? {})[0]
}
async function asUser(id) {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  if (id) await db.exec('set role authenticated')
}
const checkLegacy = (name, email = '', phone = '') => scalar('select public.check_customer_duplicates($1, $2, $3, null)', [name, email, phone])
const check = (name, email = '', phone = '', country = null) => scalar('select public.check_customer_duplicates_v2($1, $2, $3, $4, null)', [name, email, phone, country])
const request = (id, payload, join = false) => scalar('select public.approval_request_create($1, $2, $3, $4::jsonb, $5, null)', [
  join ? 'customer.join_collaborator' : 'customer.create_duplicate',
  join ? 'customer_join' : 'customer_creation', id, JSON.stringify(payload), '合成客户查重测试',
])
const approve = (id, payload) => scalar("select public.approval_decide_v2($1, 'approve', '', $2::jsonb)", [id, payload === null ? null : JSON.stringify(payload)])
const joinDecision = (id) => ({ mode: 'join', target_customer_id: id })
const makeId = (i) => `21700000-0000-4000-8000-${String(i).padStart(12, '0')}`
const [admin, owner, applicant] = [1, 2, 3].map(makeId)
const phone = '+1 202-555-0172' // Reserved fiction number, not a production contact.
const distinctPhone = '+1 202-555-0178'
const email = 'contact@pi-fixtures.example'
const payload = { name: 'Ana', country: '莫桑比克', phone: distinctPhone }
const isStrong = (m) => m.match_types.includes('email') || m.match_types.includes('phone')

for (const file of files.filter((name) => name < migration)) await apply(file)
await db.exec(`
  grant usage on schema public, auth to authenticated;
  grant select, insert, update, delete on all tables in schema public to authenticated;
  grant usage, select on all sequences in schema public to authenticated;
  insert into auth.users (id, email) values
    ('${admin}', 'admin@pi-fixtures.example'), ('${owner}', 'owner@pi-fixtures.example'), ('${applicant}', 'applicant@pi-fixtures.example');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'sales', status = 'approved' where id in ('${owner}', '${applicant}');
  update public.profiles set role = 'admin', status = 'approved' where id = '${admin}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;
`)
// Reproduce the 15 original substring hits with synthetic names and contacts.
const names = ['Yves Piana', 'Diana Case', 'Sovathanak Case', 'Indiana Case', 'Ana Florência Fixture', 'Jumana A', 'Case Canale', 'Jumana B', 'Lana', 'Feliciana Case', 'Dania Kanany', 'Case Tatiana', 'Case Mampana', 'Jhoana Case', 'Tatiana Case']
for (const [i, name] of names.entries()) {
  await db.query('insert into public.customers (id, name, country, email, created_by) values ($1, $2, $3, $4, $5)',
    [makeId(i + 10), name, i % 2 === 0 ? '莫桑比克' : '法国', `fixture-${i}@pi-fixtures.example`, owner])
}
const anaHintId = makeId(14)
await asUser(applicant)
const oldMatches = await checkLegacy('Ana', '', distinctPhone)
assert.equal(oldMatches.length, 15)
const oldPayload = { ...payload, duplicate_matches: oldMatches.map(({ id, name, pool_status, match_types }) => ({ id, name, pool_status, match_types })) }
const legacyDuplicate = await request(makeId(100), oldPayload)
const legacyStandalone = await request(makeId(10), payload, true)
const legacyRetry = await request(makeId(105), oldPayload)
await asUser(null)
await db.query("update public.approval_requests set status='apply_failed', decision_payload=$2::jsonb where id=$1", [legacyRetry, JSON.stringify(joinDecision(anaHintId))])

await apply(migration)
await apply(migration)
for (const file of files.filter((name) => name > migration)) await apply(file)
console.log(`PASS ${files.length} migrations; 0217 re-applies cleanly`)

await asUser(applicant)
const anaMatches = await check('  aNa ', '', distinctPhone, payload.country)
assert.deepEqual(anaMatches.map((m) => [m.id, m.match_types]), [[anaHintId, ['name']]])
assert.equal(anaMatches.filter(isStrong).length, 0)
assert.equal(anaMatches[0].can_view_contact, false)
assert.equal((await check('', '', '0178')).length, 0)
await assert.rejects(request(makeId(101), oldPayload), /无[需须]提交重复客户审批/)
await assert.rejects(request(anaHintId, payload, true), /完整电话或邮箱不一致/)
const newAnaId = makeId(101)
await db.exec('begin')
await db.query('insert into public.customers (id, name, country, email, phone, created_by) values ($1, $2, $3, $4, $5, $6)',
  [newAnaId, payload.name, payload.country, 'new-ana@pi-fixtures.example', payload.phone, applicant])
assert.equal(await scalar('select name from public.customers where id=$1', [newAnaId]), 'Ana')
assert.equal(await scalar('select count(*)::int from public.approval_requests where entity_id=$1', [newAnaId]), 0)
await db.exec('rollback')
console.log('PASS Ana: 15 old hits → 1 complete-word hint, 0 strong; normal insert succeeds without approval')

await asUser(null)
const foreign = makeId(31)
const strong = makeId(32)
await db.query(`insert into public.customers (id, name, country, email, created_by) values
  ($1, 'Ana', '法国', 'foreign@pi-fixtures.example', $3),
  ($2, 'Ana', '莫桑比克', 'same-country@pi-fixtures.example', $3)`, [foreign, makeId(30), owner])
await db.query("insert into public.customers (id, name, country, email, phone, created_by) values ($1, 'Different Name', '法国', $2, $3, $4)", [strong, email, phone, owner])
for (let i = 0; i < 21; i++) {
  await db.query("insert into public.customers (id, name, country, email, created_by) values ($1, 'Ana', '莫桑比克', $2, $3)", [makeId(40 + i), `many-${i}@pi-fixtures.example`, owner])
}
await asUser(applicant)
const [wholeName] = await check('\tAna   Florência Fixture ', '', '', payload.country)
assert.deepEqual([wholeName.id, wholeName.match_types], [anaHintId, ['name_country']])
const [sameNameOtherCountry] = await check('Ana Florência Fixture', '', '', '法国')
assert.deepEqual(sameNameOtherCountry.match_types, ['name'])
const emailHits = await check('Ana', ' CONTACT@PI-FIXTURES.EXAMPLE ', '', payload.country)
assert.equal(emailHits.length, 20)
assert.deepEqual([emailHits[0].id, emailHits[0].match_types], [strong, ['email']])
assert.deepEqual((await check('', '', '+1 (202) 555-0172')).map((m) => m.match_types), [['phone']])
assert.equal((await check('', '', '2025550172')).length, 0)
assert.equal((await check('Ana')).filter(isStrong).length, 0)
assert.deepEqual(await check('', '', '', payload.country), [])
assert.deepEqual((await check('Ana', '', '', '  法国  '))[0].match_types, ['name_country'])
assert.equal((await check('Ana', '', '', '  加拿大  ')).some((m) => m.match_types.includes('name_country')), false)
assert.equal((await check('Ana', '', '', '   ')).some((m) => m.match_types.includes('name_country')), false)
await assert.rejects(request(makeId(102), { ...payload, country: '加拿大', duplicate_matches: [{ id: foreign, match_types: ['name_country'] }] }), /无[需须]提交重复客户审批/)
const nameCountryEntity = makeId(104)
const nameCountryRequest = await request(nameCountryEntity, { ...payload, country: '  法国  ', name: ' aNa ' })
await assert.rejects(request(foreign, payload, true), /完整电话或邮箱不一致/)
console.log('PASS same country plus whole name can submit; country alone, different or missing country cannot; strong sorts before 20-row cap')

const validPayload = { ...payload, email, duplicate_matches: [{ id: foreign, pool_status: 'private', match_types: ['email'] }] }
const valid = await request(makeId(103), validPayload)
const validStandalone = await request(strong, { name: 'Different Name', phone }, true)
await asUser(admin)
await assert.rejects(approve(legacyDuplicate, joinDecision(anaHintId)), /不是该申请的联系方式强匹配目标/)
await assert.rejects(approve(legacyStandalone, null), /完整电话或邮箱不一致/)
await assert.rejects(scalar('select public.approval_retry($1)', [legacyRetry]), /不是该申请的联系方式强匹配目标/)
await assert.rejects(approve(valid, { mode: 'join' }), /必须选择目标客户/)
await assert.rejects(approve(valid, joinDecision(foreign)), /不是该申请的联系方式强匹配目标/)
await assert.rejects(approve(nameCountryRequest, joinDecision(foreign)), /不是该申请的联系方式强匹配目标/)
assert.equal((await approve(legacyDuplicate, { mode: 'independent' })).status, 'applied')
await asUser(null)
assert.equal(await scalar('select name from public.customers where id=$1', [makeId(100)]), 'Ana')
assert.equal(await scalar('select count(*)::int from public.customer_collaborators where customer_id=$1', [anaHintId]), 0)
assert.equal(await scalar("select payload->'duplicate_matches'->0->>'id' from public.approval_requests where id=$1", [valid]), strong)
await db.query('update public.customers set email=$2 where id=$1', [strong, 'changed@pi-fixtures.example'])
await asUser(admin)
await assert.rejects(approve(valid, joinDecision(strong)), /完整电话或邮箱不一致/)
assert.equal((await approve(validStandalone, null)).status, 'applied')
await asUser(null)
await db.query('update public.customers set email=$2 where id=$1', [strong, email])
await asUser(admin)
assert.equal((await approve(valid, joinDecision(strong))).status, 'applied')
await asUser(null)
assert.equal(await scalar('select count(*)::int from public.customer_collaborators where customer_id=$1 and user_id=$2', [strong, applicant]), 1)
assert.equal(await scalar('select count(*)::int from public.customers where id=$1', [makeId(103)]), 0)
assert.equal(await scalar('select status from public.approval_requests where id=$1', [nameCountryRequest]), 'pending')
assert.equal(await scalar('select count(*)::int from public.customers where id=$1', [nameCountryEntity]), 0)
assert.deepEqual(await scalar("select payload->'duplicate_matches'->0->'match_types' from public.approval_requests where id=$1", [nameCountryRequest]), ['name_country'])
await asUser(admin)
assert.equal((await approve(nameCountryRequest, { mode: 'independent' })).status, 'applied')
assert.equal(await scalar('select name from public.customers where id=$1', [nameCountryEntity]), 'aNa')
console.log('PASS same-country/name request waits for approval, only independent creation allowed; join still requires explicit strong contact target')
await db.close()
console.log('VERIFY PASS 0217')
