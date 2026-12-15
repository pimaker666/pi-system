-- 0199 利润核算：产品提成按实际归属人拆分（业务员实得 / 主管分成）
--
-- 背景：0196 已按提成结清快照计算产品提成，但利润明细仍把整笔产品提成记在订单业务员
-- 名下。业务员提成设置为主管 split 分成（如陈泽彬 → 陈宇恒 100%）时，业务员实得为 0，
-- 提成实际由主管取得，利润页按业务员展示时需按实际归属人拆分，同时整体产品提成成本与
-- 订单利润口径保持不变。
-- 说明：
--   1. 仅对已确认结清且 commission_amount_snapshot 非空的商品行拆分；金额按订单结清
--      汇率折算为人民币。
--   2. supervisor_mode = 'split' 且存在 supervisor_id、supervisor_amount > 0 时：
--      主管分成 = min(快照金额, supervisor_amount) × 汇率；业务员实得 = 快照金额 × 汇率 − 主管分成。
--   3. 其他行（无主管分成 / extra 模式 / 历史空快照行）不拆分：前端按整笔产品提成归业务员。
--   4. 该函数只补充归属拆分，不改变 get_business_order_profit_rows_filtered 的总额与利润。
-- 迁移幂等，可重复执行。

begin;

create or replace function public.get_business_order_profit_commission_attributions(
  p_item_ids uuid[]
)
returns table (
  item_id uuid,
  salesperson_commission_amount numeric,
  supervisor_commission_name text,
  supervisor_commission_amount numeric
)
language sql
security definer
set search_path = public
stable
as $$
  with base as (
    select
      c.business_order_item_id as item_id,
      c.commission_amount_snapshot,
      c.supervisor_id,
      c.supervisor_mode,
      c.supervisor_amount,
      case
        when o.currency = 'USD' then fc.settlement_exchange_rate_to_cny
        else 1
      end as fx,
      coalesce(
        nullif(btrim(sup.chinese_name), ''),
        nullif(btrim(sup.full_name), ''),
        sup.email,
        '—'
      ) as supervisor_name
    from public.finance_business_order_item_commission_clearances c
    join public.business_order_items i on i.id = c.business_order_item_id
    join public.business_orders o on o.id = i.order_id
    left join public.finance_business_order_commissions fc on fc.business_order_id = o.id
    left join public.profiles sup on sup.id = c.supervisor_id
    where c.status = 'confirmed'
      and c.commission_amount_snapshot is not null
      and c.business_order_item_id = any (coalesce(p_item_ids, array[]::uuid[]))
      and public.is_finance_or_admin()
      and (o.currency <> 'USD' or coalesce(fc.settlement_exchange_rate_to_cny, 0) > 0)
  ), shares as (
    select
      b.item_id,
      b.commission_amount_snapshot * b.fx as total_cny,
      case
        when b.supervisor_mode = 'split'
          and b.supervisor_id is not null
          and coalesce(b.supervisor_amount, 0) > 0
          then least(
            b.commission_amount_snapshot * b.fx,
            greatest(b.supervisor_amount, 0) * b.fx
          )
        else 0
      end as supervisor_share,
      b.supervisor_name
    from base b
  )
  select
    s.item_id,
    s.total_cny - s.supervisor_share as salesperson_commission_amount,
    case when s.supervisor_share > 0 then s.supervisor_name else null end
      as supervisor_commission_name,
    s.supervisor_share as supervisor_commission_amount
  from shares s;
$$;

revoke all on function public.get_business_order_profit_commission_attributions(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.get_business_order_profit_commission_attributions(uuid[])
  to authenticated, service_role;

commit;
