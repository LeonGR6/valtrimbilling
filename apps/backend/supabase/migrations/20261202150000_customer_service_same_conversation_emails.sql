-- Emails of the same conversation (1 Dec 2026): an old reply or forward of a case that already
-- has a request links itself to that request instead of waiting as "Unmatched email".
--
-- The folder scan lists the emails of the folder that have no import (they arrived before
-- Outlook was connected, or were moved there later). Until now each one waited for someone
-- to press "Match existing request", even when it was the "Fw:" or "Re:" of the email that
-- created the request (CS-4390 had two).
--
-- Now the scan also keeps each email's Outlook conversation (conversationId), and after each
-- page the system links an unmatched email to a request when its conversation has exactly
-- one request: from the email that created it (its import) or from an email of the same
-- conversation already linked by hand. A conversation with two or more requests is never
-- guessed; its emails stay for a person. Links made by hand are never changed. Each
-- automatic link is audited as the system and shows in View emails as "Linked automatically".
begin;

alter table private.customer_service_email_missing_messages
  add column conversation_id text collate "C"
    check (conversation_id is null or char_length(conversation_id) between 1 and 1024);
create index customer_service_email_missing_messages_conversation_idx
  on private.customer_service_email_missing_messages (connection_id, conversation_id)
  where conversation_id is not null;
create index service_request_imports_conversation_idx
  on valtrim.service_request_imports ((source_payload ->> 'conversationId'))
  where request_id is not null;

alter table private.customer_service_email_message_resolutions
  add column linked_by_conversation boolean not null default false;
comment on column private.customer_service_email_message_resolutions.linked_by_conversation is
  'True when the system linked the email because its Outlook conversation has a single request (1 Dec 2026); false when a person confirmed it.';

-- Links the unmatched emails of one connection whose conversation has a single request.
-- Returns how many it linked. Same per-message lock as the manual confirmation, so it never
-- races an import or a person matching the same email.
create function private.link_customer_service_email_conversations(p_connection_id uuid)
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
revoke all on function private.link_customer_service_email_conversations(uuid) from public, anon, authenticated, service_role;

-- The scan keeps the conversation and links what it can after each page.
create or replace function valtrim.finish_customer_service_email_folder_scan_metadata(
  p_connection_id uuid,p_token uuid,p_message_ids text[],p_next_url text,
  p_web_links jsonb,p_message_metadata jsonb)
returns void language plpgsql security definer set search_path = '' as $function$
declare x jsonb; v_received timestamptz;
begin
  perform private.require_customer_service_email_system();
  if p_message_metadata is null or jsonb_typeof(p_message_metadata) <> 'array' then
    raise exception 'Invalid inbox header metadata' using errcode = '22023';
  end if;
  if jsonb_array_length(p_message_metadata) > 1000 or private.customer_service_import_has_binary(p_message_metadata)
    or (select count(*) from jsonb_array_elements(p_message_metadata)) <>
      (select count(distinct value ->> 'messageId') from jsonb_array_elements(p_message_metadata)) then
    raise exception 'Invalid inbox header metadata' using errcode = '22023';
  end if;
  for x in select value from jsonb_array_elements(p_message_metadata) loop
    if jsonb_typeof(x) <> 'object' or x - array['messageId','subject','sender','receivedAt','conversationId'] <> '{}'
      or not (x ?& array['messageId','subject','sender','receivedAt'])
      or jsonb_typeof(x -> 'messageId') is distinct from 'string'
      or not coalesce((x ->> 'messageId') = any(p_message_ids),false)
      or jsonb_typeof(x -> 'subject') not in ('null','string')
      or jsonb_typeof(x -> 'sender') not in ('null','string')
      or jsonb_typeof(x -> 'receivedAt') not in ('null','string')
      or char_length(x ->> 'subject') > 1000 or char_length(x ->> 'sender') > 1000
      or char_length(x ->> 'receivedAt') > 80
      -- Optional, so a scan from the previous code still fits (1 Dec 2026).
      or (x ? 'conversationId' and (jsonb_typeof(x -> 'conversationId') not in ('null','string')
        or char_length(x ->> 'conversationId') > 1024)) then
      raise exception 'Invalid inbox header metadata' using errcode = '22023';
    end if;
    begin
      v_received := (x ->> 'receivedAt')::timestamptz;
      if v_received is not null and not isfinite(v_received) then raise datetime_field_overflow; end if;
    exception when invalid_datetime_format or datetime_field_overflow then
      raise exception 'Invalid inbox received date' using errcode = '22023';
    end;
  end loop;
  perform valtrim.finish_customer_service_email_folder_scan(p_connection_id,p_token,p_message_ids,p_next_url,
    p_web_links => p_web_links);
  for x in select value from jsonb_array_elements(p_message_metadata) loop
    update private.customer_service_email_missing_messages m set subject = x ->> 'subject',sender = x ->> 'sender',
      received_at = (x ->> 'receivedAt')::timestamptz,
      conversation_id = coalesce(x ->> 'conversationId',m.conversation_id),metadata_updated_at = clock_timestamp()
      where m.connection_id = p_connection_id and m.message_id = x ->> 'messageId'
        and row(m.subject,m.sender,m.received_at,m.conversation_id) is distinct from
          row(x ->> 'subject',x ->> 'sender',(x ->> 'receivedAt')::timestamptz,coalesce(x ->> 'conversationId',m.conversation_id));
  end loop;
  perform private.link_customer_service_email_conversations(p_connection_id);
