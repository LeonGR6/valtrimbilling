-- Linked remote, synthetic fixtures, rollback. No emails.
-- Hold the day the customer picks (2 Dec 2026): the other day picked on the proposal page is
-- held as option 3 until the coordinator approves or replaces it, and it occupies its
-- technicians like the days of a sent proposal.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

select ok(not has_function_privilege('authenticated',
    'valtrim.choose_customer_service_proposal_day(bigint,jsonb,text,text,bigint[],bigint[])', 'execute')
  and not has_function_privilege('anon',
    'valtrim.choose_customer_service_proposal_day(bigint,jsonb,text,text,bigint[],bigint[])', 'execute'),
  'Only the Edge Function of the customer page can pick a day');
select ok(has_function_privilege('service_role',
    'valtrim.choose_customer_service_proposal_day(bigint,jsonb,text,text,bigint[],bigint[])', 'execute'),
  'The customer page''s Edge Function can');

-- Fixture: a coordinator, four ready requests and one technician.
create temporary table picked_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint as request_a, null::bigint as request_b, null::bigint as request_c, null::bigint as request_d, null::bigint as tech,
  null::bigint as proposal_a, null::bigint as proposal_c, null::bigint as picked_a, null::bigint as picked_c,
  null::jsonb as answer;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Picked Day Admin Test"}'::jsonb from picked_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from picked_fixture);

create function pg_temp.new_request() returns bigint language sql as $fn$
  select (valtrim.create_customer_service_request_intake(gen_random_uuid(), jsonb_build_object(
    'property', jsonb_build_object('jobId', job_id),
    'request', jsonb_build_object('reportedOn', (now() at time zone 'America/Los_Angeles')::date,
      'serviceKind', 'ADJUSTMENT', 'workCategory', 'DOORS', 'serviceTask', 'GENERAL_FIX',
      'estimatedDurationMinutes', 30, 'crewSize', 1),
    'contacts', jsonb_build_array(jsonb_build_object('role', 'PRIMARY', 'name', 'Primary Test', 'email', 'primary@example.com')),
    'items', jsonb_build_array(jsonb_build_object('itemNumber', 1, 'description', 'Item', 'materialRequired', false, 'chargeable', false)),
    'source', jsonb_build_object('sourceType', 'PDF', 'emailText', 'Original email', 'extractedText', 'Original OCR',
      'extractionPayload', '{"schemaVersion":"1.0"}'::jsonb, 'reviewNotes', jsonb_build_array())
  )) ->> 'requestId')::bigint from picked_fixture;
$fn$;
select set_config('request.jwt.claim.sub', admin_id::text, true) from picked_fixture;
update picked_fixture set request_a = pg_temp.new_request();
update picked_fixture set request_b = pg_temp.new_request();
update picked_fixture set request_c = pg_temp.new_request();
update picked_fixture set request_d = pg_temp.new_request();
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE'
where id in (select request_a from picked_fixture union all select request_b from picked_fixture
  union all select request_c from picked_fixture union all select request_d from picked_fixture);

with created as (
  insert into valtrim.people (name, email, is_active)
  values ('Picked Day Tech', 'picked-day-tech-' || gen_random_uuid() || '@example.com', true)
  returning id
), roles as (
  insert into valtrim.person_roles (person_id, role) select id, 'SERVICE_TECHNICIAN' from created returning person_id
)
update picked_fixture set tech = (select id from created);

-- Days in California (PST, UTC-8): Mon 14 to Fri 18 Jan 2030.
create function pg_temp.option(p_technicians bigint[], p_day text, p_window text, p_start text, p_end text)
returns jsonb language sql as $fn$
  select jsonb_build_object(
    'technicianIds', to_jsonb(p_technicians),
    'windowStartsAt', (p_day || ' ' || p_window || ':00-08')::timestamptz,
    'windowEndsAt', (p_day || ' ' || p_window || ':00-08')::timestamptz + interval '2 hours',
    'startsAt', (p_day || ' ' || p_start || ':00-08')::timestamptz,
    'endsAt', (p_day || ' ' || p_end || ':00-08')::timestamptz,
    'pickupMinutes', 10);
$fn$;
create function pg_temp.send(p_request bigint, p_held bigint[], p_options jsonb) returns jsonb language sql as $fn$
  select valtrim.send_customer_service_proposal((select admin_id from picked_fixture), p_request,
    (select updated_at from valtrim.service_requests where id = p_request), '{}', p_held,
    'anelda@valtriminc.com', p_options, '[]'::jsonb);
$fn$;
create function pg_temp.register(p_request bigint, p_held bigint[], p_option jsonb) returns jsonb language sql as $fn$
  select valtrim.register_customer_service_appointment((select admin_id from picked_fixture), p_request,
    (select updated_at from valtrim.service_requests where id = p_request), '{}',
    p_option || '{"acceptance":"CUSTOMER_ACCEPTED_PROPOSAL"}'::jsonb, '[]'::jsonb, p_held);
