begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Plan v2 step 1.4: the invitation is claimed in the same step that holds the days, is sent
-- again when the sending stopped or Microsoft was busy, and a failed one releases the days.

select ok(has_function_privilege('service_role',
  'valtrim.send_customer_service_proposal(uuid,bigint,timestamptz,bigint[],bigint[],text,jsonb,jsonb,jsonb)', 'execute'),
  'The proposals Edge Function can send with the invitation');
select ok(not has_function_privilege('authenticated',
  'valtrim.send_customer_service_proposal(uuid,bigint,timestamptz,bigint[],bigint[],text,jsonb,jsonb,jsonb)', 'execute'),
  'Browsers cannot send without the Edge Function');

create temporary table safe_send_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint as request_a, null::bigint as request_b, null::bigint as request_c, null::bigint as tech_id,
  null::bigint as invited_id, null::bigint as failing_id, null::bigint as old_id;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Safe Send Admin Test"}'::jsonb from safe_send_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from safe_send_fixture);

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
  )) ->> 'requestId')::bigint from safe_send_fixture;
$fn$;
select set_config('request.jwt.claim.sub', admin_id::text, true) from safe_send_fixture;
update safe_send_fixture set request_a = pg_temp.new_request();
update safe_send_fixture set request_b = pg_temp.new_request();
update safe_send_fixture set request_c = pg_temp.new_request();
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE'
where id in (select unnest(array[request_a, request_b, request_c]) from safe_send_fixture);

with created as (
  insert into valtrim.people (name, email, is_active)
  values ('Safe Send Tech', 'safe-send-tech-' || gen_random_uuid() || '@example.com', true)
  returning id
), roles as (
  insert into valtrim.person_roles (person_id, role) select id, 'SERVICE_TECHNICIAN' from created returning person_id
)
update safe_send_fixture set tech_id = (select id from created);

-- Mon 14, Tue 15 and Wed 16 Jan 2030, 8:00 AM in California (PST, UTC-8).
create function pg_temp.send(p_request bigint, p_day text, p_invitation jsonb) returns jsonb language sql as $fn$
  select valtrim.send_customer_service_proposal((select admin_id from safe_send_fixture), p_request,
    (select updated_at from valtrim.service_requests where id = p_request), '{}', '{}', 'anelda@valtriminc.com',
    jsonb_build_array(jsonb_build_object(
      'technicianIds', jsonb_build_array((select tech_id from safe_send_fixture)),
      'windowStartsAt', (p_day || ' 08:00:00-08')::timestamptz,
      'windowEndsAt', (p_day || ' 10:00:00-08')::timestamptz,
      'startsAt', (p_day || ' 08:00:00-08')::timestamptz,
      'endsAt', (p_day || ' 08:30:00-08')::timestamptz,
      'pickupMinutes', 10)),
    '[]'::jsonb, p_invitation);
$fn$;
create function pg_temp.invitation(p_proposal bigint) returns setof valtrim.service_reminder_deliveries language sql as $fn$
  select * from valtrim.service_reminder_deliveries where kind = 'PROPOSAL_INVITATION' and target_id = p_proposal;
$fn$;

-- The invitation text is checked before anything is held.
select throws_ok(format('select pg_temp.send(%s, %L, %L)', request_a, '2030-01-14', '{"greeting":"Hi"}'), '22023',
  'The invitation needs a greeting and a message', 'An invitation without its message is refused')
from safe_send_fixture;
select is((select count(*) from valtrim.service_proposals where request_id = request_a), 0::bigint,
  'Nothing was held for the refused send') from safe_send_fixture;

-- Sending holds the days, keeps the text and claims the invitation in one step.
update safe_send_fixture set invited_id = (pg_temp.send(request_a, '2030-01-14',
  '{"greeting":"Hi Primary Test,","message":"We would like to schedule your visit."}') ->> 'proposalId')::bigint;
select is((select invitation ->> 'message' from valtrim.service_proposals where id = invited_id),
  'We would like to schedule your visit.', 'The proposal keeps the invitation text for a retry') from safe_send_fixture;
select is((select array[status, attempts::text] from pg_temp.invitation(invited_id)), array['CLAIMED', '1'],
  'The invitation is claimed for the function that is sending it') from safe_send_fixture;
select ok((select claimed_until > now() + interval '9 minutes' from pg_temp.invitation(invited_id)),
  'The claim lasts 10 minutes') from safe_send_fixture;

-- While it is claimed, nobody else takes it, and the reminder and notices wait.
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_INVITATION', array[invited_id], 3, 10)),
  0::bigint, 'A claimed invitation is not taken twice') from safe_send_fixture;
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_REMINDER', array[invited_id], 3, 10)),
  0::bigint, 'The 24-hour reminder waits for the invitation') from safe_send_fixture;
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('BUILDER_CALL', array[invited_id], 3, 10)),
  0::bigint, 'The Builder call waits for the invitation') from safe_send_fixture;

