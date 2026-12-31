begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
-- Cancelling a sent proposal is a test-mode tool; the project may be LIVE (pre-production since
-- 1 Dec 2026), so it is turned on inside this rolled-back transaction.
update valtrim.service_scheduling_settings set test_mode = true where id = 1;

-- Review of the email flow (23 Nov 2026): cancelling only in test mode, proposals the
-- system closes, coordinator notices and the visit reminder.

-- Privileges: the system's writes belong to the Edge Functions.
select ok(has_function_privilege('service_role', 'valtrim.close_customer_service_proposal(bigint, text, boolean)', 'execute'),
  'Edge Functions can close a proposal');
select ok(not has_function_privilege('authenticated', 'valtrim.close_customer_service_proposal(bigint, text, boolean)', 'execute'),
  'Browsers cannot close a proposal as the system');
select ok(not has_function_privilege('anon', 'valtrim.close_customer_service_proposal(bigint, text, boolean)', 'execute'),
  'Anonymous callers cannot close a proposal');
-- Reminders and coordinator notices (plan v2 step 1.3, 30 Nov 2026): claimed, then finished.
select ok(has_function_privilege('service_role', 'valtrim.claim_customer_service_reminders(text, bigint[], integer, integer)', 'execute'),
  'Edge Functions can claim reminders and coordinator notices');
select ok(not has_function_privilege('authenticated', 'valtrim.claim_customer_service_reminders(text, bigint[], integer, integer)', 'execute'),
  'Browsers cannot claim reminders');
select ok(has_function_privilege('service_role', 'valtrim.finish_customer_service_reminder(text, bigint, text, text, timestamptz)', 'execute'),
  'Edge Functions record how a reminder ended');
select ok(not has_function_privilege('authenticated', 'valtrim.finish_customer_service_reminder(text, bigint, text, text, timestamptz)', 'execute'),
  'Browsers cannot record a reminder result');
select ok(not has_function_privilege('anon', 'valtrim.claim_customer_service_reminder_resend(bigint, integer)', 'execute'),
  'Anonymous callers cannot resend a reminder');
select ok(has_function_privilege('service_role', 'valtrim.claim_customer_service_reminder_resend(bigint, integer)', 'execute'),
  'The Resend Edge Function claims a failed reminder');
select ok(not has_table_privilege('authenticated', 'valtrim.service_reminder_deliveries', 'update'),
  'Browsers cannot change a reminder record');
select hasnt_function('valtrim', 'mark_customer_service_visit_reminders', array['bigint[]'],
  'The claim-before-send RPCs were retired');
select is((select test_mode from valtrim.service_scheduling_settings where id = 1), true,
  'Customer Service starts in test mode');
select is((select schedule from cron.job where jobname = 'customer-service-visit-reminders'), '*/15 * * * *',
  'Visit reminders are checked every 15 minutes');
-- Read from the catalog: a new enum value cannot be used in the transaction that adds it.
select ok(exists (
    select 1 from pg_catalog.pg_enum label join pg_catalog.pg_type type on type.oid = label.enumtypid
    join pg_catalog.pg_namespace schema on schema.oid = type.typnamespace
    where schema.nspname = 'valtrim' and type.typname = 'service_communication_type'
      and label.enumlabel = 'COORDINATOR_NOTICE'),
  'Coordinator notices are a kind of communication');

-- Fixture: a coordinator, four ready requests, one technician, four proposals.
create temporary table review_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint as request_a, null::bigint as request_b, null::bigint as request_c, null::bigint as request_d,
  null::bigint as tech_id, null::bigint as future_id, null::bigint as passed_id, null::bigint as notice_id,
  null::bigint as accepted_id, null::bigint as appointment_id;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Review Admin Test"}'::jsonb from review_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from review_fixture);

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
  )) ->> 'requestId')::bigint from review_fixture;
$fn$;
select set_config('request.jwt.claim.sub', admin_id::text, true) from review_fixture;
update review_fixture set request_a = pg_temp.new_request();
update review_fixture set request_b = pg_temp.new_request();
update review_fixture set request_c = pg_temp.new_request();
update review_fixture set request_d = pg_temp.new_request();
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE'
where id in (select unnest(array[request_a, request_b, request_c, request_d]) from review_fixture);

