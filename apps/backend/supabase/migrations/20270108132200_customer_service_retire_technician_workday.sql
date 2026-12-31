-- Decision D7 (26 Nov 2026, plan v2 step 4.2): the planner never used a workday per
-- technician; every technician works the general Customer Service workday (7:00 AM to
-- 3:30 PM, in the code and in service_scheduling_settings). The field leaves People ->
-- Technicians and the database. It can be added back if a real case appears.
--
-- service_technician_profiles only held that workday (plus audit columns: the start
-- coordinates were retired in 20261105220000), so the table goes too. On 30 Nov 2026 its
-- 2 rows both had 07:00-15:30, the general workday. The roster view and the technician
-- RPCs are recreated without it; is_operational was is_active plus a workday, so it goes
-- and is_active stays.
begin;

drop view valtrim.service_technician_roster;

drop function valtrim.create_service_technician(text, text, text, time, time);
drop function private.create_service_technician_internal(text, text, text, time, time);
drop function valtrim.update_service_technician(bigint, text, text, text, boolean, time, time);
drop function private.update_service_technician_internal(bigint, text, text, text, boolean, time, time);

drop table valtrim.service_technician_profiles;

create view valtrim.service_technician_roster
with (security_invoker = true)
as
select
  person.id,
  person.name,
  person.email,
  person.phone,
  person.is_active
from valtrim.people person
join valtrim.person_roles person_role
  on person_role.person_id = person.id
 and person_role.role = 'SERVICE_TECHNICIAN';

revoke all on valtrim.service_technician_roster
  from public, anon, authenticated;
grant select on valtrim.service_technician_roster to authenticated;

create function private.create_service_technician_internal(
  p_name text,
  p_email text,
  p_phone text
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := private.require_customer_service_actor();
  v_technician_id bigint;
begin
  if nullif(btrim(p_name), '') is null then
    raise exception 'Technician name is required' using errcode = '22023';
  end if;

  insert into valtrim.people (
    name, email, phone, is_active, created_by, updated_by
  ) values (
    btrim(p_name),
    nullif(lower(btrim(p_email)), ''),
    nullif(btrim(p_phone), ''),
    true,
    v_actor_id,
    v_actor_id
  ) returning id into v_technician_id;

  insert into valtrim.person_roles (person_id, role)
  values (v_technician_id, 'SERVICE_TECHNICIAN');

  return v_technician_id;
end;
$$;

create function private.update_service_technician_internal(
  p_technician_id bigint,
  p_name text,
  p_email text,
  p_phone text,
  p_is_active boolean
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := private.require_customer_service_actor();
begin
  if nullif(btrim(p_name), '') is null then
    raise exception 'Technician name is required' using errcode = '22023';
  end if;

  update valtrim.people person
  set name = btrim(p_name),
      email = nullif(lower(btrim(p_email)), ''),
      phone = nullif(btrim(p_phone), ''),
      is_active = p_is_active,
      updated_by = v_actor_id
  where person.id = p_technician_id
    and exists (
      select 1
      from valtrim.person_roles person_role
      where person_role.person_id = person.id
        and person_role.role = 'SERVICE_TECHNICIAN'
    );

  if not found then
    raise exception 'Service technician was not found' using errcode = 'P0002';
  end if;

  return p_technician_id;
end;
$$;

create function valtrim.create_service_technician(
  p_name text,
  p_email text,
  p_phone text
)
returns bigint
language sql
security definer
set search_path = ''
as $$
  select private.create_service_technician_internal(p_name, p_email, p_phone);
$$;

create function valtrim.update_service_technician(
  p_technician_id bigint,
  p_name text,
  p_email text,
  p_phone text,
  p_is_active boolean
)
returns bigint
language sql
security definer
set search_path = ''
as $$
  select private.update_service_technician_internal(p_technician_id, p_name, p_email, p_phone, p_is_active);
$$;

revoke all on function private.create_service_technician_internal(text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function private.update_service_technician_internal(bigint, text, text, text, boolean)
  from public, anon, authenticated, service_role;
revoke all on function valtrim.create_service_technician(text, text, text) from public, anon;
revoke all on function valtrim.update_service_technician(bigint, text, text, text, boolean) from public, anon;
grant execute on function valtrim.create_service_technician(text, text, text) to authenticated, service_role;
grant execute on function valtrim.update_service_technician(bigint, text, text, text, boolean)
  to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
