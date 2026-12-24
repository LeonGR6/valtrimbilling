-- Linked remote, synthetic fixtures, rollback. No Graph/Mistral or files.
-- M5 (7 Dec 2026): a new email of a conversation whose single request is still open is linked
-- to it by the sync instead of being imported and analyzed again.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();
create temporary table live_reply_tap(result text);
create temporary table live_reply_fixture as select gen_random_uuid() tenant,gen_random_uuid() mailbox,
  gen_random_uuid() connection_id,null::bigint request_open,null::bigint request_done,null::bigint request_closed,
  null::jsonb claim,null::jsonb scan;
delete from private.customer_service_email_automation;
insert into private.customer_service_email_connections(id,tenant_id,mailbox_id,folder_id,enabled,initial_sync_mode,initialized_at)
  select connection_id,tenant,mailbox,'LiveReplyFixture',true,'BASELINE_ONLY',clock_timestamp() from live_reply_fixture;
insert into private.customer_service_email_automation(connection_id,project_url,enabled)
  select connection_id,'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',true from live_reply_fixture;
grant select,update on live_reply_fixture to service_role;
grant select,insert on live_reply_tap to service_role;
select set_config('request.jwt.claims','{}',true);
select set_config('request.jwt.claim.sub','',true);
set local role service_role;

-- The email that created each request: THREAD-OPEN, THREAD-DONE and THREAD-CLOSED have one
-- request each, THREAD-X has two.
create function pg_temp.imported(p_message text,p_conversation text) returns bigint language plpgsql as $fn$
declare v_import uuid;
begin
  v_import := (valtrim.register_customer_service_email_import((select tenant from live_reply_fixture),
    (select mailbox::text from live_reply_fixture),p_message,
    jsonb_build_object('subject','Work Order ' || p_message,'bodyText','Homeowner Elena Rivera. Adjust door.',
      'conversationId',p_conversation)) ->> 'importId')::uuid;
  perform valtrim.prepare_customer_service_import_source(v_import,
    (select source_payload from valtrim.service_request_imports where id = v_import),'[]');
  perform valtrim.finalize_customer_service_import_source(v_import);
  return (valtrim.save_customer_service_imported_request(v_import,
    '{"contacts":[{"role":"PRIMARY","name":"Elena Rivera"}],"items":[{"description":"Adjust door"}]}') ->> 'requestId')::bigint;
end;
$fn$;
update live_reply_fixture set request_open = pg_temp.imported('IMPORTED-OPEN','THREAD-OPEN'),
  request_done = pg_temp.imported('IMPORTED-DONE','THREAD-DONE'),
  request_closed = pg_temp.imported('IMPORTED-CLOSED','THREAD-CLOSED');
select pg_temp.imported('IMPORTED-X1','THREAD-X'),pg_temp.imported('IMPORTED-X2','THREAD-X');
reset role;
update valtrim.service_requests set workflow_stage = 'COMPLETED',reported_on = date '2026-12-01',due_on = date '2026-12-08' where id = (select request_done from live_reply_fixture);
update valtrim.service_requests set closed_at = clock_timestamp(),
  close_reason = 'Resolved by phone',close_reason_code = 'RESOLVED_WITHOUT_VISIT'
  where id = (select request_closed from live_reply_fixture);

set local role service_role;
update live_reply_fixture set claim = valtrim.claim_customer_service_email_sync(connection_id);
create function pg_temp.reply(p_message text,p_conversation text) returns jsonb language sql as $fn$
  select valtrim.link_customer_service_email_reply(connection_id,(claim ->> 'sync_token')::uuid,
    (claim ->> 'revision')::bigint,p_message,p_conversation,
    'https://outlook.office365.com/owa/?ItemID=' || p_message,'Re: Work Order','Anelda · anelda@example.com',
    '2026-12-07T18:00:00Z') from live_reply_fixture;
$fn$;

-- Only asking (finding 9, 23 Dec 2026) answers the request and the PDFs its conversation has.
create function pg_temp.check_reply(p_message text,p_conversation text) returns jsonb language sql as $fn$
  select valtrim.link_customer_service_email_reply(connection_id,(claim ->> 'sync_token')::uuid,
    (claim ->> 'revision')::bigint,p_message,p_conversation,p_check_only => true) from live_reply_fixture;
