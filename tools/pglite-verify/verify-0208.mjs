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

const migration = '0208_freeze_custom_order_item_snapshots.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
console.log('PASS 0208 is idempotent')

function assertOk(condition, message) {
  assert.ok(condition, message)
  console.log(`PASS ${message}`)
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
  customer: '20000000-0000-4000-8000-000000000201',
  group: '30000000-0000-4000-8000-000000000201',
  customProduct: '40000000-0000-4000-8000-000000000201',
  customV1: '50000000-0000-4000-8000-000000000201',
  customV2: '50000000-0000-4000-8000-000000000202',
  order: '60000000-0000-4000-8000-000000000201',
  orderItem: '70000000-0000-4000-8000-000000000201',
}

await asSuper()
await db.exec(`
  insert into auth.users (id, email) values ('${ids.admin}', 'admin-0208@company-mail.com');
  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles
  set role = 'admin', status = 'approved', full_name = '管理员', chinese_name = '管理员'
  where id = '${ids.admin}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, email, phone, country, created_by)
  values ('${ids.customer}', 'Snapshot Customer', 'buyer@snapshot-customer.com', '+12125550177', '美国', '${ids.admin}');

  insert into public.product_groups (id, name, sort_order, created_by)
  values ('${ids.group}', '面膜', 1, '${ids.admin}');

  insert into public.business_custom_products (id, customer_id, created_by)
  values ('${ids.customProduct}', '${ids.customer}', '${ids.admin}');

  insert into public.business_custom_product_versions (
    id, custom_product_id, version_no, code, name, unit, image_url,
    default_unit_price, default_currency, product_group_id, created_by
  ) values (
    '${ids.customV1}', '${ids.customProduct}', 1, 'FC-0208-V1', '面膜', 'pcs',
    'https://img.example-cdn.com/v1.png', 40, 'USD', '${ids.group}', '${ids.admin}'
  );

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    fulfillment_type, currency, exchange_rate_to_cny, items_subtotal, shipping_fee, total_amount
  ) values (
    '${ids.order}', 'BO-0208-1', '${ids.customer}', '{"name":"Snapshot Customer"}'::jsonb,
    '${ids.admin}', current_date, 'stock', 'USD', 7, 200, 0, 200
  );

  insert into public.business_order_items (
    id, order_id, source_type, custom_product_id, custom_product_version_id,
    sku_snapshot, name_snapshot, description_snapshot, specification_snapshot,
    unit_snapshot, image_url_snapshot, quantity, unit_price, sort_order
  ) values (
    '${ids.orderItem}', '${ids.order}', 'custom', '${ids.customProduct}', '${ids.customV1}',
    'FC-0208-V1', '面膜', '旧描述', '旧规格', 'pcs', 'https://img.example-cdn.com/v1.png',
    5, 40, 0
  );
`)

// 1) 模拟产品改名：新增版本会把最新名称/图片同步到进行中订单行，但版本 id 保持不变
await setUser(ids.admin)
const newVersionId = await scalar(
  `select (public.add_business_custom_product_version(
     p_custom_product_id => $1::uuid,
     p_product_group_id => $2::uuid,
     p_code => 'FC-0208-V2',
     p_name => 'TAM胶原面膜(陈宇恒定制) 34g*4ea',
     p_description => '新描述',
     p_specification => '新规格',
     p_unit => 'pcs',
     p_image_url => 'https://img.example-cdn.com/v2.png',
     p_default_unit_price => 42,
     p_default_currency => 'USD',
     p_quantity => 6,
     p_received_amount => null
   )).id`,
  [ids.customProduct, ids.group],
)
assertOk(Boolean(newVersionId) && newVersionId !== ids.customV1, 'new custom product version created')

{
  const item = (await rows(
    `select custom_product_version_id, name_snapshot, sku_snapshot, image_url_snapshot, quantity
     from public.business_order_items where id = $1`,
    [ids.orderItem],
  ))[0]
  assertOk(item.custom_product_version_id === ids.customV1, 'rename sync keeps order item pinned to original version')
  assertOk(item.name_snapshot === 'TAM胶原面膜(陈宇恒定制) 34g*4ea', 'rename sync updates item name snapshot')
  assertOk(item.sku_snapshot === 'FC-0208-V1', 'rename sync does not change sku snapshot')
  assertOk(item.image_url_snapshot === 'https://img.example-cdn.com/v2.png', 'version create syncs image snapshot')
  assertOk(Number(item.quantity) === 5, 'rename sync does not change quantity')
}

// 2) 编辑订单（未切换版本）：只更新数量/单价，名称等快照不得被打回旧版本
await asSuper()
const subtotal = await scalar(
  `select public.replace_business_order_items($1::uuid, $2::jsonb)`,
  [ids.order, JSON.stringify([{
    id: ids.orderItem,
    source_type: 'custom',
    custom_product_id: ids.customProduct,
    custom_product_version_id: ids.customV1,
    quantity: 6,
    unit_price: 40,
  }])],
)
assertOk(Number(subtotal) === 240, 'replace items returns updated subtotal')

