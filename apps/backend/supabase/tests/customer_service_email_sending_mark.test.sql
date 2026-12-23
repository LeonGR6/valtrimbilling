-- Linked remote, synthetic fixtures, rollback. No emails.
-- Finding 2 (decided 8 Dec 2026): each attempt is marked as being sent right before Microsoft
-- 365 is called. A claim left by a run that stopped after the mark is never taken again on its
-- own: sent when its record says so, otherwise failed for good asking to check the Sent folder;
-- a proposal's invitation counts as sent. Without the mark it is taken again, as before.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

select ok(has_function_privilege('service_role',
    'valtrim.mark_customer_service_email_sending(text,bigint,text)', 'execute'),
  'The Edge Functions can mark an email as being sent');
select ok(not has_function_privilege('authenticated',
    'valtrim.mark_customer_service_email_sending(text,bigint,text)', 'execute')
  and not has_function_privilege('anon',
    'valtrim.mark_customer_service_email_sending(text,bigint,text)', 'execute'),
  'Browsers cannot');

-- Fixture: a coordinator, a ready request, one technician.
create temporary table mark_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint as request_id, null::bigint as tech, null::bigint as proposal_id;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Sending Mark Admin Test"}'::jsonb from mark_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from mark_fixture);
select set_config('request.jwt.claim.sub', admin_id::text, true) from mark_fixture;
update mark_fixture set request_id = (valtrim.create_customer_service_request_intake(gen_random_uuid(), jsonb_build_object(
  'property', jsonb_build_object('jobId', job_id),
  'request', jsonb_build_object('reportedOn', (now() at time zone 'America/Los_Angeles')::date,
    'serviceKind', 'ADJUSTMENT', 'workCategory', 'DOORS', 'serviceTask', 'GENERAL_FIX',
    'estimatedDurationMinutes', 30, 'crewSize', 1),
  'contacts', jsonb_build_array(jsonb_build_object('role', 'PRIMARY', 'name', 'Primary Test', 'email', 'primary@example.com')),
  'items', jsonb_build_array(jsonb_build_object('itemNumber', 1, 'description', 'Item', 'materialRequired', false, 'chargeable', false)),
  'source', jsonb_build_object('sourceType', 'PDF', 'emailText', 'Original email', 'extractedText', 'Original OCR',
    'extractionPayload', '{"schemaVersion":"1.0"}'::jsonb, 'reviewNotes', jsonb_build_array())
)) ->> 'requestId')::bigint;
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE' where id = (select request_id from mark_fixture);

create function pg_temp.start(p_kind text, p_target bigint) returns boolean language sql as $fn$
  select valtrim.start_customer_service_email(p_kind, p_target, (select request_id from mark_fixture),
    '{"mailbox":"anelda@valtriminc.com"}'::jsonb, 10);
$fn$;
create function pg_temp.mark(p_kind text, p_target bigint) returns boolean language sql as $fn$
  select valtrim.mark_customer_service_email_sending(p_kind, p_target, ' anelda@valtriminc.com ');
$fn$;
create function pg_temp.delivery(p_kind text, p_target bigint) returns setof valtrim.service_reminder_deliveries
language sql as $fn$
  select * from valtrim.service_reminder_deliveries where kind = p_kind and target_id = p_target;
$fn$;
create function pg_temp.stop(p_kind text, p_target bigint) returns void language sql as $fn$
  update valtrim.service_reminder_deliveries set claimed_until = now() - interval '1 minute'
  where kind = p_kind and target_id = p_target;
$fn$;
create function pg_temp.claim(p_kind text, p_target bigint) returns text language sql as $fn$
  select coalesce(string_agg(target_id || ':' || attempt, ','), '')
  from valtrim.claim_customer_service_reminders(p_kind, array[p_target], 3, 10);
$fn$;
create function pg_temp.record(p_type text, p_status text, p_kind text, p_target bigint) returns void language sql as $fn$
  insert into valtrim.service_communications (request_id, channel, communication_type, status, recipient, metadata, occurred_at)
  values ((select request_id from mark_fixture), 'EMAIL', p_type::valtrim.service_communication_type,
    p_status::valtrim.service_communication_status, 'primary@example.com',
    jsonb_build_object('subject', 'Test', 'delivery', jsonb_build_object('kind', p_kind, 'targetId', p_target)),
    now() - interval '5 minutes');
$fn$;

