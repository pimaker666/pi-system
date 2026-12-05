-- 0168_attendance_push.sql
-- 考勤表按月推送到员工后台：
--   1. attendance_sheets 增加 pushed_at / pushed_by：null=未推送（员工不可见），非空=已推送时间。
--   2. 员工端只可见已推送月份的考勤表、花名册与本人考勤格；财务/管理员始终可见全部。
--   3. 仅财务/管理员可推送；重复推送只更新时间，不需要员工确认。
--   4. 存量考勤表按原更新时间视为已推送，避免上线后员工历史月份突然消失。

begin;

-- 首次执行时补列并回填存量；重复执行时不再改动已有推送状态。
do $$
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'attendance_sheets'
      and column_name = 'pushed_at'
  ) then
    alter table public.attendance_sheets add column pushed_at timestamptz;
    alter table public.attendance_sheets add column pushed_by uuid references public.profiles(id) on delete set null;

    -- 回填是纯数据搬运，停用行触发器（迁移以 supabase_admin 执行，无 JWT）。
    set local session_replication_role = 'replica';
    update public.attendance_sheets
       set pushed_at = updated_at,
           pushed_by = created_by
     where pushed_at is null;
    set local session_replication_role = 'origin';
  end if;
end $$;

alter table public.attendance_sheets
  add column if not exists pushed_by uuid references public.profiles(id) on delete set null;

comment on column public.attendance_sheets.pushed_at is '考勤推送时间；null=员工端不可见，非空=已推送到员工后台';
comment on column public.attendance_sheets.pushed_by is '最近一次推送操作人';

-- 员工端只可见已推送月份；财务/管理员仍可见全部（包括未推送草稿）。
drop policy if exists "attendance_sheets_select" on public.attendance_sheets;
create policy "attendance_sheets_select" on public.attendance_sheets
  for select to authenticated
  using (public.is_finance_or_admin() or pushed_at is not null);

drop policy if exists "attendance_members_select" on public.attendance_members;
create policy "attendance_members_select" on public.attendance_members
  for select to authenticated
  using (
    public.is_finance_or_admin()
    or exists (
      select 1
      from public.attendance_sheets s
      where s.id = attendance_members.sheet_id
        and s.pushed_at is not null
    )
  );

drop policy if exists "attendance_entries_select" on public.attendance_entries;
create policy "attendance_entries_select" on public.attendance_entries
  for select to authenticated
  using (
    public.is_finance_or_admin()
    or (
      profile_id = auth.uid()
      and exists (
        select 1
        from public.attendance_sheets s
        where s.id = attendance_entries.sheet_id
          and s.pushed_at is not null
      )
    )
  );

commit;
