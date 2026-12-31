-- Linked remote, synthetic fixtures, rollback. No emails.
-- M1 and M2 (7 Dec 2026): the emails sent when someone acts are claimed when they are first
-- sent, with what a retry needs, and are retried, resent or skipped like the reminders; the
-- picked-day notices are claimed only while the day the customer picked is still held.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

select ok(has_function_privilege('service_role',
    'valtrim.start_customer_service_email(text,bigint,bigint,jsonb,integer)', 'execute'),
  'The Edge Functions can start an email');
select ok(not has_function_privilege('authenticated',
    'valtrim.start_customer_service_email(text,bigint,bigint,jsonb,integer)', 'execute')
  and not has_function_privilege('anon',
    'valtrim.start_customer_service_email(text,bigint,bigint,jsonb,integer)', 'execute'),
  'Browsers cannot start one');

-- Fixture: a coordinator, two ready requests and one technician.
create temporary table retry_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint as request_a, null::bigint as request_b, null::bigint as tech, null::bigint as proposal_a;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Email Retries Admin Test"}'::jsonb from retry_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from retry_fixture);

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
  )) ->> 'requestId')::bigint from retry_fixture;
$fn$;
select set_config('request.jwt.claim.sub', admin_id::text, true) from retry_fixture;
update retry_fixture set request_a = pg_temp.new_request();
update retry_fixture set request_b = pg_temp.new_request();
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE'
where id in (select request_a from retry_fixture union all select request_b from retry_fixture);

with created as (
  insert into valtrim.people (name, email, is_active)
  values ('Email Retries Tech', 'email-retries-tech-' || gen_random_uuid() || '@example.com', true)
  returning id
), roles as (
  insert into valtrim.person_roles (person_id, role) select id, 'SERVICE_TECHNICIAN' from created returning person_id
)
update retry_fixture set tech = (select id from created);

create function pg_temp.start(p_kind text, p_target bigint, p_payload jsonb) returns boolean language sql as $fn$
  select valtrim.start_customer_service_email(p_kind, p_target, (select request_a from retry_fixture), p_payload, 10);
$fn$;
create function pg_temp.delivery(p_kind text, p_target bigint) returns setof valtrim.service_reminder_deliveries
language sql as $fn$
  select * from valtrim.service_reminder_deliveries where kind = p_kind and target_id = p_target;
$fn$;
create function pg_temp.claim(p_kind text, p_target bigint) returns text language sql as $fn$
  select coalesce(string_agg(target_id || ':' || attempt, ','), '')
  from valtrim.claim_customer_service_reminders(p_kind, array[p_target], 3, 10);
$fn$;

-- M1: the first attempt is claimed with its payload, once.
select ok(pg_temp.start('VISIT_MOVED', -101,
    '{"mailbox":"anelda@valtriminc.com","greeting":"Hi","message":"Moved.","previousDate":"2030-01-14","previousWindowStart":"08:00"}'),
  'The first attempt of a visit moved email is claimed');
select is((select status || ':' || attempts || ':' || (payload ->> 'previousDate') from pg_temp.delivery('VISIT_MOVED', -101)),
  'CLAIMED:1:2030-01-14', 'It keeps what a retry needs');
select ok(not pg_temp.start('VISIT_MOVED', -101, null), 'Started again, nothing is sent twice');
select is((select payload ->> 'greeting' from pg_temp.delivery('VISIT_MOVED', -101)), 'Hi', 'The first text stays');
select throws_ok($$select pg_temp.start('PROPOSAL_REMINDER', -102, null)$$, '22023',
  'Only an email sent when someone acts starts here', 'Reminders are not started this way');
select throws_ok($$select pg_temp.start('CALL_CUSTOMER', -103, '"text"')$$, '23514', null, 'The payload is an object');

-- While its claim lasts, no run takes it; once it ends, the next attempt does.
select is(pg_temp.claim('VISIT_MOVED', -101), '', 'A claimed email is not taken while its claim lasts');
update valtrim.service_reminder_deliveries set claimed_until = now() - interval '1 minute'
where kind = 'VISIT_MOVED' and target_id = -101;
select is(pg_temp.claim('VISIT_MOVED', -101), '-101:2', 'A claim left by a run that stopped is taken again');
select ok(valtrim.finish_customer_service_reminder('VISIT_MOVED', -101, 'RETRY', 'Microsoft 365 is busy.', now() + interval '15 minutes'),
  'A passing error waits for its retry');
select is(pg_temp.claim('VISIT_MOVED', -101), '', 'Not before its time');
update valtrim.service_reminder_deliveries set next_attempt_at = now() - interval '1 minute'
where kind = 'VISIT_MOVED' and target_id = -101;
select is(pg_temp.claim('VISIT_MOVED', -101), '-101:3', 'Then it is tried again');