-- The mark: only while the claim lasts.
select ok(pg_temp.start('VISIT_MOVED', -201), 'A visit moved email is claimed');
select ok(pg_temp.mark('VISIT_MOVED', -201), 'It is marked as being sent');
select is((select (sending_started_at is not null) || ':' || sending_mailbox from pg_temp.delivery('VISIT_MOVED', -201)),
  'true:anelda@valtriminc.com', 'The mark keeps when and from which mailbox');
select ok(pg_temp.start('CALL_CUSTOMER', -204), 'A call notice is claimed');
select pg_temp.stop('CALL_CUSTOMER', -204);
select ok(not pg_temp.mark('CALL_CUSTOMER', -204), 'An email whose claim ended is not marked (and not sent)');
select ok(not pg_temp.mark('VISIT_CANCELLED', -299), 'Nor one that was never claimed');

-- Left while sending, with its record sent: closed as sent, never sent again.
select pg_temp.record('VISIT_MOVED', 'SENT', 'VISIT_MOVED', -201);
select pg_temp.stop('VISIT_MOVED', -201);
select is(pg_temp.claim('VISIT_MOVED', -201), '', 'A claim left while sending is not taken again');
select is((select status || ':' || attempts || ':' || (sent_at = now() - interval '5 minutes') || ':'
    || (claimed_until is null) || ':' || (sending_started_at is null) from pg_temp.delivery('VISIT_MOVED', -201)),
  'SENT:1:true:true:true', 'Its record says it went out: it is closed as sent, when it went out');

-- Left while sending, without a sent record: failed for good, asking to check the Sent folder.
select ok(pg_temp.start('CUSTOMER_CONFIRMATION', -202), 'A confirmation is claimed');
select ok(pg_temp.mark('CUSTOMER_CONFIRMATION', -202), 'And marked as being sent');
select pg_temp.record('CUSTOMER_CONFIRMATION', 'SENT', 'CUSTOMER_CONFIRMATION', -999);
select pg_temp.record('CUSTOMER_CONFIRMATION', 'FAILED', 'CUSTOMER_CONFIRMATION', -202);
select pg_temp.record('CUSTOMER_CONFIRMATION', 'SENT', 'VISIT_MOVED', -202);
select pg_temp.stop('CUSTOMER_CONFIRMATION', -202);
select is(pg_temp.claim('CUSTOMER_CONFIRMATION', -202), '', 'It is not taken again either');
select is((select status || ':' || last_error from pg_temp.delivery('CUSTOMER_CONFIRMATION', -202)),
  'FAILED:It is not known whether this email went out: the sending stopped before its result was recorded. '
    || 'Check the Sent folder of anelda@valtriminc.com before resending it.',
  'Only a sent record of this same email counts; otherwise it fails for good and says what to check');
select is((select kind || ':' || target_id from valtrim.claim_customer_service_reminder_resend(
    (select id from pg_temp.delivery('CUSTOMER_CONFIRMATION', -202)), 10)),
  'CUSTOMER_CONFIRMATION:-202', 'The coordinator can resend it');
select is((select status || ':' || attempts || ':' || (sending_started_at is null) || ':' || (sending_mailbox is null)
    from pg_temp.delivery('CUSTOMER_CONFIRMATION', -202)),
  'CLAIMED:2:true:true', 'Resend starts a clean attempt');

-- A Resend that stops halfway (23 Dec 2026): it left the failed list when it was claimed. The
-- scheduled follow-ups find it (settleStoppedEmails, same filter as here) and put it back there;
-- a first attempt that stopped before its mark is left to its own run.
create function pg_temp.left_by_a_stop() returns text language sql as $fn$
  select coalesce(string_agg(target_id::text, ',' order by target_id), '') from valtrim.service_reminder_deliveries
  where target_id < 0 and status = 'CLAIMED' and claimed_until <= now()
    and (failed_at is not null or sending_started_at is not null);
$fn$;
select is(pg_temp.left_by_a_stop(), '', 'A Resend still running is left alone');
select pg_temp.stop('CUSTOMER_CONFIRMATION', -202);
select ok(pg_temp.start('VISIT_CANCELLED', -205), 'A cancelled visit email is claimed for the first time');
select pg_temp.stop('VISIT_CANCELLED', -205);
select is(pg_temp.left_by_a_stop(), '-202', 'Only the Resend that stopped is found');
select ok(valtrim.finish_customer_service_reminder('CUSTOMER_CONFIRMATION', -202, 'FAILED',
    'The sending stopped before this email went out. Resend it.', null), 'It is closed as failed');
