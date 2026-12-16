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

const migration = '0203_shop_group_snapshot_sync.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
await apply(migration)
console.log('PASS 0203 is idempotent')

const ids = {
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  customer: '11111111-7777-4777-8777-111111111111',
  g1: '99999999-0001-4001-8001-999999999991',
  g2: '99999999-0002-4002-8002-999999999992',
  shop1: '88888888-0001-4001-8001-888888888881',
  shop2: '88888888-0002-4002-8002-888888888882',
  oOpen: '33333333-0001-4001-8001-333333333331',
  oPaid: '33333333-0002-4002-8002-333333333332',
  oClosed: '33333333-0003-4003-8003-333333333333',
  oVoid: '33333333-0004-4004-8004-333333333334',
  oShop2: '33333333-0005-4005-8005-333333333335',
  oVoid2: '33333333-0006-4006-8006-333333333336',
  tPaid: '44444444-0001-4001-8001-444444444441',
  proof: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa/customer/11111111-7777-4777-8777-111111111111/44444444-0001-4001-8001-444444444441.png',
}

await db.exec(`
  insert into auth.users (id, email) values ('${ids.admin}', 'admin-pg@example.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, created_by)
  values ('${ids.customer}', '分组快照测试客户', '${ids.admin}');

  insert into public.finance_daily_order_shop_groups (id, name, created_by) values
    ('${ids.g1}', '外贸', '${ids.admin}'),
    ('${ids.g2}', '1688部', '${ids.admin}');

  insert into public.finance_daily_order_shops (id, name, group_id, is_active, default_currency, created_by) values
    ('${ids.shop1}', '独立站', '${ids.g1}', true, 'USD', '${ids.admin}'),
    ('${ids.shop2}', '1688店铺', '${ids.g2}', true, 'CNY', '${ids.admin}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount
  ) values
    ('${ids.oOpen}', 'PG-OPEN', '${ids.customer}', '{"name":"分组快照测试客户"}', '${ids.admin}', '2026-01-15', 'approved', 'stock', 'USD', 7.1, 100, 0, 100),
    ('${ids.oPaid}', 'PG-PAID', '${ids.customer}', '{"name":"分组快照测试客户"}', '${ids.admin}', '2026-01-16', 'approved', 'stock', 'USD', 7.1, 200, 0, 200),
    ('${ids.oClosed}', 'PG-CLOSED', '${ids.customer}', '{"name":"分组快照测试客户"}', '${ids.admin}', '2026-01-17', 'approved', 'stock', 'USD', 7.1, 300, 0, 300),
    ('${ids.oVoid}', 'PG-VOID', '${ids.customer}', '{"name":"分组快照测试客户"}', '${ids.admin}', '2026-01-18', 'approved', 'stock', 'USD', 7.1, 400, 0, 400),
    ('${ids.oShop2}', 'PG-SHOP2', '${ids.customer}', '{"name":"分组快照测试客户"}', '${ids.admin}', '2026-01-19', 'approved', 'stock', 'CNY', 1, 500, 0, 500),
    ('${ids.oVoid2}', 'PG-VOID2', '${ids.customer}', '{"name":"分组快照测试客户"}', '${ids.admin}', '2026-01-20', 'approved', 'stock', 'CNY', 1, 600, 0, 600);

  update public.business_orders bo set
    shop_id = '${ids.shop1}', shop_name_snapshot = '独立站',
    shop_group_id = case when bo.id = '${ids.oOpen}' then null else '${ids.g1}'::uuid end,
    shop_group_name_snapshot = case when bo.id = '${ids.oOpen}' then null else '外贸' end,
    external_order_number = 'EXT-' || bo.order_number,
    daily_shipping_date = '2026-01-21',
    daily_payment_category = 'full',
    total_product_received_amount = bo.total_amount,
    total_shipping_received_amount = 0,
    total_sales_amount = bo.total_amount
  where bo.id in ('${ids.oOpen}', '${ids.oPaid}', '${ids.oClosed}', '${ids.oVoid}');

  update public.business_orders set
    shop_id = '${ids.shop2}', shop_name_snapshot = '1688店铺',
    shop_group_id = '${ids.g2}', shop_group_name_snapshot = '1688部',
    external_order_number = 'EXT-PG-SHOP2',
    daily_shipping_date = '2026-01-21',
    daily_payment_category = 'full',
    total_product_received_amount = total_amount,
    total_shipping_received_amount = 0,
    total_sales_amount = total_amount
  where id = '${ids.oShop2}';

  update public.business_orders set
    shop_id = '${ids.shop2}', shop_name_snapshot = '1688店铺',
    shop_group_id = '${ids.g2}', shop_group_name_snapshot = '1688部',
    external_order_number = 'EXT-PG-VOID2',
    daily_shipping_date = '2026-01-21',
    daily_payment_category = 'full',
    total_product_received_amount = total_amount,
    total_shipping_received_amount = 0,
    total_sales_amount = total_amount
  where id = '${ids.oVoid2}';

  -- 已收款订单：存在有效转账分摊，触发日字段锁
  insert into public.business_customer_transfers
    (id, customer_id, currency, amount, exchange_rate_to_cny, received_at, payment_type, proof_path, created_by)
  values
    ('${ids.tPaid}', '${ids.customer}', 'USD', 200, 7.1, '2026-01-20 10:00:00+08', 'full', '${ids.proof}', '${ids.admin}');
  insert into public.business_order_payment_allocations (transfer_id, order_id, amount, payment_type, created_by)
  values ('${ids.tPaid}', '${ids.oPaid}', 200, 'full', '${ids.admin}');

  -- 已关闭订单（以管理员身份特殊关闭）
  select set_config('request.jwt.claim.sub', '${ids.admin}', false);
  update public.business_orders set
    closed_at = now(), closed_by = '${ids.admin}', close_reason = 'test close', version = version + 1
  where id = '${ids.oClosed}';
  select set_config('request.jwt.claim.sub', '', false);

  -- 作废订单
  select set_config('app.void_business_order_rpc', 'true', false);
  update public.business_orders set
    voided_at = now(), voided_by = '${ids.admin}', void_reason = 'test void', version = version + 1
  where id in ('${ids.oVoid}', '${ids.oVoid2}');
  select set_config('app.void_business_order_rpc', 'false', false);
`)

