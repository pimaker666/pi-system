import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'

const root = process.env.MIGRATIONS_DIR ?? fileURLToPath(new URL('../../supabase/migrations/', import.meta.url))
const migration = '0218_customer_acquisition_shop.sql'
const db = new PGlite()
const id = (n) => `21800000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [admin, sales, pending, portal, owner, groupA, groupB, shop, other, inactive,
  existing, customer, blank, independent, joinCustomer, deleted, missing, afterDeletion] = Array.from({ length: 18 }, (_, i) => id(i + 1))
const exec = (sql, ...params) => db.query(sql, params)
const rows = async (sql, ...params) => (await exec(sql, ...params)).rows
const scalar = async (sql, ...params) => Object.values((await rows(sql, ...params))[0] ?? {})[0]
const list = () => rows('select * from public.list_customer_acquisition_shops()')
const selectedShop = (key) => scalar('select acquisition_shop_id from public.customers where id=$1', key)
const duplicateEmail = 'duplicate@fixtures.example'
const invalid = /获客渠道已停用或不存在/

async function actor(user) {
  await db.exec('reset role')
  await exec("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', $2, false)", user ?? '', user ? 'authenticated' : 'anon')
  if (user) await db.exec('set role authenticated')
}

const addCustomer = (key, name, email, creator, choice) => exec(
  "insert into public.customers (id,name,country,email,created_by,acquisition_shop_id) values ($1,$2,'法国',$3,$4,$5)",
  key, name, email, creator, choice,
)
const request = (key, choice) => scalar(
  "select public.approval_request_create('customer.create_duplicate','customer_creation',$1,$2::jsonb,'Customer fixture',null)",
  key, JSON.stringify({ name: 'Duplicate Fixture', country: '法国', email: duplicateEmail, acquisition_shop_id: choice }),
)
const approve = (key, decision) => scalar("select public.approval_decide_v2($1,'approve','approved',$2::jsonb)", key, JSON.stringify(decision))

try {
  await db.exec(`
    create schema auth;
    create schema extensions;
    create schema storage;
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin;
    create function public.uuid_generate_v4() returns uuid language sql volatile as $$ select gen_random_uuid() $$;
    create function extensions.digest(value text, algorithm text) returns bytea language sql immutable as $$ select convert_to(value, 'UTF8') $$;
    create function public.digest(value text, algorithm text) returns bytea language sql immutable as $$ select convert_to(value, 'UTF8') $$;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
    create table storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id), name text not null, owner uuid, created_at timestamptz default now(), updated_at timestamptz default now(), unique(bucket_id, name));
    create function storage.foldername(name text) returns text[] language sql immutable as $$
      select case when strpos(name, '/') = 0 then array[]::text[] else string_to_array(regexp_replace(name, '/[^/]+$', ''), '/') end
    $$;
  `)
  const files = (await readdir(root)).filter((file) => /^\d{4}.*\.sql$/.test(file)).sort()
  assert.ok(files.includes(migration))
  for (const file of [...files, migration]) {
    const sql = (await readFile(join(root, file), 'utf8'))
      .replace(/^create extension if not exists .*;\s*$/gim, '')
      .replace(/^create index[^;]*gin_trgm_ops\);\s*$/gim, '')
      .replace(/\bcreate (unique )?index concurrently\b/gi, 'create $1index')
    await db.exec(sql)
  }
  console.log(`PASS ${files.length} migrations, including a second execution of 0218`)

  await db.exec(`
    grant usage on schema public, auth to authenticated;
    grant select, insert, update on public.customers to authenticated;
    insert into auth.users (id,email) values
      ('${admin}','admin@fixtures.example'), ('${sales}','sales@fixtures.example'),
      ('${pending}','pending@fixtures.example'), ('${portal}','portal@fixtures.example'), ('${owner}','owner@fixtures.example');
    alter table public.profiles disable trigger trg_profiles_protect_privileged;
    update public.profiles set role='sales', status='approved' where id in ('${sales}','${owner}');
    update public.profiles set role='sales', status='pending' where id='${pending}';
    update public.profiles set role='admin', status='approved' where id='${admin}';
    update public.profiles set role='customer', status='approved' where id='${portal}';
    alter table public.profiles enable trigger trg_profiles_protect_privileged;
    insert into public.finance_daily_order_shop_groups (id,name) values ('${groupA}','Group A'), ('${groupB}','Group B');
    insert into public.finance_daily_order_shops (id,name,group_id,is_active) values
      ('${shop}','Store A','${groupA}',true), ('${other}','Store B','${groupB}',true), ('${inactive}','Store C',null,false);
  `)
  await addCustomer(existing, 'Existing Fixture', duplicateEmail, owner, other)
  for (const role of ['anon', 'service_role']) {
    assert.equal(await scalar("select has_function_privilege($1,'public.list_customer_acquisition_shops()','execute')", role), false)
  }
  for (const user of [pending, portal]) {
    await actor(user)
    assert.deepEqual(await list(), [])
  }
  await actor(sales)
  assert.deepEqual((await list()).map((s) => [s.id, s.group_name, s.is_active]), [[shop,'Group A',true],[other,'Group B',true],[inactive,null,false]])
  assert.equal(await scalar('select count(*)::int from public.finance_daily_order_shop_groups'), 0)

  await addCustomer(customer, 'Normal Fixture', 'normal@fixtures.example', sales, shop)
  await addCustomer(blank, 'Blank Fixture', 'blank@fixtures.example', sales, null)
  assert.equal(await selectedShop(customer), shop)
  assert.equal(await selectedShop(blank), null)
  for (const bad of [inactive, missing]) {
    await assert.rejects(addCustomer(id(50), 'Invalid Fixture', 'invalid@fixtures.example', sales, bad), invalid)
    await assert.rejects(exec('update public.customers set acquisition_shop_id=$2 where id=$1', customer, bad), invalid)
    await assert.rejects(request(id(51), bad), invalid)
  }
  await exec('update public.customers set acquisition_shop_id=$2 where id=$1', blank, other)
  assert.equal(await selectedShop(blank), other)
  await exec('update public.customers set acquisition_shop_id=null where id=$1', blank)
  assert.equal(await selectedShop(blank), null)

  await actor(null)
  await exec("update public.finance_daily_order_shops set name='New Store Name', group_id=$2 where id=$1", shop, groupB)
  await exec("update public.finance_daily_order_shop_groups set name='New Group Name' where id=$1", groupB)
  await exec("insert into public.finance_daily_order_shops (id,name,group_id) values ($1,'New Store',$2)", deleted, groupA)
  await actor(sales)
  assert.deepEqual((await list()).find((s) => s.id === shop), { id: shop, name: 'New Store Name', group_id: groupB, group_name: 'New Group Name', is_active: true })
  assert.ok((await list()).some((s) => s.id === deleted && s.is_active))
  const independentRequest = await request(independent, shop)
  const joinRequest = await request(joinCustomer, shop)
  const deletedShopRequest = await request(afterDeletion, deleted)
  assert.equal(await selectedShop(independent), undefined)
  await actor(null)
  await exec('delete from public.finance_daily_order_shop_groups where id=$1', groupB)
  await exec('update public.finance_daily_order_shops set is_active=false where id=$1', shop)
  await exec('delete from public.finance_daily_order_shops where id=$1', deleted)
  await actor(admin)
  assert.equal((await approve(independentRequest, { mode: 'independent' })).status, 'applied')
  assert.equal((await approve(joinRequest, { mode: 'join', target_customer_id: existing })).status, 'applied')
  assert.equal((await approve(deletedShopRequest, { mode: 'independent' })).status, 'applied')
  assert.equal(await selectedShop(independent), shop)
  assert.equal(await selectedShop(existing), other)
  assert.equal(await selectedShop(joinCustomer), undefined)
  assert.equal(await selectedShop(afterDeletion), null)

  await scalar('select public.delete_finance_daily_order_shop($1)', shop)
  await actor(sales)
  assert.deepEqual((await list()).find((s) => s.id === shop), { id: shop, name: 'New Store Name', group_id: null, group_name: null, is_active: false })
  await exec('update public.customers set company=$2 where id=$1', customer, 'Edited Company')
  assert.equal(await selectedShop(customer), shop)
  await assert.rejects(addCustomer(id(60), 'Deleted Fixture', 'deleted@fixtures.example', sales, shop), invalid)
  await actor(null)
  await exec('delete from public.finance_daily_order_shops where id=$1', shop)
  assert.equal(await selectedShop(customer), null)
  console.log('VERIFY PASS 0218: permission boundaries, optional assignment, live shop changes, historical references, duplicate approval and join')
} finally {
  await db.close()
}
