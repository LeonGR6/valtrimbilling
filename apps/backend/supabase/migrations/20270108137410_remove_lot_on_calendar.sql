-- Taking a Lot out of a Phase that is on the Calendar (2026-12-28). A Lot in a Calendar event could
-- not be removed at all: the event form always takes every Lot of the Phase, a deleted event keeps its
-- Lots, and the message spoke of deleting the Phase.
--
-- save_sequence_sheet_phase now says what holds a removed Lot:
--   * a Draw Package, an Extra / CO or completed Production stop it, by name;
--   * an active Calendar event stops it with the hint LOTS_ON_CALENDAR and the events in the detail, so
--     the screen can ask. The save with p_remove_from_calendar takes the Lot out of those events first:
--     the other Lots keep their dates and notes, and an activity left without Lots is cancelled.
--   * a cancelled event lets go of the Lot; its first and last Lot stay written on it.
--
-- The rest of save_sequence_sheet_phase is unchanged.

begin;

create function private.sequence_sheet_lot_names(p_lot_ids bigint[])
returns text
language sql
stable
set search_path = ''
as $$
  select string_agg(named.name, ', ' order by named.is_utility_building, named.position nulls last, named.name)
  from (
    select
      lot.is_utility_building,
      private.lot_number_order(lot.lot_number) as position,
      case when lot.is_utility_building then lot.utility_name::text else 'Lot ' || lot.lot_number end as name
    from valtrim.lots lot
    where lot.id = any(p_lot_ids)
  ) named;
$$;

create function private.prepare_sequence_sheet_lots_removal(p_phase_id bigint, p_kept_lot_ids bigint[])
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_removed bigint[];
  v_held bigint[];
  v_names text;
  v_events jsonb;
begin
  select array_agg(lot.id) into v_removed
  from valtrim.lots lot
  where lot.phase_id = p_phase_id
    and not (lot.id = any(p_kept_lot_ids));
  if v_removed is null then
    return;
  end if;

  select array_agg(distinct used.lot_id), string_agg(distinct package.package_number, ', ' order by package.package_number)
  into v_held, v_names
  from (
    select line.lot_id, line.package_id from valtrim.package_draws line where line.lot_id = any(v_removed)
    union
    select line.lot_id, line.package_id from valtrim.package_hardware_lines line where line.lot_id = any(v_removed)
    union
    select line.lot_id, line.package_id from valtrim.package_utility_lines line where line.lot_id = any(v_removed)
  ) used
  join valtrim.draw_packages package on package.id = used.package_id;
  if v_held is not null then
    raise exception '% cannot be removed: it is in Draw Package %',
      private.sequence_sheet_lot_names(v_held), v_names
      using errcode = '23514';
  end if;

  select array_agg(distinct used.lot_id), string_agg(distinct change_order.change_order_number, ', ' order by change_order.change_order_number)
  into v_held, v_names
  from (
    select line.lot_id, line.change_order_id from valtrim.change_order_lines line where line.lot_id = any(v_removed)
    union
    select event.lot_id, event.change_order_id from valtrim.change_order_event_lots event where event.lot_id = any(v_removed)
    union
    select charge.lot_id, charge.change_order_id from valtrim.change_order_plan_charges charge where charge.lot_id = any(v_removed)
  ) used
  join valtrim.change_orders change_order on change_order.id = used.change_order_id;
  if v_held is not null then
    raise exception '% cannot be removed: it is in Extra / CO %',
      private.sequence_sheet_lot_names(v_held), v_names
      using errcode = '23514';
  end if;

  select array_agg(distinct own.lot_id) into v_held
  from valtrim.production_activity_lots own
  join valtrim.production_activities activity on activity.id = own.activity_id
  where own.lot_id = any(v_removed)
    and activity.status = 'COMPLETED'::valtrim.production_activity_status;
  if v_held is not null then
    raise exception '% cannot be removed: it has completed Production', private.sequence_sheet_lot_names(v_held)
      using errcode = '23514';
  end if;

  select array_agg(distinct own.lot_id) into v_held
  from valtrim.production_activity_lots own
  join valtrim.production_activities activity on activity.id = own.activity_id
  where own.lot_id = any(v_removed)
    and activity.status = 'ACTIVE'::valtrim.production_activity_status;
  if v_held is not null then
    select jsonb_agg(jsonb_build_object(
      'type', stage.stage_type,
      'variant', schedule.variant,
      'date', schedule.scheduled_date
    ) order by schedule.scheduled_date, schedule.id)
    into v_events
    from valtrim.production_schedules schedule
    join valtrim.production_stages stage on stage.id = schedule.stage_id
    join valtrim.production_activities activity on activity.id = schedule.activity_id
    where activity.status = 'ACTIVE'::valtrim.production_activity_status
      and schedule.is_active
      and exists (
        select 1 from valtrim.production_schedule_lots own
        where own.schedule_id = schedule.id and own.lot_id = any(v_held)
      );

    raise exception '% cannot be removed: it is on the Calendar', private.sequence_sheet_lot_names(v_held)
      using errcode = '23514',
        hint = 'LOTS_ON_CALENDAR',
        detail = jsonb_build_object(
          'lots', private.sequence_sheet_lot_names(v_held),
          'events', coalesce(v_events, '[]'::jsonb),
          -- Whether an activity would be left without Lots.
          'cancels_activity', exists (
            select 1
            from valtrim.production_activities activity
            where activity.status = 'ACTIVE'::valtrim.production_activity_status
              and exists (
                select 1 from valtrim.production_activity_lots own
                where own.activity_id = activity.id and own.lot_id = any(v_held)
              )
              and not exists (
                select 1 from valtrim.production_activity_lots own
                where own.activity_id = activity.id and not (own.lot_id = any(v_held))
              )
          )
        )::text;
  end if;

  -- What is left is on cancelled activities.
  delete from valtrim.production_schedule_lots own where own.lot_id = any(v_removed);
  delete from valtrim.production_activity_lots own where own.lot_id = any(v_removed);
