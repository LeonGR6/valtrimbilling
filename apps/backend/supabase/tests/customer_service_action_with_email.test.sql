-- Linked remote, synthetic fixtures, rollback. No emails.
-- Finding 15 (22 Dec 2026): what someone does and the email it sends are saved in one step,
-- so an email whose Edge Function stopped is still claimed and the next run sends it.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

select ok(not has_function_privilege('authenticated',
    'valtrim.save_customer_service_action_with_email(text,jsonb,text,jsonb,integer)', 'execute')
  and not has_function_privilege('anon',
    'valtrim.save_customer_service_action_with_email(text,jsonb,text,jsonb,integer)', 'execute')
  and has_function_privilege('service_role',
    'valtrim.save_customer_service_action_with_email(text,jsonb,text,jsonb,integer)', 'execute'),
  'Only the Edge Functions save an action with its email');

-- Fixture: a coordinator, five ready requests and one technician.
create temporary table both_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint[] as requests, null::bigint as tech, null::jsonb as answer, null::jsonb as again;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Action Email Admin Test"}'::jsonb from both_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from both_fixture);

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
  )) ->> 'requestId')::bigint from both_fixture;
$fn$;
select set_config('request.jwt.claim.sub', admin_id::text, true) from both_fixture;
update both_fixture set requests = array[pg_temp.new_request(), pg_temp.new_request(), pg_temp.new_request(),
  pg_temp.new_request(), pg_temp.new_request()];
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE'
where id = any(array(select unnest(requests) from both_fixture));
with created as (
  insert into valtrim.people (name, email, is_active)
  values ('Action Email Tech', 'action-email-tech-' || gen_random_uuid() || '@example.com', true)
  returning id
), roles as (
  insert into valtrim.person_roles (person_id, role) select id, 'SERVICE_TECHNICIAN' from created returning person_id
)
update both_fixture set tech = (select id from created);

-- Days in California (PST, UTC-8), January 2030; each case has its own day.
create function pg_temp.slot(p_day text) returns jsonb language sql as $fn$
  select jsonb_build_object(
    'technicianIds', jsonb_build_array((select tech from both_fixture)),
    'windowStartsAt', (p_day || ' 08:00:00-08')::timestamptz,
    'windowEndsAt', (p_day || ' 10:00:00-08')::timestamptz,
    'startsAt', (p_day || ' 08:00:00-08')::timestamptz,
    'endsAt', (p_day || ' 08:30:00-08')::timestamptz,
    'pickupMinutes', 10);
$fn$;
create function pg_temp.request(p_number integer) returns bigint language sql as $fn$
  select requests[p_number] from both_fixture;
$fn$;
create function pg_temp.request_stamp(p_number integer) returns timestamptz language sql as $fn$
  select updated_at from valtrim.service_requests where id = pg_temp.request(p_number);
$fn$;
create function pg_temp.save(p_action text, p_args jsonb, p_kind text, p_payload jsonb default null)
returns jsonb language sql as $fn$
  select valtrim.save_customer_service_action_with_email(p_action,
    jsonb_build_object('p_actor_id', (select admin_id from both_fixture)) || p_args, p_kind, p_payload, 10);
$fn$;
create function pg_temp.offer(p_number integer, p_day text) returns bigint language sql as $fn$
  select (valtrim.send_customer_service_proposal((select admin_id from both_fixture), pg_temp.request(p_number),
    pg_temp.request_stamp(p_number), '{}', '{}', 'anelda@valtriminc.com',
    jsonb_build_array(pg_temp.slot(p_day)), '[]'::jsonb) ->> 'proposalId')::bigint;
$fn$;
create function pg_temp.claimed(p_kind text, p_target bigint) returns text language sql as $fn$
  select concat_ws(' ', status, attempts, request_id, coalesce(payload::text, 'none')) from valtrim.service_reminder_deliveries
  where kind = p_kind and target_id = p_target and claimed_until > now();
$fn$;