$fn$;
create function pg_temp.choose(p_proposal bigint, p_option jsonb, p_appointments bigint[], p_held bigint[])
returns jsonb language sql as $fn$
  select valtrim.choose_customer_service_proposal_day(p_proposal, p_option, 'MIDDAY',
    'From the proposal page: the customer chose Wed, Jan 16.', p_appointments, p_held);
$fn$;
create function pg_temp.move(p_request bigint, p_held bigint[], p_option jsonb) returns jsonb language sql as $fn$
  select valtrim.reschedule_customer_service_appointment((select admin_id from picked_fixture), appointment.id,
    appointment.updated_at, request.updated_at, '{}', p_held, p_option, '[]'::jsonb, 'CUSTOMER_ASKED')
  from valtrim.service_appointments appointment
  join valtrim.service_requests request on request.id = appointment.request_id
  where appointment.request_id = p_request and appointment.is_current;
$fn$;
create function pg_temp.holds(p_request bigint) returns text language sql as $fn$
  select coalesce(string_agg(option_number || ':' || picked_by_customer, ',' order by option_number), '')
  from valtrim.service_proposal_holds where request_id = p_request;
$fn$;

-- Request A offers Monday; the customer picks Wednesday 10:00, one of the other days.
update picked_fixture set proposal_a = (pg_temp.send(request_a, '{}',
  jsonb_build_array(pg_temp.option(array[tech], '2030-01-14', '08:00', '08:00', '08:30'))) ->> 'proposalId')::bigint;

select throws_ok(format('select pg_temp.choose(%s, %L, %L, %L)', proposal_a,
    pg_temp.option(array[tech], '2020-01-15', '10:00', '10:00', '10:30'), '{}', '{}'),
  '55000', 'This day has already started or passed', 'A past day cannot be picked') from picked_fixture;
select throws_ok(format('select pg_temp.choose(%s, %L, %L, %L)', proposal_a,
    pg_temp.option(array[tech], '2030-01-16', '10:00', '10:00', '10:30'), '{-1}', '{}'),
  '40001', 'The schedule changed. Check the day again.', 'A day checked against another schedule is refused')
from picked_fixture;
select throws_ok(format('select pg_temp.choose(%s, %L, %L, %L)', proposal_a,
    pg_temp.option(array[tech, tech], '2030-01-16', '10:00', '10:00', '10:30'), '{}', '{}'),
  '23514', 'Technicians must be distinct, active and have the SERVICE_TECHNICIAN role', 'Technicians are checked')
from picked_fixture;

update picked_fixture set answer = pg_temp.choose(proposal_a,
  pg_temp.option(array[tech], '2030-01-16', '10:00', '10:00', '10:30'), '{}', '{}');
update picked_fixture set picked_a = (answer ->> 'optionId')::bigint;
select ok(picked_a is not null and not (answer ->> 'alreadyRecorded')::boolean, 'The picked day is recorded')
from picked_fixture;
select ok(exists (select 1 from valtrim.service_proposals p, picked_fixture f
  where p.id = f.proposal_a and p.status = 'COUNTER_PROPOSED' and p.counter_dates = array['2030-01-16'::date]
    and p.counter_day_part = 'MIDDAY' and p.response_via = 'CUSTOMER_LINK'),
  'It is the customer''s counter-proposal, as before');
select is((select workflow_stage::text from valtrim.service_requests where id = (select request_a from picked_fixture)),
  'READY_TO_PROPOSE', 'The request waits for the coordinator to approve it');
select is(pg_temp.holds(request_a), '3:true', 'The offered day is released and the picked day is held')
from picked_fixture;
select is((pg_temp.choose(proposal_a, pg_temp.option(array[tech], '2030-01-16', '12:00', '12:00', '12:30'), '{}', '{}')
    ->> 'optionId')::bigint, picked_a, 'A repeated click keeps the first day') from picked_fixture;

-- The picked day occupies the technician: a plan for another request made without it is refused.
select throws_ok(format('select pg_temp.register(%s, %L, %L)', request_b, '{}',
    pg_temp.option(array[tech], '2030-01-16', '12:00', '12:00', '12:30')),
  '40001', 'The schedule changed. Review the plan again.', 'Registering another request counts the picked day')
from picked_fixture;
select throws_ok(format('select pg_temp.send(%s, %L, %L)', request_b, '{}',
    jsonb_build_array(pg_temp.option(array[tech], '2030-01-16', '12:00', '12:00', '12:30'))),
  '40001', 'The schedule changed. Review the plan again.', 'Sending to another request counts the picked day')