$fn$;
-- Another email of the same conversation that is still being saved, with an order and a photo.
select valtrim.prepare_customer_service_import_source((valtrim.register_customer_service_email_import(tenant,mailbox::text,'WITH-ORDER',
    '{"subject":"Work Order","bodyText":"Order","conversationId":"THREAD-OPEN"}') ->> 'importId')::uuid,
  '{"subject":"Work Order","bodyText":"Order","conversationId":"THREAD-OPEN"}',
  jsonb_build_array(
    jsonb_build_object('attachmentId','A','originalFilename','order.pdf','mimeType','application/pdf','sizeBytes',10,
      'sha256',repeat('a',64),'isInline',false,'contentId',null),
    jsonb_build_object('attachmentId','B','originalFilename','photo.png','mimeType','image/png','sizeBytes',10,
      'sha256',repeat('b',64),'isInline',false,'contentId',null)))
  from live_reply_fixture;
insert into live_reply_tap select is(pg_temp.check_reply('RE-OPEN','THREAD-OPEN'),
  jsonb_build_object('requestId',request_open,'requestFolio',(select folio from valtrim.service_requests where id = request_open),
    'linked',false,'knownPdfs',jsonb_build_array(repeat('a',64))),
  'Asking answers the request and the PDFs it already has') from live_reply_fixture;
insert into live_reply_tap select is(pg_temp.check_reply('RE-X','THREAD-X'),null::jsonb,'Asking about a conversation with two requests answers none');
reset role;
insert into live_reply_tap select is((select count(*) from private.customer_service_email_message_resolutions
    where connection_id = f.connection_id),0::bigint,'Asking links nothing') from live_reply_fixture f;
set local role service_role;

-- The reply of the open request links itself and is not imported.
insert into live_reply_tap select is(pg_temp.reply('RE-OPEN','THREAD-OPEN'),
  jsonb_build_object('requestId',request_open,'requestFolio',(select folio from valtrim.service_requests where id = request_open),'linked',true),
  'A new reply of the single open request of its conversation is linked to it') from live_reply_fixture;
insert into live_reply_tap select is(pg_temp.reply('RE-OPEN','THREAD-OPEN') ->> 'linked','false',
  'Asking again finds the same link without linking twice');
insert into live_reply_tap select ok(not (pg_temp.check_reply('RE-OPEN','THREAD-OPEN') ? 'knownPdfs'),
  'Asking about a linked reply says it is already linked');
insert into live_reply_tap select is(valtrim.read_customer_service_email_resolved_matches(connection_id,
    (claim ->> 'sync_token')::uuid,(claim ->> 'revision')::bigint,array['RE-OPEN','RE-DONE']),'["RE-OPEN"]'::jsonb,
  'The next sync skips it as linked') from live_reply_fixture;
insert into live_reply_tap select throws_ok(format('select valtrim.register_customer_service_email_import(%L,%L,''RE-OPEN'',''{"subject":"Re"}'')',
  tenant,mailbox),'23505','Email is linked to an existing request','A linked reply can no longer be imported') from live_reply_fixture;

-- Every other case is imported as before.
insert into live_reply_tap select is(pg_temp.reply('RE-DONE','THREAD-DONE'),null::jsonb,'A reply of a completed request is imported');
insert into live_reply_tap select is(pg_temp.reply('RE-CLOSED','THREAD-CLOSED'),null::jsonb,'A reply of a closed request is imported');
insert into live_reply_tap select is(pg_temp.reply('RE-X','THREAD-X'),null::jsonb,'A conversation with two requests is never guessed');
insert into live_reply_tap select is(pg_temp.reply('NEW-1','THREAD-NEW'),null::jsonb,'A new conversation is imported');
insert into live_reply_tap select is(pg_temp.reply('IMPORTED-OPEN','THREAD-OPEN'),null::jsonb,'An email with its own import keeps it');
reset role;
insert into live_reply_tap select is((select count(*) from private.customer_service_email_missing_messages
    where connection_id = f.connection_id),1::bigint,'Only the linked reply is kept for View emails') from live_reply_fixture f;

-- What was kept: the system's link, audited once, shown as Linked automatically.
create function pg_temp.link(p_message text) returns private.customer_service_email_message_resolutions language sql as $fn$
  select * from private.customer_service_email_message_resolutions
  where connection_id = (select connection_id from live_reply_fixture) and message_id = p_message;
