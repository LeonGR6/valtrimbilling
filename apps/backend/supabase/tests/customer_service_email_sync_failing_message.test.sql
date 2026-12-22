-- Preview with the pending migration against the linked project. A throwaway
-- connection only: no Graph request, import or real mailbox. Everything rolls back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();
create temporary table failing_tap(result text);
create temporary table failing_state(data jsonb);
grant select,insert,update on failing_tap,failing_state to service_role;

insert into failing_tap select ok(has_function_privilege('service_role','valtrim.defer_customer_service_email_sync(uuid,uuid,bigint,text,integer,text)','EXECUTE')
  and not has_function_privilege('anon','valtrim.defer_customer_service_email_sync(uuid,uuid,bigint,text,integer,text)','EXECUTE')
  and not has_function_privilege('authenticated','valtrim.defer_customer_service_email_sync(uuid,uuid,bigint,text,integer,text)','EXECUTE'),
  'Counting a failing email stays server-only');
insert into failing_tap select ok(to_regprocedure('valtrim.defer_customer_service_email_sync(uuid,uuid,bigint,text,integer)') is null,
  'The old five-argument defer is gone, so PostgREST has one candidate');

select set_config('request.jwt.claims','{}',true);
select set_config('request.jwt.claim.sub','',true);
set local role service_role;
insert into failing_state select valtrim.register_customer_service_email_connection(gen_random_uuid(),gen_random_uuid(),'FailingMessageFixture','IMPORT_EXISTING');
update failing_state set data = valtrim.configure_customer_service_email_connection((data ->> 'id')::uuid,(data ->> 'revision')::bigint,true);
insert into failing_tap select ok(data -> 'failing_message_id' = 'null'::jsonb and (data ->> 'failing_message_attempts')::int = 0,
  'A new connection has no failing email') from failing_state;

update failing_state set data = valtrim.claim_customer_service_email_sync((data ->> 'id')::uuid);
update failing_state set data = valtrim.defer_customer_service_email_sync((data ->> 'id')::uuid,(data ->> 'sync_token')::uuid,(data ->> 'revision')::bigint,'SYNC_ERROR',0,'Poison+/=');
insert into failing_tap select ok(data ->> 'failing_message_id' = 'Poison+/=' and (data ->> 'failing_message_attempts')::int = 1
  and data -> 'sync_token' = 'null'::jsonb and data ->> 'last_error_code' = 'SYNC_ERROR',
  'The first failure of an email is counted and the lease is released') from failing_state;

update failing_state set data = valtrim.claim_customer_service_email_sync((data ->> 'id')::uuid);
update failing_state set data = valtrim.defer_customer_service_email_sync((data ->> 'id')::uuid,(data ->> 'sync_token')::uuid,(data ->> 'revision')::bigint,'SYNC_INTERRUPTED',0,'Poison+/=');
insert into failing_tap select is((data ->> 'failing_message_attempts')::int,2,'The same email failing again adds to its count') from failing_state;

update failing_state set data = valtrim.claim_customer_service_email_sync((data ->> 'id')::uuid);
update failing_state set data = valtrim.defer_customer_service_email_sync((data ->> 'id')::uuid,(data ->> 'sync_token')::uuid,(data ->> 'revision')::bigint,'GRAPH_THROTTLED',60);
insert into failing_tap select ok(data ->> 'failing_message_id' = 'Poison+/=' and (data ->> 'failing_message_attempts')::int = 2
  and (data ->> 'retry_not_before')::timestamptz > clock_timestamp(),
  'Throttling keeps its backoff and never counts against the email') from failing_state;

reset role;
update private.customer_service_email_connections set retry_not_before = null where id = (select (data ->> 'id')::uuid from failing_state);
set local role service_role;
update failing_state set data = valtrim.claim_customer_service_email_sync((data ->> 'id')::uuid);
insert into failing_tap select throws_ok(format('select valtrim.defer_customer_service_email_sync(%L,%L,%s,%L,60,%L)',data ->> 'id',data ->> 'sync_token',data ->> 'revision','GRAPH_THROTTLED','Poison+/='),
  '22023','A failing message needs a valid identity and a message-level error','A provider error cannot be blamed on one email') from failing_state;
