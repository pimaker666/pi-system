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

const migration = '0201_profile_shop_groups.sql'
if (!files.includes(migration)) throw new Error(`FAIL missing ${migration}`)
await apply(migration)
console.log('PASS 0201 is idempotent')

async function setUser(userId) {
  await db.exec('reset role')
  await db.query(`select set_config('request.jwt.claim.sub', '${userId}', false)`)
  await db.exec('set role authenticated')
}

async function asSuper() {
  await db.exec('reset role')
  await db.query("select set_config('request.jwt.claim.sub', '', false)")
}

async function expectReject(sql, pattern, message) {
  try {
    await db.exec(sql)
  } catch (error) {
    assert.match(String(error?.message ?? error), pattern, message)
    return
  }
  throw new Error(`Expected rejection: ${message}`)
}

const ids = {
  admin: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
  finance: 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaaa',
  supervisor: 'bbbbbbbb-0000-4000-8000-bbbbbbbbbbbb',
  salesA: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
  salesB: 'cccccccc-3333-4333-8333-cccccccccccc',
  salesC: 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee',
  salesPending: 'dddddddd-4444-4444-8444-dddddddddddd',
  customer: '11111111-7777-4777-8777-111111111111',
  group1: '99999999-0001-4001-8001-999999999991',
  group2: '99999999-0002-4002-8002-999999999992',
  group3: '99999999-0003-4003-8003-999999999993',
  group4: '99999999-0004-4004-8004-999999999994',
  shop1: '88888888-0001-4001-8001-888888888881',
  shop2: '88888888-0002-4002-8002-888888888882',
  shop3: '88888888-0003-4003-8003-888888888883',
  oA1: '33333333-0001-4001-8001-333333333331',
  oA2: '33333333-0002-4002-8002-333333333332',
  oANull: '33333333-0003-4003-8003-333333333333',
  oAVoid: '33333333-0004-4004-8004-333333333334',
  oB1: '33333333-0005-4005-8005-333333333335',
  oB3: '33333333-0006-4006-8006-333333333336',
  oC1: '33333333-0007-4007-8007-333333333337',
  oANov: '33333333-0008-4008-8008-333333333338',
}

