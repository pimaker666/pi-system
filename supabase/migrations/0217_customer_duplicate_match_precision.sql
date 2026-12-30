-- Full contacts are strong evidence; an exact name in the same country requires review before creating.
begin;

create or replace function public.customer_duplicate_phone_key(p_phone text)
returns text
language sql immutable
set search_path = public, pg_temp
as $$
  select case when public.customer_phone_is_valid(p_phone)
    then ltrim(public.normalize_customer_phone(p_phone), '+') end
$$;

create or replace function public.customer_duplicate_email_key(p_email text)
returns text
language sql immutable
set search_path = public, pg_temp
as $$
  select case when public.customer_email_is_valid(p_email)
    then public.normalize_customer_email(p_email) end
$$;

create or replace function public.check_customer_duplicates_v2(
  p_name text,
  p_email text,
  p_phone text,
  p_country text,
  p_exclude_id uuid
)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_temp
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.profiles%rowtype;
  v_name text := lower(btrim(regexp_replace(coalesce(p_name, ''), '[[:space:]]+', ' ', 'g')));
  v_country text := lower(btrim(regexp_replace(coalesce(p_country, ''), '[[:space:]]+', ' ', 'g')));
  v_email text := public.customer_duplicate_email_key(p_email);
  v_phone text := public.customer_duplicate_phone_key(p_phone);
  v_result jsonb;
begin
  if v_uid is null then raise exception 'Approved account required'; end if;
  select * into v_actor from public.profiles p where p.id = v_uid;
  if not found or v_actor.status::text <> 'approved' then raise exception 'Approved account required'; end if;
  if v_name = '' and v_email is null and v_phone is null then return '[]'::jsonb; end if;

  select coalesce(jsonb_agg(item order by contact_score desc, name_country_match desc, name_match desc, created_at desc, id), '[]'::jsonb)
  into v_result
  from (
    select c.id, c.created_at, c.name_match, c.name_country_match,
      (c.email_match::int + c.phone_match::int) as contact_score,
      jsonb_build_object(
        'id', c.id, 'name', c.name, 'company', c.company, 'country', c.country,
        'email', case
          when vis.can_see then c.email
          when nullif(btrim(coalesce(c.email, '')), '') is null then null
          when position('@' in c.email) > 1 then left(c.email, 1) || '***' || substring(c.email from position('@' in c.email))
          else '***' end,
        'phone', case
          when vis.can_see then c.phone
          when nullif(btrim(coalesce(c.phone, '')), '') is null then null
          when char_length(regexp_replace(c.phone, '[^0-9]', '', 'g')) >= 4 then '***' || right(regexp_replace(c.phone, '[^0-9]', '', 'g'), 4)
          else '***' end,
        'pool_status', c.pool_status, 'owner_id', c.created_by,
        'owner_name', public.profile_display_name(c.created_by),
        'released_from_name', c.public_released_from_name, 'created_at', c.created_at,
        'match_types', to_jsonb(array_remove(array[
          case when c.name_country_match then 'name_country' when c.name_match then 'name' end,
          case when c.email_match then 'email' end,
          case when c.phone_match then 'phone' end
        ]::text[], null)),
        'can_view_contact', vis.can_see, 'can_claim', c.pool_status = 'public',
        'is_owner', c.created_by = v_uid, 'is_collaborator', c.is_collab
      ) as item
    from (
      select c0.*,
        (v_name <> '' and (
          n.full_name = v_name
          or (v_name ~ '^[a-z]{1,3}$' and v_name = any(regexp_split_to_array(n.full_name, '[[:space:][:punct:]]+')))
        )) as name_match,
        (v_name <> '' and v_country <> '' and n.full_name = v_name and n.country = v_country) as name_country_match,
        case when v_email is null then false else coalesce(v_email = public.customer_duplicate_email_key(c0.email), false) end as email_match,
        case when v_phone is null then false else coalesce(v_phone = public.customer_duplicate_phone_key(c0.phone), false) end as phone_match,
        exists (select 1 from public.customer_collaborators cc where cc.customer_id = c0.id and cc.user_id = v_uid) as is_collab
      from public.customers c0
      cross join lateral (select
        lower(btrim(regexp_replace(coalesce(c0.name, ''), '[[:space:]]+', ' ', 'g'))) as full_name,
        lower(btrim(regexp_replace(coalesce(c0.country, ''), '[[:space:]]+', ' ', 'g'))) as country
      ) n
      where c0.deleted_at is null
        and c0.merged_into_id is null
        and (p_exclude_id is null or c0.id <> p_exclude_id)
    ) c
    cross join lateral (select (
      c.pool_status = 'public' or c.created_by = v_uid or v_actor.role::text = 'admin'
      or public.is_my_subordinate(c.created_by) or c.is_collab
    ) as can_see) vis
    where c.email_match or c.phone_match or c.name_match
    order by contact_score desc, c.name_country_match desc, c.name_match desc, c.created_at desc, c.id
    limit 20
  ) ranked;
  return v_result;
