-- Finding H-10 (14 Dec 2026): an email in review that is not a service request can be marked
-- "Not a request". Linked remote, rollback-only metadata fixtures. No requests, files or AI calls.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();
create temporary table not_a_request_tap(result text);
create temporary table not_a_request_fixture as select gen_random_uuid() tenant,gen_random_uuid() mailbox,
  gen_random_uuid() connection_id,gen_random_uuid() actor,null::uuid issue_id,null::uuid pending_id,
  null::uuid message_a,null::uuid message_b;
insert into auth.users(id,email,raw_user_meta_data)
  select actor,actor::text || '@example.com','{"name":"Not a request fixture"}' from not_a_request_fixture;
update valtrim.app_users set role = 'CUSTOMER_SERVICE', is_active = true where id = (select actor from not_a_request_fixture);
delete from private.customer_service_email_automation;
insert into private.customer_service_email_connections(id,tenant_id,mailbox_id,folder_id,enabled,initial_sync_mode,initialized_at)
  select connection_id,tenant,mailbox,'NotARequestFixture',true,'BASELINE_ONLY',clock_timestamp() from not_a_request_fixture;
insert into private.customer_service_email_automation(connection_id,project_url,enabled)
  select connection_id,'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',false from not_a_request_fixture;
insert into private.customer_service_email_missing_messages(connection_id,message_id,scan_id,first_seen_at)
  select connection_id,message_id,gen_random_uuid(),clock_timestamp() - interval '5 minutes'
    from not_a_request_fixture cross join (values('Thanks reply'),('Out of office')) m(message_id);
update not_a_request_fixture set
  message_a = (select id from private.customer_service_email_missing_messages where message_id = 'Thanks reply'
    and connection_id = not_a_request_fixture.connection_id),
  message_b = (select id from private.customer_service_email_missing_messages where message_id = 'Out of office'
    and connection_id = not_a_request_fixture.connection_id);
grant select,update on not_a_request_fixture to authenticated,service_role;
grant select,insert on not_a_request_tap to authenticated,service_role;
set local role service_role;
update not_a_request_fixture set issue_id = (valtrim.register_customer_service_email_import(tenant,mailbox::text,'Issue import',
  '{"subject":"Re: Thanks","bodyText":"Thank you, received."}') ->> 'importId')::uuid;
update not_a_request_fixture set pending_id = (valtrim.register_customer_service_email_import(tenant,mailbox::text,'Pending import',
  '{"subject":"New warranty email","bodyText":"Adjust bathroom door"}') ->> 'importId')::uuid;
reset role;
update valtrim.service_request_imports set status = 'NEEDS_ATTENTION',error_code = 'ANALYSIS_INCOMPLETE',error_message = 'Fixture incomplete'
  where id = (select issue_id from not_a_request_fixture);
select set_config('request.jwt.claims','{}',true);
select set_config('request.jwt.claim.sub',actor::text,true) from not_a_request_fixture;
set local role authenticated;

insert into not_a_request_tap select is(valtrim.count_customer_service_email_inbox() ->> 'requiresAction','3',
  'Two emails to match and one import issue start in review');

-- A Customer Service user marks an email to match as not a request.
insert into not_a_request_tap select is(
  (select array[r ->> 'state',r ->> 'dismissedBy',(r ->> 'dismissedAt' is not null)::text,r ->> 'idempotentReplay']
    from (select valtrim.dismiss_customer_service_email('FOLDER_MESSAGE',message_a) r from not_a_request_fixture) x),
  array['DISMISSED','Not a request fixture','true','false'], 'An email to match leaves review with who marked it and when');
insert into not_a_request_tap select is(
  (select valtrim.dismiss_customer_service_email('FOLDER_MESSAGE',message_a) ->> 'idempotentReplay' from not_a_request_fixture),
  'true', 'A second click answers the same result');
insert into not_a_request_tap select is(
  (select array[c ->> 'unmatched',c ->> 'requiresAction',c ->> 'dismissed'] from (select valtrim.count_customer_service_email_inbox() c) x),
  array['1','2','1'], 'It leaves the review counts and is counted apart');
