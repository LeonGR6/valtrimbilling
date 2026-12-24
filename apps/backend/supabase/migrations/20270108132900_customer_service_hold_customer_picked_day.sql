-- Hold the day the customer picks (2 Dec 2026).
--
-- When none of the offered days works, the customer page shows up to three other days the
-- planner found when the proposal was sent (block B, step B5). Until now the day the
-- customer picked was not held until the coordinator approved it: another request could
-- take it in between, and the customer had been told that day.
--
-- Now:
-- - The page picks a day through valtrim.choose_customer_service_proposal_day. The Edge
--   Function checks the day again with the same capacity rules as a visit; the RPC records
--   the counter-proposal as before and keeps the picked day as option 3 of the proposal, in
--   one step, under the same technician-day locks as registering and sending, and refuses it
--   if the technicians' schedule changed since that check.
-- - service_proposal_holds lists that day while the coordinator has not acted on it: the
--   request is still Ready to propose and has no newer proposal. Approving it (registering
--   the visit), sending a new proposal, closing the request or moving it to another stage
--   releases it. picked_by_customer tells it apart from the days of a sent proposal.
-- - Registering, moving and sending read the held days from that view, so the picked day
--   occupies its technicians like the days of a sent proposal, and what holds a day is
--   defined in one place. Otherwise unchanged from 20261125160000, 20261127150000 and
--   20270108132700.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Option 3 is the other day the customer picked; 1 and 2 are the days offered.
alter table valtrim.service_proposal_options
  drop constraint service_proposal_options_option_number_check,
  add constraint service_proposal_options_option_number_check check (option_number between 1 and 3);
comment on column valtrim.service_proposal_options.option_number is
  '1 or 2: the days offered. 3: the other day the customer picked on the proposal page (2 Dec 2026), held until the coordinator approves or replaces it.';

create or replace view valtrim.service_proposal_holds
with (security_invoker = true) as
select
  option.id as option_id,
  option.option_number,
  proposal.id as proposal_id,
  proposal.request_id,
  request.folio,
  proposal.sent_at,
  option.technician_ids,
  option.window_starts_at,
  option.window_ends_at,
  option.starts_at,
  option.ends_at,
  option.pickup_minutes,
  proposal.status = 'COUNTER_PROPOSED' as picked_by_customer
from valtrim.service_proposal_options option
join valtrim.service_proposals proposal on proposal.id = option.proposal_id
join valtrim.service_requests request on request.id = proposal.request_id
where proposal.status = 'SENT'
   or (proposal.status = 'COUNTER_PROPOSED' and option.option_number = 3
     and request.workflow_stage = 'READY_TO_PROPOSE' and request.closed_at is null
     and not exists (
       select 1 from valtrim.service_proposals newer
       where newer.request_id = proposal.request_id and newer.id > proposal.id
     ));
comment on view valtrim.service_proposal_holds is
  'Days that occupy their technicians like appointments: the options of SENT proposals until the customer answers, and the other day a customer picked (picked_by_customer) until the coordinator approves or replaces it.';