end;
$$;

revoke all on function private.sequence_sheet_lot_names(bigint[]) from public, anon, authenticated;
revoke all on function private.prepare_sequence_sheet_lots_removal(bigint, bigint[]) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION valtrim.save_sequence_sheet_phase(p_job_id bigint, p_phase_id bigint, p_code text, p_building text, p_lots jsonb, p_is_utility_building boolean)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor_id uuid := (select auth.uid());
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_building text := upper(btrim(coalesce(p_building, '')));
  v_legacy_all_utility boolean := coalesce(p_is_utility_building, false);
  v_has_utility boolean;
  v_utility_enabled boolean;
  v_phase_id bigint;
  v_lot record;
  v_lot_id bigint;
  v_kept_lot_ids bigint[] := '{}'::bigint[];
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to change Sequence Sheets'
      using errcode = '42501';
  end if;

  if p_job_id is null or p_job_id <= 0 then
    raise exception 'Select an active Job' using errcode = '23503';
  end if;
  if v_code = '' or char_length(v_code) > 40 then
    raise exception 'Enter a Phase code with 40 characters or fewer'
      using errcode = '23514';
  end if;
  if char_length(v_building) > 50 then
    raise exception 'Enter a Building code with 50 characters or fewer'
      using errcode = '23514';
  end if;
  if p_lots is null
     or jsonb_typeof(p_lots) <> 'array'
     or jsonb_array_length(p_lots) < 1
     or jsonb_array_length(p_lots) > 500 then
    raise exception 'A Phase must contain between 1 and 500 rows'
      using errcode = '23514';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_lots) requested(value)
    where jsonb_typeof(requested.value) <> 'object'
  ) then
    raise exception 'Every Phase row must be an object' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    where coalesce(requested.value ->> 'plan_id', '') !~ '^[1-9][0-9]*$'
       or (
         nullif(requested.value ->> 'id', '') is not null
         and requested.value ->> 'id' !~ '^[1-9][0-9]*$'
       )
       or jsonb_typeof(coalesce(requested.value -> 'option_ids', '[]'::jsonb)) <> 'array'
       or (
         coalesce(
           (requested.value ->> 'is_utility_building')::boolean,
           v_legacy_all_utility
         )
         and (
           nullif(btrim(requested.value ->> 'utility_name'), '') is null
           or char_length(btrim(requested.value ->> 'utility_name')) > 80
         )
       )
       or (
         not coalesce(
           (requested.value ->> 'is_utility_building')::boolean,
           v_legacy_all_utility
         )
         and (
           nullif(btrim(requested.value ->> 'lot_number'), '') is null
           or char_length(btrim(requested.value ->> 'lot_number')) > 30
         )
       )
  ) then
    raise exception 'Review the row Plan, Lot number and selected Options'
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    where coalesce(
      (requested.value ->> 'is_utility_building')::boolean,
      v_legacy_all_utility
    )
    and jsonb_array_length(
      coalesce(requested.value -> 'option_ids', '[]'::jsonb)
    ) > 0
  ) then
    raise exception 'Utility Building rows cannot include Options'
      using errcode = '23514';
  end if;

  if (
    select count(*)
    from jsonb_array_elements(p_lots) requested(value)
    where not coalesce(
      (requested.value ->> 'is_utility_building')::boolean,
      v_legacy_all_utility
    )
  ) <> (
    select count(distinct upper(btrim(requested.value ->> 'lot_number')))
    from jsonb_array_elements(p_lots) requested(value)
    where not coalesce(
      (requested.value ->> 'is_utility_building')::boolean,
      v_legacy_all_utility
    )
  ) then
    raise exception 'Each Lot number can appear only once in a Phase'
      using errcode = '23505';
  end if;

  if (
    select count(nullif(requested.value ->> 'id', ''))
    from jsonb_array_elements(p_lots) requested(value)
  ) <> (
    select count(distinct nullif(requested.value ->> 'id', '')::bigint)
    from jsonb_array_elements(p_lots) requested(value)
  ) then
    raise exception 'Each existing row can appear only once'
      using errcode = '23505';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    cross join lateral jsonb_array_elements_text(
      coalesce(requested.value -> 'option_ids', '[]'::jsonb)
    ) selected(option_id)
    where selected.option_id !~ '^[1-9][0-9]*$'
  ) then
    raise exception 'Every selected Option must have a valid id'
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from (
      select requested.position,
        count(*) as option_count,
        count(distinct selected.option_id::bigint) as distinct_option_count
      from jsonb_array_elements(p_lots) with ordinality requested(value, position)
      cross join lateral jsonb_array_elements_text(
        coalesce(requested.value -> 'option_ids', '[]'::jsonb)
      ) selected(option_id)
      group by requested.position
    ) option_counts
    where option_counts.option_count <> option_counts.distinct_option_count
  ) then
    raise exception 'Each Option can be selected only once per Lot'
      using errcode = '23505';
  end if;

  -- option_details: [{ option_id, quantity, locations: [text] }], optional, for Options of the same row.
  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    where jsonb_typeof(coalesce(requested.value -> 'option_details', '[]'::jsonb)) <> 'array'
  ) then
    raise exception 'The Option details of a row must be a list'
      using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    cross join lateral jsonb_array_elements(
      coalesce(requested.value -> 'option_details', '[]'::jsonb)
    ) detail(value)
    where jsonb_typeof(detail.value) <> 'object'
       or coalesce(detail.value ->> 'option_id', '') !~ '^[1-9][0-9]*$'
       or coalesce(detail.value ->> 'quantity', '1') !~ '^[1-9][0-9]?$'
       or jsonb_typeof(coalesce(detail.value -> 'locations', '[]'::jsonb)) <> 'array'
  ) then
    raise exception 'Every Option detail needs an Option, a quantity from 1 to 99 and a list of locations'
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    cross join lateral jsonb_array_elements(
      coalesce(requested.value -> 'option_details', '[]'::jsonb)
    ) detail(value)
    cross join lateral jsonb_array_elements(
      coalesce(detail.value -> 'locations', '[]'::jsonb)
    ) place(value)
    where jsonb_typeof(place.value) <> 'string'
       or btrim(place.value #>> '{}') = ''
       or char_length(btrim(place.value #>> '{}')) > 100
  ) then
    raise exception 'Every location needs between 1 and 100 characters'
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    cross join lateral jsonb_array_elements(
      coalesce(requested.value -> 'option_details', '[]'::jsonb)
    ) detail(value)
    where jsonb_array_length(coalesce(detail.value -> 'locations', '[]'::jsonb))
        > coalesce((detail.value ->> 'quantity')::integer, 1)
       or not exists (
         select 1
         from jsonb_array_elements_text(
           coalesce(requested.value -> 'option_ids', '[]'::jsonb)
         ) picked(value)
         where picked.value::bigint = (detail.value ->> 'option_id')::bigint
       )
  ) then
    raise exception 'An Option cannot have more locations than its quantity, and its details need it selected'
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from (
      select requested.position, detail.value ->> 'option_id' as option_id, count(*) as detail_count
      from jsonb_array_elements(p_lots) with ordinality requested(value, position)
      cross join lateral jsonb_array_elements(
        coalesce(requested.value -> 'option_details', '[]'::jsonb)
      ) detail(value)
      group by requested.position, detail.value ->> 'option_id'
    ) detail_counts
    where detail_counts.detail_count > 1
  ) then
    raise exception 'Each Option can have its details only once per Lot'
      using errcode = '23505';
  end if;

  select exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    where coalesce(
      (requested.value ->> 'is_utility_building')::boolean,
      v_legacy_all_utility
    )
  ) into v_has_utility;

  select version.utility_building
  into v_utility_enabled
  from valtrim.jobs job
  join valtrim.billing_setup_versions version
    on version.id = job.billing_setup_version_id
   and version.builder_id = job.builder_id
  where job.id = p_job_id
    and job.is_active
    and version.status in ('ACTIVE', 'SUPERSEDED')
  for update of job;

  if v_utility_enabled is null then
    raise exception 'Select an active Job with an available Billing Setup'
      using errcode = '23503';
  end if;
  if v_utility_enabled and not v_has_utility then
    raise exception 'Every Phase requires at least one Utility Building row for this Job Billing Setup'
      using errcode = '23514';
  elsif v_has_utility and not v_utility_enabled then
    raise exception 'Utility Building is inactive for this Job Billing Setup'
      using errcode = '23514';
  end if;

  if p_phase_id is null then
    select phase.id
    into v_phase_id
    from valtrim.phases phase
    where phase.job_id = p_job_id
      and phase.code = v_code
      and coalesce(phase.building, '') = v_building
      and phase.is_active
    for update;

    if v_phase_id is not null then
      raise exception 'This Phase and Building already exist for the selected Job'
        using errcode = '23505';
    end if;

    insert into valtrim.phases (job_id, code, building, is_utility_building)
    values (p_job_id, v_code, nullif(v_building, ''), false)
    returning id into v_phase_id;
  else
    select phase.id
    into v_phase_id
    from valtrim.phases phase
    where phase.id = p_phase_id
      and phase.job_id = p_job_id
      and phase.is_active
    for update;

    if v_phase_id is null then
      raise exception 'Select an active Phase from the selected Job'
        using errcode = '23503';
    end if;

    update valtrim.phases
    set code = v_code,
        building = nullif(v_building, ''),
        is_utility_building = false
    where id = v_phase_id;
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    where nullif(requested.value ->> 'id', '') is not null
      and not exists (
        select 1 from valtrim.lots lot
        where lot.id = (requested.value ->> 'id')::bigint
          and lot.phase_id = v_phase_id
      )
  ) then
    raise exception 'An existing row does not belong to the selected Phase'
      using errcode = '23503';
  end if;

  -- Before the rows are renamed below, so a message can name the Lot that is taken out.
  perform private.prepare_sequence_sheet_lots_removal(v_phase_id, array(
    select nullif(requested.value ->> 'id', '')::bigint
    from jsonb_array_elements(p_lots) requested(value)
    where nullif(requested.value ->> 'id', '') is not null
  ));

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    join valtrim.lots lot
      on lot.id = nullif(requested.value ->> 'id', '')::bigint
     and lot.phase_id = v_phase_id
    where lot.is_utility_building is distinct from coalesce(
      (requested.value ->> 'is_utility_building')::boolean,
      v_legacy_all_utility
    )
  ) then
    raise exception 'An existing row cannot change between Lot and Utility Building'
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    where not exists (
      select 1 from valtrim.plans plan
      where plan.id = (requested.value ->> 'plan_id')::bigint
        and plan.job_id = p_job_id
        and plan.is_active
    )
  ) then
    raise exception 'Every Phase row must use an active Plan from the selected Job'
      using errcode = '23503';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lots) requested(value)
    cross join lateral jsonb_array_elements_text(
      coalesce(requested.value -> 'option_ids', '[]'::jsonb)
    ) selected(option_id)
    where not exists (
      select 1 from valtrim.plan_options option
      where option.id = selected.option_id::bigint
        and option.plan_id = (requested.value ->> 'plan_id')::bigint
        and option.is_active
    )
  ) then
    raise exception 'Every selected Option must belong to the Lot Plan'
      using errcode = '23503';
  end if;

  update valtrim.lots
  set lot_number = 'SYNC-' || id::text
  where phase_id = v_phase_id;

  for v_lot in
    with requested_rows as (
      select
        nullif(requested.value ->> 'id', '')::bigint as id,
        requested.value,
        requested.position,
        coalesce(
          (requested.value ->> 'is_utility_building')::boolean,
          v_legacy_all_utility
        ) as is_utility_building
      from jsonb_array_elements(p_lots) with ordinality requested(value, position)
    ), normalized_rows as (
      select
        requested.id,
        requested.value,
        requested.position,
        requested.is_utility_building,
        sum(case when requested.is_utility_building then 1 else 0 end)
          over (order by requested.position) as utility_position
      from requested_rows requested
    )
    select
      requested.id,
      case
        when requested.is_utility_building
          then 'UTILITY-' || requested.utility_position::text
        else upper(btrim(requested.value ->> 'lot_number'))
      end as lot_number,
      (requested.value ->> 'plan_id')::bigint as plan_id,
      coalesce(
        (requested.value ->> 'is_reverse')::boolean,
        false
      ) as is_reverse,
      requested.value ? 'elevation' as has_elevation,
      nullif(upper(btrim(requested.value ->> 'elevation')), '') as elevation,
      case when requested.is_utility_building then '[]'::jsonb
        else coalesce(requested.value -> 'option_ids', '[]'::jsonb)
      end as option_ids,
      requested.is_utility_building,
      case when requested.is_utility_building
        then btrim(requested.value ->> 'utility_name')
        else null
      end as utility_name,
      (requested.position - 1)::integer as display_order,
      case when requested.is_utility_building then null::jsonb
        else requested.value -> 'option_details'
      end as option_details
    from normalized_rows requested
    order by requested.position
  loop
    if v_lot.id is null then
      insert into valtrim.lots (
        phase_id, job_id, plan_id, lot_number, is_reverse, elevation,
        is_utility_building, utility_name, display_order
      ) values (
        v_phase_id, p_job_id, v_lot.plan_id, v_lot.lot_number,
        v_lot.is_reverse, case when v_lot.is_utility_building then null else v_lot.elevation end,
        v_lot.is_utility_building, v_lot.utility_name,
        v_lot.display_order
      ) returning id into v_lot_id;
    else
      v_lot_id := v_lot.id;
      delete from valtrim.lot_options selected
      where selected.lot_id = v_lot_id
        and (
          selected.plan_id <> v_lot.plan_id
          or v_lot.is_utility_building
          or not exists (
            select 1
            from jsonb_array_elements_text(v_lot.option_ids) keep(option_id)
            where keep.option_id::bigint = selected.option_id
          )
        );

      update valtrim.lots
      set plan_id = v_lot.plan_id,
          lot_number = v_lot.lot_number,
          is_reverse = v_lot.is_reverse,
          elevation = case
            when v_lot.is_utility_building then null
            when v_lot.has_elevation then v_lot.elevation
            else valtrim.lots.elevation
          end,
          is_utility_building = v_lot.is_utility_building,
          utility_name = v_lot.utility_name,
          display_order = v_lot.display_order
      where id = v_lot_id and phase_id = v_phase_id;
    end if;

    if not v_lot.is_utility_building then
      if exists (
        select 1
        from jsonb_array_elements_text(v_lot.option_ids) selected(option_id)
        where not exists (
          select 1
          from valtrim.lot_options existing
          where existing.lot_id = v_lot_id
            and existing.option_id = selected.option_id::bigint
        )
          and private.current_option_price_id(selected.option_id::bigint) is null
      ) then
        raise exception 'Every Option added to a Phase needs a price (a number or NA)'
          using errcode = '23514';
      end if;

      insert into valtrim.lot_options (lot_id, plan_id, option_id, quantity, locations)
      select v_lot_id, v_lot.plan_id, wanted.option_id, wanted.quantity, wanted.locations
      from private.sequence_sheet_option_wants(v_lot.option_ids, v_lot.option_details) wanted
      where not exists (
        select 1
        from valtrim.lot_options existing
        where existing.lot_id = v_lot_id
          and existing.option_id = wanted.option_id
      );

      -- A save that sends no details leaves the quantity and locations of the kept Options as they are.
      if v_lot.option_details is not null then
        update valtrim.lot_options existing
        set quantity = wanted.quantity,
            locations = wanted.locations
        from private.sequence_sheet_option_wants(v_lot.option_ids, v_lot.option_details) wanted
        where existing.lot_id = v_lot_id
          and existing.option_id = wanted.option_id
          and (existing.quantity, existing.locations)
            is distinct from (wanted.quantity, wanted.locations);
      end if;
    end if;

    v_kept_lot_ids := array_append(v_kept_lot_ids, v_lot_id);
  end loop;

  delete from valtrim.lots lot
  where lot.phase_id = v_phase_id
    and not (lot.id = any(v_kept_lot_ids));

  return v_phase_id;
