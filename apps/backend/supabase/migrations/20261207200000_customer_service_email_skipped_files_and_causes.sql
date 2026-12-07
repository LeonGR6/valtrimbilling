-- Email import findings M6 and M7 (7 Dec 2026).
--
-- M7: a file that cannot be imported (a GIF logo, an Outlook item, a OneDrive link, more
-- than 10 files) no longer rejects the whole email. The sync skips it and keeps its name and
-- why in the retained email (source_payload.skippedAttachments), so the review shows
-- "2 files were skipped: logo.gif, banner.gif". Only the list is kept: never the file.
--
-- M6: an import that fails kept only a generic message (WORKER_ERROR). The worker now sends
-- a short cause that is kept after that message. The Outlook sync and the email import
-- also record their runs in service_automation_runs, for the System status panel.
begin;

-- M7: the retained email may list the files that were skipped. Each entry is its name and
-- why, as text; anything else still rejects the source.
create or replace function private.validate_customer_service_email_payload_v2(p_source jsonb)
returns void language plpgsql set search_path = '' as $function$
declare v_key text; v_value jsonb; v_recipient jsonb;
begin
  if p_source is null or jsonb_typeof(p_source) <> 'object'
    or p_source - array['subject','from','toRecipients','ccRecipients','bccRecipients','sentDateTime',
      'receivedDateTime','internetMessageId','conversationId','webLink','body','bodyText','bodyHtml',
      'skippedAttachments'] <> '{}'
    or private.customer_service_import_has_binary(p_source) then
    raise exception 'SOURCE_METADATA: V2 sources must contain metadata and text without binary images' using errcode = '22023';
  end if;
  for v_key,v_value in select key,value from jsonb_each(p_source) loop
    if v_key = 'body' then
      if jsonb_typeof(v_value) <> 'object' or v_value - array['contentType','content'] <> '{}'
        or coalesce(v_value ->> 'contentType','') not in ('text','html')
        or jsonb_typeof(v_value -> 'content') is distinct from 'string' then
        raise exception 'SOURCE_METADATA: Invalid V2 email body' using errcode = '22023';
      end if;
    elsif v_key = 'skippedAttachments' then
      -- At most the 50 files a listed email may have.
      if jsonb_typeof(v_value) <> 'array' or jsonb_array_length(v_value) > 50 or exists(
        select 1 from jsonb_array_elements(v_value) file
        where jsonb_typeof(file) <> 'object' or file - array['name','reason'] <> '{}'
          or jsonb_typeof(file -> 'name') is distinct from 'string'
          or jsonb_typeof(file -> 'reason') is distinct from 'string'
          or char_length(file ->> 'name') not between 1 and 255
          or char_length(file ->> 'reason') not between 1 and 120) then
        raise exception 'SOURCE_METADATA: Invalid list of skipped attachments' using errcode = '22023';
      end if;
    elsif v_key in ('from','toRecipients','ccRecipients','bccRecipients') then
      if v_key <> 'from' and jsonb_typeof(v_value) <> 'array' then
        raise exception 'SOURCE_METADATA: Invalid V2 email recipients' using errcode = '22023';
      end if;
      for v_recipient in select value from jsonb_array_elements(case when v_key = 'from' then jsonb_build_array(v_value) else v_value end) loop
        if jsonb_typeof(v_recipient) in ('string','null') then continue; end if;
        if jsonb_typeof(v_recipient) <> 'object' or v_recipient - 'emailAddress' <> '{}'
          or jsonb_typeof(v_recipient -> 'emailAddress') is distinct from 'object' then
          raise exception 'SOURCE_METADATA: Invalid V2 email address' using errcode = '22023';
        end if;
        if (v_recipient -> 'emailAddress') - array['name','address'] <> '{}'
          or exists(select 1 from jsonb_each(v_recipient -> 'emailAddress') where jsonb_typeof(value) not in ('string','null')) then
          raise exception 'SOURCE_METADATA: Invalid V2 email address' using errcode = '22023';
        end if;
      end loop;
    elsif jsonb_typeof(v_value) not in ('string','null') then
      raise exception 'SOURCE_METADATA: V2 header and body fields must be text' using errcode = '22023';
    end if;
  end loop;
end;
$function$;
revoke all on function private.validate_customer_service_email_payload_v2(jsonb) from public,anon,authenticated,service_role;

-- M6: the same completion as v2, plus the cause the worker found. A retry or a failure keeps
-- its message ("Temporary failure…", "The automatic import could not be completed…") and adds
-- "Cause: …" after it. The cause is short text: control characters are removed, it is cut
-- at 300 characters, and one that looks like file content is not kept.
create function valtrim.finish_customer_service_email_worker_v3(
  p_import_id uuid,p_worker_token uuid,p_action text,p_code text default null,
  p_retry_after_seconds integer default 0,p_detail text default null)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb; v_detail text;
begin
  v_detail := nullif(btrim(regexp_replace(left(coalesce(p_detail,''),300),'[[:cntrl:]]+',' ','g')),'');
  v_result := valtrim.finish_customer_service_email_worker_v2(p_import_id,p_worker_token,p_action,p_code,p_retry_after_seconds);
  if v_detail is not null and p_action in ('RETRY','ATTENTION')
    and v_result ->> 'requestId' is null and (v_result ->> 'idempotentReplay') = 'false'
    and not private.customer_service_import_has_binary(to_jsonb(v_detail)) then
    update valtrim.service_request_imports set error_message = error_message || ' Cause: ' || v_detail
      where id = p_import_id and error_message is not null;
    if found then v_result := v_result || jsonb_build_object('cause',v_detail); end if;
  end if;
  return v_result;
end;
$function$;
revoke all on function valtrim.finish_customer_service_email_worker_v3(uuid,uuid,text,text,integer,text) from public,anon,authenticated,service_role;
grant execute on function valtrim.finish_customer_service_email_worker_v3(uuid,uuid,text,text,integer,text) to service_role;
comment on function valtrim.finish_customer_service_email_worker_v3(uuid,uuid,text,text,integer,text) is
  'Worker completion (v2) that also keeps a short cause after the error message of a retry or failure (finding M6, 7 Dec 2026).';

-- M6: the Outlook sync (every minute) and the email import (when an email is waiting)
-- record their runs, for the System status panel.
alter table valtrim.service_automation_runs drop constraint service_automation_runs_job_check;
alter table valtrim.service_automation_runs add constraint service_automation_runs_job_check
  check (job in ('APPOINTMENT_TRANSITIONS','EMAIL_PHOTOS','PROPOSAL_REMINDERS','VISIT_REMINDERS','TRAVEL_CHECK',
    'EMAIL_SYNC','EMAIL_IMPORTS'));
insert into valtrim.service_automation_runs (job) values ('EMAIL_SYNC'),('EMAIL_IMPORTS')
on conflict (job) do nothing;

notify pgrst, 'reload schema';

commit;