with created as (
  insert into valtrim.people (name, email, is_active)
  values ('Review Tech', 'review-tech-' || gen_random_uuid() || '@example.com', true)
  returning id
), roles as (
  insert into valtrim.person_roles (person_id, role) select id, 'SERVICE_TECHNICIAN' from created returning person_id
)
update review_fixture set tech_id = (select id from created);

-- One day each, 8:00 AM in California (PST, UTC-8), in January 2030.
create function pg_temp.send(p_actor uuid, p_request bigint, p_day text) returns bigint language sql as $fn$
  select (valtrim.send_customer_service_proposal(p_actor, p_request,
    (select updated_at from valtrim.service_requests where id = p_request), '{}', '{}', 'anelda@valtriminc.com',
    jsonb_build_array(jsonb_build_object(
      'technicianIds', jsonb_build_array((select tech_id from review_fixture)),
      'windowStartsAt', (p_day || ' 08:00:00-08')::timestamptz,
      'windowEndsAt', (p_day || ' 10:00:00-08')::timestamptz,
      'startsAt', (p_day || ' 08:00:00-08')::timestamptz,
      'endsAt', (p_day || ' 08:30:00-08')::timestamptz,
      'pickupMinutes', 10)),
    '[]'::jsonb) ->> 'proposalId')::bigint;
$fn$;
update review_fixture set future_id = pg_temp.send(admin_id, request_a, '2030-01-14');
update review_fixture set passed_id = pg_temp.send(admin_id, request_b, '2030-01-15');
update review_fixture set notice_id = pg_temp.send(admin_id, request_c, '2030-01-16');
update review_fixture set accepted_id = pg_temp.send(admin_id, request_d, '2030-01-17');
-- Every offered day of this one has started: moved 20 years back.
update valtrim.service_proposal_options
set window_starts_at = window_starts_at - interval '20 years', window_ends_at = window_ends_at - interval '20 years',
    starts_at = starts_at - interval '20 years', ends_at = ends_at - interval '20 years'
where proposal_id = (select passed_id from review_fixture);
update review_fixture set appointment_id = (valtrim.accept_customer_service_proposal(admin_id, accepted_id,
  (select id from valtrim.service_proposal_options where proposal_id = accepted_id)) ->> 'appointmentId')::bigint;

-- The system closes a proposal. "Days passed" refuses one that still offers a future day.
select throws_ok(format('select valtrim.close_customer_service_proposal(%s, %L, true)', future_id, 'Days passed'), '55000',
  'This proposal still offers a day that has not started', 'A proposal with a day ahead is not closed as passed')
from review_fixture;
select is((valtrim.close_customer_service_proposal(passed_id, 'Every offered day passed', true) ->> 'alreadyClosed')::boolean,
  false, 'A proposal whose days all passed is closed') from review_fixture;
select is((select array[proposal.status::text, request.workflow_stage::text, proposal.cancel_reason::text]
    from valtrim.service_proposals proposal join valtrim.service_requests request on request.id = proposal.request_id
    where proposal.id = passed_id),
  array['CANCELLED', 'READY_TO_PROPOSE', 'Every offered day passed'],
  'The proposal is closed with its reason and the request can be planned again') from review_fixture;
select is((select array[actor_type::text, actor_name::text] from valtrim.audit_events
    where action = 'SERVICE_PROPOSAL_CANCELLED' and entity_id = passed_id::text),
  array['SYSTEM', 'System'], 'The system closed it, not a coordinator') from review_fixture;
select is((valtrim.close_customer_service_proposal(passed_id, 'Again', true) ->> 'alreadyClosed')::boolean, true,
  'Closing twice keeps the first result') from review_fixture;
select throws_ok(format('select valtrim.close_customer_service_proposal(%s, %L)', accepted_id, 'Late'), '55000',
  'This proposal was already answered', 'An answered proposal is never closed') from review_fixture;
select throws_ok('select valtrim.close_customer_service_proposal(-1, ''Missing'')', 'P0002',
  'The proposal was not found', 'An unknown proposal is reported');
select throws_ok(format('select valtrim.close_customer_service_proposal(%s, %L)', future_id, ' '), '22023',
  'Enter a closing reason of 500 characters or fewer', 'A closing reason is required') from review_fixture;
select is(current_setting('valtrim.system_actor', true), '', 'The system actor is switched off again');