from picked_fixture;
select throws_ok(format('select pg_temp.choose(%s, %L, %L, %L)',
    (pg_temp.send(request_b, '{}', jsonb_build_array(pg_temp.option(array[tech], '2030-01-15', '08:00', '08:00', '08:30')))
      ->> 'proposalId')::bigint,
    pg_temp.option(array[tech], '2030-01-16', '12:00', '12:00', '12:30'), '{}', '{}'),
  '40001', 'The schedule changed. Check the day again.', 'Another customer''s pick counts it too')
from picked_fixture;

-- The coordinator approves it: registering that day releases the hold.
select lives_ok(format('select pg_temp.register(%s, %L, %L)', request_a, array[picked_a],
    pg_temp.option(array[tech], '2030-01-16', '10:00', '10:00', '10:30')),
  'The coordinator registers the picked day') from picked_fixture;
select is(pg_temp.holds(request_a), '', 'The registered visit replaces the hold') from picked_fixture;

-- Finding H-03 (14 Dec 2026): the visit handles the customer's answer, so cancelling it does not
-- bring the picked day back as a day to approve.
select ok((select answer_handled_at is not null from valtrim.service_proposals
    where id = (select proposal_a from picked_fixture)),
  'Registering the visit marks the customer''s answer as handled');
select lives_ok(format('select valtrim.cancel_customer_service_visit(%L, %s, %L, %L)',
    f.admin_id, appointment.id, appointment.updated_at, 'CUSTOMER_CANCELLED'),
  'The visit is cancelled without closing the request')
from picked_fixture f
join valtrim.service_appointments appointment on appointment.request_id = f.request_a and appointment.is_current;
select is((select workflow_stage::text from valtrim.service_requests where id = (select request_a from picked_fixture)),
  'READY_TO_PROPOSE', 'The request is back in Ready to propose');
select is(pg_temp.holds(request_a), '', 'The picked day is not held again') from picked_fixture;
select is((select status::text from valtrim.service_proposals where id = (select proposal_a from picked_fixture)),
  'COUNTER_PROPOSED', 'The customer''s answer stays as it was recorded');

-- Request C: another stage or a new proposal releases the picked day.
update picked_fixture set proposal_c = (pg_temp.send(request_c, '{}',
  jsonb_build_array(pg_temp.option(array[tech], '2030-01-14', '10:00', '10:00', '10:30'))) ->> 'proposalId')::bigint;
update picked_fixture set picked_c = (pg_temp.choose(proposal_c,
  pg_temp.option(array[tech], '2030-01-17', '14:00', '14:00', '14:30'), '{}', '{}') ->> 'optionId')::bigint;
select is(pg_temp.holds(request_c), '3:true', 'The second pick is held') from picked_fixture;

-- Correction plan, point 1 (22 Dec 2026): a visit moves to another time of the day customer C
-- picked, which the plan counts; a plan made without it is refused.
select lives_ok(format('select pg_temp.register(%s, %L, %L)', request_d, '{}',
    pg_temp.option(array[tech], '2030-01-18', '10:00', '10:00', '10:30')),
  'Another request has a visit on Friday') from picked_fixture;
select throws_ok(format('select pg_temp.move(%s, %L, %L)', request_d, '{}',
    pg_temp.option(array[tech], '2030-01-17', '10:00', '10:00', '10:30')),
  '40001', 'The schedule changed. Review the plan again.', 'Moving a visit counts the picked day')
from picked_fixture;
select lives_ok(format('select pg_temp.move(%s, %L, %L)', request_d, array[picked_c],
    pg_temp.option(array[tech], '2030-01-17', '10:00', '10:00', '10:30')),
  'The visit moves to a free time of a day with a picked day') from picked_fixture;
select is((select count(*)::int from valtrim.service_appointments appointment
    where appointment.request_id = f.request_d and appointment.is_current
      and appointment.window_starts_at = '2030-01-17 10:00:00-08'::timestamptz),
  1, 'The request keeps one visit, on its new day') from picked_fixture f;
select is(pg_temp.holds(request_c), '3:true', 'The picked day stays held') from picked_fixture;
update valtrim.service_requests set workflow_stage = 'NEEDS_CONTACT' where id = (select request_c from picked_fixture);
select is(pg_temp.holds(request_c), '', 'Moving the request to another stage releases it') from picked_fixture;
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE' where id = (select request_c from picked_fixture);
select lives_ok(format('select pg_temp.send(%s, %L, %L)', request_c, '{}',
    jsonb_build_array(pg_temp.option(array[tech], '2030-01-14', '12:00', '12:00', '12:30'))),
  'A new proposal can be sent while the picked day is held') from picked_fixture;
select is(pg_temp.holds(request_c), '1:false', 'The new proposal replaces the picked day') from picked_fixture;

select * from finish();
rollback;