insert into failing_tap select throws_ok(format('select valtrim.defer_customer_service_email_sync(%L,%L,%s,%L,0,%L)',data ->> 'id',data ->> 'sync_token',data ->> 'revision','SYNC_ERROR',' padded'),
  '22023','A failing message needs a valid identity and a message-level error','A padded message id is rejected') from failing_state;
update failing_state set data = valtrim.defer_customer_service_email_sync((data ->> 'id')::uuid,(data ->> 'sync_token')::uuid,(data ->> 'revision')::bigint,'SYNC_ERROR',0,'Other');
insert into failing_tap select ok(data ->> 'failing_message_id' = 'Other' and (data ->> 'failing_message_attempts')::int = 1,
  'Another email failing starts a new count') from failing_state;
reset role;

insert into failing_tap select throws_ok(format('update private.customer_service_email_connections set failing_message_id = null where id = %L',data ->> 'id'),
  '23514',null,'A count without its email is impossible') from failing_state;

-- Finding 8 (22 Dec 2026): an email Microsoft does not let the app read keeps since when.
create function pg_temp.fail(p_code text, p_delay integer, p_message text) returns void language sql as $fn$
  update private.customer_service_email_connections set retry_not_before = null where id = (select (data ->> 'id')::uuid from failing_state);
  update failing_state set data = valtrim.claim_customer_service_email_sync((data ->> 'id')::uuid);
  update failing_state set data = valtrim.defer_customer_service_email_sync((data ->> 'id')::uuid,(data ->> 'sync_token')::uuid,(data ->> 'revision')::bigint,p_code,p_delay,p_message);
$fn$;
create temporary table unreadable_since(at timestamptz);
select pg_temp.fail('FORBIDDEN',0,'Locked');
insert into unreadable_since select (data ->> 'unreadable_message_since')::timestamptz from failing_state;
insert into failing_tap select ok(data ->> 'unreadable_message_id' = 'Locked' and data ->> 'unreadable_message_since' is not null
  and data ->> 'failing_message_id' = 'Other' and (data ->> 'failing_message_attempts')::int = 1,
  'An email Microsoft refuses is kept with its time, apart from the failures of an email') from failing_state;
select pg_temp.fail('GRAPH_UNAVAILABLE',60,'Locked');
insert into failing_tap select ok((data ->> 'unreadable_message_since')::timestamptz = (select at from unreadable_since)
  and (data ->> 'retry_not_before')::timestamptz > clock_timestamp(),
  'While it keeps failing the time does not move, and Microsoft''s wait is respected') from failing_state;
select pg_temp.fail('GRAPH_UNAVAILABLE',60,'Another');
insert into failing_tap select ok(data ->> 'unreadable_message_id' = 'Another'
  and (data ->> 'unreadable_message_since')::timestamptz > (select at from unreadable_since),
  'Another email starts its own wait') from failing_state;
select pg_temp.fail('GRAPH_UNAVAILABLE',60,null);
insert into failing_tap select ok(data -> 'unreadable_message_id' = 'null'::jsonb and data -> 'unreadable_message_since' = 'null'::jsonb,
  'An outage of the whole folder starts the wait over') from failing_state;
select pg_temp.fail('FORBIDDEN',0,'Another');
update private.customer_service_email_connections
set unreadable_message_since = now() - interval '5 hours', last_error_code = null, last_error_message = null, last_error_at = null
where id = (select (data ->> 'id')::uuid from failing_state);
select pg_temp.fail('FORBIDDEN',0,'Another');
insert into failing_tap select ok((data ->> 'unreadable_message_since')::timestamptz > now() - interval '1 hour',
  'After a completed round, a new failure starts a new wait') from failing_state;
select result from failing_tap;
select * from finish();
rollback;
