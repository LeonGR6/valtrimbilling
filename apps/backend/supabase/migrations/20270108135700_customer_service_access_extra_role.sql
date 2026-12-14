-- Customer Service access also comes from an extra role (14 Dec 2026). Since 20270106200000 a user
-- may work as other roles besides the main one (app_users.extra_roles), and Users already offers
-- CUSTOMER_SERVICE among them. The shared rule of 20270108131800 read only the main role, so that
-- extra role gave nothing: it now counts the same as the main role. The personal access of a
-- Scheduling user is unchanged.
-- It also checks that no Customer Service function or policy still lets SCHEDULING in by itself
-- (Leon's later migrations were written for ADMIN / SCHEDULING and are adapted in this branch,
-- including 20270108134900, 135300 and 135400 from his 14 Dec work; this check runs after them).

begin;

set local search_path = '';

create or replace function private.user_has_customer_service_access(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from valtrim.app_users app_user
    where app_user.id = p_user_id
      and app_user.is_active
      and (
        app_user.role::text in ('ADMIN', 'CUSTOMER_SERVICE')
        or 'CUSTOMER_SERVICE' = any (app_user.extra_roles::text[])
        or (app_user.role::text = 'SCHEDULING' and app_user.customer_service_access)
      )
  );
$$;

revoke all on function private.user_has_customer_service_access(uuid)
  from public, anon, authenticated;

comment on column valtrim.app_users.customer_service_access is
  'Personal Customer Service access given by an ADMIN. Counts only while the role is SCHEDULING. '
  'An extra CUSTOMER_SERVICE role gives the same access.';

do $verify$
declare
  v_found text;
begin
  select string_agg(procedure.oid::regprocedure::text, ', ')
  into v_found
  from pg_catalog.pg_proc procedure
  join pg_catalog.pg_namespace namespace on namespace.oid = procedure.pronamespace
  where namespace.nspname in ('valtrim', 'private')
    and procedure.proname like '%customer_service%'
    and (
      procedure.prosrc like '%(''ADMIN'', ''SCHEDULING'')%'
      or procedure.prosrc like '%has_app_role(''ADMIN'', ''SCHEDULING''%'
    );
  if v_found is not null then
    raise exception 'Customer Service functions still let SCHEDULING in by role: %', v_found;
  end if;

  select string_agg(policy.tablename || '.' || policy.policyname, ', ')
  into v_found
  from pg_catalog.pg_policies policy
  where policy.schemaname = 'valtrim'
    and (policy.tablename like 'service\_%' or policy.tablename in ('builder_aliases', 'job_community_aliases'))
    and (
      coalesce(policy.qual, '') like '%''SCHEDULING''%'
      or coalesce(policy.with_check, '') like '%''SCHEDULING''%'
    );
  if v_found is not null then
    raise exception 'Customer Service policies still let SCHEDULING in by role: %', v_found;
  end if;
end;
$verify$;

notify pgrst, 'reload schema';

commit;