end;
$$;

-- Existing callers without country still get contact matches and name hints.
create or replace function public.check_customer_duplicates(
  p_name text default '', p_email text default '', p_phone text default '', p_exclude_id uuid default null
)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $$
  select public.check_customer_duplicates_v2(p_name, p_email, p_phone, null, p_exclude_id)
$$;

-- Rebuild new request snapshots from server evidence. Validate explicit joins again
-- on decision (including existing pending requests) and when retry goes to approved.
create or replace function public.guard_customer_duplicate_approval_evidence()
returns trigger
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  v_matches jsonb;
  v_target_id uuid;
  v_target public.customers%rowtype;
  v_email text;
  v_phone text;
begin
  if new.action_key not in ('customer.create_duplicate', 'customer.join_collaborator') then return new; end if;

  if tg_op = 'INSERT' then
    if new.action_key = 'customer.create_duplicate' then
      v_matches := public.check_customer_duplicates_v2(
        new.payload->>'name', new.payload->>'email', new.payload->>'phone', new.payload->>'country', null
      );
      if not exists (
        select 1 from jsonb_array_elements(v_matches) m
        where (m->'match_types') ?| array['phone', 'email', 'name_country']
      ) then raise exception '没有同国同名或完整电话、邮箱相同的客户，无需提交重复客户审批'; end if;

      new.payload := jsonb_set(new.payload, '{duplicate_matches}', (
        select coalesce(jsonb_agg(jsonb_build_object(
          'id', m->'id', 'name', m->'name', 'pool_status', m->'pool_status', 'match_types', m->'match_types'
        ) order by ordinality), '[]'::jsonb)
        from jsonb_array_elements(v_matches) with ordinality as x(m, ordinality)
      ));
      return new;
    end if;
    v_target_id := new.entity_id;
    select * into v_target from public.customers c where c.id = v_target_id;
  else
    if new.status not in ('pending', 'approved') or (
      new.status is not distinct from old.status
      and new.decision_payload is not distinct from old.decision_payload
      and new.current_step is not distinct from old.current_step
    ) then return new; end if;

    if new.action_key = 'customer.create_duplicate' then
      if lower(coalesce(new.decision_payload->>'mode', '')) <> 'join' then return new; end if;
      v_target_id := nullif(btrim(new.decision_payload->>'target_customer_id'), '')::uuid;
      if v_target_id is null then raise exception '通过并加入共同跟进时必须选择目标客户'; end if;
      if not exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(new.payload->'duplicate_matches') = 'array'
          then new.payload->'duplicate_matches' else '[]'::jsonb end) m
        where m->>'id' = v_target_id::text and m->>'pool_status' = 'private'
          and (m->'match_types') ?| array['phone', 'email']
      ) then raise exception '所选客户不是该申请的联系方式强匹配目标'; end if;
    else
      v_target_id := new.entity_id;
    end if;

    -- Keep the target's pool and contact values stable through approval_apply.
    select * into v_target from public.customers c where c.id = v_target_id for update;
  end if;

  if not found or v_target.deleted_at is not null or v_target.merged_into_id is not null
     or v_target.pool_status is distinct from 'private' then
    raise exception '目标客户不存在、已合并或已进入公海';
  end if;
  v_email := public.customer_duplicate_email_key(new.payload->>'email');
  v_phone := public.customer_duplicate_phone_key(new.payload->>'phone');
  if not coalesce(v_email = public.customer_duplicate_email_key(v_target.email), false)
     and not coalesce(v_phone = public.customer_duplicate_phone_key(v_target.phone), false) then
    raise exception '目标客户的完整电话或邮箱不一致，不能加入共同跟进';
  end if;
  return new;
end;
$$;

revoke all on function public.customer_duplicate_phone_key(text) from public, anon, authenticated, service_role;
revoke all on function public.customer_duplicate_email_key(text) from public, anon, authenticated, service_role;
revoke all on function public.guard_customer_duplicate_approval_evidence() from public, anon, authenticated, service_role;
revoke all on function public.check_customer_duplicates(text, text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.check_customer_duplicates(text, text, text, uuid) to authenticated;
revoke all on function public.check_customer_duplicates_v2(text, text, text, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.check_customer_duplicates_v2(text, text, text, text, uuid) to authenticated;

drop trigger if exists trg_customer_duplicate_approval_evidence on public.approval_requests;
create trigger trg_customer_duplicate_approval_evidence
before insert or update of status, current_step, decision_payload on public.approval_requests
for each row execute function public.guard_customer_duplicate_approval_evidence();

commit;
