-- Not leaving a Job without the people it needs, and saying where something is in use (2026-12-28).
--
-- * A Builder contact or a Company Contact could be deactivated while active Jobs had it. Those Jobs
--   could then not be edited nor their Calendar saved, and nothing said why. deactivate_*_contact asks
--   for who takes the Jobs and does both at once; the triggers stop every other way (hint
--   CONTACT_IN_USE), including changing the type or the Builder of a Superintendent.
-- * "Cannot be deleted" names the Draw Packages, the Calendar or the Phases and Lots that hold a Phase,
--   a Plan or an Option, and what to do first. The bulk edit no longer counts the Lots of deleted
--   Phases, like deleting one Plan or Option.
--
-- apply_plan_option_changes and deactivate_sequence_sheet_phase change only in those messages.

begin;

-- Where Lots are, in words: "Phase 2, Building 5 (Lots 1, 3) and Phase MODEL (Lot 24)" ----------

create function private.lot_places(p_lot_ids bigint[])
returns text
language sql
stable
set search_path = ''
as $$
  with places as (
    select phase.id,
      'Phase ' || phase.code || coalesce(', Building ' || nullif(phase.building, ''), '') as place,
      (select string_agg(shown.name, ', ' order by shown.at)
       from (
         select case when lot.is_utility_building then lot.utility_name::text else lot.lot_number::text end as name,
           row_number() over (order by lot.is_utility_building, private.lot_number_order(lot.lot_number) nulls last, lot.id) as at
         from valtrim.lots lot where lot.phase_id = phase.id and lot.id = any(p_lot_ids)
       ) shown where shown.at <= 12) as names,
      (select count(*) from valtrim.lots lot where lot.phase_id = phase.id and lot.id = any(p_lot_ids)) as total,
      row_number() over (order by phase.code, phase.building nulls first, phase.id) as at
    from valtrim.phases phase
    where exists (select 1 from valtrim.lots lot where lot.phase_id = phase.id and lot.id = any(p_lot_ids))
  )
  select string_agg(
      place || ' (' || case when total = 1 then 'Lot ' else 'Lots ' end || names || case when total > 12 then ' and ' || (total - 12) || ' more' else '' end || ')',
      '; ' order by at
    ) filter (where at <= 5)
    || case when count(*) > 5 then ' and ' || (count(*) - 5) || ' more Phases' else '' end
  from places;
$$;

create function private.lots_using_plan(p_plan_id bigint)
returns bigint[]
language sql
stable
set search_path = ''
as $$
  select array_agg(lot.id)
  from valtrim.lots lot
  join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
  where lot.plan_id = p_plan_id
     or exists (select 1 from valtrim.lot_options selected where selected.lot_id = lot.id and selected.plan_id = p_plan_id);
$$;

create function private.lots_using_option(p_option_id bigint)
returns bigint[]
language sql
stable
set search_path = ''
as $$
  select array_agg(lot.id)
  from valtrim.lot_options selected
  join valtrim.lots lot on lot.id = selected.lot_id
  join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
  where selected.option_id = p_option_id;
$$;

create or replace function valtrim.deactivate_job_plan(p_plan_id bigint)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_code text;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to deactivate Plans'
      using errcode = '42501';
  end if;

  select plan.code into v_code
  from valtrim.plans plan
  join valtrim.jobs job on job.id = plan.job_id
  where plan.id = p_plan_id
    and plan.is_active
    and job.is_active
  for update of plan;

  if not found then
    raise exception 'Select an active Plan from an active Job'
      using errcode = '23503';
  end if;

  if private.lots_using_plan(p_plan_id) is not null then
    raise exception 'Plan % cannot be deleted: % use it. Give them another Plan or remove them first',
      v_code, private.lot_places(private.lots_using_plan(p_plan_id))
      using errcode = '23503';
  end if;

  update valtrim.plan_options
  set is_active = false
  where plan_id = p_plan_id
    and is_active;

  update valtrim.plans
  set is_active = false
  where id = p_plan_id;

  return p_plan_id;
