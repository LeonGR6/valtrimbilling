-- Finding H-10 (14 Dec 2026, decided by the user): an email in review that is not a service
-- request, such as a "Thanks, received" or an "Out of office", can be marked "Not a request".
-- Before, it left review only by recovering it as a made-up request and closing it.
-- Whoever works Customer Service marks it, for both kinds of email in review (an import issue and an email
-- to match), and it cannot be undone (decided). It leaves review with the new state DISMISSED,
-- which History lists with who marked it and when.
-- A screen published before this change keeps working: the counts keep their total (processing,
-- requires action and registered) and add "dismissed" apart, and a list of one state never
-- returns DISMISSED unless asked for it.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table private.customer_service_email_dismissals (
  source_kind text not null check (source_kind in ('IMPORT','FOLDER_MESSAGE')),
  item_id uuid not null,
  dismissed_by uuid references valtrim.app_users(id) on delete set null,
  dismissed_at timestamptz not null default clock_timestamp(),
  primary key(source_kind,item_id)
);
alter table private.customer_service_email_dismissals enable row level security;
revoke all on private.customer_service_email_dismissals from public,anon,authenticated,service_role;
create index customer_service_email_dismissals_dismissed_by_idx
  on private.customer_service_email_dismissals(dismissed_by) where dismissed_by is not null;

-- Unchanged from 20261202150000 except for DISMISSED: an email marked "Not a request" leaves
-- review, unless it is being imported again or it already has a request, which still win.
-- The two new columns go last, as a view only grows at its end.
create or replace view private.customer_service_email_inbox_items as
select i.id,'IMPORT'::text source_kind,
  case when r.id is not null and i.status = 'PROCESSED' then 'REGISTERED'
    when i.status in ('PENDING','PROCESSING') and i.source_status <> 'REJECTED' then 'PROCESSING'
    when d.item_id is not null then 'DISMISSED'
    else 'REQUIRES_ACTION' end state,
  case when r.id is not null and i.status = 'PROCESSED' then null when i.status = 'PROCESSED' then 'LINKED_REQUEST_REMOVED'
    else i.error_code end reason_code,
  i.source_payload ->> 'subject' subject,i.source_payload -> 'from' sender,
  i.source_payload ->> 'webLink' web_link,i.created_at,greatest(i.updated_at,r.updated_at,d.dismissed_at) updated_at,i.last_attempt_at,
  r.id request_id,r.folio request_folio,r.workflow_stage::text request_workflow_stage,
  null::text previous_request_folio,null::uuid confirmed_by,null::timestamptz confirmed_at,0::bigint resolution_version,
  null::timestamptz received_at,i.status::text import_status,i.source_status source_status,
  i.next_attempt_at,i.updated_at import_updated_at,i.error_message,
  d.dismissed_at,u.name::text dismissed_by_name
from valtrim.service_request_imports i
join private.customer_service_email_connections c on c.tenant_id = i.tenant_id
  and c.mailbox_id::text = i.mailbox_id collate "C" and (i.source_connection_id is null or i.source_connection_id = c.id)
join private.customer_service_email_automation a on a.connection_id = c.id and a.singleton
left join valtrim.service_requests r on r.id = i.request_id and r.email_import_id = i.id
left join private.customer_service_email_dismissals d on d.source_kind = 'IMPORT' and d.item_id = i.id
left join valtrim.app_users u on u.id = d.dismissed_by
union all
select m.id,'FOLDER_MESSAGE',case when r.id is not null then 'REGISTERED' when d.item_id is not null then 'DISMISSED'
    else 'REQUIRES_ACTION' end,
  case when r.id is not null and l.linked_by_conversation then 'SAME_CONVERSATION'
    when r.id is not null then 'CONFIRMED_EXISTING_REQUEST'
    when l.connection_id is not null then 'LINKED_REQUEST_REMOVED' else 'NO_IMPORT' end,
  m.subject,to_jsonb(m.sender),m.web_link,m.first_seen_at,
  greatest(l.updated_at,m.first_seen_at,m.metadata_updated_at,r.updated_at,d.dismissed_at),null::timestamptz,
  r.id,r.folio,r.workflow_stage::text,l.request_folio,l.confirmed_by,l.confirmed_at,coalesce(l.version,0),m.received_at,
  null::text,null::text,null::timestamptz,null::timestamptz,null::text,
  d.dismissed_at,u.name::text
from private.customer_service_email_missing_messages m
join private.customer_service_email_connections c on c.id = m.connection_id
join private.customer_service_email_automation a on a.connection_id = c.id and a.singleton
left join private.customer_service_email_message_resolutions l on l.connection_id = m.connection_id and l.message_id = m.message_id
left join valtrim.service_requests r on r.id = l.request_id
left join private.customer_service_email_dismissals d on d.source_kind = 'FOLDER_MESSAGE' and d.item_id = m.id
left join valtrim.app_users u on u.id = d.dismissed_by
where m.first_seen_at < now() - interval '2 minutes'
  and not exists(select 1 from valtrim.service_request_imports i where i.tenant_id = c.tenant_id
    and i.mailbox_id = c.mailbox_id::text collate "C" and i.provider_message_id = m.message_id);

