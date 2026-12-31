-- Correction plan, point 1 (22 Dec 2026): moving a visit counts the day a customer picked.
--
-- The day a customer picks on the proposal page is held until the coordinator approves it
-- (migration 20270108132900), and the Edge Function sends it among the held days it checked.
-- Migration 20270108134500 changed the lock order from an older copy of this function and lost
-- that part: it compared only the days of sent proposals, so moving a visit to a day with a
-- picked day of the same technician always failed with "The schedule changed", even after
-- reloading. It reads service_proposal_holds again, like registering, sending and picking.
-- The rest is the function as it is today, with its lock order. Same signature and grants.
begin;

create or replace function valtrim.reschedule_customer_service_appointment(
  p_actor_id uuid,
  p_appointment_id bigint,
  p_expected_appointment_updated_at timestamptz,
  p_expected_request_updated_at timestamptz,
  p_expected_appointment_ids bigint[],
  p_expected_option_ids bigint[],
  p_appointment jsonb,
  p_travel jsonb,
  p_reason valtrim.service_change_reason,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_note text := nullif(btrim(p_note), '');
  v_old valtrim.service_appointments%rowtype;
  v_request valtrim.service_requests%rowtype;
  v_time_zone text;
  v_technician_ids bigint[];
  v_window_starts_at timestamptz;
  v_day date;
  v_old_day date;
  v_lock record;
  v_current_ids bigint[];
  v_appointment_id bigint;
  v_leg jsonb;
begin
  perform private.require_customer_service_coordinator_id(p_actor_id);
  if p_reason is null or p_reason not in ('CUSTOMER_ASKED', 'BUILDER_ASKED', 'TECHNICIAN_UNAVAILABLE', 'WEATHER', 'OTHER') then
    raise exception 'Choose why the visit moves' using errcode = '22023';
  end if;
  if (p_reason = 'OTHER' and v_note is null) or char_length(v_note) > 500 then
    raise exception 'Describe the reason in 500 characters or fewer' using errcode = '22023';
  end if;
  if p_appointment is null or jsonb_typeof(p_appointment) <> 'object'
     or jsonb_typeof(p_appointment -> 'technicianIds') <> 'array'
     or p_travel is null or jsonb_typeof(p_travel) <> 'array' then
    raise exception 'Appointment and travel information are required' using errcode = '22023';
  end if;
  begin
    select array_agg(value::bigint order by value::bigint)
    into v_technician_ids
    from jsonb_array_elements_text(p_appointment -> 'technicianIds') technician(value);
    v_window_starts_at := (p_appointment ->> 'windowStartsAt')::timestamptz;
  exception
    when invalid_text_representation or datetime_field_overflow then
      raise exception 'Appointment technicians or window have an invalid value' using errcode = '22023';
  end;
  if v_technician_ids is null or v_window_starts_at is null then
    raise exception 'Appointment technicians and window are required' using errcode = '22023';
  end if;

  select * into v_old from valtrim.service_appointments where id = p_appointment_id;
  if not found then
    raise exception 'The visit was not found' using errcode = 'P0002';
  end if;
  select settings.time_zone into strict v_time_zone
  from valtrim.service_scheduling_settings settings where settings.id = 1;
  v_day := (v_window_starts_at at time zone v_time_zone)::date;
  v_old_day := (v_old.window_starts_at at time zone v_time_zone)::date;

  -- Lock every technician day the move touches, the old and the new, in the one order every
  -- writer uses (technician, then day; finding 1, 8 Dec 2026) so concurrent writers cannot
  -- deadlock.
  for v_lock in
    select distinct key.lock_day, key.technician_id
    from (
      select v_old_day as lock_day, unnest(v_old.technician_ids) as technician_id
      union all
      select v_day, unnest(v_technician_ids)
    ) key
    order by key.technician_id, key.lock_day
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(format('service-appointments:%s:%s', v_lock.technician_id, v_lock.lock_day), 0)
    );
  end loop;

  select * into v_old from valtrim.service_appointments where id = p_appointment_id for update;
  if p_expected_appointment_updated_at is null or v_old.updated_at is distinct from p_expected_appointment_updated_at then
    raise exception 'This visit changed after you opened it. Reload and try again.' using errcode = '40001';
  end if;
  if not v_old.is_current or v_old.state <> 'SCHEDULED' then
    raise exception 'Only a scheduled visit can be moved' using errcode = '55000';
  end if;
  -- A visit under way can still move until its window ends (P2).
  if v_old.window_ends_at <= pg_catalog.now() then
    raise exception 'This visit already ended and cannot be moved' using errcode = '55000';
  end if;

  select * into v_request from valtrim.service_requests where id = v_old.request_id for update;
  if p_expected_request_updated_at is null or v_request.updated_at is distinct from p_expected_request_updated_at then
    raise exception 'This request changed after you opened it. Reload requests and review the plan again.'
      using errcode = '40001';
  end if;
  if v_request.workflow_stage not in ('CONFIRMED', 'WORKING') or v_request.closed_at is not null then
    raise exception 'Only a confirmed visit can be moved' using errcode = '55000';
  end if;

  -- The day the Edge Function checked, without the visit that moves.
  select coalesce(array_agg(appointment.id order by appointment.id), '{}'::bigint[])
  into v_current_ids
  from valtrim.service_appointments appointment
  where appointment.is_current
    and appointment.id <> p_appointment_id
    and appointment.technician_ids && v_technician_ids
    and (appointment.window_starts_at at time zone v_time_zone)::date = v_day;
  if v_current_ids is distinct from (
    select coalesce(array_agg(expected.id order by expected.id), '{}'::bigint[])
    from (select distinct unnest(coalesce(p_expected_appointment_ids, '{}'::bigint[])) as id) expected
  ) then
    raise exception 'The schedule changed. Review the plan again.' using errcode = '40001';
  end if;
  -- Every held day, also the one a customer picked and nobody approved yet (2 Dec 2026).
  select coalesce(array_agg(held.option_id order by held.option_id), '{}'::bigint[])
  into v_current_ids
  from valtrim.service_proposal_holds held
  where held.technician_ids && v_technician_ids
    and (held.window_starts_at at time zone v_time_zone)::date = v_day;
  if v_current_ids is distinct from (
    select coalesce(array_agg(expected.id order by expected.id), '{}'::bigint[])
    from (select distinct unnest(coalesce(p_expected_option_ids, '{}'::bigint[])) as id) expected
  ) then
    raise exception 'The schedule changed. Review the plan again.' using errcode = '40001';
  end if;

  perform pg_catalog.set_config('valtrim.appointment_change', 'MOVE', true);
  update valtrim.service_appointments
  set state = 'CANCELLED', is_current = false, cancelled_at = pg_catalog.now(),
      change_reason = p_reason,
      cancel_reason = coalesce(v_note, private.service_change_reason_label(p_reason)),
      updated_by = p_actor_id
  where id = p_appointment_id;
  perform pg_catalog.set_config('valtrim.appointment_change', '', true);

  -- The customer agreed the new day with the coordinator: it comes from no proposal.
  begin
    insert into valtrim.service_appointments (
      request_id, technician_ids, window_starts_at, window_ends_at, starts_at, ends_at,
      pickup_minutes, acceptance, accepted_via, state, is_current, confirmed_at,
      rescheduled_from_id, created_by, updated_by
    ) values (
      v_old.request_id, v_technician_ids, v_window_starts_at,
      (p_appointment ->> 'windowEndsAt')::timestamptz,
      (p_appointment ->> 'startsAt')::timestamptz,
      (p_appointment ->> 'endsAt')::timestamptz,
      (p_appointment ->> 'pickupMinutes')::smallint,
      v_old.acceptance, 'COORDINATOR', 'SCHEDULED', true, pg_catalog.now(),
      p_appointment_id, p_actor_id, p_actor_id
    ) returning id into v_appointment_id;
  exception
    when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
      raise exception 'Appointment times or pickup have an invalid value' using errcode = '22023';
  end;

  for v_leg in select value from jsonb_array_elements(p_travel) loop
    insert into valtrim.service_travel_estimates (
      from_request_id, to_request_id, minutes, source, created_by, updated_by
    ) values (
      (v_leg ->> 'fromRequestId')::bigint, (v_leg ->> 'toRequestId')::bigint,
      (v_leg ->> 'minutes')::smallint, 'MANUAL', p_actor_id, p_actor_id
    )
    on conflict (from_request_id, to_request_id) do update
      set minutes = excluded.minutes, source = excluded.source, updated_by = excluded.updated_by;
  end loop;

  -- A visit moved while under way waits again for its new window.
  update valtrim.service_requests
  set workflow_stage = 'CONFIRMED', updated_by = p_actor_id
  where id = v_old.request_id;

  return jsonb_build_object(
    'appointmentId', v_appointment_id,
    'previousAppointmentId', p_appointment_id,
    'requestId', v_old.request_id
  );
end;
$function$;

notify pgrst, 'reload schema';

commit;