end;
$$;

create or replace function valtrim.deactivate_plan_option(p_option_id bigint)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_code text;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to deactivate Options'
      using errcode = '42501';
  end if;

  select option.code into v_code
  from valtrim.plan_options option
  join valtrim.plans plan on plan.id = option.plan_id
  join valtrim.jobs job on job.id = plan.job_id
  where option.id = p_option_id
    and option.is_active
    and plan.is_active
    and job.is_active
  for update of option;

  if not found then
    raise exception 'Select an active Option from an active Plan and Job'
      using errcode = '23503';
  end if;

  if private.lots_using_option(p_option_id) is not null then
    raise exception 'Option % cannot be deleted: % have it. Take it off them first',
      v_code, private.lot_places(private.lots_using_option(p_option_id))
      using errcode = '23503';
  end if;

  update valtrim.plan_options
  set is_active = false
  where id = p_option_id;

  return p_option_id;
end;
$$;

CREATE OR REPLACE FUNCTION valtrim.apply_plan_option_changes(p_job_id bigint, p_changes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c_max_changes constant integer := 3000;
  v_actor_id uuid := (select auth.uid());
  v_new_plans jsonb;
  v_option_adds jsonb;
  v_plan_updates jsonb;
  v_option_updates jsonb;
  v_deleted_plans jsonb;
  v_deleted_options jsonb;
  v_item jsonb;
  v_option jsonb;
  v_id bigint;
  v_plan_id bigint;
  v_code text;
  v_name text;
  v_option_code text;
  v_description text;
  v_plan_found record;
  v_row record;
  v_plan_created boolean;
  v_plans_created integer := 0;
  v_plans_restored integer := 0;
  v_plans_updated integer := 0;
  v_plans_deleted integer := 0;
  v_options_created integer := 0;
  v_options_skipped integer := 0;
  v_options_updated integer := 0;
  v_options_deleted integer := 0;
  v_plan_list jsonb := '[]'::jsonb;
  v_touched_plans bigint[] := '{}';
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to change Plans or Options'
      using errcode = '42501';
  end if;

  perform 1
  from valtrim.jobs job
  where job.id = p_job_id
    and job.is_active
  for update;

  if not found then
    raise exception 'Select an active Job'
      using errcode = '23503';
  end if;

  if p_changes is null or jsonb_typeof(p_changes) <> 'object' then
    raise exception 'Nothing to change'
      using errcode = '23514';
  end if;

  v_new_plans := coalesce(p_changes -> 'new_plans', '[]'::jsonb);
  v_option_adds := coalesce(p_changes -> 'option_adds', '[]'::jsonb);
  v_plan_updates := coalesce(p_changes -> 'plan_updates', '[]'::jsonb);
  v_option_updates := coalesce(p_changes -> 'option_updates', '[]'::jsonb);
  v_deleted_plans := coalesce(p_changes -> 'deleted_plans', '[]'::jsonb);
  v_deleted_options := coalesce(p_changes -> 'deleted_options', '[]'::jsonb);

  if jsonb_typeof(v_new_plans) <> 'array'
     or jsonb_typeof(v_option_adds) <> 'array'
     or jsonb_typeof(v_plan_updates) <> 'array'
     or jsonb_typeof(v_option_updates) <> 'array'
     or jsonb_typeof(v_deleted_plans) <> 'array'
     or jsonb_typeof(v_deleted_options) <> 'array' then
    raise exception 'The changes are not in the expected format'
      using errcode = '23514';
  end if;

  if jsonb_array_length(v_new_plans) + jsonb_array_length(v_option_adds)
     + jsonb_array_length(v_plan_updates) + jsonb_array_length(v_option_updates)
     + jsonb_array_length(v_deleted_plans) + jsonb_array_length(v_deleted_options) = 0 then
    raise exception 'Nothing to change'
      using errcode = '23514';
  end if;

  if jsonb_array_length(v_new_plans) + jsonb_array_length(v_option_adds)
     + jsonb_array_length(v_plan_updates) + jsonb_array_length(v_option_updates)
     + jsonb_array_length(v_deleted_plans) + jsonb_array_length(v_deleted_options)
     + (
       select coalesce(sum(
         case when jsonb_typeof(plan -> 'options') = 'array'
           then jsonb_array_length(plan -> 'options')
           else 0
         end
       ), 0)
       from jsonb_array_elements(v_new_plans) as plan
       where jsonb_typeof(plan) = 'object'
     ) > c_max_changes then
    raise exception 'Change at most % Plans and Options at a time', c_max_changes
      using errcode = '23514';
  end if;

  -- Deletions first ------------------------------------------------------------------------------

  for v_id in select value::bigint from jsonb_array_elements_text(v_deleted_plans)
  loop
    select plan.code
    into v_plan_found
    from valtrim.plans plan
    where plan.id = v_id
      and plan.job_id = p_job_id
      and plan.is_active
    for update of plan;

    if not found then
      raise exception 'A Plan to delete is no longer in the Job. Refresh the page and try again'
        using errcode = '23503';
    end if;

    if private.lots_using_plan(v_id) is not null then
      raise exception 'Plan % cannot be deleted: % use it. Give them another Plan or remove them first',
        v_plan_found.code, private.lot_places(private.lots_using_plan(v_id))
        using errcode = '23503';
    end if;

    update valtrim.plan_options
    set is_active = false
    where plan_id = v_id
      and is_active;

    update valtrim.plans
    set is_active = false
    where id = v_id;

    v_plans_deleted := v_plans_deleted + 1;
  end loop;

  for v_id in select value::bigint from jsonb_array_elements_text(v_deleted_options)
  loop
    select option.code, option.plan_id
    into v_row
    from valtrim.plan_options option
    join valtrim.plans plan on plan.id = option.plan_id
    where option.id = v_id
      and option.is_active
      and plan.job_id = p_job_id
      and plan.is_active
    for update of option;

    if not found then
      raise exception 'An Option to delete is no longer in the Job. Refresh the page and try again'
        using errcode = '23503';
    end if;

    if private.lots_using_option(v_id) is not null then
      raise exception 'Option % cannot be deleted: % have it. Take it off them first',
        v_row.code, private.lot_places(private.lots_using_option(v_id))
        using errcode = '23503';
    end if;

    update valtrim.plan_options
    set is_active = false
    where id = v_id;

    v_options_deleted := v_options_deleted + 1;
  end loop;

  -- Plan codes and names ---------------------------------------------------------------------------
  -- Codes are moved aside first, so two Plans can swap codes in one save.

  for v_item in select value from jsonb_array_elements(v_plan_updates)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Each Plan change needs a Plan'
        using errcode = '23514';
    end if;

    v_id := (v_item ->> 'id')::bigint;
    v_code := upper(btrim(coalesce(v_item ->> 'code', '')));
    v_name := btrim(coalesce(v_item ->> 'name', ''));

    if v_code = '' or char_length(v_code) > 40 then
      raise exception 'Each Plan needs a code of 40 characters or fewer'
        using errcode = '23514';
    end if;

    if char_length(v_name) > 100 then
      raise exception 'Plan % has a name over 100 characters', v_code
        using errcode = '23514';
    end if;

    perform 1
    from valtrim.plans plan
    where plan.id = v_id
      and plan.job_id = p_job_id
      and plan.is_active
    for update;

    if not found then
      raise exception 'Plan % is no longer in the Job. Refresh the page and try again', v_code
        using errcode = '23503';
    end if;

    update valtrim.plans
    set code = '~' || id::text
    where id = v_id
      and code <> v_code;
  end loop;

  for v_item in select value from jsonb_array_elements(v_plan_updates)
  loop
    v_id := (v_item ->> 'id')::bigint;
    v_code := upper(btrim(v_item ->> 'code'));
    v_name := btrim(coalesce(v_item ->> 'name', ''));

    begin
      update valtrim.plans
      set code = v_code,
          name = coalesce(nullif(v_name, ''), v_code),
          description = null
      where id = v_id;
    exception
      when unique_violation then
        raise exception 'Plan code % already exists in this Job (it may be a deleted Plan)', v_code
          using errcode = '23505';
    end;

    v_plans_updated := v_plans_updated + 1;
  end loop;

  -- Option codes and descriptions ----------------------------------------------------------------

  for v_item in select value from jsonb_array_elements(v_option_updates)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Each Option change needs an Option'
        using errcode = '23514';
    end if;

    v_id := (v_item ->> 'id')::bigint;
    v_option_code := upper(btrim(coalesce(v_item ->> 'code', '')));
    v_description := btrim(coalesce(v_item ->> 'description', ''));

    if v_option_code = '' or char_length(v_option_code) > 40 then
      raise exception 'Each Option needs an OPT # of 40 characters or fewer'
        using errcode = '23514';
    end if;

    if v_description = '' or char_length(v_description) > 240 then
      raise exception 'Option % needs a description (240 characters or fewer)', v_option_code
        using errcode = '23514';
    end if;

    perform 1
    from valtrim.plan_options option
    join valtrim.plans plan on plan.id = option.plan_id
    where option.id = v_id
      and option.is_active
      and plan.job_id = p_job_id
      and plan.is_active
    for update of option;

    if not found then
      raise exception 'Option % is no longer in the Job. Refresh the page and try again', v_option_code
        using errcode = '23503';
    end if;

    update valtrim.plan_options
    set code = v_option_code,
        name = v_description,
        description = v_description
    where id = v_id;

    v_options_updated := v_options_updated + 1;
  end loop;

  -- New Plans, each with its Options ---------------------------------------------------------------

  for v_item in select value from jsonb_array_elements(v_new_plans)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Each Plan must have a code'
        using errcode = '23514';
    end if;

    v_code := upper(btrim(coalesce(v_item ->> 'code', '')));
    v_name := btrim(coalesce(v_item ->> 'name', ''));

    if v_code = '' or char_length(v_code) > 40 then
      raise exception 'Each Plan needs a code of 40 characters or fewer'
        using errcode = '23514';
    end if;

    if char_length(v_name) > 100 then
      raise exception 'Plan % has a name over 100 characters', v_code
        using errcode = '23514';
    end if;

    select plan.id, plan.is_active
    into v_plan_found
    from valtrim.plans plan
    where plan.job_id = p_job_id
      and upper(btrim(plan.code)) = v_code
    order by (plan.code = v_code) desc, plan.id
    limit 1;

    v_plan_created := false;

    if not found then
      insert into valtrim.plans (job_id, code, name, description)
      values (p_job_id, v_code, coalesce(nullif(v_name, ''), v_code), null)
      returning id into v_plan_id;

      v_plans_created := v_plans_created + 1;
      v_plan_created := true;
    else
      v_plan_id := v_plan_found.id;

      if not v_plan_found.is_active then
        update valtrim.plans
        set is_active = true,
            name = coalesce(nullif(v_name, ''), v_code),
            description = null
        where id = v_plan_id;

        v_plans_restored := v_plans_restored + 1;
      end if;
    end if;

    v_plan_list := v_plan_list || jsonb_build_array(jsonb_build_object(
      'id', v_plan_id,
      'code', v_code,
      'created', v_plan_created
    ));

    if jsonb_typeof(v_item -> 'options') = 'array' then
      for v_option in select value from jsonb_array_elements(v_item -> 'options')
      loop
        if jsonb_typeof(v_option) <> 'object' then
          raise exception 'Each Option needs an OPT # and a description'
            using errcode = '23514';
        end if;

        v_option_code := upper(btrim(coalesce(v_option ->> 'code', '')));
        v_description := btrim(coalesce(v_option ->> 'description', ''));

        if v_option_code = '' or char_length(v_option_code) > 40 then
          raise exception 'Each Option of Plan % needs an OPT # (40 characters or fewer)', v_code
            using errcode = '23514';
        end if;

        if v_description = '' or char_length(v_description) > 240 then
          raise exception 'Option % of Plan % needs a description (240 characters or fewer)',
            v_option_code, v_code
            using errcode = '23514';
        end if;

        if exists (
          select 1
          from valtrim.plan_options existing
          where existing.plan_id = v_plan_id
            and existing.is_active
            and upper(btrim(existing.code)) = v_option_code
            and lower(btrim(coalesce(existing.description, existing.name)))
              = lower(v_description)
        ) then
          v_options_skipped := v_options_skipped + 1;
        else
          insert into valtrim.plan_options (plan_id, code, name, description)
          values (v_plan_id, v_option_code, v_description, v_description);

          v_options_created := v_options_created + 1;
        end if;
      end loop;
    end if;
  end loop;

  -- New Options for Plans that exist ---------------------------------------------------------------

  for v_item in select value from jsonb_array_elements(v_option_adds)
  loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Each new Option needs a Plan'
        using errcode = '23514';
    end if;

    v_plan_id := (v_item ->> 'plan_id')::bigint;
    v_option_code := upper(btrim(coalesce(v_item ->> 'code', '')));
    v_description := btrim(coalesce(v_item ->> 'description', ''));

    select plan.code
    into v_plan_found
    from valtrim.plans plan
    where plan.id = v_plan_id
      and plan.job_id = p_job_id
      and plan.is_active;

    if not found then
      raise exception 'A Plan for a new Option is no longer in the Job. Refresh the page and try again'
        using errcode = '23503';
    end if;

    if v_option_code = '' or char_length(v_option_code) > 40 then
      raise exception 'Each Option of Plan % needs an OPT # (40 characters or fewer)', v_plan_found.code
        using errcode = '23514';
    end if;

    if v_description = '' or char_length(v_description) > 240 then
      raise exception 'Option % of Plan % needs a description (240 characters or fewer)',
        v_option_code, v_plan_found.code
        using errcode = '23514';
    end if;

    if exists (
      select 1
      from valtrim.plan_options existing
      where existing.plan_id = v_plan_id
        and existing.is_active
        and upper(btrim(existing.code)) = v_option_code
        and lower(btrim(coalesce(existing.description, existing.name)))
          = lower(v_description)
    ) then
      v_options_skipped := v_options_skipped + 1;
    else
      insert into valtrim.plan_options (plan_id, code, name, description)
      values (v_plan_id, v_option_code, v_description, v_description);

      v_options_created := v_options_created + 1;
      if not (v_plan_id = any (v_touched_plans)) then
        v_touched_plans := v_touched_plans || v_plan_id;
      end if;
    end if;
  end loop;

  return jsonb_build_object(
    'plans_created', v_plans_created,
    'plans_restored', v_plans_restored,
    'plans_updated', v_plans_updated,
    'plans_deleted', v_plans_deleted,
    'options_created', v_options_created,
    'options_skipped', v_options_skipped,
    'options_updated', v_options_updated,
    'options_deleted', v_options_deleted,
    'plans', v_plan_list,
    'option_plan_ids', to_jsonb(v_touched_plans)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION valtrim.deactivate_sequence_sheet_phase(p_phase_id bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor_id uuid := (select auth.uid());
  v_has_cancelled_production_history boolean;
  v_change_orders text;
  v_packages text;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to change Sequence Sheets'
      using errcode = '42501';
  end if;

  perform 1
  from valtrim.phases phase
  join valtrim.jobs job on job.id = phase.job_id
  where phase.id = p_phase_id
    and phase.is_active
    and job.is_active
  for update of phase;

  if not found then
    raise exception 'Select an active Phase from an active Job'
      using errcode = '23503';
  end if;

  select string_agg(package.package_number, ', ' order by package.package_number)
  into v_packages
  from valtrim.draw_packages package
  where package.phase_id = p_phase_id
     or exists (select 1 from valtrim.package_draws line where line.package_id = package.id and line.phase_id = p_phase_id)
     or exists (select 1 from valtrim.package_hardware_lines line where line.package_id = package.id and line.phase_id = p_phase_id)
     or exists (select 1 from valtrim.package_utility_lines line where line.package_id = package.id and line.phase_id = p_phase_id);
  if v_packages is not null then
    raise exception 'This Phase cannot be deleted because it is used by a Draw Package: %. Take it out of there first', v_packages
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from valtrim.production_activities activity
    where activity.phase_id = p_phase_id
      and activity.status = 'COMPLETED'::valtrim.production_activity_status
  ) then
    raise exception 'This Phase cannot be deleted because it has completed Production'
      using errcode = '23514';
  end if;
  if exists (
    select 1
    from valtrim.production_activities activity
    where activity.phase_id = p_phase_id
      and activity.status = 'ACTIVE'::valtrim.production_activity_status
  ) then
    raise exception 'This Phase cannot be deleted because it is on the Calendar. Open one of its events there and delete the activity first'
      using errcode = '23514';
  end if;

  select exists (
    select 1
    from valtrim.production_activities activity
    where activity.phase_id = p_phase_id
      and activity.status = 'CANCELLED'::valtrim.production_activity_status
  ) into v_has_cancelled_production_history;

  -- An Extra / CO that stands and charges Lots of this Phase stops the delete.
  select string_agg(distinct change_order.change_order_number, ', ' order by change_order.change_order_number)
  into v_change_orders
  from valtrim.change_order_lines line
  join valtrim.change_orders change_order on change_order.id = line.change_order_id
  where line.phase_id = p_phase_id
    and change_order.status <> 'CANCELLED';
  if v_change_orders is not null then
    raise exception 'This Phase cannot be deleted because Extra / CO % charges its Lots. Cancel it, or take those Lots off it, first', v_change_orders
      using errcode = '23514';
  end if;

  -- Lots that a cancelled Extra / CO or a charge still points at are kept, like the ones of cancelled
  -- Production history: the Phase goes, their history stays.
  if not v_has_cancelled_production_history
     and not exists (
       select 1 from valtrim.change_order_lines line where line.phase_id = p_phase_id
     )
     and not exists (
       select 1
       from valtrim.change_order_plan_charges charge
       join valtrim.lots lot on lot.id = charge.lot_id
       where lot.phase_id = p_phase_id
     ) then
    delete from valtrim.lots lot
    where lot.phase_id = p_phase_id;
  end if;

  update valtrim.phases
  set is_active = false,
      updated_by = v_actor_id
  where id = p_phase_id;

  return p_phase_id;
end;
$function$;

-- Contacts of a Job ------------------------------------------------------------------------------

-- The active Jobs a Company Contact is on, once for each part it has in them.
create function private.company_contact_jobs(p_person_id bigint)
returns table (role text, job_id bigint, code text, community text)
language sql
stable
set search_path = ''
as $$
  select part.role, job.id, job.code::text, job.community::text
  from valtrim.jobs job
  cross join lateral (values
    ('SUPERVISOR', job.supervisor_id),
    ('ESTIMATOR', job.estimator_id),
    ('JOB_COORDINATOR', job.job_coordinator_id),
    ('PURCHASING', job.purchasing_id),
    ('SCHEDULING', job.scheduling_id),
    ('OPTIONS_COORDINATOR', job.options_coordinator_id),
    ('PROJECT_MANAGER', job.project_manager_id)
  ) part(role, person_id)
  where job.is_active and part.person_id = p_person_id;
$$;

-- "1335 PINNACLE, 1337 Redondo Beach and 4 more"
create function private.job_names(p_job_ids bigint[])
returns text
language sql
stable
set search_path = ''
as $$
  select string_agg(named.name, ', ' order by named.at) filter (where named.at <= 6)
    || case when count(*) > 6 then ' and ' || (count(*) - 6) || ' more' else '' end
  from (
    select job.code || ' ' || job.community as name, row_number() over (order by job.code, job.id) as at
    from valtrim.jobs job where job.id = any(p_job_ids)
  ) named;
$$;

create function private.keep_superintendent_of_active_jobs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_jobs bigint[];
begin
  select array_agg(job.id) into v_jobs
  from valtrim.jobs job where job.is_active and job.superintendent_id = old.id;
  if v_jobs is not null then
    raise exception '% is the Jobsite Superintendent of active Jobs (%). Give those Jobs another one first',
      old.name, private.job_names(v_jobs)
      using errcode = '23514', hint = 'CONTACT_IN_USE';
  end if;
  return new;
end;
$$;

create trigger builder_contacts_keep_superintendent
before update on valtrim.builder_contacts
for each row
when (
  (old.is_active and not new.is_active)
  or old.type is distinct from new.type
  or old.builder_id is distinct from new.builder_id
)
execute function private.keep_superintendent_of_active_jobs();

create function private.keep_company_contact_of_active_jobs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_jobs bigint[];
begin
  select array_agg(distinct own.job_id) into v_jobs from private.company_contact_jobs(old.id) own;
  if v_jobs is not null then
    raise exception '% is on active Jobs (%). Give those Jobs someone else first',
      old.name, private.job_names(v_jobs)
      using errcode = '23514', hint = 'CONTACT_IN_USE';
  end if;
  return new;
end;
$$;

create trigger people_keep_contact_of_active_jobs
before update on valtrim.people
for each row
when (old.is_active and not new.is_active)
execute function private.keep_company_contact_of_active_jobs();

-- The Jobs go to p_replacement_id, with their Calendar activities, and the contact is deactivated.
create function valtrim.deactivate_builder_contact(p_contact_id bigint, p_replacement_id bigint)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_contact valtrim.builder_contacts%rowtype;
  v_new_name text;
  v_jobs bigint[];
begin
  if (select auth.uid()) is null or not (select private.has_app_role('ADMIN')) then
    raise exception 'You do not have permission to change builder contacts' using errcode = '42501';
  end if;

  select * into v_contact from valtrim.builder_contacts contact where contact.id = p_contact_id for update;
  if not found then
    raise exception 'This contact no longer exists' using errcode = '23514';
  end if;

  select array_agg(job.id) into v_jobs
  from valtrim.jobs job where job.is_active and job.superintendent_id = p_contact_id;
  if v_jobs is not null and p_replacement_id is not null then
    select contact.name into v_new_name
    from valtrim.builder_contacts contact
    where contact.id = p_replacement_id
      and contact.id <> p_contact_id
      and contact.is_active
      and contact.type = 'JOBSITE_SUPERINTENDENT'
      and contact.builder_id = v_contact.builder_id
    for share;
    if not found then
      raise exception 'Choose an active Jobsite Superintendent of the same Builder' using errcode = '23514';
    end if;

    update valtrim.jobs job set superintendent_id = p_replacement_id where job.id = any(v_jobs);
    update valtrim.production_activities activity
    set superintendent_id = p_replacement_id, superintendent_name = v_new_name
    where activity.job_id = any(v_jobs)
      and activity.status = 'ACTIVE'::valtrim.production_activity_status
      and activity.superintendent_id = p_contact_id;
  end if;

  -- Without a replacement, the trigger says which Jobs need one.
  update valtrim.builder_contacts contact set is_active = false where contact.id = p_contact_id;
  return coalesce(cardinality(v_jobs), 0);
end;
$$;

-- p_replacements: { "SUPERVISOR": 12, "ESTIMATOR": null }, one entry for each part the person has in
-- active Jobs. null leaves the Jobs without one, except for the Supervisor.
create function valtrim.deactivate_company_contact(p_person_id bigint, p_replacements jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_role text;
  v_new bigint;
  v_jobs bigint[];
  v_replacements jsonb := coalesce(p_replacements, '{}'::jsonb);
begin
  if (select auth.uid()) is null or not (select private.has_app_role('ADMIN')) then
    raise exception 'You do not have permission to change Company Contacts' using errcode = '42501';
  end if;
  if jsonb_typeof(v_replacements) <> 'object' then
    raise exception 'Choose who takes each part' using errcode = '23514';
  end if;

  select person.name into v_name from valtrim.people person where person.id = p_person_id for update;
  if not found then
    raise exception 'This contact no longer exists' using errcode = '23514';
  end if;

  select array_agg(distinct own.job_id) into v_jobs from private.company_contact_jobs(p_person_id) own;
  for v_role in select distinct own.role from private.company_contact_jobs(p_person_id) own order by 1
  loop
    -- A part nobody was asked about: the Jobs changed since the page was opened.
    if not v_replacements ? v_role or (v_role = 'SUPERVISOR' and v_replacements ->> v_role is null) then
      raise exception '% is the % of active Jobs (%). Choose who takes them first',
        v_name, initcap(replace(lower(v_role), '_', ' ')),
        private.job_names(array(select own.job_id from private.company_contact_jobs(p_person_id) own where own.role = v_role))
        using errcode = '23514', hint = 'CONTACT_IN_USE';
    end if;
    v_new := (v_replacements ->> v_role)::bigint;
    if v_new is not null and not exists (
      select 1
      from valtrim.people person
      join valtrim.person_roles own on own.person_id = person.id and own.role::text = v_role
      where person.id = v_new and person.id <> p_person_id and person.is_active
    ) then
      raise exception 'Choose an active % for those Jobs', initcap(replace(lower(v_role), '_', ' ')) using errcode = '23514';
    end if;
  end loop;

  if v_jobs is not null then
    update valtrim.jobs job
    set supervisor_id = case when job.supervisor_id = p_person_id then (v_replacements ->> 'SUPERVISOR')::bigint else job.supervisor_id end,
        estimator_id = case when job.estimator_id = p_person_id then (v_replacements ->> 'ESTIMATOR')::bigint else job.estimator_id end,
        job_coordinator_id = case when job.job_coordinator_id = p_person_id then (v_replacements ->> 'JOB_COORDINATOR')::bigint else job.job_coordinator_id end,
        purchasing_id = case when job.purchasing_id = p_person_id then (v_replacements ->> 'PURCHASING')::bigint else job.purchasing_id end,
        scheduling_id = case when job.scheduling_id = p_person_id then (v_replacements ->> 'SCHEDULING')::bigint else job.scheduling_id end,
        options_coordinator_id = case when job.options_coordinator_id = p_person_id then (v_replacements ->> 'OPTIONS_COORDINATOR')::bigint else job.options_coordinator_id end,
        project_manager_id = case when job.project_manager_id = p_person_id then (v_replacements ->> 'PROJECT_MANAGER')::bigint else job.project_manager_id end
    where job.id = any(v_jobs);
    update valtrim.production_activities activity
    set supervisor_id = person.id, supervisor_name = person.name
    from valtrim.people person
    where person.id = (v_replacements ->> 'SUPERVISOR')::bigint
      and activity.job_id = any(v_jobs)
      and activity.status = 'ACTIVE'::valtrim.production_activity_status
      and activity.supervisor_id = p_person_id;
  end if;

  update valtrim.people person set is_active = false where person.id = p_person_id;
  return coalesce(cardinality(v_jobs), 0);
end;
$$;

revoke all on function private.lot_places(bigint[]) from public, anon, authenticated;
revoke all on function private.lots_using_plan(bigint) from public, anon, authenticated;
revoke all on function private.lots_using_option(bigint) from public, anon, authenticated;
revoke all on function private.company_contact_jobs(bigint) from public, anon, authenticated;
revoke all on function private.job_names(bigint[]) from public, anon, authenticated;
revoke all on function private.keep_superintendent_of_active_jobs() from public, anon, authenticated;
revoke all on function private.keep_company_contact_of_active_jobs() from public, anon, authenticated;
revoke all on function valtrim.deactivate_builder_contact(bigint, bigint) from public, anon;
revoke all on function valtrim.deactivate_company_contact(bigint, jsonb) from public, anon;
grant execute on function valtrim.deactivate_builder_contact(bigint, bigint) to authenticated, service_role;
grant execute on function valtrim.deactivate_company_contact(bigint, jsonb) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