await db.exec(`
  insert into auth.users (id, email) values
    ('${ids.admin}', 'admin-groups@example.com'),
    ('${ids.finance}', 'finance-groups@example.com'),
    ('${ids.supervisor}', 'supervisor-groups@example.com'),
    ('${ids.salesA}', 'sales-a-groups@example.com'),
    ('${ids.salesB}', 'sales-b-groups@example.com'),
    ('${ids.salesC}', 'sales-c-groups@example.com'),
    ('${ids.salesPending}', 'sales-pending-groups@example.com');

  alter table public.profiles disable trigger trg_profiles_protect_privileged;
  update public.profiles set role = 'admin', status = 'approved', full_name = '管理员' where id = '${ids.admin}';
  update public.profiles set role = 'finance', status = 'approved', full_name = '财务' where id = '${ids.finance}';
  update public.profiles set role = 'supervisor', status = 'approved', full_name = '主管' where id = '${ids.supervisor}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务甲', supervisor_id = '${ids.supervisor}' where id = '${ids.salesA}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务乙', supervisor_id = '${ids.supervisor}' where id = '${ids.salesB}';
  update public.profiles set role = 'sales', status = 'approved', full_name = '业务丙' where id = '${ids.salesC}';
  update public.profiles set role = 'sales', status = 'pending', full_name = '待审业务' where id = '${ids.salesPending}';
  alter table public.profiles enable trigger trg_profiles_protect_privileged;

  insert into public.customers (id, name, created_by)
  values ('${ids.customer}', '店铺分组测试客户', '${ids.admin}');

  insert into public.finance_daily_order_shop_groups (id, name, created_by) values
    ('${ids.group1}', '1688', '${ids.admin}'),
    ('${ids.group2}', '外贸', '${ids.admin}'),
    ('${ids.group3}', '其他部门', '${ids.admin}');

  insert into public.finance_daily_order_shops (id, name, group_id, is_active, created_by) values
    ('${ids.shop1}', '1688店铺', '${ids.group1}', true, '${ids.admin}'),
    ('${ids.shop2}', '外贸店铺', '${ids.group2}', true, '${ids.admin}'),
    ('${ids.shop3}', '其他店铺', '${ids.group3}', true, '${ids.admin}');

  insert into public.business_orders (
    id, order_number, customer_id, customer_snapshot, salesperson_id, order_date,
    status, fulfillment_type, currency, exchange_rate_to_cny,
    items_subtotal, shipping_fee, total_amount
  ) values
    ('${ids.oA1}', 'GRP-CNY-A1', '${ids.customer}', '{"name":"店铺分组测试客户"}', '${ids.salesA}', '2026-12-05', 'approved', 'stock', 'CNY', 1, 1000, 0, 1000),
    ('${ids.oA2}', 'GRP-CNY-A2', '${ids.customer}', '{"name":"店铺分组测试客户"}', '${ids.salesA}', '2026-12-06', 'approved', 'stock', 'CNY', 1, 400, 0, 400),
    ('${ids.oANull}', 'GRP-CNY-ANULL', '${ids.customer}', '{"name":"店铺分组测试客户"}', '${ids.salesA}', '2026-12-10', 'approved', 'stock', 'CNY', 1, 300, 0, 300),
    ('${ids.oAVoid}', 'GRP-CNY-AVOID', '${ids.customer}', '{"name":"店铺分组测试客户"}', '${ids.salesA}', '2026-12-11', 'approved', 'stock', 'CNY', 1, 7777, 0, 7777),
    ('${ids.oB1}', 'GRP-USD-B1', '${ids.customer}', '{"name":"店铺分组测试客户"}', '${ids.salesB}', '2026-12-07', 'approved', 'stock', 'USD', 7.1, 200, 0, 200),
    ('${ids.oB3}', 'GRP-USD-B3', '${ids.customer}', '{"name":"店铺分组测试客户"}', '${ids.salesB}', '2026-12-08', 'approved', 'stock', 'USD', 7.1, 50, 0, 50),
    ('${ids.oC1}', 'GRP-CNY-C1', '${ids.customer}', '{"name":"店铺分组测试客户"}', '${ids.salesC}', '2026-12-09', 'approved', 'stock', 'CNY', 1, 999, 0, 999),
    ('${ids.oANov}', 'GRP-USD-ANOV', '${ids.customer}', '{"name":"店铺分组测试客户"}', '${ids.salesA}', '2026-11-20', 'approved', 'stock', 'USD', 7.1, 100, 0, 100);

  update public.business_orders set
    shop_id = '${ids.shop1}', shop_name_snapshot = '1688店铺',
    shop_group_id = '${ids.group1}', shop_group_name_snapshot = '1688',
    external_order_number = 'EXT-1', daily_shipping_date = '2026-12-06',
    daily_payment_category = 'full',
    total_product_received_amount = total_amount, total_shipping_received_amount = 0,
    total_sales_amount = total_amount
  where id in ('${ids.oA1}', '${ids.oAVoid}', '${ids.oB1}', '${ids.oC1}');

  update public.business_orders set
    shop_id = '${ids.shop2}', shop_name_snapshot = '外贸店铺',
    shop_group_id = '${ids.group2}', shop_group_name_snapshot = '外贸',
    external_order_number = 'EXT-2', daily_shipping_date = '2026-12-07',
    daily_payment_category = 'full',
    total_product_received_amount = total_amount, total_shipping_received_amount = 0,
    total_sales_amount = total_amount
  where id in ('${ids.oA2}', '${ids.oANov}');

  update public.business_orders set
    shop_id = '${ids.shop3}', shop_name_snapshot = '其他店铺',
    shop_group_id = '${ids.group3}', shop_group_name_snapshot = '其他部门',
    external_order_number = 'EXT-3', daily_shipping_date = '2026-12-08',
    daily_payment_category = 'full',
    total_product_received_amount = total_amount, total_shipping_received_amount = 0,
    total_sales_amount = total_amount
  where id = '${ids.oB3}';

  select set_config('app.void_business_order_rpc', 'true', false);
  update public.business_orders
  set voided_at = now(), voided_by = '${ids.admin}', void_reason = 'test void'
  where id = '${ids.oAVoid}';
  select set_config('app.void_business_order_rpc', 'false', false);
`)