-- SKIPPED: it no longer applies. It keeps why, is closed and cannot be resent.
select ok(valtrim.finish_customer_service_reminder('VISIT_MOVED', -101, 'SKIPPED', 'The visit was moved or cancelled since.'),
  'An email that no longer applies is skipped');
select is((select status || ':' || last_error || ':' || (failed_at is null) from pg_temp.delivery('VISIT_MOVED', -101)),
  'SKIPPED:The visit was moved or cancelled since.:true', 'Skipped keeps why and is not a failure');
select is(pg_temp.claim('VISIT_MOVED', -101), '', 'A skipped email is done');
select is((select count(*) from valtrim.claim_customer_service_reminder_resend(
    (select id from pg_temp.delivery('VISIT_MOVED', -101)), 10)), 0::bigint, 'Nor can it be resent');
select throws_ok($$update valtrim.service_reminder_deliveries set last_error = null
  where kind = 'VISIT_MOVED' and target_id = -101$$, '23514', null, 'A skipped email always says why');

-- A run that stopped on the last attempt fails it; a failed one can be resent.
select ok(pg_temp.start('CUSTOMER_CONFIRMATION', -104, '{"mailbox":"anelda@valtriminc.com"}'), 'A confirmation starts');
update valtrim.service_reminder_deliveries set attempts = 3, claimed_until = now() - interval '1 minute'
where kind = 'CUSTOMER_CONFIRMATION' and target_id = -104;
select is(pg_temp.claim('CUSTOMER_CONFIRMATION', -104), '', 'Its last attempt is not taken again');
select is((select status || ':' || last_error from pg_temp.delivery('CUSTOMER_CONFIRMATION', -104)),
  'FAILED:The automatic run stopped before this email was sent.', 'It fails for good');
select is((select kind || ':' || target_id from valtrim.claim_customer_service_reminder_resend(
    (select id from pg_temp.delivery('CUSTOMER_CONFIRMATION', -104)), 10)),
  'CUSTOMER_CONFIRMATION:-104', 'A failed confirmation can be resent');

-- M2: a picked-day notice is claimed only while the day the customer picked is held.
create function pg_temp.option(p_day text, p_window text) returns jsonb language sql as $fn$
  select jsonb_build_object(
    'technicianIds', jsonb_build_array((select tech from retry_fixture)),
    'windowStartsAt', (p_day || ' ' || p_window || ':00-08')::timestamptz,
    'windowEndsAt', (p_day || ' ' || p_window || ':00-08')::timestamptz + interval '2 hours',
    'startsAt', (p_day || ' ' || p_window || ':00-08')::timestamptz,
    'endsAt', (p_day || ' ' || p_window || ':00-08')::timestamptz + interval '30 minutes',
    'pickupMinutes', 10);
$fn$;
update retry_fixture set proposal_a = (valtrim.send_customer_service_proposal(admin_id, request_a,
  (select updated_at from valtrim.service_requests where id = request_a), '{}', '{}', 'anelda@valtriminc.com',
  jsonb_build_array(pg_temp.option('2030-01-14', '08:00')), '[]'::jsonb) ->> 'proposalId')::bigint;
select is(pg_temp.claim('PICKED_DAY_SOON', proposal_a), '', 'No notice while the proposal waits for the customer')
from retry_fixture;
select ok((valtrim.choose_customer_service_proposal_day(proposal_a, pg_temp.option('2030-01-16', '10:00'), 'MIDDAY',
    'From the proposal page: the customer chose Wed, Jan 16.', '{}', '{}') ->> 'optionId') is not null,
  'The customer picks another day on the proposal page') from retry_fixture;
select is(pg_temp.claim('PICKED_DAY_SOON', proposal_a), proposal_a || ':1', 'The day the customer picked is held: its notice is due')
from retry_fixture;
select ok(valtrim.finish_customer_service_reminder('PICKED_DAY_SOON', proposal_a, 'SENT'), 'It is sent')
from retry_fixture;
select is(pg_temp.claim('PICKED_DAY_SOON', proposal_a), '', 'Once') from retry_fixture;
update valtrim.service_requests set workflow_stage = 'NEEDS_CONTACT' where id = (select request_a from retry_fixture);
select is(pg_temp.claim('PICKED_DAY_STARTED', proposal_a), '', 'A day no longer held gets no notice')
from retry_fixture;
select is(pg_temp.claim('PICKED_DAY_STARTED', request_b), '', 'A request without a picked day gets none')
from retry_fixture;

select * from finish();
rollback;
