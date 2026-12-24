-- Linked remote, synthetic fixtures, rollback. No emails.
-- 23 Dec 2026. D6: the follow-ups count from when the invitation went out. D7: an invitation that
-- never went out does not replace the day the customer had already picked.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

-- The same fixture as customer_service_hold_customer_picked_day.test.sql.
create temporary table late_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint as request_a, null::bigint as request_b, null::bigint as request_c, null::bigint as request_d, null::bigint as tech,
  null::bigint as proposal_a, null::bigint as proposal_c, null::bigint as picked_a, null::bigint as picked_c,
  null::jsonb as answer;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Late Send Admin Test"}'::jsonb from late_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from late_fixture);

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
  )) ->> 'requestId')::bigint from late_fixture;
$fn$;
select set_config('request.jwt.claim.sub', admin_id::text, true) from late_fixture;
update late_fixture set request_a = pg_temp.new_request();
update late_fixture set request_b = pg_temp.new_request();
update late_fixture set request_c = pg_temp.new_request();
update late_fixture set request_d = pg_temp.new_request();
select set_config('request.jwt.claim.sub', '', true);
update valtrim.service_requests set workflow_stage = 'READY_TO_PROPOSE'
where id in (select request_a from late_fixture union all select request_b from late_fixture
  union all select request_c from late_fixture union all select request_d from late_fixture);

with created as (
  insert into valtrim.people (name, email, is_active)
  values ('Late Send Tech', 'late-send-tech-' || gen_random_uuid() || '@example.com', true)
  returning id
), roles as (
  insert into valtrim.person_roles (person_id, role) select id, 'SERVICE_TECHNICIAN' from created returning person_id
)
update late_fixture set tech = (select id from created);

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
  select valtrim.send_customer_service_proposal((select admin_id from late_fixture), p_request,
    (select updated_at from valtrim.service_requests where id = p_request), '{}', p_held,
    'anelda@valtriminc.com', p_options, '[]'::jsonb,
    '{"greeting":"Hi,","message":"Here is when we can come."}'::jsonb);
$fn$;
create function pg_temp.register(p_request bigint, p_held bigint[], p_option jsonb) returns jsonb language sql as $fn$
  select valtrim.register_customer_service_appointment((select admin_id from late_fixture), p_request,
    (select updated_at from valtrim.service_requests where id = p_request), '{}',
    p_option || '{"acceptance":"CUSTOMER_ACCEPTED_PROPOSAL"}'::jsonb, '[]'::jsonb, p_held);
$fn$;
create function pg_temp.choose(p_proposal bigint, p_option jsonb, p_appointments bigint[], p_held bigint[])
returns jsonb language sql as $fn$
  select valtrim.choose_customer_service_proposal_day(p_proposal, p_option, 'MIDDAY',
    'From the proposal page: the customer chose Wed, Jan 16.', p_appointments, p_held);
$fn$;
create function pg_temp.holds(p_request bigint) returns text language sql as $fn$
  select coalesce(string_agg(option_number || ':' || picked_by_customer, ',' order by option_number), '')
  from valtrim.service_proposal_holds where request_id = p_request;
$fn$;

create function pg_temp.latest(p_request bigint) returns valtrim.service_proposals language sql as $fn$
  select * from valtrim.service_proposals where request_id = p_request order by id desc limit 1;
$fn$;
-- What the Edge Functions record when the invitation of the newest proposal ends.
create function pg_temp.finish_invitation(p_request bigint, p_outcome text) returns boolean language sql as $fn$
  select valtrim.finish_customer_service_reminder('PROPOSAL_INVITATION', (pg_temp.latest(p_request)).id, p_outcome,
    case when p_outcome <> 'SENT' then 'Microsoft 365 answered.' end,
    case when p_outcome = 'RETRY' then now() + interval '15 minutes' end);
$fn$;
create function pg_temp.offer(p_request bigint, p_day text) returns void language sql as $fn$
  select pg_temp.send(p_request, '{}', jsonb_build_array(pg_temp.option(array[tech], p_day, '08:00', '08:00', '08:30')))
  from late_fixture;
$fn$;

-- D6. Prepared 14 hours ago, Microsoft busy, and it goes out now.
select pg_temp.offer(request_a, '2030-01-14') from late_fixture;
select pg_temp.finish_invitation(request_a, 'RETRY') from late_fixture;
update valtrim.service_proposals set sent_at = now() - interval '14 hours' where id = (select (pg_temp.latest(request_a)).id from late_fixture);
select is((select (pg_temp.latest(request_a)).sent_at from late_fixture), now() - interval '14 hours',
  'While it waits for its retry the proposal keeps its time');
select pg_temp.finish_invitation(request_a, 'SENT') from late_fixture;
select is((select (pg_temp.latest(request_a)).sent_at from late_fixture), now(),
  'Once it goes out, the 24 and 48 hours count from that moment');