-- The sending stopped: once the claim expires, the next run takes it as the second attempt.
update valtrim.service_reminder_deliveries set claimed_until = now() - interval '1 minute'
where kind = 'PROPOSAL_INVITATION' and target_id = (select invited_id from safe_send_fixture);
select is((select array_agg(array[claim.target_id, claim.attempt]) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_INVITATION', array[invited_id], 3, 10) claim),
  (select array[array[invited_id, 2]] from safe_send_fixture), 'A run that stopped leaves the invitation to the next one')
from safe_send_fixture;

-- Microsoft busy: it waits for its retry, then goes out; only then the reminder can be claimed.
select ok(valtrim.finish_customer_service_reminder('PROPOSAL_INVITATION', invited_id, 'RETRY', 'Microsoft 365 is busy.',
  now() + interval '15 minutes'), 'A passing error waits for a retry') from safe_send_fixture;
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_INVITATION', array[invited_id], 3, 10)),
  0::bigint, 'Not before its retry time') from safe_send_fixture;
update valtrim.service_reminder_deliveries set next_attempt_at = now() - interval '1 minute'
where kind = 'PROPOSAL_INVITATION' and target_id = (select invited_id from safe_send_fixture);
select is((select max(claim.attempt) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_INVITATION', array[invited_id], 3, 10) claim),
  3, 'The retry is the third attempt') from safe_send_fixture;
select ok(valtrim.finish_customer_service_reminder('PROPOSAL_INVITATION', invited_id, 'SENT'), 'The invitation went out')
from safe_send_fixture;
select is((select status from valtrim.service_proposals where id = invited_id)::text, 'SENT',
  'A sent invitation keeps its proposal waiting') from safe_send_fixture;
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_REMINDER', array[invited_id], 3, 10)),
  1::bigint, 'Once the invitation is sent, the reminder can be claimed') from safe_send_fixture;

-- A failed invitation closes the proposal and releases the days; it is never resent.
update safe_send_fixture set failing_id = (pg_temp.send(request_b, '2030-01-15',
  '{"greeting":"Hi,","message":"Here is when we can come."}') ->> 'proposalId')::bigint;
select ok(valtrim.finish_customer_service_reminder('PROPOSAL_INVITATION', failing_id, 'FAILED',
  'The customer email address was rejected.'), 'The invitation failed for good') from safe_send_fixture;
select is((select array[status::text, cancel_reason] from valtrim.service_proposals where id = failing_id),
  array['CANCELLED', 'The invitation email could not be sent.'], 'The proposal is closed') from safe_send_fixture;
select is((select workflow_stage::text from valtrim.service_requests where id = request_b), 'READY_TO_PROPOSE',
  'The request is ready for another proposal') from safe_send_fixture;
select is((select count(*) from valtrim.service_proposal_holds where proposal_id = failing_id), 0::bigint,
  'Its days are released') from safe_send_fixture;
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminder_resend((select id from pg_temp.invitation(failing_id)), 10)),
  0::bigint, 'A failed invitation cannot be resent') from safe_send_fixture;

-- A run that stopped after the last attempt fails it, and that closes the proposal too.
update safe_send_fixture set failing_id = (pg_temp.send(request_c, '2030-01-16',
  '{"greeting":"Hi,","message":"Here is when we can come."}') ->> 'proposalId')::bigint;
update valtrim.service_reminder_deliveries set attempts = 3, claimed_until = now() - interval '1 minute'
where kind = 'PROPOSAL_INVITATION' and target_id = (select failing_id from safe_send_fixture);
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_INVITATION', array[failing_id], 3, 10)),
  0::bigint, 'The last attempt that stopped is not taken again') from safe_send_fixture;
select is((select status from pg_temp.invitation(failing_id)), 'FAILED', 'It is recorded as failed') from safe_send_fixture;
select is((select status::text from valtrim.service_proposals where id = failing_id), 'CANCELLED',
  'and its proposal is closed') from safe_send_fixture;

-- A send without an invitation (as before 1.4) has no row and counts as sent.
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE'
where id = (select request_b from safe_send_fixture);
update safe_send_fixture set old_id = (pg_temp.send(request_b, '2030-01-17', null) ->> 'proposalId')::bigint;
select is((select count(*) from pg_temp.invitation(old_id)), 0::bigint, 'No invitation row without its text')
from safe_send_fixture;
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_INVITATION', array[old_id], 3, 10)),
  0::bigint, 'The invitation claim never creates a row') from safe_send_fixture;
select is((select count(*) from safe_send_fixture,
    valtrim.claim_customer_service_reminders('PROPOSAL_REMINDER', array[old_id], 3, 10)),
  1::bigint, 'Its reminder is claimed as before') from safe_send_fixture;

select * from finish();
rollback;
