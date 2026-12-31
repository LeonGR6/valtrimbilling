-- Run against the linked project, or with --preview-migration before installation.
-- Rollback only: the live connection is pushed into CURSOR_EXPIRED and restored here.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temporary table cursor_fixture as select gen_random_uuid() admin_id, gen_random_uuid() scheduling_id,
  (select connection_id from private.customer_service_email_automation where singleton) connection_id;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Cursor Admin Test"}'::jsonb from cursor_fixture
union all select scheduling_id, scheduling_id::text || '@example.com', '{"name":"Cursor Scheduling Test"}'::jsonb from cursor_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from cursor_fixture);
update valtrim.app_users set role = 'SCHEDULING', is_active = true where id = (select scheduling_id from cursor_fixture);

select ok(has_function_privilege('authenticated','valtrim.reset_customer_service_email_cursor()','EXECUTE')
  and not has_function_privilege('anon','valtrim.reset_customer_service_email_cursor()','EXECUTE')
  and not has_function_privilege('service_role','valtrim.reset_customer_service_email_cursor()','EXECUTE'),
  'Only a signed-in user reaches the reset; the role is checked inside');

select set_config('request.jwt.claim.sub','',true);
select throws_ok('select valtrim.reset_customer_service_email_cursor()','42501',
  'Restarting the Outlook sync cursor requires the ADMIN role','Without a session the cursor cannot be restarted');

select set_config('request.jwt.claim.sub', scheduling_id::text, true) from cursor_fixture;
select throws_ok('select valtrim.reset_customer_service_email_cursor()','42501',
  'Restarting the Outlook sync cursor requires the ADMIN role','SCHEDULING cannot restart the cursor');

select ok((select connection_id is not null from cursor_fixture),
  'The mailbox is configured, so the rest of this test exercises a real connection');

select set_config('request.jwt.claim.sub', admin_id::text, true) from cursor_fixture;
select throws_ok('select valtrim.reset_customer_service_email_cursor()','22023',
  'The Outlook sync cursor is not expired; nothing was restarted',
  'A healthy cursor cannot be discarded through this door');

update private.customer_service_email_connections
  set cursor_kind = 'DELTA', cursor_url = 'https://graph.microsoft.com/v1.0/me/messages/delta?$deltatoken=old',
    last_error_code = 'CURSOR_EXPIRED', last_error_message = 'expired', last_error_at = clock_timestamp(),
    retry_not_before = clock_timestamp() + interval '1 hour'
  where id = (select connection_id from cursor_fixture);

select lives_ok('select valtrim.reset_customer_service_email_cursor()','ADMIN restarts an expired cursor');
select ok((select last_error_code is null and last_error_message is null and last_error_at is null
    and cursor_kind is null and cursor_url is null and retry_not_before is null
    and sync_token is null and sync_lease_expires_at is null
  from private.customer_service_email_connections where id = (select connection_id from cursor_fixture)),
  'The error, the cursor, the retry delay and the lease are all cleared together');
select is((select count(*) from valtrim.audit_events
  where action = 'EMAIL_SYNC_CURSOR_RESET' and actor_user_id = (select admin_id from cursor_fixture)),
  1::bigint, 'The restart is recorded against the ADMIN who asked for it');

select throws_ok('select valtrim.reset_customer_service_email_cursor()','22023',
  'The Outlook sync cursor is not expired; nothing was restarted',
  'Restarting twice does nothing the second time');

update private.customer_service_email_connections
  set last_error_code = 'CURSOR_EXPIRED', last_error_message = 'expired', last_error_at = clock_timestamp(),
    sync_token = gen_random_uuid(), sync_lease_expires_at = clock_timestamp() + interval '3 minutes'
  where id = (select connection_id from cursor_fixture);
select throws_ok('select valtrim.reset_customer_service_email_cursor()','55000',
  'A sync is running. Try again in a moment',
  'A live lease keeps its cursor until the running invocation lets go');

select set_config('request.jwt.claim.sub','',true);
select * from finish();
rollback;