select ok(exists (select 1 from valtrim.audit_events audit, late_fixture f
    where audit.entity_type = 'SERVICE_PROPOSAL' and audit.entity_id = (pg_temp.latest(f.request_a)).id::text
      and audit.actor_type = 'SYSTEM' and audit.new_values ? 'sent_at' and audit.action = 'SERVICE_PROPOSAL_UPDATED'),
  'The system leaves a trace of the new time');

select pg_temp.offer(request_b, '2030-01-15') from late_fixture;
update valtrim.service_proposals set sent_at = now() - interval '5 seconds' where id = (select (pg_temp.latest(request_b)).id from late_fixture);
select pg_temp.finish_invitation(request_b, 'SENT') from late_fixture;
select is((select (pg_temp.latest(request_b)).sent_at from late_fixture), now() - interval '5 seconds',
  'An invitation that goes out at once keeps its time');

-- D7. Customer C picks Thursday; the coordinator sends Friday instead.
select pg_temp.offer(request_c, '2030-01-16') from late_fixture;
select pg_temp.finish_invitation(request_c, 'SENT') from late_fixture;
update late_fixture set proposal_c = (pg_temp.latest(request_c)).id;
select pg_temp.choose(proposal_c, pg_temp.option(array[tech], '2030-01-17', '10:00', '10:00', '10:30'), '{}', '{}')
from late_fixture;
select is(pg_temp.holds(request_c), '3:true', 'The picked day is held') from late_fixture;
select pg_temp.offer(request_c, '2030-01-18') from late_fixture;
select is(pg_temp.holds(request_c), '1:false', 'While the new proposal waits, only its day is held') from late_fixture;
select pg_temp.finish_invitation(request_c, 'FAILED') from late_fixture;
select ok((select (pg_temp.latest(request_c)).status = 'CANCELLED' and (pg_temp.latest(request_c)).invitation_failed_at is not null
    from late_fixture), 'The refused proposal is cancelled and marked as never sent');
select is((select workflow_stage::text from valtrim.service_requests where id = (select request_c from late_fixture)),
  'READY_TO_PROPOSE', 'The request waits for the coordinator again');
select is(pg_temp.holds(request_c), '3:true', 'The day the customer picked is held again') from late_fixture;

-- Another visit takes that time while a second new proposal waits, which also fails.
select pg_temp.offer(request_c, '2030-01-18') from late_fixture;
select lives_ok(format('select pg_temp.register(%s, %L, %L)', request_d, '{}',
    pg_temp.option(array[tech], '2030-01-17', '10:00', '10:15', '10:45')),
  'Another visit can take the released time') from late_fixture;
select pg_temp.finish_invitation(request_c, 'FAILED') from late_fixture;
select is(pg_temp.holds(request_c), '', 'A picked day that somebody took is not held again') from late_fixture;
select lives_ok(format('select valtrim.cancel_customer_service_visit(%L, %s, %L, %L)',
    f.admin_id, appointment.id, appointment.updated_at, 'CUSTOMER_CANCELLED'), 'That visit is cancelled')
from late_fixture f
join valtrim.service_appointments appointment on appointment.request_id = f.request_d and appointment.is_current;
select is(pg_temp.holds(request_c), '3:true', 'Once the time is free, it is held again') from late_fixture;

-- Customer B picks the same time while C's next proposal waits, and both next proposals fail.
select pg_temp.offer(request_c, '2030-01-18') from late_fixture;
select pg_temp.choose((pg_temp.latest(request_b)).id, pg_temp.option(array[tech], '2030-01-17', '10:00', '10:00', '10:30'), '{}', '{}')
from late_fixture;
select pg_temp.offer(request_b, '2030-01-22') from late_fixture;
select pg_temp.finish_invitation(request_c, 'FAILED') from late_fixture;
select pg_temp.finish_invitation(request_b, 'FAILED') from late_fixture;
select is((select array_agg(pg_temp.holds(request) order by position) from late_fixture,
    lateral unnest(array[request_b, request_c]) with ordinality entry(request, position)),
  array['3:true', ''], 'The same time is held for one customer only: the first proposal keeps it');

-- A proposal that did go out replaces the answer, even if it is cancelled later.
select pg_temp.offer(request_b, '2030-01-22') from late_fixture;
select pg_temp.finish_invitation(request_b, 'SENT') from late_fixture;
select valtrim.close_customer_service_proposal((pg_temp.latest(request_b)).id, 'Test cancellation') from late_fixture;
select is(pg_temp.holds(request_b), '', 'A proposal the customer received replaces the day they had picked') from late_fixture;
select is((select (pg_temp.latest(request_b)).invitation_failed_at from late_fixture), null,
  'and is not marked as never sent');

select * from finish();
rollback;
