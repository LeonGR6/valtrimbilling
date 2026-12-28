-- Saving a Phase or a Calendar activity without losing what someone else saved meanwhile, and Lots
-- added to a Phase that is already on the Calendar (2026-12-28).
--
-- * A save replaces the whole Phase (the Lots that are not sent are deleted) or the whole activity
--   (EXT, DM and HW together), so a page opened hours ago put back old dates, took out Lots and undid
--   Options of a Purchase Order. The page now reads the current state right before saving, joins the
--   changes of both, and saves only if that state is still the current one: *_state gives it with a
--   version, and the *_checked saves refuse another version with a hint (PHASE_CHANGED,
--   ACTIVITY_CHANGED) so the page reads and joins again.
-- * A Calendar activity always has every Lot of its Phase, but only when it was created. A Lot added
--   later stayed out with no way in. save_sequence_sheet_phase_checked puts it in the events, after
--   the person is told which ones (hint LOTS_ON_CALENDAR, the same question as for a removed Lot).
--
-- The saves used until now stay as they are for pages that are still open.

begin;

-- What the forms edit, as one value whose text is the same while nothing changes ---------------

create function private.sequence_sheet_phase_state(p_phase_id bigint)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'code', phase.code,
    'building', coalesce(phase.building, ''),
    'lots', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', lot.id,
        'lot_number', lot.lot_number,
        'utility_name', lot.utility_name,
        'plan_id', lot.plan_id,
        'is_reverse', lot.is_reverse,
        'elevation', lot.elevation,
        'is_utility_building', lot.is_utility_building,
        'options', coalesce((
          select jsonb_agg(jsonb_build_object(
            'option_id', selected.option_id, 'quantity', selected.quantity, 'locations', to_jsonb(selected.locations)
          ) order by selected.option_id)
          from valtrim.lot_options selected where selected.lot_id = lot.id
        ), '[]'::jsonb)
      ) order by lot.display_order, lot.id)
      from valtrim.lots lot where lot.phase_id = phase.id
    ), '[]'::jsonb)
  )
  from valtrim.phases phase
  where phase.id = p_phase_id and phase.is_active;
$$;

create function private.production_activity_state(p_activity_id bigint)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'notes', activity.notes,
    'lot_ids', coalesce((
      select jsonb_agg(own.lot_id order by own.lot_id)
      from valtrim.production_activity_lots own where own.activity_id = activity.id
    ), '[]'::jsonb),
    'stages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'type', stage.stage_type,
        'orderMaterial', stage.order_material,
        'schedules', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', schedule.id,
            'variant', schedule.variant,
            'date', schedule.scheduled_date,
            'dateOwner', schedule.date_owner,
            'note', schedule.note,
            'confirmed', schedule.is_confirmed,
            'lotIds', coalesce((
              select jsonb_agg(own.lot_id order by own.lot_id)
              from valtrim.production_schedule_lots own where own.schedule_id = schedule.id
            ), '[]'::jsonb)
          ) order by schedule.id)
          from valtrim.production_schedules schedule where schedule.stage_id = stage.id and schedule.is_active
        ), '[]'::jsonb)
      ) order by stage.stage_type)
      from valtrim.production_stages stage where stage.activity_id = activity.id and stage.is_enabled
    ), '[]'::jsonb)
  )
  from valtrim.production_activities activity
  where activity.id = p_activity_id
    and activity.status = 'ACTIVE'::valtrim.production_activity_status;
$$;

create function private.require_scheduling_access()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
     or not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to change Sequence Sheets or the Production calendar'
      using errcode = '42501';
  end if;
end;
$$;

