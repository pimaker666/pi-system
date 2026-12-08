-- 0170: 运营提成按产品行手动提点（订单 × 运营人 × 产品行）
--
-- 口径：
--   产品行合并展示时一行可能对应多个 business_order_items，界面保存的提点
--   会同时写入这些明细行；加载时仅当该行下所有明细的提点一致才视为手动提点，
--   否则回落到订单统一提点 / 归属规则，避免合并关系变化后误用旧值。
--   提成金额 = 产品实收 × 该行提点% × 份额%，由服务端统一重算。
--   已提交（pending）或已确认（confirmed）结清后锁定，需先撤回结清才能修改。

begin;

create table if not exists public.finance_business_order_operator_commission_item_rates (
  business_order_id uuid not null references public.business_orders(id) on delete cascade,
  operator_id uuid not null references public.profiles(id) on delete cascade,
  business_order_item_id uuid not null references public.business_order_items(id) on delete cascade,
  product_commission_rate numeric(7, 4) not null,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (business_order_item_id, operator_id),
  constraint bo_operator_item_rate_valid
    check (product_commission_rate >= 0 and product_commission_rate <= 100)
);

comment on table public.finance_business_order_operator_commission_item_rates is
  '运营提成产品行手动提点。按订单 × 运营人 × 产品明细行覆盖提点；结清提交后锁定。';

create index if not exists idx_finance_bo_operator_item_rate_order_operator
  on public.finance_business_order_operator_commission_item_rates (business_order_id, operator_id);

create index if not exists idx_finance_bo_operator_item_rate_operator
  on public.finance_business_order_operator_commission_item_rates (operator_id);

-- ---------------------------------------------------------------------------
-- 结清锁定：复用订单级手动调整的守卫函数（同样识别 business_order_id / operator_id）
-- ---------------------------------------------------------------------------
drop trigger if exists trg_finance_bo_operator_item_rate_lock
  on public.finance_business_order_operator_commission_item_rates;
create trigger trg_finance_bo_operator_item_rate_lock
  before insert or update or delete on public.finance_business_order_operator_commission_item_rates
  for each row execute function public.operator_commission_override_lock_guard();

drop trigger if exists trg_finance_bo_operator_item_rate_touch
  on public.finance_business_order_operator_commission_item_rates;
create trigger trg_finance_bo_operator_item_rate_touch
  before update on public.finance_business_order_operator_commission_item_rates
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
alter table public.finance_business_order_operator_commission_item_rates
  enable row level security;

revoke all on table public.finance_business_order_operator_commission_item_rates
  from public, anon, authenticated, service_role;
grant select, insert, update, delete
  on table public.finance_business_order_operator_commission_item_rates
  to authenticated, service_role;

drop policy if exists "operator_commission_item_rates_select"
  on public.finance_business_order_operator_commission_item_rates;
create policy "operator_commission_item_rates_select"
  on public.finance_business_order_operator_commission_item_rates
  for select to authenticated
  using (
    public.can_view_business_order(business_order_id)
    or operator_id = (select auth.uid())
  );

drop policy if exists "operator_commission_item_rates_write"
  on public.finance_business_order_operator_commission_item_rates;
create policy "operator_commission_item_rates_write"
  on public.finance_business_order_operator_commission_item_rates
  for all to authenticated
  using (public.is_finance_or_admin())
  with check (public.is_finance_or_admin());

commit;