// 函数权限与签名
const grants = await db.query(`
  select
    to_regprocedure('public.get_business_performance_monthly_currency(date, date, uuid[])') as old_monthly,
    to_regprocedure('public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])') as new_monthly,
    has_function_privilege('authenticated', 'public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])', 'execute') as monthly_auth,
    has_function_privilege('anon', 'public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])', 'execute') as monthly_anon,
    has_function_privilege('service_role', 'public.get_business_performance_monthly_currency(date, date, uuid[], uuid[])', 'execute') as monthly_service,
    has_function_privilege('authenticated', 'public.admin_set_profile_shop_groups(uuid, uuid[])', 'execute') as set_auth,
    has_function_privilege('anon', 'public.admin_set_profile_shop_groups(uuid, uuid[])', 'execute') as set_anon,
    has_function_privilege('service_role', 'public.admin_set_profile_shop_groups(uuid, uuid[])', 'execute') as set_service,
    has_function_privilege('authenticated', 'public.get_my_profile_shop_groups()', 'execute') as my_auth,
    has_function_privilege('anon', 'public.get_my_profile_shop_groups()', 'execute') as my_anon,
    has_function_privilege('service_role', 'public.get_my_profile_shop_groups()', 'execute') as my_service,
    has_table_privilege('authenticated', 'public.profile_shop_groups', 'select') as table_select,
    has_table_privilege('authenticated', 'public.profile_shop_groups', 'insert') as table_insert,
    has_table_privilege('authenticated', 'public.profile_shop_groups', 'update') as table_update,
    has_table_privilege('authenticated', 'public.profile_shop_groups', 'delete') as table_delete,
    has_table_privilege('anon', 'public.profile_shop_groups', 'select') as anon_select
`)
assert.equal(grants.rows[0].old_monthly, null, '旧 3 参数签名已删除')
assert.match(
  String(grants.rows[0].new_monthly),
  /get_business_performance_monthly_currency\(date,\s*date,\s*uuid\[\],\s*uuid\[\]\)/,
  '新 4 参数签名存在',
)
delete grants.rows[0].old_monthly
delete grants.rows[0].new_monthly
assert.deepEqual(grants.rows[0], {
  monthly_auth: true,
  monthly_anon: false,
  monthly_service: true,
  set_auth: true,
  set_anon: false,
  set_service: false,
  my_auth: true,
  my_anon: false,
  my_service: false,
  table_select: true,
  table_insert: false,
  table_update: false,
  table_delete: false,
  anon_select: false,
})

const monthlySql = (extra = '') => `select month_key, currency, order_count, total_amount
  from public.get_business_performance_monthly_currency(
    p_date_from => '2026-01-01'::date,
    p_date_to => '2026-12-31'::date${extra}
  )
  order by month_key, currency`

const monthlyShape = (rows) =>
  rows.map((row) => [row.month_key, row.currency, Number(row.order_count), Number(row.total_amount)])

// 非管理员不能设置店铺分组；管理员校验用户/分组存在
await setUser(ids.salesA)
await expectReject(
  `select public.admin_set_profile_shop_groups('${ids.salesA}'::uuid, array['${ids.group1}']::uuid[])`,
  /Only approved administrators/,
  '非管理员调用设置店铺分组应被拒绝',
)
await setUser(ids.admin)
await expectReject(
  `select public.admin_set_profile_shop_groups('77777777-7777-4777-8777-777777777777'::uuid, array['${ids.group1}']::uuid[])`,
  /User does not exist/,
  '不存在的用户应被拒绝',
)
await expectReject(
  `select public.admin_set_profile_shop_groups('${ids.salesA}'::uuid, array['${ids.group1}', '77777777-7777-4777-8777-777777777777']::uuid[])`,
  /Shop group does not exist/,
  '不存在的店铺分组应被拒绝',
)

// 设置多选（含重复项去重）、替换、清空
const setA = await db.query(
  `select public.admin_set_profile_shop_groups('${ids.salesA}'::uuid, array['${ids.group1}', '${ids.group2}', '${ids.group1}']::uuid[]) as user_id`,
)
assert.equal(setA.rows[0].user_id, ids.salesA)
const assignedA = await db.query(
  `select shop_group_id, created_by from public.profile_shop_groups where profile_id = '${ids.salesA}' order by shop_group_id`,
)
assert.deepEqual(
  assignedA.rows.map((row) => row.shop_group_id),
  [ids.group1, ids.group2].sort(),
  '重复分组去重且多选写入成功',
)
assert.ok(assignedA.rows.every((row) => row.created_by === ids.admin))

