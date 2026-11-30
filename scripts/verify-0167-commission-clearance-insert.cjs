const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { PGlite } = require('@electric-sql/pglite')

const FINANCE = '11111111-1111-4111-8111-111111111111'
const OTHER_FINANCE = '22222222-2222-4222-8222-222222222222'
const SALES = '33333333-3333-4333-8333-333333333333'
const ITEM = '44444444-4444-4444-8444-444444444444'
const VOIDED_ITEM = '55555555-5555-4555-8555-555555555555'
const ORDER = '66666666-6666-4666-8666-666666666666'
const VOIDED_ORDER = '77777777-7777-4777-8777-777777777777'

async function asUser(db, uid, fn) {
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${uid}';`)
  try {
    return await fn()
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub;')
  }
}

async function main() {
  const db = new PGlite()
  await db.exec(`
    create schema auth;
    create role anon;
    create role authenticated;
    create role service_role;
    grant usage on schema public to anon, authenticated, service_role;

    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant execute on function auth.uid() to authenticated, anon;

    create table public.profiles (id uuid primary key, role text not null, status text not null);
    insert into public.profiles (id, role, status) values
      ('${FINANCE}', 'finance', 'approved'),
      ('${OTHER_FINANCE}', 'finance', 'approved'),
      ('${SALES}', 'sales', 'approved');

    create function public.is_finance_or_admin() returns boolean
      language sql stable security definer set search_path = public as $$
      select exists (
        select 1 from public.profiles
        where id = auth.uid() and status = 'approved' and role in ('admin', 'finance')
      ) $$;
    grant execute on function public.is_finance_or_admin() to authenticated, anon;

    create function public.touch_updated_at() returns trigger language plpgsql as $$
    begin new.updated_at = now(); return new; end $$;

    create type public.business_order_status as enum (
      'draft', 'submitted', 'rejected', 'approved', 'completed'
    );
    create table public.business_orders (
      id uuid primary key,
      status public.business_order_status not null,
      voided_at timestamptz,
      salesperson_id uuid
    );
    create table public.business_order_items (id uuid primary key, order_id uuid not null);
    grant select on public.business_orders, public.business_order_items to authenticated;

    create function public.can_view_business_order(p_order_id uuid) returns boolean
      language sql stable as $$ select true $$;
    grant execute on function public.can_view_business_order(uuid) to authenticated, anon;

    insert into public.business_orders (id, status, voided_at) values
      ('${ORDER}', 'approved', null),
      ('${VOIDED_ORDER}', 'approved', now());
    insert into public.business_order_items (id, order_id) values
      ('${ITEM}', '${ORDER}'),
      ('${VOIDED_ITEM}', '${VOIDED_ORDER}');
  `)

  const base = fs.readFileSync(
    path.join(__dirname, '../supabase/migrations/0070_business_commission_clearance.sql'),
    'utf8',
  )
  const fix = fs.readFileSync(
    path.join(__dirname, '../supabase/migrations/0167_commission_clearance_direct_confirm_policy.sql'),
    'utf8',
  )
  await db.exec(base)

  const insertRow = (itemId, status, submittedBy, confirmedBy) => `
    insert into public.finance_business_order_item_commission_clearances
      (business_order_item_id, period, status, submitted_by, submitted_at, confirmed_by, confirmed_at)
    values (
      '${itemId}',
      date_trunc('month', current_date)::date,
      '${status}',
      '${submittedBy}',
      now(),
      ${confirmedBy ? `'${confirmedBy}'` : 'null'},
      ${status === 'confirmed' ? 'now()' : 'null'}
    )`

  // 基线：0070 策略下财务提交 pending 可以，直接结清写入 confirmed 被 RLS 拒绝。
  await asUser(db, FINANCE, async () => {
    await db.exec(insertRow(ITEM, 'pending', FINANCE, null))
    await assert.rejects(
      () => db.exec(insertRow(VOIDED_ITEM, 'confirmed', FINANCE, FINANCE)),
      /row-level security policy/,
      '0070 策略应拒绝 confirmed 插入（这里同时是作废订单，先证明策略整体拦截）',
    )
  })
  await db.exec(
    `delete from public.finance_business_order_item_commission_clearances
      where business_order_item_id = '${ITEM}'`,
  )

  // 应用 0167，并重复执行验证幂等。
  await db.exec(fix)
  await db.exec(fix)

  // 财务「直接结清」首次插入 confirmed 应成功。
  await asUser(db, FINANCE, async () => {
    await db.exec(insertRow(ITEM, 'confirmed', FINANCE, FINANCE))
  })
  let row = await db.query(
    `select status, confirmed_by::text, confirmed_at is not null as has_confirmed_at
       from public.finance_business_order_item_commission_clearances
      where business_order_item_id = '${ITEM}'`,
  )
  assert.equal(row.rows[0].status, 'confirmed')
  assert.equal(row.rows[0].confirmed_by, FINANCE)
  assert.equal(row.rows[0].has_confirmed_at, true)

  await db.exec(
    `delete from public.finance_business_order_item_commission_clearances
      where business_order_item_id = '${ITEM}'`,
  )

  // 财务提交 pending（交给业务确认）仍然可用。
  await asUser(db, FINANCE, async () => {
    await db.exec(insertRow(ITEM, 'pending', FINANCE, null))
  })
  await db.exec(
    `delete from public.finance_business_order_item_commission_clearances
      where business_order_item_id = '${ITEM}'`,
  )

  // 确认人必须是本人。
  await asUser(db, FINANCE, async () => {
    await assert.rejects(
      () => db.exec(insertRow(ITEM, 'confirmed', FINANCE, OTHER_FINANCE)),
      /row-level security policy/,
      'confirmed 的 confirmed_by 必须是提交人本人',
    )
  })

  // 不能代替别人提交。
  await asUser(db, FINANCE, async () => {
    await assert.rejects(
      () => db.exec(insertRow(ITEM, 'pending', OTHER_FINANCE, null)),
      /row-level security policy/,
      'submitted_by 必须是当前登录用户',
    )
  })

  // 作废订单不可结清。
  await asUser(db, FINANCE, async () => {
    await assert.rejects(
      () => db.exec(insertRow(VOIDED_ITEM, 'confirmed', FINANCE, FINANCE)),
      /row-level security policy/,
      '作废订单不可提交结清',
    )
  })

  // 业务员不能插入结清行。
  await asUser(db, SALES, async () => {
    await assert.rejects(
      () => db.exec(insertRow(ITEM, 'pending', SALES, null)),
      /row-level security policy/,
      '业务员不能插入结清行',
    )
  })

  const count = await db.query(
    'select count(*)::int as n from public.finance_business_order_item_commission_clearances',
  )
  assert.equal(count.rows[0].n, 0, '被拒绝的插入不应留下任何行')

  console.log('0167 commission clearance insert policy: OK')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
