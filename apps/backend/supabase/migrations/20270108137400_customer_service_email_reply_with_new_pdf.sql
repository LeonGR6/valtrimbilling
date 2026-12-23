-- Block 4 of the correction plan (23 Dec 2026): which incoming emails link themselves.
--
-- 1. Finding 9 (decided 23 Dec 2026): a reply of an open request that brings a PDF of its own,
--    such as "also lot 15" with another order in the conversation of lot 12, is no longer linked
--    by itself: it is imported and a person decides. The sync first asks (p_check_only) which
--    request the reply would be linked to and which PDFs that conversation already has, and links
--    it only when it brings no other PDF. A reply without a PDF is linked as before (M5), and so
--    is the same order forwarded again.
-- 2. The folder scan linked by conversation any email the sync had not brought in yet, without
--    knowing about its files. Now it links only old emails, once the sync has passed.
-- 3. An email marked "Not a request" before the sync reached it was imported anyway. The sync
--    now skips it, like one a person linked.
--
-- Apply it BEFORE deploying customer-service-email-sync, which sends p_check_only. The version
-- running until then keeps working: without it, the function links as before.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 1. Unchanged from 20270108134200 except for p_check_only.
drop function valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz);
create function valtrim.link_customer_service_email_reply(
  p_connection_id uuid,p_sync_token uuid,p_expected_revision bigint,p_message_id text,
  p_conversation_id text,p_web_link text default null,p_subject text default null,p_sender text default null,
  p_received_at timestamptz default null,p_check_only boolean default false)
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
  v_known_pdfs jsonb;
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

  -- Only asking: the PDFs this conversation and that request already have, by their SHA-256.
  if p_check_only then
    select coalesce(jsonb_agg(distinct file ->> 'sha256'),'[]') into v_known_pdfs
    from valtrim.service_request_imports i
    cross join lateral jsonb_array_elements(case when jsonb_typeof(i.source_manifest) = 'array' then i.source_manifest else '[]' end) file
    where i.tenant_id = c.tenant_id and i.mailbox_id = c.mailbox_id::text collate "C"
      and (i.request_id = v_request_id or i.source_payload ->> 'conversationId' = p_conversation_id)
      and file ->> 'mimeType' = 'application/pdf' and file ->> 'sha256' is not null;
    return jsonb_build_object('requestId',v_request_id,'requestFolio',v_folio,'linked',false,'knownPdfs',v_known_pdfs);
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
revoke all on function valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz,boolean)
  from public,anon,authenticated,service_role;
grant execute on function valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz,boolean)
  to service_role;
comment on function valtrim.link_customer_service_email_reply(uuid,uuid,bigint,text,text,text,text,text,timestamptz,boolean) is
  'Sync only (M5, 7 Dec 2026): links a new email to the single open request of its Outlook conversation instead of importing it. Null when it must be imported. With p_check_only it links nothing and also answers the PDFs that conversation already has (finding 9, 23 Dec 2026).';