-- Registering.
update both_fixture set answer = pg_temp.save('register_customer_service_appointment', jsonb_build_object(
  'p_request_id', pg_temp.request(1), 'p_expected_request_updated_at', pg_temp.request_stamp(1),
  'p_expected_appointment_ids', '[]'::jsonb, 'p_travel', '[]'::jsonb,
  'p_appointment', pg_temp.slot('2030-01-14') || '{"acceptance":"CUSTOMER_ACCEPTED_PROPOSAL"}'::jsonb),
  'CUSTOMER_CONFIRMATION', '{"mailbox":"anelda@valtriminc.com"}');
select ok((answer ->> 'emailStarted')::boolean and (answer ->> 'requestId')::bigint = pg_temp.request(1),
  'Registering answers as before and says its email is claimed') from both_fixture;
select is(pg_temp.claimed('CUSTOMER_CONFIRMATION', (answer ->> 'appointmentId')::bigint),
  'CLAIMED 1 ' || pg_temp.request(1) || ' {"mailbox": "anelda@valtriminc.com"}',
  'The confirmation is claimed with the visit, with what a retry needs') from both_fixture;

-- A function that stopped right after: the next run takes the email once the claim expires.
update valtrim.service_reminder_deliveries set claimed_until = now() - interval '1 minute'
where kind = 'CUSTOMER_CONFIRMATION' and target_id = (select (answer ->> 'appointmentId')::bigint from both_fixture);
select results_eq(
  $$select attempt from valtrim.claim_customer_service_reminders('CUSTOMER_CONFIRMATION',
    array[(select (answer ->> 'appointmentId')::bigint from both_fixture)], 3, 10)$$,
  array[2], 'The run every 15 minutes sends an email whose function stopped');

-- Moving it.
update both_fixture set answer = pg_temp.save('reschedule_customer_service_appointment', jsonb_build_object(
  'p_appointment_id', answer -> 'appointmentId',
  'p_expected_appointment_updated_at', (select updated_at from valtrim.service_appointments where id = (answer ->> 'appointmentId')::bigint),
  'p_expected_request_updated_at', pg_temp.request_stamp(1),
  'p_expected_appointment_ids', '[]'::jsonb, 'p_expected_option_ids', '[]'::jsonb, 'p_travel', '[]'::jsonb,
  'p_appointment', pg_temp.slot('2030-01-15'), 'p_reason', 'CUSTOMER_ASKED', 'p_note', null),
  'VISIT_MOVED', '{"previousDate":"2030-01-14"}');
select is(pg_temp.claimed('VISIT_MOVED', (answer ->> 'appointmentId')::bigint),
  'CLAIMED 1 ' || pg_temp.request(1) || ' {"previousDate": "2030-01-14"}',
  'Moving a visit claims its email for the new visit') from both_fixture;

-- Cancelling it.
update both_fixture set answer = pg_temp.save('cancel_customer_service_visit', jsonb_build_object(
  'p_appointment_id', answer -> 'appointmentId',
  'p_expected_updated_at', (select updated_at from valtrim.service_appointments where id = (answer ->> 'appointmentId')::bigint),
  'p_reason', 'CUSTOMER_CANCELLED', 'p_note', null, 'p_close_request', false, 'p_duplicate_of_request_id', null),
  'VISIT_CANCELLED', '{}');
select ok(pg_temp.claimed('VISIT_CANCELLED', (answer ->> 'appointmentId')::bigint) is not null,
  'Cancelling a visit claims its email') from both_fixture;

-- The customer accepts, and presses the button again.
create temporary table offered as select pg_temp.offer(2, '2030-01-16') as accepted, pg_temp.offer(3, '2030-01-17') as declined;
update both_fixture set answer = pg_temp.save('accept_customer_service_proposal', jsonb_build_object(
  'p_actor_id', null, 'p_proposal_id', (select accepted from offered),
  'p_option_id', (select id from valtrim.service_proposal_options where proposal_id = (select accepted from offered))),
  'CUSTOMER_CONFIRMATION', '{"from":"CUSTOMER_LINK"}');
