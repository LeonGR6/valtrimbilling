-- M5 (7 Dec 2026): a new reply of an open request is linked, not analyzed again.
--
-- Until now every new email the Outlook sync found became an import: the worker read it with
-- Mistral and created a request, even when it was a "Re:" of a case still being worked on
-- (a second request for the same work, and a second analysis to pay for). Only old emails
-- found by the folder scan linked themselves to their conversation's request (1 Dec 2026).
--
-- Now the sync asks first, before registering the email: when its Outlook conversation has
-- exactly one request and that request is still open (not completed, not closed), the email
-- is linked to it the same way the folder scan links an old reply: the system's link, audited
-- as the system, shown in View emails as "Linked automatically". Nothing is downloaded or
-- analyzed; the data the reply brings is updated by hand and its files stay in Outlook.
-- A completed or closed request, a conversation with two or more requests, or one with none
-- keeps the import as before (decision of 7 Dec 2026).
begin;

create function valtrim.link_customer_service_email_reply(
  p_connection_id uuid,p_sync_token uuid,p_expected_revision bigint,p_message_id text,
  p_conversation_id text,p_web_link text default null,p_subject text default null,p_sender text default null,
  p_received_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  c private.customer_service_email_connections%rowtype;
  v_request_id bigint;
  v_folio text;
  v_requests integer;
  v_scan_id uuid;
  v_item_id uuid;
begin
  c := private.lock_customer_service_email_sync(p_connection_id,p_sync_token,p_expected_revision);
  if p_message_id is null or octet_length(p_message_id) not between 1 and 2048 or p_message_id <> btrim(p_message_id)
    or p_message_id ~ '[[:cntrl:]]' then
    raise exception 'Invalid email identity' using errcode = '22023';
  end if;
  if p_conversation_id is null or char_length(p_conversation_id) not between 1 and 1024
    or p_conversation_id ~ '[[:cntrl:]]' then
    raise exception 'Invalid email conversation' using errcode = '22023';
  end if;
  if char_length(p_subject) > 1000 or char_length(p_sender) > 1000
    or (p_received_at is not null and not isfinite(p_received_at)) then
    raise exception 'Invalid inbox header metadata' using errcode = '22023';
  end if;
  if p_web_link is not null and (octet_length(p_web_link) > 8192 or p_web_link ~ '[[:space:][:cntrl:]]'
    or p_web_link !~ '^https://outlook[.](office[.]com|office365[.]com|cloud[.]microsoft|live[.]com)/') then
    raise exception 'Invalid original email link' using errcode = '22023';
  end if;

  -- Same per-message lock as the import and the manual match, so they never race.
  perform pg_advisory_xact_lock(hashtextextended(c.tenant_id::text || ':' || c.mailbox_id::text || ':' || p_message_id, 830176221));
  -- An email that already has an import keeps following it.
  if exists (
    select 1 from valtrim.service_request_imports i
    where i.tenant_id = c.tenant_id and i.mailbox_id = c.mailbox_id::text collate "C" and i.provider_message_id = p_message_id
  ) then
    return null;
  end if;
  -- Already linked (by a person or the system): the sync only skips it. A link whose request
  -- was deleted is not reused: the email is imported as before.
  select r.id,r.folio into v_request_id,v_folio
  from private.customer_service_email_message_resolutions l
  left join valtrim.service_requests r on r.id = l.request_id
  where l.connection_id = c.id and l.message_id = p_message_id;
  if found then
    return case when v_request_id is null then null
      else jsonb_build_object('requestId',v_request_id,'requestFolio',v_folio,'linked',false) end;
  end if;

  -- The requests the conversation already has, as the folder scan counts them.
  with threads as (
    select r.id as request_id
    from valtrim.service_request_imports i
    join valtrim.service_requests r on r.id = i.request_id and r.email_import_id = i.id
    where i.tenant_id = c.tenant_id and i.mailbox_id = c.mailbox_id::text collate "C"
      and (i.source_connection_id is null or i.source_connection_id = c.id)
      and i.request_id is not null
      and i.source_payload ->> 'conversationId' = p_conversation_id
    union
    select l.request_id
    from private.customer_service_email_missing_messages m
    join private.customer_service_email_message_resolutions l
      on l.connection_id = m.connection_id and l.message_id = m.message_id
    where m.connection_id = c.id and m.conversation_id = p_conversation_id and l.request_id is not null
  )
  select count(distinct request_id),min(request_id) into v_requests,v_request_id from threads;
  if v_requests <> 1 then
    return null;
  end if;
  select r.folio into v_folio from valtrim.service_requests r
  where r.id = v_request_id and r.closed_at is null and r.workflow_stage <> 'COMPLETED'
  for share;
  if not found then
    return null;
  end if;

  -- The email is kept the way the folder scan keeps it, under the scan in progress if any,
  -- so View emails lists it and the next scan does not drop it.
  select s.scan_id into v_scan_id from private.customer_service_email_folder_scan s where s.connection_id = c.id;
  insert into private.customer_service_email_missing_messages as m
    (connection_id,message_id,scan_id,web_link,subject,sender,received_at,conversation_id,metadata_updated_at)
  values (c.id,p_message_id,coalesce(v_scan_id,gen_random_uuid()),p_web_link,p_subject,p_sender,p_received_at,
    p_conversation_id,clock_timestamp())
  on conflict (connection_id,message_id) do update set web_link = coalesce(excluded.web_link,m.web_link),
    subject = excluded.subject,sender = excluded.sender,received_at = excluded.received_at,
    conversation_id = excluded.conversation_id,metadata_updated_at = excluded.metadata_updated_at
  returning m.id into v_item_id;
  insert into private.customer_service_email_message_resolutions
    (connection_id,message_id,request_id,request_folio,confirmed_by,linked_by_conversation)
  values (c.id,p_message_id,v_request_id,v_folio,null,true);
  insert into valtrim.audit_events (module,action,actor_type,actor_name,entity_type,entity_id,summary,
    previous_values,new_values,metadata)
  values ('CUSTOMER_SERVICE','SERVICE_EMAIL_LINKED_BY_CONVERSATION','SYSTEM','System',
    'SERVICE_EMAIL_FOLDER_MESSAGE',v_item_id::text,
    'New email linked to its open request because it belongs to the same email conversation; it was not analyzed.',
    '{}'::jsonb,jsonb_build_object('requestId',v_request_id,'requestFolio',v_folio),
    jsonb_build_object('messageId',v_item_id,'reason','SAME_CONVERSATION','source','SYNC'));
  return jsonb_build_object('requestId',v_request_id,'requestFolio',v_folio,'linked',true);
end;
$function$;
revoke all on function valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz)
  from public,anon,authenticated,service_role;
grant execute on function valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz)
  to service_role;
comment on function valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz) is
  'Sync only (M5, 7 Dec 2026): links a new email to the single open request of its Outlook conversation instead of importing it. Null when it must be imported.';

notify pgrst, 'reload schema';

commit;