-- The customer picks one of the other days on the proposal page. Service role only: the
-- Edge Function customer-service-proposal-response checks the day against the
-- technicians' schedule first and passes what it saw (their current appointments and held
-- days that day). Records the counter-proposal like decline_customer_service_proposal and
-- holds the day as option 3.
create function valtrim.choose_customer_service_proposal_day(
  p_proposal_id bigint,
  p_option jsonb,
  p_counter_day_part text,
  p_note text,
  p_expected_appointment_ids bigint[],
  p_expected_option_ids bigint[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_time_zone text;
  v_slot record;
  v_day date;
  v_technician_id bigint;
  v_proposal valtrim.service_proposals%rowtype;
  v_current_ids bigint[];
  v_option_id bigint;
  v_answer jsonb;
begin
  if p_option is null or jsonb_typeof(p_option) is distinct from 'object'
     or jsonb_typeof(p_option -> 'technicianIds') is distinct from 'array'
     or p_option -> 'technicianIds' = '[]'::jsonb
     or p_option ->> 'windowStartsAt' is null then
    raise exception 'The picked day needs technicians and a window' using errcode = '22023';
  end if;
  select settings.time_zone into strict v_time_zone
  from valtrim.service_scheduling_settings settings where settings.id = 1;
  begin
    select * into strict v_slot from private.service_proposal_option_slots(pg_catalog.jsonb_build_array(p_option));
  exception
    when data_exception then
      raise exception 'The picked day has an invalid value' using errcode = '22023';
  end;
  if cardinality(v_slot.technician_ids) <> (
      select count(distinct technician_id) from unnest(v_slot.technician_ids) technician_id
    )
    or exists (
      select 1 from unnest(v_slot.technician_ids) technician_id
      where not exists (
        select 1 from valtrim.people person
        join valtrim.person_roles person_role
          on person_role.person_id = person.id and person_role.role = 'SERVICE_TECHNICIAN'
        where person.id = technician_id and person.is_active
      )
    ) then
    raise exception 'Technicians must be distinct, active and have the SERVICE_TECHNICIAN role'
      using errcode = '23514';
  end if;
  v_day := (v_slot.window_starts_at at time zone v_time_zone)::date;

  -- Same locks as registering and sending, in technician order (the slot sorts them).
  foreach v_technician_id in array v_slot.technician_ids loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(format('service-appointments:%s:%s', v_technician_id, v_day), 0)
    );
  end loop;

  select * into v_proposal from valtrim.service_proposals where id = p_proposal_id for update;
  if not found then
    raise exception 'The proposal was not found' using errcode = 'P0002';
  end if;
  -- A repeated click returns the first answer.
  if v_proposal.status = 'COUNTER_PROPOSED' then
    select option.id into v_option_id from valtrim.service_proposal_options option
    where option.proposal_id = p_proposal_id and option.option_number = 3;
    if found then
      return jsonb_build_object('proposalId', p_proposal_id, 'requestId', v_proposal.request_id,
        'status', 'COUNTER_PROPOSED', 'optionId', v_option_id, 'alreadyRecorded', true);
    end if;
  end if;
  if v_proposal.status <> 'SENT' then
    raise exception 'This proposal was already answered or cancelled' using errcode = '55000';
  end if;
  if v_slot.window_starts_at <= pg_catalog.now() then
    raise exception 'This day has already started or passed' using errcode = '55000';
  end if;

  -- The day the Edge Function checked must be unchanged: the same current appointments and
  -- the same held days for these technicians (this proposal's own days among them).
  select coalesce(array_agg(appointment.id order by appointment.id), '{}'::bigint[])
  into v_current_ids
  from valtrim.service_appointments appointment
  where appointment.is_current
    and appointment.technician_ids && v_slot.technician_ids
    and (appointment.window_starts_at at time zone v_time_zone)::date = v_day;
  if v_current_ids is distinct from (
    select coalesce(array_agg(expected.id order by expected.id), '{}'::bigint[])
    from (select distinct unnest(coalesce(p_expected_appointment_ids, '{}'::bigint[])) as id) expected
  ) then
    raise exception 'The schedule changed. Check the day again.' using errcode = '40001';
  end if;
  select coalesce(array_agg(held.option_id order by held.option_id), '{}'::bigint[])
  into v_current_ids
  from valtrim.service_proposal_holds held
  where held.technician_ids && v_slot.technician_ids
    and (held.window_starts_at at time zone v_time_zone)::date = v_day;
  if v_current_ids is distinct from (
    select coalesce(array_agg(expected.id order by expected.id), '{}'::bigint[])
    from (select distinct unnest(coalesce(p_expected_option_ids, '{}'::bigint[])) as id) expected
  ) then
    raise exception 'The schedule changed. Check the day again.' using errcode = '40001';
  end if;

  -- The answer as before (request back to Ready to propose, the offered days released)...
  v_answer := valtrim.decline_customer_service_proposal(null, p_proposal_id, array[v_day], p_counter_day_part, p_note);
  -- ...and the picked day held until the coordinator acts.
  begin
    insert into valtrim.service_proposal_options (
      proposal_id, option_number, technician_ids, window_starts_at, window_ends_at,
      starts_at, ends_at, pickup_minutes
    ) values (
      p_proposal_id, 3, v_slot.technician_ids, v_slot.window_starts_at, v_slot.window_ends_at,
      v_slot.starts_at, v_slot.ends_at, v_slot.pickup_minutes
    )
    returning id into v_option_id;
  exception
    when data_exception then
      raise exception 'The picked day has an invalid value' using errcode = '22023';
  end;
  return v_answer || jsonb_build_object('optionId', v_option_id);
end;
$function$;
revoke all on function valtrim.choose_customer_service_proposal_day(bigint, jsonb, text, text, bigint[], bigint[])
  from public, anon, authenticated;
grant execute on function valtrim.choose_customer_service_proposal_day(bigint, jsonb, text, text, bigint[], bigint[])
  to service_role;
comment on function valtrim.choose_customer_service_proposal_day(bigint, jsonb, text, text, bigint[], bigint[]) is
  'Service role only. The customer picks another day on the proposal page: records the counter-proposal and holds that day (option 3) until the coordinator approves or replaces it. Rejects a changed technician day with 40001.';

-- Registering, moving and sending count the held days from service_proposal_holds.
CREATE OR REPLACE FUNCTION valtrim.register_customer_service_appointment(p_actor_id uuid, p_request_id bigint, p_expected_request_updated_at timestamp with time zone, p_expected_appointment_ids bigint[], p_appointment jsonb, p_travel jsonb, p_expected_option_ids bigint[] DEFAULT '{}'::bigint[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_request valtrim.service_requests%rowtype;
  v_time_zone text;
  v_technician_ids bigint[];
  v_window_starts_at timestamptz;
  v_day date;
  v_technician_id bigint;
  v_current_ids bigint[];
  v_appointment_id bigint;
  v_leg jsonb;
begin
  if not exists (
    select 1 from valtrim.app_users app_user
    where app_user.id = p_actor_id and app_user.is_active
      and private.user_has_customer_service_access(app_user.id)
  ) then
    raise exception 'You do not have permission to register Customer Service appointments'
      using errcode = '42501';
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

  select settings.time_zone into strict v_time_zone
  from valtrim.service_scheduling_settings settings where settings.id = 1;
  v_day := (v_window_starts_at at time zone v_time_zone)::date;

  -- Serialize every write that touches these technicians on this day. Ordered
  -- locks keep two concurrent registrations from deadlocking.
  foreach v_technician_id in array v_technician_ids loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(format('service-appointments:%s:%s', v_technician_id, v_day), 0)
    );
  end loop;

  select * into v_request from valtrim.service_requests where id = p_request_id for update;
  if not found then
    raise exception 'The Customer Service request was not found' using errcode = 'P0002';
  end if;
  if p_expected_request_updated_at is null
     or v_request.updated_at is distinct from p_expected_request_updated_at then
    raise exception 'This request changed after you opened it. Reload requests and review the plan again.'
      using errcode = '40001';
  end if;
  if v_request.workflow_stage not in ('READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'NEEDS_CONTACT')
     or v_request.closed_at is not null then
    raise exception 'Only an open request waiting for a proposal can get an appointment'
      using errcode = '55000';
  end if;
  -- Its days stay held until the customer answers; the answer is recorded on the
  -- proposal (accept, reject or counter-propose) or the proposal is cancelled first.
  if exists (
    select 1 from valtrim.service_proposals proposal
    where proposal.request_id = p_request_id and proposal.status = 'SENT'
  ) then
    raise exception 'This request has a proposal waiting for the customer. Record the customer''s answer or cancel the proposal first.'
      using errcode = '55000';
  end if;

  select coalesce(array_agg(appointment.id order by appointment.id), '{}'::bigint[])
  into v_current_ids
  from valtrim.service_appointments appointment
  where appointment.is_current
    and appointment.technician_ids && v_technician_ids
    and (appointment.window_starts_at at time zone v_time_zone)::date = v_day;
  if v_current_ids is distinct from (
    select coalesce(array_agg(expected.id order by expected.id), '{}'::bigint[])
    from (select distinct unnest(coalesce(p_expected_appointment_ids, '{}'::bigint[])) as id) expected
  ) then
    raise exception 'The schedule changed. Review the plan again.' using errcode = '40001';
  end if;
  -- Held days (service_proposal_holds) occupy their technicians like appointments.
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

  begin
    insert into valtrim.service_appointments (
      request_id, technician_ids, window_starts_at, window_ends_at, starts_at, ends_at,
      pickup_minutes, acceptance, state, is_current, confirmed_at,
      created_by, updated_by
    ) values (
      p_request_id, v_technician_ids, v_window_starts_at,
      (p_appointment ->> 'windowEndsAt')::timestamptz,
      (p_appointment ->> 'startsAt')::timestamptz,
      (p_appointment ->> 'endsAt')::timestamptz,
      (p_appointment ->> 'pickupMinutes')::smallint,
      (p_appointment ->> 'acceptance')::valtrim.service_appointment_acceptance,
      'SCHEDULED', true, pg_catalog.now(), p_actor_id, p_actor_id
    ) returning id into v_appointment_id;
  exception
    when invalid_text_representation or datetime_field_overflow or numeric_value_out_of_range then
      raise exception 'Appointment times, pickup or acceptance have an invalid value' using errcode = '22023';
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

  -- The workflow trigger records the history with updated_by as the actor.
  update valtrim.service_requests
  set workflow_stage = 'CONFIRMED', updated_by = p_actor_id
  where id = p_request_id;

  return jsonb_build_object('appointmentId', v_appointment_id, 'requestId', p_request_id);
end;
$function$;

CREATE OR REPLACE FUNCTION valtrim.reschedule_customer_service_appointment(p_actor_id uuid, p_appointment_id bigint, p_expected_appointment_updated_at timestamp with time zone, p_expected_request_updated_at timestamp with time zone, p_expected_appointment_ids bigint[], p_expected_option_ids bigint[], p_appointment jsonb, p_travel jsonb, p_reason valtrim.service_change_reason, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  -- Lock every technician day the move touches, the old and the new, in one order (day,
  -- then technician) so concurrent writers cannot deadlock.
  for v_lock in
    select distinct key.lock_day, key.technician_id
    from (
      select v_old_day as lock_day, unnest(v_old.technician_ids) as technician_id
      union all
      select v_day, unnest(v_technician_ids)
    ) key
    order by key.lock_day, key.technician_id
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

CREATE OR REPLACE FUNCTION valtrim.send_customer_service_proposal(p_actor_id uuid, p_request_id bigint, p_expected_request_updated_at timestamp with time zone, p_expected_appointment_ids bigint[], p_expected_option_ids bigint[], p_sender_mailbox text, p_options jsonb, p_travel jsonb, p_invitation jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_request valtrim.service_requests%rowtype;
  v_time_zone text;
  v_lock record;
  v_current_ids bigint[];
  v_proposal valtrim.service_proposals%rowtype;
  v_leg jsonb;
begin
  if not exists (
    select 1 from valtrim.app_users app_user
    where app_user.id = p_actor_id and app_user.is_active
      and private.user_has_customer_service_access(app_user.id)
  ) then
    raise exception 'You do not have permission to send Customer Service proposals'
      using errcode = '42501';
  end if;
  if p_options is null or jsonb_typeof(p_options) is distinct from 'array'
     or p_travel is null or jsonb_typeof(p_travel) is distinct from 'array' then
    raise exception 'Proposal options and travel information are required' using errcode = '22023';
  end if;
  if jsonb_array_length(p_options) not between 1 and 2 or exists (
    select 1 from jsonb_array_elements(p_options) option(value)
    where jsonb_typeof(option.value) is distinct from 'object'
       or jsonb_typeof(option.value -> 'technicianIds') is distinct from 'array'
       or option.value -> 'technicianIds' = '[]'::jsonb
       or option.value ->> 'windowStartsAt' is null
  ) then
    raise exception 'A proposal offers one or two options, each with technicians and a window'
      using errcode = '22023';
  end if;
  if nullif(btrim(p_sender_mailbox), '') is null then
    raise exception 'The sender mailbox is required' using errcode = '22023';
  end if;
  if p_invitation is not null and (
    jsonb_typeof(p_invitation) is distinct from 'object'
    or jsonb_typeof(p_invitation -> 'greeting') is distinct from 'string'
    or jsonb_typeof(p_invitation -> 'message') is distinct from 'string'
  ) then
    raise exception 'The invitation needs a greeting and a message' using errcode = '22023';
  end if;

  select settings.time_zone into strict v_time_zone
  from valtrim.service_scheduling_settings settings where settings.id = 1;

  -- Same locks as appointment registration, in one global (technician, day)
  -- order, so sends and registrations on those days run one at a time.
  begin
    for v_lock in
      select distinct technician_id, (slot.window_starts_at at time zone v_time_zone)::date as day
      from private.service_proposal_option_slots(p_options) slot
      cross join unnest(slot.technician_ids) technician_id
      order by 1, 2
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(format('service-appointments:%s:%s', v_lock.technician_id, v_lock.day), 0)
      );
    end loop;
  exception
    when data_exception then
      raise exception 'Proposal technicians or times have an invalid value' using errcode = '22023';
  end;

  select * into v_request from valtrim.service_requests where id = p_request_id for update;
  if not found then
    raise exception 'The Customer Service request was not found' using errcode = 'P0002';
  end if;
  if p_expected_request_updated_at is null
     or v_request.updated_at is distinct from p_expected_request_updated_at then
    raise exception 'This request changed after you opened it. Reload requests and review the plan again.'
      using errcode = '40001';
  end if;
  if v_request.workflow_stage not in ('READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'NEEDS_CONTACT')
     or v_request.closed_at is not null then
    raise exception 'Only an open request waiting for a proposal can be sent one'
      using errcode = '55000';
  end if;
  if exists (
    select 1 from valtrim.service_proposals proposal
    where proposal.request_id = p_request_id and proposal.status = 'SENT'
  ) then
    raise exception 'This request already has a proposal waiting for the customer. Cancel it before sending another.'
      using errcode = '55000';
  end if;

  if exists (
    select 1 from private.service_proposal_option_slots(p_options) slot
    where cardinality(slot.technician_ids) <> (
        select count(distinct technician_id) from unnest(slot.technician_ids) technician_id
      )
      or exists (
        select 1 from unnest(slot.technician_ids) technician_id
        where not exists (
          select 1 from valtrim.people person
          join valtrim.person_roles person_role
            on person_role.person_id = person.id and person_role.role = 'SERVICE_TECHNICIAN'
          where person.id = technician_id and person.is_active
        )
      )
  ) then
    raise exception 'Technicians must be distinct, active and have the SERVICE_TECHNICIAN role'
      using errcode = '23514';
  end if;

  -- The days the Edge Function validated must be unchanged: the same current
  -- appointments and the same held options for these technicians.
  select coalesce(array_agg(distinct appointment.id order by appointment.id), '{}'::bigint[])
  into v_current_ids
  from private.service_proposal_option_slots(p_options) slot
  join valtrim.service_appointments appointment
    on appointment.is_current
   and appointment.technician_ids && slot.technician_ids
   and (appointment.window_starts_at at time zone v_time_zone)::date
     = (slot.window_starts_at at time zone v_time_zone)::date;
  if v_current_ids is distinct from (
    select coalesce(array_agg(distinct expected.id order by expected.id), '{}'::bigint[])
    from unnest(coalesce(p_expected_appointment_ids, '{}'::bigint[])) expected(id)
  ) then
    raise exception 'The schedule changed. Review the plan again.' using errcode = '40001';
  end if;

  select coalesce(array_agg(distinct held.option_id order by held.option_id), '{}'::bigint[])
  into v_current_ids
  from private.service_proposal_option_slots(p_options) slot
  join valtrim.service_proposal_holds held
    on held.technician_ids && slot.technician_ids
   and (held.window_starts_at at time zone v_time_zone)::date
     = (slot.window_starts_at at time zone v_time_zone)::date;
  if v_current_ids is distinct from (
    select coalesce(array_agg(distinct expected.id order by expected.id), '{}'::bigint[])
    from unnest(coalesce(p_expected_option_ids, '{}'::bigint[])) expected(id)
  ) then
    raise exception 'The schedule changed. Review the plan again.' using errcode = '40001';
  end if;

  insert into valtrim.service_proposals (request_id, sender_mailbox, invitation, created_by, updated_by)
  values (p_request_id, lower(btrim(p_sender_mailbox)), p_invitation, p_actor_id, p_actor_id)
  returning * into v_proposal;

  begin
    insert into valtrim.service_proposal_options (
      proposal_id, option_number, technician_ids, window_starts_at, window_ends_at,
      starts_at, ends_at, pickup_minutes
    )
    select v_proposal.id, slot.option_number, slot.technician_ids, slot.window_starts_at,
      slot.window_ends_at, slot.starts_at, slot.ends_at, slot.pickup_minutes
    from private.service_proposal_option_slots(p_options) slot;
  exception
    when data_exception then
      raise exception 'Proposal technicians or times have an invalid value' using errcode = '22023';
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

  -- The invitation still to send, claimed for the Edge Function that is sending it (plan
  -- v2 step 1.4). The claim lasts as long as a reminder's (REMINDER_CLAIM_MINUTES): if the
  -- function stops, customer-service-proposal-reminders takes it after that.
  if p_invitation is not null then
    insert into valtrim.service_reminder_deliveries (kind, target_id, request_id, status, attempts, claimed_until)
    values ('PROPOSAL_INVITATION', v_proposal.id, p_request_id, 'CLAIMED', 1,
      pg_catalog.now() + pg_catalog.make_interval(mins => 10));
  end if;

  update valtrim.service_requests
  set workflow_stage = 'AWAITING_CUSTOMER', updated_by = p_actor_id
  where id = p_request_id and workflow_stage <> 'AWAITING_CUSTOMER';

  return jsonb_build_object(
    'proposalId', v_proposal.id,
    'publicId', v_proposal.public_id,
    'requestId', p_request_id,
    'optionIds', (
      select jsonb_agg(option.id order by option.option_number)
      from valtrim.service_proposal_options option where option.proposal_id = v_proposal.id
    ),
    'invitationClaimed', p_invitation is not null
  );
end;
$function$;

notify pgrst, 'reload schema';

commit;