$fn$;
insert into live_reply_tap select ok((pg_temp.link('RE-OPEN')).linked_by_conversation and (pg_temp.link('RE-OPEN')).confirmed_by is null,
  'It is the system''s link, not a person''s');
insert into live_reply_tap select is((select array[subject,sender,conversation_id,received_at::text] from private.customer_service_email_missing_messages
    where connection_id = f.connection_id and message_id = 'RE-OPEN'),
  array['Re: Work Order','Anelda · anelda@example.com','THREAD-OPEN','2026-12-07 18:00:00+00'],
  'Its subject, sender, date and conversation are kept') from live_reply_fixture f;
insert into live_reply_tap select is((select count(*) from valtrim.audit_events where action = 'SERVICE_EMAIL_LINKED_BY_CONVERSATION'
    and actor_type::text = 'SYSTEM' and new_values ->> 'requestId' = request_open::text and metadata ->> 'source' = 'SYNC'),
  1::bigint,'The link is audited once as the system') from live_reply_fixture;
update private.customer_service_email_missing_messages set first_seen_at = clock_timestamp() - interval '5 minutes'
  where connection_id = (select connection_id from live_reply_fixture);
insert into live_reply_tap select is((select array[v.state,v.reason_code] from private.customer_service_email_inbox_items v
    join private.customer_service_email_missing_messages m on m.id = v.id where m.message_id = 'RE-OPEN' and m.connection_id = f.connection_id),
  array['REGISTERED','SAME_CONVERSATION'],'View emails shows it as Linked automatically') from live_reply_fixture f;

-- A later reply in the same conversation still finds the single request through the first one.
set local role service_role;
insert into live_reply_tap select is(pg_temp.reply('RE-OPEN-2','THREAD-OPEN') ->> 'requestId',request_open::text,
  'A second reply follows the same request') from live_reply_fixture;

-- The folder scan keeps the linked reply while it is in the folder.
update live_reply_fixture set scan = valtrim.claim_customer_service_email_folder_scan(connection_id);
select valtrim.finish_customer_service_email_folder_scan_metadata(connection_id,(scan ->> 'token')::uuid,
  array['RE-OPEN','RE-OPEN-2'],null,'{}',
  '[{"messageId":"RE-OPEN","subject":"Re: Work Order","sender":"Anelda","receivedAt":"2026-12-07T18:00:00Z","conversationId":"THREAD-OPEN"}]')
  from live_reply_fixture;
reset role;
insert into live_reply_tap select is((select count(*) from private.customer_service_email_missing_messages m
    join private.customer_service_email_message_resolutions l on l.connection_id = m.connection_id and l.message_id = m.message_id
    where m.connection_id = f.connection_id and l.request_id = f.request_open),2::bigint,
  'A completed folder scan keeps both linked replies') from live_reply_fixture f;

-- Only the sync, under its lease, with valid identities.
set local role service_role;
insert into live_reply_tap select throws_ok(format('select valtrim.link_customer_service_email_reply(%L,%L,%L,''RE-9'',''THREAD-OPEN'')',
  connection_id,gen_random_uuid(),claim ->> 'revision'),'55000','Email sync lease is no longer valid','It needs the sync lease') from live_reply_fixture;
insert into live_reply_tap select throws_ok(format('select valtrim.link_customer_service_email_reply(%L,%L,%L,''RE-9'',''THREAD'' || chr(10))',
  connection_id,claim ->> 'sync_token',claim ->> 'revision'),'22023','Invalid email conversation','The conversation is plain text') from live_reply_fixture;
insert into live_reply_tap select throws_ok(format('select valtrim.link_customer_service_email_reply(%L,%L,%L,''RE-9'',''THREAD-OPEN'',''https://evil.example.com/x'')',
  connection_id,claim ->> 'sync_token',claim ->> 'revision'),'22023','Invalid original email link','Only an Outlook link is kept') from live_reply_fixture;
reset role;
insert into live_reply_tap select ok(not has_function_privilege('authenticated','valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz,boolean)','EXECUTE')
  and not has_function_privilege('anon','valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz,boolean)','EXECUTE')
  and has_function_privilege('service_role','valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz,boolean)','EXECUTE'),
  'Only the sync can link a new email');

select * from live_reply_tap;
select * from finish();
rollback;
