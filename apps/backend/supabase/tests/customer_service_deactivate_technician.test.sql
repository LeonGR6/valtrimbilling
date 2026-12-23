-- Linked remote, synthetic fixtures, rollback. No emails.
-- Findings 10 and 29 (22 Dec 2026, decision D1): a technician with upcoming visits cannot be
-- deactivated, and the coordinator's notice about a day that is no longer available is claimed once.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

create temporary table leave_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint[] as requests, null::bigint as tech;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Leaving Tech Admin Test"}'::jsonb from leave_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from leave_fixture);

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
  )) ->> 'requestId')::bigint from leave_fixture;
$fn$;
select set_config('request.jwt.claim.sub', admin_id::text, true) from leave_fixture;
update leave_fixture set requests = array[pg_temp.new_request(), pg_temp.new_request(), pg_temp.new_request(),
  pg_temp.new_request(), pg_temp.new_request()];
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE'
where id = any(array(select unnest(requests) from leave_fixture));
with created as (
  insert into valtrim.people (name, email, is_active)
  values ('Leaving Tech', 'leaving-tech-' || gen_random_uuid() || '@example.com', true)
  returning id
), roles as (
  insert into valtrim.person_roles (person_id, role) select id, 'SERVICE_TECHNICIAN' from created returning person_id
)
update leave_fixture set tech = (select id from created);

-- Days in California (PST, UTC-8), January 2030; each case has its own day.
create function pg_temp.slot(p_day text) returns jsonb language sql as $fn$
  select jsonb_build_object(
    'technicianIds', jsonb_build_array((select tech from leave_fixture)),
    'windowStartsAt', (p_day || ' 08:00:00-08')::timestamptz,
    'windowEndsAt', (p_day || ' 10:00:00-08')::timestamptz,
    'startsAt', (p_day || ' 08:00:00-08')::timestamptz,
    'endsAt', (p_day || ' 08:30:00-08')::timestamptz,
    'pickupMinutes', 10);
$fn$;
create function pg_temp.request(p_number integer) returns bigint language sql as $fn$
  select requests[p_number] from leave_fixture;
$fn$;
create function pg_temp.request_stamp(p_number integer) returns timestamptz language sql as $fn$
  select updated_at from valtrim.service_requests where id = pg_temp.request(p_number);
$fn$;
create function pg_temp.offer(p_number integer, p_day text) returns bigint language sql as $fn$
  select (valtrim.send_customer_service_proposal((select admin_id from leave_fixture), pg_temp.request(p_number),
    pg_temp.request_stamp(p_number), '{}', '{}', 'anelda@valtriminc.com',
    jsonb_build_array(pg_temp.slot(p_day)), '[]'::jsonb) ->> 'proposalId')::bigint;
$fn$;
create function pg_temp.register(p_number integer, p_day text) returns bigint language sql as $fn$
  select (valtrim.register_customer_service_appointment((select admin_id from leave_fixture), pg_temp.request(p_number),
    pg_temp.request_stamp(p_number), '{}', pg_temp.slot(p_day) || '{"acceptance":"CUSTOMER_ACCEPTED_PROPOSAL"}'::jsonb,
    '[]'::jsonb) ->> 'appointmentId')::bigint;
$fn$;
-- As the screen does it: the coordinator's session, through the catalog's RPC.
create function pg_temp.set_active(p_active boolean) returns bigint language sql as $fn$
  select set_config('request.jwt.claim.sub', (select admin_id::text from leave_fixture), true);
  select valtrim.update_service_technician((select tech from leave_fixture), 'Leaving Tech', null, null, p_active);
$fn$;

create temporary table visits as select pg_temp.register(1, '2030-01-14') as first, pg_temp.register(2, '2030-01-15') as second;
select throws_ok('select pg_temp.set_active(false)', '55000',
  'Leaving Tech has 2 upcoming visits. Move them to another technician before deactivating.',
  'A technician with upcoming visits cannot be deactivated');
select lives_ok('select pg_temp.set_active(true)', 'Their other details can still be saved');

-- A cancelled visit and one whose window ended do not stop it.
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_appointments set state = 'CANCELLED', is_current = false, cancelled_at = now(), cancel_reason = 'Test'
where id = (select first from visits);
select throws_ok('select pg_temp.set_active(false)', '55000',
  'Leaving Tech has 1 upcoming visit. Move it to another technician before deactivating.',
  'One visit left still stops it');
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_appointments set state = 'COMPLETED', completed_at = now() where id = (select second from visits);

-- An offered day does not stop it, and then it cannot be accepted.
create temporary table offered as select pg_temp.offer(3, '2030-01-16') as proposal;
select lives_ok('select pg_temp.set_active(false)', 'Without upcoming visits the technician is deactivated, with an offered day waiting');
select set_config('request.jwt.claim.sub', '', true);
select throws_ok(format('select valtrim.accept_customer_service_proposal(null, %s, %s)', proposal,
    (select id from valtrim.service_proposal_options where proposal_id = proposal limit 1)),
  '23514', 'Technicians must be distinct, active and have the SERVICE_TECHNICIAN role',
  'A customer cannot accept a day of a deactivated technician: the page reads this message') from offered;

-- The notice: once per proposal, and taken again when its function stopped.
create function pg_temp.start_notice() returns boolean language sql as $fn$
  select valtrim.start_customer_service_email('OFFERED_DAY_UNAVAILABLE', (select proposal from offered), pg_temp.request(3),
    '{"startsAt":"2030-01-16T16:00:00Z"}'::jsonb, 10);
$fn$;
select ok(pg_temp.start_notice(), 'The notice about a day that is no longer available is claimed');
select ok(not pg_temp.start_notice(), 'Pressing the button again does not send it twice');
update valtrim.service_reminder_deliveries set claimed_until = now() - interval '1 minute'
where kind = 'OFFERED_DAY_UNAVAILABLE' and target_id = (select proposal from offered);
select results_eq(
  $$select attempt from valtrim.claim_customer_service_reminders('OFFERED_DAY_UNAVAILABLE', array[(select proposal from offered)], 3, 10)$$,
  array[2], 'The run every 15 minutes sends a notice whose function stopped');

select * from finish();
rollback;
