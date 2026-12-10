-- 0176 结清冻结运费提成 + 主管读取下属提成方式
-- 1) 0070 的结清表此前只快照产品提成与主管分成，运费提成仍按当前设置实时重算。
--    业务员级「不提成 / 固定提点」上线后，调整设置会倒改已结清历史月份的运费提成。
--    这里补一列运费提点快照，提交结清时写入；历史空值保持旧口径（按店铺/分组重算）。
-- 2) 主管在已结清归档里可以查看下属订单，但原 RLS 只允许财务/管理员或本人读取提成方式，
--    导致下属的「不提成 / 固定提点」在主管视图里被静默忽略。补一条只读策略。

begin;

alter table public.finance_business_order_item_commission_clearances
  add column if not exists freight_commission_rate_snapshot numeric(7, 4) null;

comment on column public.finance_business_order_item_commission_clearances.freight_commission_rate_snapshot is
  '提交结清时的运费提点快照（百分数）；仅订单首行明细写入，历史记录为 null 时按旧口径实时重算。';

drop policy if exists "salesperson_commission_settings_supervisor"
  on public.finance_salesperson_commission_settings;
create policy "salesperson_commission_settings_supervisor"
  on public.finance_salesperson_commission_settings
  for select to authenticated
  using (public.is_my_subordinate(salesperson_id));

commit;

notify pgrst, 'reload schema';