select is((select status || ':' || (failed_at is not null) || ':' || (claimed_until is null) || ':' || last_error
    from pg_temp.delivery('CUSTOMER_CONFIRMATION', -202)),
  'FAILED:true:true:The sending stopped before this email went out. Resend it.', 'It is back in the failed list');
select is((select kind || ':' || target_id from valtrim.claim_customer_service_reminder_resend(
    (select id from pg_temp.delivery('CUSTOMER_CONFIRMATION', -202)), 10)),
  'CUSTOMER_CONFIRMATION:-202', 'And it can be resent again');

-- Without the mark, a claim left by a run that stopped is taken again, as before; the mark of
-- an attempt ends with it.
select ok(pg_temp.start('CUSTOMER_PICKED_DAY', -203), 'A picked-day notice is claimed');
select pg_temp.stop('CUSTOMER_PICKED_DAY', -203);
select is(pg_temp.claim('CUSTOMER_PICKED_DAY', -203), '-203:2', 'Stopped before the mark: it is taken again');
select ok(pg_temp.mark('CUSTOMER_PICKED_DAY', -203), 'Its next attempt is marked');
select ok(valtrim.finish_customer_service_reminder('CUSTOMER_PICKED_DAY', -203, 'RETRY', 'Microsoft 365 is busy.',
    now() - interval '1 minute'), 'Microsoft was busy');
select is((select status || ':' || (sending_started_at is null) || ':' || (sending_mailbox is null)
    from pg_temp.delivery('CUSTOMER_PICKED_DAY', -203)), 'RETRY:true:true', 'Recording the attempt clears its mark');
select is(pg_temp.claim('CUSTOMER_PICKED_DAY', -203), '-203:3', 'So its retry is taken as usual');

-- A proposal's invitation left while sending counts as sent, and its reminder is not held back.
with created as (
  insert into valtrim.people (name, email, is_active)
  values ('Sending Mark Tech', 'sending-mark-tech-' || gen_random_uuid() || '@example.com', true)
  returning id
), roles as (
  insert into valtrim.person_roles (person_id, role) select id, 'SERVICE_TECHNICIAN' from created returning person_id
)
update mark_fixture set tech = (select id from created);
update mark_fixture set proposal_id = (valtrim.send_customer_service_proposal(admin_id, request_id,
  (select updated_at from valtrim.service_requests where id = request_id), '{}', '{}', 'anelda@valtriminc.com',
  jsonb_build_array(jsonb_build_object(
    'technicianIds', jsonb_build_array(tech),
    'windowStartsAt', '2030-01-14 08:00:00-08'::timestamptz,
    'windowEndsAt', '2030-01-14 10:00:00-08'::timestamptz,
    'startsAt', '2030-01-14 08:00:00-08'::timestamptz,
    'endsAt', '2030-01-14 08:30:00-08'::timestamptz,
    'pickupMinutes', 10)), '[]'::jsonb) ->> 'proposalId')::bigint;
insert into valtrim.service_reminder_deliveries (kind, target_id, request_id, status, attempts, claimed_until)
select 'PROPOSAL_INVITATION', proposal_id, request_id, 'CLAIMED', 1, now() + interval '10 minutes' from mark_fixture;
select ok(pg_temp.mark('PROPOSAL_INVITATION', proposal_id), 'An invitation is marked as being sent') from mark_fixture;
select pg_temp.stop('PROPOSAL_INVITATION', proposal_id) from mark_fixture;
select is(pg_temp.claim('PROPOSAL_INVITATION', proposal_id), '', 'Left while sending, it is not sent again')
from mark_fixture;
select is((select status || ':' || (sent_at is not null) from pg_temp.delivery('PROPOSAL_INVITATION', proposal_id)),
  'SENT:true', 'Without a record it counts as sent, as an unknown result always did') from mark_fixture;
select is((select status::text from valtrim.service_proposals where id = proposal_id), 'SENT',
  'Its proposal keeps waiting for the customer') from mark_fixture;
select is(pg_temp.claim('PROPOSAL_REMINDER', proposal_id), proposal_id || ':1',
  'Its 24-hour reminder is not held back') from mark_fixture;

select * from finish();
rollback;