// RLS：本人自读、管理员/财务全读、他人不可读，直接写入拒绝
await setUser(ids.salesA)
const selfRows = await db.query(`select shop_group_id from public.profile_shop_groups order by shop_group_id`)
assert.deepEqual(selfRows.rows.map((row) => row.shop_group_id), [ids.group1, ids.group2].sort())
await expectReject(
  `insert into public.profile_shop_groups (profile_id, shop_group_id) values ('${ids.salesA}', '${ids.group3}')`,
  /permission denied|violates row-level security/i,
  '普通用户不能直接写入账号店铺分组',
)
await expectReject(
  `delete from public.profile_shop_groups where profile_id = '${ids.salesA}'`,
  /permission denied|violates row-level security/i,
  '普通用户不能直接删除账号店铺分组',
)

await setUser(ids.admin)
await db.query(`select public.admin_set_profile_shop_groups('${ids.salesB}'::uuid, array['${ids.group1}']::uuid[])`)
const adminRows = await db.query(`select profile_id, shop_group_id from public.profile_shop_groups order by profile_id, shop_group_id`)
assert.equal(adminRows.rows.length, 3, '管理员可见全部账号分组关联')

await setUser(ids.finance)
const financeRows = await db.query(`select profile_id from public.profile_shop_groups`)
assert.equal(financeRows.rows.length, 3, '财务可见全部账号分组关联')

await setUser(ids.salesC)
const otherRows = await db.query(`select profile_id from public.profile_shop_groups`)
assert.equal(otherRows.rows.length, 0, '其他业务员不可见他人分组关联')

// 当前账号自己的分组读取
await setUser(ids.salesA)
const myGroupsA = await db.query(`select shop_group_id, shop_group_name from public.get_my_profile_shop_groups() order by shop_group_id`)
assert.deepEqual(
  myGroupsA.rows.map((row) => [row.shop_group_id, row.shop_group_name]),
  [
    [ids.group1, '1688'],
    [ids.group2, '外贸'],
  ],
  '业务员读取自己的店铺分组',
)
await setUser(ids.salesB)
const myGroupsB = await db.query(`select shop_group_name from public.get_my_profile_shop_groups()`)
assert.deepEqual(myGroupsB.rows.map((row) => row.shop_group_name), ['1688'])
await setUser(ids.salesPending)
const pendingGroups = await db.query(`select shop_group_name from public.get_my_profile_shop_groups()`)
assert.equal(pendingGroups.rows.length, 0, '待审账号不返回分组')

// 管理员替换与清空
await setUser(ids.admin)
await db.query(`select public.admin_set_profile_shop_groups('${ids.salesB}'::uuid, array['${ids.group3}']::uuid[])`)
const replacedB = await db.query(`select shop_group_id from public.profile_shop_groups where profile_id = '${ids.salesB}'`)
assert.deepEqual(replacedB.rows.map((row) => row.shop_group_id), [ids.group3], '替换会覆盖旧分组')
await db.query(`select public.admin_set_profile_shop_groups('${ids.salesB}'::uuid, array[]::uuid[])`)
const clearedB = await db.query(`select shop_group_id from public.profile_shop_groups where profile_id = '${ids.salesB}'`)
assert.equal(clearedB.rows.length, 0, '空数组可清空分组')
// 恢复 salesB 为 group1 供后续团队过滤测试
await db.query(`select public.admin_set_profile_shop_groups('${ids.salesB}'::uuid, array['${ids.group1}']::uuid[])`)

// 分组删除级联清理关联（不删除已有订单，因为 orders 用例先跑完）
// 先做月度业绩分组过滤测试

await setUser(ids.admin)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql())).rows),
  [
    ['2026-11', 'USD', 1, 100],
    ['2026-12', 'CNY', 4, 2699],
    ['2026-12', 'USD', 2, 250],
  ],
  '管理员未传分组时保持全部口径（含未分组订单、排除作废）',
)
assert.deepEqual(
  monthlyShape(
    (
      await db.query(
        monthlySql(`, p_shop_group_ids => array['${ids.group1}']::uuid[]`),
      )
    ).rows,
  ),
  [['2026-12', 'CNY', 2, 1999], ['2026-12', 'USD', 1, 200]],
  '管理员按单个分组过滤，排除未分组与作废订单',
)
assert.deepEqual(
  monthlyShape(
    (
      await db.query(
        monthlySql(`, p_shop_group_ids => array['${ids.group1}', '${ids.group2}']::uuid[]`),
      )
    ).rows,
  ),
  [
    ['2026-11', 'USD', 1, 100],
    ['2026-12', 'CNY', 3, 2399],
    ['2026-12', 'USD', 1, 200],
  ],
  '管理员多选分组取并集并排除未分组订单',
)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql(`, p_shop_group_ids => array[]::uuid[]`))).rows),
  monthlyShape((await db.query(monthlySql())).rows),
  '空分组数组与未传分组行为一致',
)