end;
$function$;

create function valtrim.save_sequence_sheet_phase(
  p_job_id bigint,
  p_phase_id bigint,
  p_code text,
  p_building text,
  p_lots jsonb,
  p_is_utility_building boolean,
  p_remove_from_calendar boolean
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kept bigint[];
  v_removed bigint[];
  v_activities bigint[];
  v_phase_id bigint;
begin
  if (select auth.uid()) is null
     or not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to change Sequence Sheets'
      using errcode = '42501';
  end if;

  if coalesce(p_remove_from_calendar, false) and p_phase_id is not null and jsonb_typeof(p_lots) = 'array' then
    -- The same order of locks as the save: the Phase first.
    perform 1
    from valtrim.phases phase
    where phase.id = p_phase_id and phase.job_id = p_job_id and phase.is_active
    for update;
    if not found then
      raise exception 'Select an active Phase from the selected Job' using errcode = '23503';
    end if;

    select coalesce(array_agg((requested.value ->> 'id')::bigint), '{}'::bigint[]) into v_kept
    from jsonb_array_elements(p_lots) requested(value)
    where coalesce(requested.value ->> 'id', '') ~ '^[1-9][0-9]{0,17}$';

    select array_agg(lot.id) into v_removed
    from valtrim.lots lot
    where lot.phase_id = p_phase_id and not (lot.id = any(v_kept));

    select array_agg(distinct own.activity_id) into v_activities
    from valtrim.production_activity_lots own
    join valtrim.production_activities activity on activity.id = own.activity_id
    where own.lot_id = any(v_removed)
      and activity.status = 'ACTIVE'::valtrim.production_activity_status;

    if v_activities is not null then
      perform 1 from valtrim.production_activities activity
      where activity.id = any(v_activities) order by activity.id for update;

      delete from valtrim.production_schedule_lots own
      using valtrim.production_schedules schedule
      where schedule.id = own.schedule_id
        and schedule.activity_id = any(v_activities)
        and own.lot_id = any(v_removed);
      delete from valtrim.production_activity_lots own
      where own.activity_id = any(v_activities) and own.lot_id = any(v_removed);

      -- An activity whose Lots are all gone leaves the Calendar, like one that is deleted there.
      update valtrim.production_activities activity
      set status = 'CANCELLED'::valtrim.production_activity_status, completed_at = null, cancelled_at = now()
      where activity.id = any(v_activities)
        and not exists (select 1 from valtrim.production_activity_lots own where own.activity_id = activity.id);

      -- A divided date left without Lots goes; a single one left is no longer divided.
      update valtrim.production_schedules schedule
      set is_active = false
      from valtrim.production_activities activity
      where activity.id = schedule.activity_id
        and activity.id = any(v_activities)
        and activity.status = 'ACTIVE'::valtrim.production_activity_status
        and schedule.is_active
        and not exists (select 1 from valtrim.production_schedule_lots own where own.schedule_id = schedule.id);

      update valtrim.production_schedules schedule
      set variant = 'BASE'::valtrim.production_schedule_variant
      from valtrim.production_activities activity
      where activity.id = schedule.activity_id
        and activity.id = any(v_activities)
        and activity.status = 'ACTIVE'::valtrim.production_activity_status
        and schedule.is_active
        and schedule.variant = 'DIVISION'::valtrim.production_schedule_variant
        and not exists (
          select 1 from valtrim.production_schedules other
          where other.stage_id = schedule.stage_id
            and other.is_active
            and other.variant = 'DIVISION'::valtrim.production_schedule_variant
            and other.id <> schedule.id
        );
    end if;
  end if;

  v_phase_id := valtrim.save_sequence_sheet_phase(
    p_job_id, p_phase_id, p_code, p_building, p_lots, p_is_utility_building
  );

  -- The first and last Lot of each event, with the numbers the save left.
  if v_activities is not null then
    update valtrim.production_schedules schedule
    set lot_start_label = range.first_lot, lot_end_label = range.last_lot
    from (
      select own.schedule_id,
        (array_agg(lot.lot_number order by private.lot_number_order(lot.lot_number) nulls last, lot.lot_number))[1] as first_lot,
        (array_agg(lot.lot_number order by private.lot_number_order(lot.lot_number) desc nulls first, lot.lot_number desc))[1] as last_lot
      from valtrim.production_schedule_lots own
      join valtrim.lots lot on lot.id = own.lot_id
      group by own.schedule_id
    ) range
    where range.schedule_id = schedule.id
      and schedule.activity_id = any(v_activities)
      and schedule.is_active;
  end if;

  return v_phase_id;
end;
$$;

comment on function valtrim.save_sequence_sheet_phase(bigint, bigint, text, text, jsonb, boolean, boolean) is
  'save_sequence_sheet_phase that, when asked, first takes the removed Lots out of their Calendar events.';
revoke all on function valtrim.save_sequence_sheet_phase(bigint, bigint, text, text, jsonb, boolean, boolean) from public, anon;
grant execute on function valtrim.save_sequence_sheet_phase(bigint, bigint, text, text, jsonb, boolean, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