-- Coordinator notices: claimed per proposal and kind, only while it waits; retried after a
-- passing error, taken again after a run that stopped, failed for good after the last attempt.
create temporary table claims (step text, target_id bigint, attempt integer);
insert into claims select 'first', claim.* from review_fixture,
  valtrim.claim_customer_service_reminders('BUILDER_CALL', array[notice_id, passed_id], 3, 10) claim;
select is((select array_agg(target_id) from claims where step = 'first'), (select array[notice_id] from review_fixture),
  'Only the waiting proposal gets the Builder call email');
select is((select attempt from claims where step = 'first'), 1, 'It is the first attempt');
select is((select count(*) from review_fixture, valtrim.claim_customer_service_reminders('BUILDER_CALL', array[notice_id], 3, 10)),
  0::bigint, 'A claimed notice is not taken by another run');
select ok(valtrim.finish_customer_service_reminder('BUILDER_CALL', notice_id, 'RETRY', 'Microsoft 365 is busy.',
  pg_catalog.now() + interval '15 minutes'), 'A passing error waits for a retry') from review_fixture;
select is((select builder_call_notified_at from valtrim.service_proposals where id = notice_id), null,
  'A notice waiting for a retry is still due') from review_fixture;
select is((select count(*) from review_fixture, valtrim.claim_customer_service_reminders('BUILDER_CALL', array[notice_id], 3, 10)),
  0::bigint, 'It is not retried before its time');
update valtrim.service_reminder_deliveries set next_attempt_at = pg_catalog.now() - interval '1 second'
where kind = 'BUILDER_CALL' and target_id = (select notice_id from review_fixture);
insert into claims select 'retry', claim.* from review_fixture,
  valtrim.claim_customer_service_reminders('BUILDER_CALL', array[notice_id], 3, 10) claim;
select is((select attempt from claims where step = 'retry'), 2, 'Its time came: the second attempt');
update valtrim.service_reminder_deliveries set claimed_until = pg_catalog.now() - interval '1 second'
where kind = 'BUILDER_CALL' and target_id = (select notice_id from review_fixture);
insert into claims select 'stopped', claim.* from review_fixture,
  valtrim.claim_customer_service_reminders('BUILDER_CALL', array[notice_id], 3, 10) claim;
select is((select attempt from claims where step = 'stopped'), 3, 'A run that stopped leaves it to the next run');
update valtrim.service_reminder_deliveries set claimed_until = pg_catalog.now() - interval '1 second'
where kind = 'BUILDER_CALL' and target_id = (select notice_id from review_fixture);
select is((select count(*) from review_fixture, valtrim.claim_customer_service_reminders('BUILDER_CALL', array[notice_id], 3, 10)),
  0::bigint, 'After the last attempt it is not taken again');
select is((select array[status, last_error::text] from valtrim.service_reminder_deliveries where kind = 'BUILDER_CALL' and target_id = (select notice_id from review_fixture)),
  array['FAILED', 'The automatic run stopped before this email was sent.'],
  'A run that stopped on the last attempt fails it for good, with the reason');
select ok((select builder_call_notified_at is not null from valtrim.service_proposals where id = notice_id),
  'A notice failed for good is no longer due') from review_fixture;

-- Resend: one manual attempt for a failed one.
select is((select array[resend.kind, resend.target_id::text] from valtrim.claim_customer_service_reminder_resend(
    (select id from valtrim.service_reminder_deliveries where kind = 'BUILDER_CALL' and target_id = (select notice_id from review_fixture)), 10) resend),
  (select array['BUILDER_CALL', notice_id::text] from review_fixture), 'Resend takes the failed notice again');
select is((select count(*) from valtrim.claim_customer_service_reminder_resend(
    (select id from valtrim.service_reminder_deliveries where kind = 'BUILDER_CALL' and target_id = (select notice_id from review_fixture)), 10)),
  0::bigint, 'Only a failed notice can be resent, once at a time');
select ok(valtrim.finish_customer_service_reminder('BUILDER_CALL', notice_id, 'SENT'), 'The resent notice went out')
from review_fixture;
select is((select array[status, coalesce(last_error::text, '-')] from valtrim.service_reminder_deliveries where kind = 'BUILDER_CALL' and target_id = (select notice_id from review_fixture)),
  array['SENT', '-'], 'It is recorded as sent');