end;
$function$;


-- "Linked automatically" in View emails: a link the system made shows as SAME_CONVERSATION.
create or replace view private.customer_service_email_inbox_items as
select i.id,'IMPORT'::text source_kind,
  case when r.id is not null and i.status = 'PROCESSED' then 'REGISTERED'
    when i.status in ('PENDING','PROCESSING') and i.source_status <> 'REJECTED' then 'PROCESSING'
    else 'REQUIRES_ACTION' end state,
  case when r.id is not null and i.status = 'PROCESSED' then null when i.status = 'PROCESSED' then 'LINKED_REQUEST_REMOVED'
    else i.error_code end reason_code,
  i.source_payload ->> 'subject' subject,i.source_payload -> 'from' sender,
  i.source_payload ->> 'webLink' web_link,i.created_at,greatest(i.updated_at,r.updated_at) updated_at,i.last_attempt_at,
  r.id request_id,r.folio request_folio,r.workflow_stage::text request_workflow_stage,
  null::text previous_request_folio,null::uuid confirmed_by,null::timestamptz confirmed_at,0::bigint resolution_version,
  null::timestamptz received_at,i.status::text import_status,i.source_status source_status,
  i.next_attempt_at,i.updated_at import_updated_at,i.error_message
from valtrim.service_request_imports i
join private.customer_service_email_connections c on c.tenant_id = i.tenant_id
  and c.mailbox_id::text = i.mailbox_id collate "C" and (i.source_connection_id is null or i.source_connection_id = c.id)
join private.customer_service_email_automation a on a.connection_id = c.id and a.singleton
left join valtrim.service_requests r on r.id = i.request_id and r.email_import_id = i.id
union all
select m.id,'FOLDER_MESSAGE',case when r.id is not null then 'REGISTERED' else 'REQUIRES_ACTION' end,
  case when r.id is not null and l.linked_by_conversation then 'SAME_CONVERSATION'
    when r.id is not null then 'CONFIRMED_EXISTING_REQUEST'
    when l.connection_id is not null then 'LINKED_REQUEST_REMOVED' else 'NO_IMPORT' end,
  m.subject,to_jsonb(m.sender),m.web_link,m.first_seen_at,
  greatest(l.updated_at,m.first_seen_at,m.metadata_updated_at,r.updated_at),null::timestamptz,
  r.id,r.folio,r.workflow_stage::text,l.request_folio,l.confirmed_by,l.confirmed_at,coalesce(l.version,0),m.received_at,
  null::text,null::text,null::timestamptz,null::timestamptz,null::text
from private.customer_service_email_missing_messages m
join private.customer_service_email_connections c on c.id = m.connection_id
join private.customer_service_email_automation a on a.connection_id = c.id and a.singleton
left join private.customer_service_email_message_resolutions l on l.connection_id = m.connection_id and l.message_id = m.message_id
left join valtrim.service_requests r on r.id = l.request_id
where m.first_seen_at < now() - interval '2 minutes'
  and not exists(select 1 from valtrim.service_request_imports i where i.tenant_id = c.tenant_id
    and i.mailbox_id = c.mailbox_id::text collate "C" and i.provider_message_id = m.message_id);


notify pgrst, 'reload schema';

commit;