update both_fixture set again = pg_temp.save('accept_customer_service_proposal', jsonb_build_object(
  'p_actor_id', null, 'p_proposal_id', (select accepted from offered),
  'p_option_id', (select id from valtrim.service_proposal_options where proposal_id = (select accepted from offered))),
  'CUSTOMER_CONFIRMATION', '{"from":"CUSTOMER_LINK"}');
select ok((answer ->> 'emailStarted')::boolean and pg_temp.claimed('CUSTOMER_CONFIRMATION', (answer ->> 'appointmentId')::bigint) is not null,
  'The customer''s acceptance claims the confirmation') from both_fixture;
select ok((again ->> 'alreadyRecorded')::boolean and not (again ->> 'emailStarted')::boolean
  and again ->> 'appointmentId' = answer ->> 'appointmentId',
  'Pressing it again returns the same visit and starts no second email') from both_fixture;

-- The customer asks for a call: the coordinator's notice belongs to the proposal.
update both_fixture set answer = pg_temp.save('decline_customer_service_proposal', jsonb_build_object(
  'p_actor_id', null, 'p_proposal_id', (select declined from offered), 'p_counter_dates', null, 'p_counter_day_part', null,
  'p_note', 'From the proposal page: please call.'), 'CALL_CUSTOMER', '{"bestTime":"Mornings","phone":""}');
select ok(pg_temp.claimed('CALL_CUSTOMER', (select declined from offered)) like 'CLAIMED 1 %Mornings%',
  'Asking for a call claims the coordinator''s notice, with when and where');

-- The customer picks another day.
create temporary table picking as select pg_temp.offer(4, '2030-01-18') as proposal;
update both_fixture set answer = pg_temp.save('choose_customer_service_proposal_day', jsonb_build_object(
  'p_proposal_id', (select proposal from picking), 'p_option', pg_temp.slot('2030-01-22'), 'p_counter_day_part', 'MORNING',
  'p_note', 'From the proposal page: the customer chose Tue, Jan 22.',
  'p_expected_appointment_ids', '[]'::jsonb, 'p_expected_option_ids', '[]'::jsonb), 'CUSTOMER_PICKED_DAY');
select ok(pg_temp.claimed('CUSTOMER_PICKED_DAY', (select proposal from picking)) like 'CLAIMED 1 % none',
  'Picking another day claims the coordinator''s notice');

-- Nothing is saved by halves.
select throws_ok($$select pg_temp.save('register_customer_service_appointment', jsonb_build_object(
  'p_request_id', pg_temp.request(5), 'p_expected_request_updated_at', pg_temp.request_stamp(5),
  'p_expected_appointment_ids', '[]'::jsonb, 'p_travel', '[]'::jsonb,
  'p_appointment', pg_temp.slot('2030-01-23') || '{"acceptance":"CUSTOMER_ACCEPTED_PROPOSAL"}'::jsonb), 'NOT_AN_EMAIL')$$,
  '22023', 'Only an email sent when someone acts starts here', 'An unknown email is refused');
select is((select count(*)::integer from valtrim.service_appointments where request_id = pg_temp.request(5)), 0,
  'And the visit is not saved without it');
select throws_ok($$select pg_temp.save('register_customer_service_appointment', jsonb_build_object(
  'p_request_id', pg_temp.request(5), 'p_expected_request_updated_at', now() - interval '1 day',
  'p_expected_appointment_ids', '[]'::jsonb, 'p_travel', '[]'::jsonb,
  'p_appointment', pg_temp.slot('2030-01-23') || '{"acceptance":"CUSTOMER_ACCEPTED_PROPOSAL"}'::jsonb), 'CUSTOMER_CONFIRMATION')$$,
  '40001', null, 'A refusal keeps its own code, so the screen says what changed');
select throws_ok($$select pg_temp.save('close_customer_service_request', '{}', 'CUSTOMER_CONFIRMATION')$$,
  '22023', 'Unknown Customer Service action', 'Only the actions that send an email run here');

select * from finish();
rollback;