-- 2. Unchanged from 20270108132800 except for which emails it takes.
create or replace function private.link_customer_service_email_conversations(p_connection_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  c private.customer_service_email_connections%rowtype;
  v record;
  v_count integer := 0;
begin
  select * into c from private.customer_service_email_connections where id = p_connection_id;
  if not found then
    return 0;
  end if;

  for v in
    with threads as (
      -- The requests each conversation already has: the email that created it, and the
      -- emails of the same conversation a person (or this function) already linked.
      select i.source_payload ->> 'conversationId' collate "C" as conversation_id, r.id as request_id
      from valtrim.service_request_imports i
      join valtrim.service_requests r on r.id = i.request_id and r.email_import_id = i.id
      where i.tenant_id = c.tenant_id and i.mailbox_id = c.mailbox_id::text collate "C"
        and (i.source_connection_id is null or i.source_connection_id = c.id)
        and i.request_id is not null
        and nullif(i.source_payload ->> 'conversationId', '') is not null
      union
      select m.conversation_id, l.request_id
      from private.customer_service_email_missing_messages m
      join private.customer_service_email_message_resolutions l
        on l.connection_id = m.connection_id and l.message_id = m.message_id
      where m.connection_id = c.id and m.conversation_id is not null and l.request_id is not null
    ), single as (
      select conversation_id, min(request_id) as request_id
      from threads
      group by conversation_id
      having count(distinct request_id) = 1
    )
    select m.id, m.message_id, r.id as request_id, r.folio
    from private.customer_service_email_missing_messages m
    join single s on s.conversation_id = m.conversation_id
    join valtrim.service_requests r on r.id = s.request_id
    where m.connection_id = c.id
      -- An old email, and only after a whole sync has passed since the scan found it (a sync
      -- lasts 3 minutes at most): one the sync still has to bring in is never linked here.
      and m.received_at < c.initialized_at
      and m.first_seen_at < c.last_success_at - interval '5 minutes'
      and not exists (
        select 1 from private.customer_service_email_message_resolutions l
        where l.connection_id = m.connection_id and l.message_id = m.message_id
      )
    order by m.first_seen_at, m.id
  loop
    perform pg_advisory_xact_lock(hashtextextended(c.tenant_id::text || ':' || c.mailbox_id::text || ':' || v.message_id, 830176221));
    -- An email that got its own import meanwhile follows that import instead.
    if exists (
      select 1 from valtrim.service_request_imports i
      where i.tenant_id = c.tenant_id and i.mailbox_id = c.mailbox_id::text collate "C" and i.provider_message_id = v.message_id
    ) then
      continue;
    end if;
    insert into private.customer_service_email_message_resolutions
      (connection_id, message_id, request_id, request_folio, confirmed_by, linked_by_conversation)
    values (c.id, v.message_id, v.request_id, v.folio, null, true)
    on conflict (connection_id, message_id) do nothing;
    if found then
      v_count := v_count + 1;
      insert into valtrim.audit_events (module, action, actor_type, actor_name, entity_type, entity_id, summary,
        previous_values, new_values, metadata)
      values ('CUSTOMER_SERVICE', 'SERVICE_EMAIL_LINKED_BY_CONVERSATION', 'SYSTEM', 'System',
        'SERVICE_EMAIL_FOLDER_MESSAGE', v.id::text,
        'Email linked to an existing request because it belongs to the same email conversation.',
        '{}'::jsonb, jsonb_build_object('requestId', v.request_id, 'requestFolio', v.folio),
        jsonb_build_object('messageId', v.id, 'reason', 'SAME_CONVERSATION'));
    end if;
  end loop;
  return v_count;
end;
$function$;

-- 3. Unchanged from 20270108124300 plus the emails marked "Not a request".
create or replace function valtrim.read_customer_service_email_resolved_matches(
  p_connection_id uuid,p_sync_token uuid,p_expected_revision bigint,p_message_ids text[])
returns jsonb language plpgsql security definer set search_path = '' as $function$
begin
  perform private.lock_customer_service_email_sync(p_connection_id,p_sync_token,p_expected_revision);
  if p_message_ids is null or cardinality(p_message_ids) > 1000 or exists(select 1 from unnest(p_message_ids) m
    where m is null or octet_length(m) not between 1 and 2048 or m <> btrim(m) or m ~ '[[:cntrl:]]') then
    raise exception 'Invalid page message identities' using errcode = '22023';
  end if;
  return (select coalesce(jsonb_agg(handled.message_id order by handled.message_id),'[]') from (
    select l.message_id
      from private.customer_service_email_message_resolutions l join valtrim.service_requests r on r.id = l.request_id
      where l.connection_id = p_connection_id and l.message_id = any(p_message_ids)
    union
    -- Marked "Not a request" before the sync reached it: it is not brought in either.
    select m.message_id
      from private.customer_service_email_missing_messages m
      join private.customer_service_email_dismissals d on d.source_kind = 'FOLDER_MESSAGE' and d.item_id = m.id
      where m.connection_id = p_connection_id and m.message_id = any(p_message_ids)
  ) handled);
end;
$function$;

notify pgrst, 'reload schema';

commit;