-- Unchanged from 20261102210000, plus who marked the email "Not a request" and when.
create or replace function private.customer_service_email_inbox_result(v private.customer_service_email_inbox_items)
returns jsonb language sql stable set search_path = '' as $function$
  select jsonb_build_object('id',v.id,'sourceKind',v.source_kind,'state',v.state,
    'reasonCode',v.reason_code,'subject',v.subject,'sender',v.sender,'webLink',v.web_link,
    'createdAt',v.created_at,'updatedAt',v.updated_at,'lastAttemptAt',v.last_attempt_at,'receivedAt',v.received_at,
    'requestId',v.request_id,'requestFolio',v.request_folio,'requestWorkflowStage',v.request_workflow_stage,
    'previousRequestFolio',v.previous_request_folio,'confirmedBy',v.confirmed_by,'confirmedAt',v.confirmed_at,
    'resolutionVersion',v.resolution_version,'importStatus',v.import_status,'sourceStatus',v.source_status,
    'nextAttemptAt',v.next_attempt_at,'importUpdatedAt',v.import_updated_at,'errorMessage',v.error_message,
    'dismissedAt',v.dismissed_at,'dismissedBy',v.dismissed_by_name);
$function$;
revoke all on function private.customer_service_email_inbox_result(private.customer_service_email_inbox_items)
  from public,anon,authenticated,service_role;

-- Unchanged from 20261102210000 except that DISMISSED can be listed.
create or replace function valtrim.list_customer_service_email_inbox(p_state text default null,p_limit integer default 50,p_offset integer default 0)
returns setof jsonb language plpgsql stable security definer set search_path = '' as $function$
begin
  perform private.require_customer_service_actor();
  if p_state is not null and p_state not in ('PROCESSING','REQUIRES_ACTION','REGISTERED','DISMISSED')
    or p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset < 0 then
    raise exception 'Invalid inbox state or pagination' using errcode = '22023';
  end if;
  return query select private.customer_service_email_inbox_result(v)
    from private.customer_service_email_inbox_items v where p_state is null or v.state = p_state
    order by v.updated_at desc,v.source_kind,v.id limit p_limit offset p_offset;
end;
$function$;

-- Unchanged from 20261102220000, plus "dismissed" apart: the total stays processing + requires
-- action + registered, as screens published before this change check. The revision still
-- covers every email, so marking one refreshes the screens.
create or replace function valtrim.count_customer_service_email_inbox()
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
begin
  perform private.require_customer_service_actor();
  return (select jsonb_build_object('processing',count(*) filter(where state = 'PROCESSING'),
    'requiresAction',count(*) filter(where state = 'REQUIRES_ACTION'),
    'unmatched',count(*) filter(where state = 'REQUIRES_ACTION' and source_kind = 'FOLDER_MESSAGE'),
    'importIssues',count(*) filter(where state = 'REQUIRES_ACTION' and source_kind = 'IMPORT'),
    'registered',count(*) filter(where state = 'REGISTERED'),
    'dismissed',count(*) filter(where state = 'DISMISSED'),
    'total',count(*) filter(where state <> 'DISMISSED'),
    'revision',count(*)::text || ':' || coalesce(max(updated_at)::text,''))
    from private.customer_service_email_inbox_items);
end;
$function$;

-- Marks one email in review as not a service request. The email itself is locked first, so a
-- retry, an import or a match cannot change it meanwhile; a second click answers the same
-- result. Only an email that still needs review can be marked.
create function valtrim.dismiss_customer_service_email(p_source_kind text,p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_actor uuid := private.require_customer_service_actor();
  v private.customer_service_email_inbox_items;
begin
  if p_id is null or p_source_kind is null or p_source_kind not in ('IMPORT','FOLDER_MESSAGE') then
    raise exception 'Invalid inbox item identity' using errcode = '22023';
  end if;
  if p_source_kind = 'IMPORT' then
    perform 1 from valtrim.service_request_imports where id = p_id for update;
  else
    perform 1 from private.customer_service_email_missing_messages where id = p_id for update;
  end if;
  if not found then raise exception 'Email not found. Refresh the inbox' using errcode = 'P0002'; end if;
  select * into v from private.customer_service_email_inbox_items where id = p_id and source_kind = p_source_kind;
  if not found then raise exception 'Email not found. Refresh the inbox' using errcode = 'P0002'; end if;
  if v.state = 'DISMISSED' then
    return private.customer_service_email_inbox_result(v) || jsonb_build_object('idempotentReplay',true);
  end if;
  if v.state <> 'REQUIRES_ACTION' then
    raise exception 'This email no longer needs review. Refresh the inbox' using errcode = '55000';
  end if;
  insert into private.customer_service_email_dismissals(source_kind,item_id,dismissed_by) values (p_source_kind,p_id,v_actor);
  insert into valtrim.audit_events(module,action,actor_type,actor_user_id,actor_name,actor_email,actor_role,
    entity_type,entity_id,summary,previous_values,new_values,metadata)
    select 'CUSTOMER_SERVICE','SERVICE_EMAIL_NOT_A_REQUEST','USER',id,name,email,role::text,
      case p_source_kind when 'IMPORT' then 'SERVICE_EMAIL_IMPORT' else 'SERVICE_EMAIL_FOLDER_MESSAGE' end,p_id::text,
      'Email marked as not a service request.',
      jsonb_build_object('state',v.state,'reasonCode',v.reason_code),
      jsonb_build_object('state','DISMISSED'),
      jsonb_build_object('sourceKind',p_source_kind,'subject',left(v.subject,200))
      from valtrim.app_users where id = v_actor;
  select * into v from private.customer_service_email_inbox_items where id = p_id and source_kind = p_source_kind;
  return private.customer_service_email_inbox_result(v) || jsonb_build_object('idempotentReplay',false);
end;
$function$;
revoke all on function valtrim.dismiss_customer_service_email(text,uuid) from public,anon,authenticated,service_role;
grant execute on function valtrim.dismiss_customer_service_email(text,uuid) to authenticated;
comment on function valtrim.dismiss_customer_service_email(text,uuid) is
  'Marks one email in review as not a service request (finding H-10). It leaves review as DISMISSED and cannot be undone.';

notify pgrst, 'reload schema';

commit;