async function snapshot(orderId) {
  const result = await db.query(`
    select shop_group_id, shop_group_name_snapshot, voided_at
    from public.business_orders where id = $1
  `, [orderId])
  return result.rows[0]
}

// 1) 重跑迁移回填历史不一致订单
await apply(migration)
let row = await snapshot(ids.oOpen)
assert.equal(row.shop_group_id, ids.g1, '回填订单分组')
assert.equal(row.shop_group_name_snapshot, '外贸', '回填订单分组名')

// 2) 店铺调整分组：非作废订单同步，作废订单保持不变
await db.exec(`update public.finance_daily_order_shops set group_id = '${ids.g2}' where id = '${ids.shop1}'`)
for (const id of [ids.oOpen, ids.oPaid, ids.oClosed]) {
  row = await snapshot(id)
  assert.equal(row.shop_group_id, ids.g2, `店铺改分组同步 ${id}`)
  assert.equal(row.shop_group_name_snapshot, '1688部', `店铺改分组同步名称 ${id}`)
}
row = await snapshot(ids.oVoid)
assert.equal(row.shop_group_id, ids.g1, '作废订单不随店铺分组变化')
assert.equal(row.shop_group_name_snapshot, '外贸')

// 3) 分组改名：该组下店铺非作废订单同步新名称（含新归入的店铺1和原店铺2）
await db.exec(`update public.finance_daily_order_shop_groups set name = '1688事业部' where id = '${ids.g2}'`)
for (const id of [ids.oOpen, ids.oPaid, ids.oClosed, ids.oShop2]) {
  row = await snapshot(id)
  assert.equal(row.shop_group_id, ids.g2)
  assert.equal(row.shop_group_name_snapshot, '1688事业部', `分组改名同步 ${id}`)
}
row = await snapshot(ids.oVoid)
assert.equal(row.shop_group_name_snapshot, '外贸', '作废订单不随分组改名')
row = await snapshot(ids.oVoid2)
assert.equal(row.shop_group_id, ids.g2, '作废订单仍保留原分组 id')
assert.equal(row.shop_group_name_snapshot, '1688部')

// 4) 删除分组：清空该组店铺订单的 id 与名称快照，含已关闭/作废订单，且不被守卫阻断
await db.exec(`delete from public.finance_daily_order_shop_groups where id = '${ids.g2}'`)
for (const id of [ids.oOpen, ids.oPaid, ids.oClosed, ids.oShop2, ids.oVoid2]) {
  row = await snapshot(id)
  assert.equal(row.shop_group_id, null, `删除分组清空 id ${id}`)
  assert.equal(row.shop_group_name_snapshot, null, `删除分组清空名称 ${id}`)
}
row = await snapshot(ids.oVoid)
assert.equal(row.shop_group_id, ids.g1, '其它组作废订单不变')

// 5) 守卫仍冻结非快照字段（即使误开同步开关也不放行）
await db.exec(`
  do $$
  begin
    perform set_config('app.sync_shop_group_snapshot', 'true', true);
    begin
      update public.business_orders
         set shop_group_name_snapshot = 'x', total_sales_amount = 0
       where id = '${ids.oPaid}';
      raise exception 'expected daily lock failure';
    exception when others then
      if sqlerrm not like 'Business order daily fields cannot be changed%' then
        raise;
      end if;
    end;
    begin
      update public.business_orders
         set shop_group_name_snapshot = 'x', total_sales_amount = 0
       where id = '${ids.oClosed}';
      raise exception 'expected closed lock failure';
    exception when others then
      if sqlerrm not like 'Closed business order cannot be edited or transitioned' then
        raise;
      end if;
    end;
    perform set_config('app.sync_shop_group_snapshot', '', true);
  end;
  $$;
`)

// 作废订单非同步路径仍不可改
await db.exec(`
  do $$
  begin
    begin
      update public.business_orders set shop_group_name_snapshot = 'x' where id = '${ids.oVoid}';
      raise exception 'expected void lock failure';
    exception when others then
      if sqlerrm not like 'Voided business order cannot be edited or transitioned' then
        raise;
      end if;
    end;
  end;
  $$;
`)

// 6) 触发器函数不向业务角色开放
const priv = await db.query(`
  select
    has_function_privilege('anon', 'public.sync_business_orders_shop_group_from_shop()', 'execute') as shop_anon,
    has_function_privilege('authenticated', 'public.sync_business_orders_shop_group_from_group()', 'execute') as group_auth,
    has_function_privilege('authenticated', 'public.clear_business_orders_shop_group_before_group_delete()', 'execute') as del_auth,
    (select count(*)::int from pg_trigger
      where tgname in (
        'trg_sync_business_orders_shop_group_from_shop',
        'trg_sync_business_orders_shop_group_from_group',
        'trg_clear_business_orders_shop_group_before_group_delete'
      ) and not tgisinternal) as trigger_count
`)
assert.equal(priv.rows[0].shop_anon, false)
assert.equal(priv.rows[0].group_auth, false)
assert.equal(priv.rows[0].del_auth, false)
assert.equal(priv.rows[0].trigger_count, 3)

console.log('ALL 0203 VERIFICATIONS PASSED')