await setUser(ids.finance)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql())).rows),
  [
    ['2026-11', 'USD', 1, 100],
    ['2026-12', 'CNY', 4, 2699],
    ['2026-12', 'USD', 2, 250],
  ],
  '财务可见全部订单',
)

// 业务员：仅本人，且受本人分配的分组过滤
await setUser(ids.salesA)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql())).rows),
  [
    ['2026-11', 'USD', 1, 100],
    ['2026-12', 'CNY', 3, 1700],
  ],
  '业务员未传分组仅看本人全部订单',
)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql(`, p_shop_group_ids => array['${ids.group1}', '${ids.group2}']::uuid[]`))).rows),
  [
    ['2026-11', 'USD', 1, 100],
    ['2026-12', 'CNY', 2, 1400],
  ],
  '业务员多选分组仅汇总本人订单，排除未分组订单',
)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql(`, p_shop_group_ids => array['${ids.group1}']::uuid[]`))).rows),
  [['2026-12', 'CNY', 1, 1000]],
  '业务员单分组过滤',
)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql(`, p_salesperson_ids => array['${ids.salesB}']::uuid[]`))).rows),
  [],
  '业务员不能通过参数查看他人订单',
)

// 业务主管：本人及递归下属，且按分组过滤（排除团队外业务丙）
await setUser(ids.supervisor)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql())).rows),
  [
    ['2026-11', 'USD', 1, 100],
    ['2026-12', 'CNY', 3, 1700],
    ['2026-12', 'USD', 2, 250],
  ],
  '业务主管可见本人及下属全部订单，不可见团队外业务员',
)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql(`, p_shop_group_ids => array['${ids.group1}']::uuid[]`))).rows),
  [['2026-12', 'CNY', 1, 1000], ['2026-12', 'USD', 1, 200]],
  '主管单分组过滤仅统计团队内订单，排除团队外同分组订单',
)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql(`, p_shop_group_ids => array['${ids.group1}', '${ids.group2}']::uuid[]`))).rows),
  [
    ['2026-11', 'USD', 1, 100],
    ['2026-12', 'CNY', 2, 1400],
    ['2026-12', 'USD', 1, 200],
  ],
  '主管多选分组取并集，仍限定团队范围',
)
assert.deepEqual(
  monthlyShape((await db.query(monthlySql(`, p_shop_group_ids => array['${ids.group3}']::uuid[]`))).rows),
  [['2026-12', 'USD', 1, 50]],
  '主管团队内其他部门订单按分组可见',
)

// 待审账号
await setUser(ids.salesPending)
assert.equal((await db.query(monthlySql())).rows.length, 0, '待审用户不可见任何业绩')

// 删除分组时级联清理账号关联
await asSuper()
await db.query(`insert into public.finance_daily_order_shop_groups (id, name, created_by) values ('${ids.group4}', '临时分组', '${ids.admin}')`)
await setUser(ids.admin)
await db.query(`select public.admin_set_profile_shop_groups('${ids.salesC}'::uuid, array['${ids.group4}']::uuid[])`)
assert.equal(
  (await db.query(`select count(*)::int as count from public.profile_shop_groups where shop_group_id = '${ids.group4}'`)).rows[0].count,
  1,
)
await asSuper()
await db.query(`delete from public.finance_daily_order_shop_groups where id = '${ids.group4}'`)
const cascadeRows = await db.query(`select count(*)::int as count from public.profile_shop_groups where shop_group_id = '${ids.group4}'`)
assert.equal(cascadeRows.rows[0].count, 0, '删除店铺分组后账号关联自动清理')

// 返回值列与函数签名保持
const result = await db.query(`
  select pg_get_function_result(oid) as result
  from pg_proc
  where proname = 'get_business_performance_monthly_currency'
`)
assert.equal(result.rows.length, 1, '仅保留 4 参数版本，避免重载歧义')
assert.match(result.rows[0].result, /month_key/)
assert.match(result.rows[0].result, /currency/)
assert.match(result.rows[0].result, /order_count/)
assert.match(result.rows[0].result, /total_amount/)

await db.close()
console.log('ALL PASS 0201_profile_shop_groups')
