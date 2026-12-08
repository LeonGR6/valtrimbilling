-- Linked remote, read only, rollback. No emails.
-- Finding 1 (8 Dec 2026): Customer Service writes take their locks in one order, so two people
-- acting at the same moment wait for each other instead of deadlocking. A deadlock cannot be
-- raised from one session, so this checks the order each function is written with; what the
-- functions do is covered by customer_service_reschedule.test.sql and the proposal tests.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

create function pg_temp.source(p_function text) returns text language sql as $fn$
  select pg_catalog.pg_get_functiondef(p_function::regprocedure);
$fn$;

-- Technician days: technician, then day, everywhere.
select ok(pg_temp.source('valtrim.send_customer_service_proposal(uuid,bigint,timestamptz,bigint[],bigint[],text,jsonb,jsonb,jsonb)')
    ~ 'select distinct technician_id, \(slot\.window_starts_at at time zone v_time_zone\)::date as day[^;]*order by 1, 2',
  'Sending a proposal locks its technician days by technician, then day');
select ok(pg_temp.source('valtrim.reschedule_customer_service_appointment(uuid,bigint,timestamptz,timestamptz,bigint[],bigint[],jsonb,jsonb,valtrim.service_change_reason,text)')
    ~ 'order by key\.technician_id, key\.lock_day',
  'Moving a visit locks its old and new technician days in the same order');
select ok(pg_temp.source('valtrim.reschedule_customer_service_appointment(uuid,bigint,timestamptz,timestamptz,bigint[],bigint[],jsonb,jsonb,valtrim.service_change_reason,text)')
    !~ 'order by key\.lock_day',
  'Not by day first any more');

-- Proposal, then request: closing a request locks its waiting proposals before the request,
-- as every proposal answer does.
select ok(
  strpos(pg_temp.source('valtrim.close_customer_service_request(uuid,bigint,timestamptz,valtrim.service_change_reason,text,bigint)'),
    'from valtrim.service_proposals proposal')
  between 1 and strpos(pg_temp.source('valtrim.close_customer_service_request(uuid,bigint,timestamptz,valtrim.service_change_reason,text,bigint)'),
    'from valtrim.service_requests where id = p_request_id for update'),
  'Closing a request locks its waiting proposals before the request');
select ok(
  strpos(pg_temp.source('valtrim.accept_customer_service_proposal(uuid,bigint,bigint)'),
    'from valtrim.service_proposals where id = p_proposal_id for update')
  between 1 and strpos(pg_temp.source('valtrim.accept_customer_service_proposal(uuid,bigint,bigint)'),
    'from valtrim.service_requests where id = v_proposal.request_id for update'),
  'Accepting a proposal locks the proposal before its request');

select * from finish();
rollback;