select ok(not valtrim.finish_customer_service_reminder('BUILDER_CALL', notice_id, 'FAILED', 'Late'),
  'A sent notice cannot be changed') from review_fixture;

insert into claims select 'days', claim.* from review_fixture,
  valtrim.claim_customer_service_reminders('DAYS_PASSED', array[notice_id], 3, 10) claim;
select is((select array_agg(target_id) from claims where step = 'days'), (select array[notice_id] from review_fixture),
  'Days passed is claimed on its own');
select ok(valtrim.finish_customer_service_reminder('DAYS_PASSED', notice_id, 'SENT'), 'Days passed went out')
from review_fixture;
select is((select builder_call_notified_at is not null and days_passed_notified_at is not null
    from valtrim.service_proposals where id = notice_id), true, 'Both times are stored') from review_fixture;
select throws_ok('select * from valtrim.claim_customer_service_reminders(''OTHER'', array[1]::bigint[], 3, 10)', '22023',
  'Unknown reminder', 'Only the known reminders are claimed');
select throws_ok('select valtrim.finish_customer_service_reminder(''DAYS_PASSED'', 1, ''RETRY'')', '22023',
  'A retry needs its time', 'A retry needs its time');
select is((select count(*) from valtrim.claim_customer_service_reminders('DAYS_PASSED', '{}', 3, 10)), 0::bigint,
  'Nothing listed, nothing claimed');

-- Visit reminder: once per current scheduled appointment; marked only after it ended.
insert into claims select 'visit', claim.* from review_fixture,
  valtrim.claim_customer_service_reminders('VISIT_REMINDER', array[appointment_id], 3, 10) claim;
select is((select array_agg(target_id) from claims where step = 'visit'), (select array[appointment_id] from review_fixture),
  'The visit reminder is claimed');
select is((select visit_reminder_sent_at from valtrim.service_appointments where id = appointment_id), null,
  'A claimed reminder is not marked yet: a run that stops cannot lose it') from review_fixture;
select ok(valtrim.finish_customer_service_reminder('VISIT_REMINDER', appointment_id, 'FAILED',
  'Microsoft 365 rejected the email. Check the customer''s email address.'), 'A definitive error fails it')
from review_fixture;
select ok((select visit_reminder_sent_at is not null from valtrim.service_appointments where id = appointment_id),
  'A failed reminder is no longer due') from review_fixture;
select is((select count(*) from review_fixture, valtrim.claim_customer_service_reminders('VISIT_REMINDER', array[appointment_id], 3, 10)),
  0::bigint, 'A second run never reminds the same visit again');
select is(current_setting('valtrim.system_actor', true), '', 'The system actor is switched off after the result');

-- Cancelling a proposal: allowed in test mode only, in the database too. A visit is cancelled
-- live since the Reschedule block (27 Nov 2026), through the Edge Function's RPC.
update valtrim.service_scheduling_settings set test_mode = false where id = 1;
select set_config('request.jwt.claim.sub', admin_id::text, true) from review_fixture;
select throws_ok(format('select valtrim.cancel_customer_service_proposal(%s, %L)', future_id, 'Test'), '55000',
  'A sent proposal cannot be cancelled. Record the customer''s answer instead.',
  'Outside test mode a sent proposal cannot be cancelled') from review_fixture;
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_scheduling_settings set test_mode = true where id = 1;
select set_config('request.jwt.claim.sub', admin_id::text, true) from review_fixture;
select is((valtrim.cancel_customer_service_proposal(future_id, 'Test cleanup') ->> 'proposalId')::bigint, future_id,
  'In test mode a coordinator still cancels a proposal') from review_fixture;
select is((valtrim.cancel_customer_service_visit(admin_id, appointment_id,
    (select updated_at from valtrim.service_appointments where id = appointment_id), 'OTHER', 'Test cleanup') ->> 'appointmentId')::bigint,
  appointment_id, 'A coordinator cancels the visit') from review_fixture;
select set_config('request.jwt.claim.sub', '', true);
select is((select count(*) from review_fixture, valtrim.claim_customer_service_reminders('VISIT_REMINDER', array[appointment_id], 3, 10)),
  0::bigint, 'A cancelled visit is never reminded');

select * from finish();
rollback;
