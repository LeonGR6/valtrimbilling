-- Only ADMIN adds or edits service technicians (decided 30 Nov 2026). Whoever works Customer
-- Service still sees them and assigns them to visits. Two ways to change them are closed:
-- the create and update functions, and the direct update of a technician's row. ADMIN keeps
-- the direct update through company_people_update.
begin;

create or replace function private.create_service_technician_internal(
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
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an administrator can manage service technicians'
      using errcode = '42501';
  end if;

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

create or replace function private.update_service_technician_internal(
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
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an administrator can manage service technicians'
      using errcode = '42501';
  end if;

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

drop policy service_technician_people_update on valtrim.people;

notify pgrst, 'reload schema';

commit;
