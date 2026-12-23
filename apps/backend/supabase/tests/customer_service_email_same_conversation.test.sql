-- Linked remote, synthetic fixtures, rollback. No Graph/Mistral or files.
-- Emails of the same conversation (1 Dec 2026): an unmatched email links itself to the request
-- its Outlook conversation already has, only when that conversation has exactly one request.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();
create temporary table same_conversation_tap(result text);
create temporary table same_conversation_fixture as select gen_random_uuid() tenant,gen_random_uuid() mailbox,
  gen_random_uuid() connection_id,gen_random_uuid() actor,
  null::uuid import_a,null::uuid import_b,null::uuid import_c,
  null::bigint request_a,null::bigint request_b,null::bigint request_c,null::jsonb scan,null::uuid manual_id;
insert into auth.users(id,email,raw_user_meta_data) select actor,actor::text || '@example.com','{"name":"Same conversation test"}' from same_conversation_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select actor from same_conversation_fixture);
delete from private.customer_service_email_automation;
insert into private.customer_service_email_connections(id,tenant_id,mailbox_id,folder_id,enabled,initial_sync_mode,initialized_at)
  select connection_id,tenant,mailbox,'SameConversationFixture',true,'BASELINE_ONLY',clock_timestamp() from same_conversation_fixture;
insert into private.customer_service_email_automation(connection_id,project_url,enabled)
  select connection_id,'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',true from same_conversation_fixture;
grant select,update on same_conversation_fixture to authenticated,service_role;
grant select,insert on same_conversation_tap to authenticated,service_role;
select set_config('request.jwt.claims','{}',true);
select set_config('request.jwt.claim.sub','',true);
set local role service_role;

-- One imported email per conversation that created a request: THREAD-A has one request,
-- THREAD-X has two (B and C).
create function pg_temp.imported(p_message text,p_conversation text) returns uuid language sql as $fn$
  select (valtrim.register_customer_service_email_import((select tenant from same_conversation_fixture),
    (select mailbox::text from same_conversation_fixture),p_message,
    jsonb_build_object('subject','Work Order ' || p_message,'bodyText','Homeowner Elena Rivera. Adjust door.',
      'conversationId',p_conversation)) ->> 'importId')::uuid;
$fn$;
create function pg_temp.saved(p_import uuid) returns bigint language plpgsql as $fn$
begin
  perform valtrim.prepare_customer_service_import_source(p_import,
    (select source_payload from valtrim.service_request_imports where id = p_import),'[]');
  perform valtrim.finalize_customer_service_import_source(p_import);
  return (valtrim.save_customer_service_imported_request(p_import,
    '{"contacts":[{"role":"PRIMARY","name":"Elena Rivera"}],"items":[{"description":"Adjust door"}]}') ->> 'requestId')::bigint;
end;
$fn$;
update same_conversation_fixture set import_a = pg_temp.imported('IMPORTED-A','THREAD-A'),
  import_b = pg_temp.imported('IMPORTED-B','THREAD-X'),import_c = pg_temp.imported('IMPORTED-C','THREAD-X');
update same_conversation_fixture set request_a = pg_temp.saved(import_a),request_b = pg_temp.saved(import_b),
  request_c = pg_temp.saved(import_c);

-- A whole sync has passed since the scan finds them (finding 9, 23 Dec 2026).
reset role;
update private.customer_service_email_connections set last_success_at = clock_timestamp() + interval '10 minutes'
  where id = (select connection_id from same_conversation_fixture);
set local role service_role;

-- The folder scan finds four old emails without an import, and one that just arrived.
update same_conversation_fixture set scan = valtrim.claim_customer_service_email_folder_scan(connection_id);
insert into same_conversation_tap select throws_ok(format('select valtrim.finish_customer_service_email_folder_scan_metadata(%L,%L,ARRAY[''M''],null,''{}'',%L::jsonb)',
  connection_id,scan ->> 'token','[{"messageId":"M","subject":"Title","sender":null,"receivedAt":null,"conversationId":42}]'),
  '22023','Invalid inbox header metadata','The conversation is text or nothing') from same_conversation_fixture;
select valtrim.finish_customer_service_email_folder_scan_metadata(connection_id,(scan ->> 'token')::uuid,
  array['FW-A','RE-X','NO-THREAD','MANUAL-M','NEW-A'],null,'{}',
  '[{"messageId":"NEW-A","subject":"Re: Work Order IMPORTED-A","sender":"Builder","receivedAt":"2099-01-01T15:00:00Z","conversationId":"THREAD-A"},
    {"messageId":"FW-A","subject":"Fw: Work Order IMPORTED-A","sender":"Anelda","receivedAt":"2026-10-22T19:49:09Z","conversationId":"THREAD-A"},
    {"messageId":"RE-X","subject":"Re: Work Order","sender":"Anelda","receivedAt":"2026-10-22T21:14:33Z","conversationId":"THREAD-X"},
    {"messageId":"NO-THREAD","subject":"Old email","sender":"Builder","receivedAt":"2026-10-01T15:00:00Z"},
    {"messageId":"MANUAL-M","subject":"Fw: Lot 12","sender":"Builder","receivedAt":"2026-10-02T15:00:00Z","conversationId":"THREAD-M"}]')
  from same_conversation_fixture;
reset role;

create function pg_temp.link(p_message text) returns private.customer_service_email_message_resolutions language sql as $fn$
  select * from private.customer_service_email_message_resolutions
  where connection_id = (select connection_id from same_conversation_fixture) and message_id = p_message;
