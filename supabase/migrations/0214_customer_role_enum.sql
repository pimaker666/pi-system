-- 0214: 新增外部客户角色
-- 枚举值单独一次迁移添加，后续迁移才可在策略/函数里安全使用该字面量。
-- 外部客户只能通过 /portal 专用入口访问，不进入内部 RLS 体系。

begin;

alter type public.user_role add value if not exists 'customer';

commit;