create function valtrim.sequence_sheet_phase_state(p_phase_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_state jsonb;
begin
  perform private.require_scheduling_access();
  v_state := private.sequence_sheet_phase_state(p_phase_id);
  if v_state is null then
    raise exception 'This Phase was deleted' using errcode = '23514';
  end if;
  return v_state || jsonb_build_object('version', md5(v_state::text));
end;
$$;

create function valtrim.production_activity_state(p_activity_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_state jsonb;
begin
  perform private.require_scheduling_access();
  v_state := private.production_activity_state(p_activity_id);
  if v_state is null then
    raise exception 'This activity was deleted from the Calendar' using errcode = '23514';
  end if;
  return v_state || jsonb_build_object('version', md5(v_state::text));
end;
$$;

-- The Calendar -------------------------------------------------------------------------------

create function valtrim.save_production_activity_checked(
  p_activity_id bigint,
  p_phase_id bigint,
  p_lot_ids bigint[],
  p_stages jsonb,
  p_notes text,
  p_version text
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_scheduling_access();

  -- The same order of locks as the save: the Phase, then the activity.
  perform 1 from valtrim.phases phase where phase.id = p_phase_id for update;
  perform 1 from valtrim.production_activities activity where activity.id = p_activity_id for update;
  if md5(private.production_activity_state(p_activity_id)::text) is distinct from p_version then
    raise exception 'This activity was changed while it was being saved'
      using errcode = '23514', hint = 'ACTIVITY_CHANGED';
  end if;

  return private.save_production_activity(p_activity_id, p_phase_id, p_lot_ids, p_stages, p_notes);
end;
$$;

-- Lots that come into a scheduled Phase go to every event of its activity. In a divided stage each
-- goes to the date whose range has its number, else to the nearest one: ranges never cross.
create function private.add_lots_to_production(p_activity_ids bigint[], p_lot_ids bigint[])
returns void
language plpgsql
set search_path = ''
as $$
begin
  insert into valtrim.production_activity_lots (activity_id, phase_id, lot_id)
  select activity.id, activity.phase_id, lot.id
  from valtrim.production_activities activity
  join valtrim.lots lot on lot.phase_id = activity.phase_id and lot.id = any(p_lot_ids) and not lot.is_utility_building
  where activity.id = any(p_activity_ids)
  on conflict do nothing;

  insert into valtrim.production_schedule_lots (schedule_id, lot_id)
  select schedule.id, own.lot_id
  from valtrim.production_activity_lots own
  join valtrim.production_schedules schedule on schedule.activity_id = own.activity_id and schedule.is_active
  join valtrim.production_stages stage on stage.id = schedule.stage_id and stage.is_enabled
  where own.activity_id = any(p_activity_ids)
    and own.lot_id = any(p_lot_ids)
    and schedule.variant <> 'DIVISION'::valtrim.production_schedule_variant
  union all
  select nearest.schedule_id, own.lot_id
  from valtrim.production_activity_lots own
  join valtrim.lots lot on lot.id = own.lot_id
  join valtrim.production_stages stage on stage.activity_id = own.activity_id and stage.is_enabled
  cross join lateral (
    select divided.schedule_id
    from (
      select schedule.id as schedule_id,
        min(private.lot_number_order(other.lot_number)) as first_lot,
        max(private.lot_number_order(other.lot_number)) as last_lot
      from valtrim.production_schedules schedule
      left join valtrim.production_schedule_lots held on held.schedule_id = schedule.id
      left join valtrim.lots other on other.id = held.lot_id
      where schedule.stage_id = stage.id
        and schedule.is_active
        and schedule.variant = 'DIVISION'::valtrim.production_schedule_variant
      group by schedule.id
    ) divided
    order by
      case
        when private.lot_number_order(lot.lot_number) between divided.first_lot and divided.last_lot then 0
        else least(
          abs(private.lot_number_order(lot.lot_number) - divided.first_lot),
          abs(private.lot_number_order(lot.lot_number) - divided.last_lot)
        )
      end nulls last,
      divided.schedule_id
    limit 1
  ) nearest
  where own.activity_id = any(p_activity_ids)
    and own.lot_id = any(p_lot_ids)
  on conflict do nothing;

  -- When every Lot was replaced, a divided date can be left without any.
  update valtrim.production_schedules schedule
  set is_active = false
  where schedule.activity_id = any(p_activity_ids)
    and schedule.is_active
    and not exists (select 1 from valtrim.production_schedule_lots own where own.schedule_id = schedule.id);
  update valtrim.production_schedules schedule
  set variant = 'BASE'::valtrim.production_schedule_variant
  where schedule.activity_id = any(p_activity_ids)
    and schedule.is_active
    and schedule.variant = 'DIVISION'::valtrim.production_schedule_variant
    and not exists (
      select 1 from valtrim.production_schedules other
      where other.stage_id = schedule.stage_id
        and other.is_active
        and other.variant = 'DIVISION'::valtrim.production_schedule_variant
        and other.id <> schedule.id
    );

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
    and schedule.activity_id = any(p_activity_ids)
    and schedule.is_active
    and (schedule.lot_start_label, schedule.lot_end_label) is distinct from (range.first_lot, range.last_lot);
end;
$$;

-- The Phase ----------------------------------------------------------------------------------

create function valtrim.save_sequence_sheet_phase_checked(
  p_job_id bigint,
  p_phase_id bigint,
  p_code text,
  p_building text,
  p_lots jsonb,
  p_version text,
  p_calendar_confirmed boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before bigint[];
  v_added bigint[];
  v_activities bigint[];
  v_phase_id bigint;
  v_hint text;
  v_detail text;
  v_question jsonb;
begin
  perform private.require_scheduling_access();

  if p_phase_id is null then
    v_phase_id := valtrim.save_sequence_sheet_phase(p_job_id, null, p_code, p_building, p_lots, false);
    return jsonb_build_object('phase_id', v_phase_id);
  end if;

  perform 1 from valtrim.phases phase
  where phase.id = p_phase_id and phase.job_id = p_job_id and phase.is_active
  for update;
  if not found then
    raise exception 'This Phase was deleted' using errcode = '23514';
  end if;
  if p_version is not null and md5(private.sequence_sheet_phase_state(p_phase_id)::text) <> p_version then
    raise exception 'This Phase was changed while it was being saved'
      using errcode = '23514', hint = 'PHASE_CHANGED';
  end if;

  select array_agg(lot.id) into v_before from valtrim.lots lot where lot.phase_id = p_phase_id;
  select array_agg(activity.id) into v_activities
  from valtrim.production_activities activity
  where activity.phase_id = p_phase_id
    and activity.status = 'ACTIVE'::valtrim.production_activity_status;

  begin
    v_phase_id := valtrim.save_sequence_sheet_phase(p_job_id, p_phase_id, p_code, p_building, p_lots, false, false);
  exception when check_violation then
    get stacked diagnostics v_hint = pg_exception_hint, v_detail = pg_exception_detail;
    if v_hint is distinct from 'LOTS_ON_CALENDAR' then
      raise;
    end if;
    v_question := v_detail::jsonb;
    v_phase_id := valtrim.save_sequence_sheet_phase(p_job_id, p_phase_id, p_code, p_building, p_lots, false, true);
  end;

  select array_agg(lot.id) into v_added
  from valtrim.lots lot
  where lot.phase_id = p_phase_id
    and not lot.is_utility_building
    and not (lot.id = any(coalesce(v_before, '{}'::bigint[])));

  if v_added is not null and v_activities is not null then
    -- Every Lot was replaced: the dates are for the new ones.
    update valtrim.production_activities activity
    set status = 'ACTIVE'::valtrim.production_activity_status, cancelled_at = null
    where activity.id = any(v_activities)
      and activity.status = 'CANCELLED'::valtrim.production_activity_status;

    perform private.add_lots_to_production(v_activities, v_added);

    v_question := coalesce(v_question, '{}'::jsonb) || jsonb_build_object(
      'cancels_activity', false,
      'added', jsonb_build_object(
        'lots', private.sequence_sheet_lot_names(v_added),
        'events', (
          select jsonb_agg(jsonb_build_object(
            'type', stage.stage_type, 'variant', schedule.variant, 'date', schedule.scheduled_date
          ) order by schedule.scheduled_date, schedule.id)
          from valtrim.production_schedules schedule
          join valtrim.production_stages stage on stage.id = schedule.stage_id
          where schedule.activity_id = any(v_activities)
            and schedule.is_active
            and exists (
              select 1 from valtrim.production_schedule_lots own
              where own.schedule_id = schedule.id and own.lot_id = any(v_added)
            )
        )
      )
    );
  end if;

  -- Everything above is undone: the person answers first.
  if v_question is not null and not coalesce(p_calendar_confirmed, false) then
    raise exception 'This Phase is on the Calendar, and its events change with its Lots'
      using errcode = '23514', hint = 'LOTS_ON_CALENDAR', detail = v_question::text;
  end if;

  return jsonb_build_object('phase_id', v_phase_id, 'calendar', v_question);
end;
$$;

revoke all on function private.sequence_sheet_phase_state(bigint) from public, anon, authenticated;
revoke all on function private.production_activity_state(bigint) from public, anon, authenticated;
revoke all on function private.require_scheduling_access() from public, anon, authenticated;
revoke all on function private.add_lots_to_production(bigint[], bigint[]) from public, anon, authenticated;
revoke all on function valtrim.sequence_sheet_phase_state(bigint) from public, anon;
revoke all on function valtrim.production_activity_state(bigint) from public, anon;
revoke all on function valtrim.save_production_activity_checked(bigint, bigint, bigint[], jsonb, text, text) from public, anon;
revoke all on function valtrim.save_sequence_sheet_phase_checked(bigint, bigint, text, text, jsonb, text, boolean) from public, anon;
grant execute on function valtrim.sequence_sheet_phase_state(bigint) to authenticated, service_role;
grant execute on function valtrim.production_activity_state(bigint) to authenticated, service_role;
grant execute on function valtrim.save_production_activity_checked(bigint, bigint, bigint[], jsonb, text, text) to authenticated, service_role;
grant execute on function valtrim.save_sequence_sheet_phase_checked(bigint, bigint, text, text, jsonb, text, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