insert into not_a_request_tap select ok((c ->> 'processing')::int + (c ->> 'requiresAction')::int + (c ->> 'registered')::int
  = (c ->> 'total')::int, 'The total stays the sum a screen published before this change checks')
  from (select valtrim.count_customer_service_email_inbox() c) x;
insert into not_a_request_tap select ok(not exists(select 1 from valtrim.list_customer_service_email_inbox('REQUIRES_ACTION',100,0) r
  where r ->> 'id' = (select message_a::text from not_a_request_fixture)), 'It is not listed for review');
insert into not_a_request_tap select ok(exists(select 1 from valtrim.list_customer_service_email_inbox('DISMISSED',100,0) r
  where r ->> 'id' = (select message_a::text from not_a_request_fixture)), 'It is listed as dismissed');
insert into not_a_request_tap select ok(not exists(select 1 from valtrim.list_customer_service_email_inbox('REGISTERED',100,0) r
  where r ->> 'state' = 'DISMISSED'), 'A list of registered emails never returns a dismissed one');

-- An import issue can be marked too.
insert into not_a_request_tap select is(
  (select valtrim.dismiss_customer_service_email('IMPORT',issue_id) ->> 'state' from not_a_request_fixture),
  'DISMISSED', 'An import issue leaves review');
insert into not_a_request_tap select is(valtrim.count_customer_service_email_inbox() ->> 'importIssues','0',
  'and no longer counts as an import issue');

-- Only an email that still needs review.
insert into not_a_request_tap select throws_ok(
  format('select valtrim.dismiss_customer_service_email(%L,%L)','IMPORT',pending_id),'55000',null::text,
  'An email being imported cannot be marked') from not_a_request_fixture;
insert into not_a_request_tap select throws_ok(
  format('select valtrim.dismiss_customer_service_email(%L,%L)','IMPORT',gen_random_uuid()),'P0002',null::text,
  'An unknown email is not found');
insert into not_a_request_tap select throws_ok(
  format('select valtrim.dismiss_customer_service_email(%L,%L)','OTHER',gen_random_uuid()),'22023',null::text,
  'An unknown kind is refused');
reset role;

insert into not_a_request_tap select is(
  (select count(*)::text from valtrim.audit_events where action = 'SERVICE_EMAIL_NOT_A_REQUEST'
    and actor_user_id = (select actor from not_a_request_fixture)),
  '2', 'Each mark is in the audit history, the repeated click is not');
insert into not_a_request_tap select ok(not has_function_privilege(role_name,'valtrim.dismiss_customer_service_email(text,uuid)','EXECUTE'),
  role_name || ' cannot mark emails') from unnest(array['anon','service_role']) role_name;
-- Marked before the sync reached it: the sync skips it instead of importing it (23 Dec 2026).
select set_config('request.jwt.claim.sub','',true);
set local role service_role;
insert into not_a_request_tap select is(valtrim.read_customer_service_email_resolved_matches(connection_id,
    (claim ->> 'sync_token')::uuid,(claim ->> 'revision')::bigint,array['Thanks reply','Out of office','Another']),
  '["Thanks reply"]'::jsonb,'The sync skips only the email marked "Not a request"')
  from (select connection_id,valtrim.claim_customer_service_email_sync(connection_id) claim from not_a_request_fixture) f;
reset role;
select set_config('request.jwt.claim.sub',actor::text,true) from not_a_request_fixture;
update valtrim.app_users set role = 'READ_ONLY', is_active = true where id = (select actor from not_a_request_fixture);
set local role authenticated;
insert into not_a_request_tap select throws_ok(
  format('select valtrim.dismiss_customer_service_email(%L,%L)','FOLDER_MESSAGE',message_b),'42501',null::text,
  'Read-only users cannot mark emails') from not_a_request_fixture;
reset role;

select result from not_a_request_tap;
select * from finish();
rollback;