$fn$;
insert into same_conversation_tap select is((select conversation_id from private.customer_service_email_missing_messages
    where connection_id = f.connection_id and message_id = 'FW-A'),'THREAD-A','The scan keeps the conversation') from same_conversation_fixture f;
insert into same_conversation_tap select is((pg_temp.link('FW-A')).request_id,request_a,
  'An old forward of the email that created a request links itself to that request') from same_conversation_fixture;
insert into same_conversation_tap select is((pg_temp.link('NEW-A')).request_id,null::bigint,
  'An email that just arrived is left for the sync, which knows its files');
insert into same_conversation_tap select ok((pg_temp.link('FW-A')).linked_by_conversation and (pg_temp.link('FW-A')).confirmed_by is null,
  'It is the system''s link, not a person''s');
insert into same_conversation_tap select is((select array[actor_type::text,actor_name::text] from valtrim.audit_events
    where action = 'SERVICE_EMAIL_LINKED_BY_CONVERSATION' and new_values ->> 'requestId' = request_a::text),
  array['SYSTEM','System'],'The automatic link is audited as the system') from same_conversation_fixture;
insert into same_conversation_tap select is((pg_temp.link('RE-X')).request_id,null::bigint,
  'A conversation with two requests is never guessed');
insert into same_conversation_tap select is((pg_temp.link('NO-THREAD')).request_id,null::bigint,
  'An email without a conversation waits for a person');

-- View emails names it: Linked automatically, and the others still need a person.
update private.customer_service_email_missing_messages set first_seen_at = clock_timestamp() - interval '5 minutes'
  where connection_id = (select connection_id from same_conversation_fixture);
insert into same_conversation_tap select is((select reason_code from private.customer_service_email_inbox_items v
    join private.customer_service_email_missing_messages m on m.id = v.id where m.message_id = 'FW-A' and m.connection_id = f.connection_id),
  'SAME_CONVERSATION','View emails shows it as linked by conversation') from same_conversation_fixture f;
insert into same_conversation_tap select is((select state from private.customer_service_email_inbox_items v
    join private.customer_service_email_missing_messages m on m.id = v.id where m.message_id = 'RE-X' and m.connection_id = f.connection_id),
  'REQUIRES_ACTION','The ambiguous one is still to match') from same_conversation_fixture f;

-- Before a sync has passed, not even an old email is linked.
update private.customer_service_email_connections set last_success_at = clock_timestamp()
  where id = (select connection_id from same_conversation_fixture);
insert into private.customer_service_email_missing_messages(connection_id,message_id,scan_id,received_at,conversation_id)
  select connection_id,'MOVED-A',gen_random_uuid(),timestamptz '2026-10-05 15:00:00+00','THREAD-A' from same_conversation_fixture;
insert into same_conversation_tap select is(private.link_customer_service_email_conversations(connection_id),0,
  'An old email just moved to the folder waits for the sync') from same_conversation_fixture;
update private.customer_service_email_connections set last_success_at = clock_timestamp() + interval '10 minutes'
  where id = (select connection_id from same_conversation_fixture);
delete from private.customer_service_email_missing_messages where message_id = 'MOVED-A'
  and connection_id = (select connection_id from same_conversation_fixture);

-- A person links one email of THREAD-M by hand; the next scan links its reply on its own,
-- and never changes the link the person made.
update same_conversation_fixture f set manual_id = (select id from private.customer_service_email_missing_messages
  where connection_id = f.connection_id and message_id = 'MANUAL-M');
select set_config('request.jwt.claim.sub',actor::text,true) from same_conversation_fixture;
set local role authenticated;
select valtrim.confirm_customer_service_email_request(manual_id,request_c,0) from same_conversation_fixture;
reset role;
-- A folder scan runs at most every 15 minutes: the previous one is moved back.
update private.customer_service_email_folder_scan set completed_at = clock_timestamp() - interval '16 minutes'
  where connection_id = (select connection_id from same_conversation_fixture);
select set_config('request.jwt.claim.sub','',true);
set local role service_role;
update same_conversation_fixture set scan = valtrim.claim_customer_service_email_folder_scan(connection_id);
select valtrim.finish_customer_service_email_folder_scan_metadata(connection_id,(scan ->> 'token')::uuid,
  array['FW-A','RE-X','NO-THREAD','MANUAL-M','RE-M'],null,'{}',
  '[{"messageId":"RE-M","subject":"Re: Lot 12","sender":"Builder","receivedAt":"2026-10-03T15:00:00Z","conversationId":"THREAD-M"}]')
  from same_conversation_fixture;
reset role;
insert into same_conversation_tap select is((pg_temp.link('RE-M')).request_id,request_c,
  'A reply in a conversation linked by hand follows that link') from same_conversation_fixture;
insert into same_conversation_tap select ok((pg_temp.link('MANUAL-M')).confirmed_by = actor and not (pg_temp.link('MANUAL-M')).linked_by_conversation,
  'The link made by hand stays the person''s') from same_conversation_fixture;
insert into same_conversation_tap select is((select count(*) from valtrim.audit_events where action = 'SERVICE_EMAIL_LINKED_BY_CONVERSATION'
    and new_values ->> 'requestId' in (request_a::text,request_c::text)),2::bigint,'Each automatic link is audited once') from same_conversation_fixture;
insert into same_conversation_tap select ok(not has_function_privilege('service_role','private.link_customer_service_email_conversations(uuid)','EXECUTE')
  and not has_function_privilege('authenticated','private.link_customer_service_email_conversations(uuid)','EXECUTE'),
  'Only the scan links by conversation');

select * from same_conversation_tap;
select * from finish();
rollback;