{
  const item = (await rows(
    `select custom_product_version_id, name_snapshot, sku_snapshot, description_snapshot,
            specification_snapshot, unit_snapshot, image_url_snapshot, quantity, unit_price
     from public.business_order_items where id = $1`,
    [ids.orderItem],
  ))[0]
  assertOk(item.custom_product_version_id === ids.customV1, 'unchanged-version edit keeps version id')
  assertOk(item.name_snapshot === 'TAM胶原面膜(陈宇恒定制) 34g*4ea', 'unchanged-version edit preserves synced name')
  assertOk(item.sku_snapshot === 'FC-0208-V1', 'unchanged-version edit preserves sku')
  assertOk(item.description_snapshot === '旧描述', 'unchanged-version edit preserves description')
  assertOk(item.specification_snapshot === '旧规格', 'unchanged-version edit preserves specification')
  assertOk(item.unit_snapshot === 'pcs', 'unchanged-version edit preserves unit')
  assertOk(item.image_url_snapshot === 'https://img.example-cdn.com/v2.png', 'unchanged-version edit preserves synced image')
  assertOk(Number(item.quantity) === 6 && Number(item.unit_price) === 40, 'unchanged-version edit updates quantity and price')
}

// 3) 明确切换到其他版本：按所选版本刷新快照
await asSuper()
await db.query(
  `select public.replace_business_order_items($1::uuid, $2::jsonb)`,
  [ids.order, JSON.stringify([{
    id: ids.orderItem,
    source_type: 'custom',
    custom_product_id: ids.customProduct,
    custom_product_version_id: newVersionId,
    quantity: 7,
    unit_price: 42,
  }])],
)
{
  const item = (await rows(
    `select custom_product_version_id, name_snapshot, sku_snapshot, description_snapshot,
            specification_snapshot, unit_snapshot, image_url_snapshot, quantity, unit_price
     from public.business_order_items where id = $1`,
    [ids.orderItem],
  ))[0]
  assertOk(item.custom_product_version_id === newVersionId, 'switching version updates version id')
  assertOk(item.name_snapshot === 'TAM胶原面膜(陈宇恒定制) 34g*4ea', 'switching version refreshes name from selected version')
  assertOk(item.sku_snapshot === 'FC-0208-V2', 'switching version refreshes sku from selected version')
  assertOk(item.description_snapshot === '新描述', 'switching version refreshes description')
  assertOk(item.specification_snapshot === '新规格', 'switching version refreshes specification')
  assertOk(item.image_url_snapshot === 'https://img.example-cdn.com/v2.png', 'switching version refreshes image')
  assertOk(Number(item.quantity) === 7 && Number(item.unit_price) === 42, 'switching version updates quantity and price')
}

// 4) 新增定制行：仍按下单时选择的版本写入完整快照
await asSuper()
await db.query(
  `select public.replace_business_order_items($1::uuid, $2::jsonb)`,
  [ids.order, JSON.stringify([
    {
      id: ids.orderItem,
      source_type: 'custom',
      custom_product_id: ids.customProduct,
      custom_product_version_id: newVersionId,
      quantity: 7,
      unit_price: 42,
    },
    {
      source_type: 'custom',
      custom_product_id: ids.customProduct,
      custom_product_version_id: ids.customV1,
      quantity: 2,
      unit_price: 40,
    },
  ])],
)
{
  const added = (await rows(
    `select custom_product_version_id, name_snapshot, sku_snapshot, quantity, unit_price, sort_order
     from public.business_order_items
     where order_id = $1 and custom_product_version_id = $2`,
    [ids.order, ids.customV1],
  ))[0]
  assertOk(Boolean(added), 'new custom item created')
  assertOk(added.name_snapshot === '面膜', 'new item uses selected version name')
  assertOk(added.sku_snapshot === 'FC-0208-V1', 'new item uses selected version sku')
  assertOk(Number(added.quantity) === 2 && Number(added.sort_order) === 1, 'new item keeps quantity and sort order')
}

// 5) 再次编辑旧版本行（名称已被同步成长名称）仍不会被回退
await asSuper()
await db.query(
  `select public.replace_business_order_items($1::uuid, $2::jsonb)`,
  [ids.order, JSON.stringify([
    {
      source_type: 'custom',
      custom_product_id: ids.customProduct,
      custom_product_version_id: ids.customV1,
      quantity: 3,
      unit_price: 40,
    },
    {
      id: ids.orderItem,
      source_type: 'custom',
      custom_product_id: ids.customProduct,
      custom_product_version_id: newVersionId,
      quantity: 7,
      unit_price: 42,
    },
  ])],
)
{
  const legacy = (await rows(
    `select name_snapshot, quantity from public.business_order_items
     where order_id = $1 and custom_product_version_id = $2`,
    [ids.order, ids.customV1],
  ))[0]
  assertOk(legacy.name_snapshot === '面膜', 'unmodified legacy-version row keeps its own snapshot')
  assertOk(Number(legacy.quantity) === 3, 'legacy-version row quantity updated without snapshot rewrite')
}

await asSuper()
await db.close()
console.log('ALL 0208 CHECKS PASSED')
