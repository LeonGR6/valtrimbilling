-- Rollback-only fixtures. No HTTP is queued or delivered.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

-- Plan v2 step 1.11 (3 Dec 2026): an email that needs attention is a finished run for the
-- import queue, so the next email is taken on the next minute. Real failures still wait.
-- The dispatch state is isolated inside this rollback transaction.
update private.customer_service_email_dispatch set request_id = null,invocation_id = null,target_id = null,
  started_at = null,finished_at = null,last_success_at = null,retry_not_before = null,failures = 0,outcome = null,error_code = null;

-- The worker answered that its email needs attention, after three earlier failed runs.
update private.customer_service_email_dispatch set request_id = -9101,started_at = clock_timestamp(),failures = 3 where kind = 'WORKER';
insert into net._http_response(id,status_code,timed_out,content)
values (-9101,200,false,'{"status":"NEEDS_ATTENTION","importId":"fixture","requestId":null}');
select private.collect_customer_service_email_dispatch();
select is((select array[outcome,coalesce(error_code,'-')] from private.customer_service_email_dispatch where kind = 'WORKER'),
  array['NEEDS_ATTENTION','-'], 'An email that needs attention is a finished run, not a failure');
select is((select failures from private.customer_service_email_dispatch where kind = 'WORKER'), 0,
  'It clears the earlier failures');
select is((select retry_not_before from private.customer_service_email_dispatch where kind = 'WORKER'), null::timestamptz,
  'The next email is taken on the next minute');
select ok((select last_success_at is not null from private.customer_service_email_dispatch where kind = 'WORKER'),
  'The run counts as a good run');

-- Finding H-11a (14 Dec 2026): a run that lost its turn to another run is not a failure, for the
-- worker and for the sync. Before, it was ENDPOINT_ERROR and System status warned for hours.
update private.customer_service_email_dispatch set request_id = -9103,started_at = clock_timestamp(),failures = 2 where kind = 'WORKER';
insert into net._http_response(id,status_code,timed_out,content)
values (-9103,200,false,'{"status":"LEASE_LOST","importId":"fixture","requestId":null}');
update private.customer_service_email_dispatch set request_id = -9104,started_at = clock_timestamp(),failures = 0 where kind = 'SYNC';
insert into net._http_response(id,status_code,timed_out,content) values (-9104,200,false,'{"status":"LEASE_LOST"}');
select private.collect_customer_service_email_dispatch();
select is((select array[outcome,coalesce(error_code,'-'),failures::text] from private.customer_service_email_dispatch where kind = 'WORKER'),
  array['LEASE_LOST','-','0'], 'A worker run that lost its turn is a finished run, with no error');
select is((select retry_not_before from private.customer_service_email_dispatch where kind = 'WORKER'), null::timestamptz,
  'and the next email is not held back');
select is((select array[outcome,coalesce(error_code,'-')] from private.customer_service_email_dispatch where kind = 'SYNC'),
  array['LEASE_LOST','-'], 'A sync that lost its turn is not a failure either');

-- A real failure still waits longer each time.
update private.customer_service_email_dispatch set request_id = -9102,started_at = clock_timestamp() where kind = 'WORKER';
insert into net._http_response(id,status_code,timed_out,content) values (-9102,500,false,'{}');
select private.collect_customer_service_email_dispatch();
select is((select array[outcome,error_code] from private.customer_service_email_dispatch where kind = 'WORKER'),
  array['FAILED','HTTP_ERROR'], 'An HTTP error is still a failure');
select ok((select failures = 1 and retry_not_before > clock_timestamp() from private.customer_service_email_dispatch where kind = 'WORKER'),
  'and it waits before the next run');

select * from finish();
rollback;
