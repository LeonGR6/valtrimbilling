-- One email that keeps failing must not block the whole Outlook folder (A3).
-- The sync stores which message failed and how many times in a row; after a few
-- failures it sets that email aside for manual review and the cursor moves on.
-- The connection keeps only the Graph message id, never mailbox content.
begin;

alter table private.customer_service_email_connections
  add column failing_message_id text collate "C",
  add column failing_message_attempts integer not null default 0,
  add constraint customer_service_email_connections_failing_message_check check (
    (failing_message_id is null and failing_message_attempts = 0)
    or (failing_message_id is not null and failing_message_attempts > 0
      and failing_message_id = btrim(failing_message_id)
      and octet_length(failing_message_id) between 1 and 2048
      and failing_message_id !~ '[[:cntrl:]]')
  );

comment on column private.customer_service_email_connections.failing_message_id is
  'Graph id of the last message whose own processing failed. Kept after it succeeds; a failure of another message replaces it.';
comment on column private.customer_service_email_connections.failing_message_attempts is
  'Failures in a row of failing_message_id. Errors that are not about one message (throttling, outages, credentials) do not count.';

-- Same contract as before plus the optional failing message. A sixth argument with
-- a default would be an ambiguous overload for PostgREST, so the old one is dropped.
drop function valtrim.defer_customer_service_email_sync(uuid,uuid,bigint,text,integer);

create function valtrim.defer_customer_service_email_sync(
  p_connection_id uuid,p_sync_token uuid,p_expected_revision bigint,
  p_error_code text,p_retry_after_seconds integer,p_failing_message_id text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_result jsonb; v_row private.customer_service_email_connections%rowtype;
begin
  if p_error_code is null or p_retry_after_seconds is null or p_retry_after_seconds < 0
    or (p_retry_after_seconds > 0 and p_error_code not in ('GRAPH_THROTTLED','GRAPH_UNAVAILABLE')) then
    raise exception 'Use a known connection error and a nonnegative retry delay' using errcode = '22023';
  end if;
  if p_failing_message_id is not null and (p_error_code not in ('SYNC_ERROR','SYNC_INTERRUPTED')
    or p_failing_message_id <> btrim(p_failing_message_id)
    or octet_length(p_failing_message_id) not between 1 and 2048
    or p_failing_message_id ~ '[[:cntrl:]]') then
    raise exception 'A failing message needs a valid identity and a message-level error' using errcode = '22023';
  end if;
  -- Completion validates system identity, lease, exact revision and sanitized
  -- error codes. Every update commits together or not at all.
  v_result := valtrim.finish_customer_service_email_sync(
    p_connection_id,p_sync_token,p_expected_revision,p_error_code);
  if p_retry_after_seconds = 0 and p_failing_message_id is null then return v_result; end if;
  update private.customer_service_email_connections set
    retry_not_before = case when p_retry_after_seconds > 0
      then clock_timestamp() + make_interval(secs => p_retry_after_seconds) else retry_not_before end,
    failing_message_attempts = case
      when p_failing_message_id is null then failing_message_attempts
      when failing_message_id = p_failing_message_id then failing_message_attempts + 1
      else 1 end,
    failing_message_id = coalesce(p_failing_message_id,failing_message_id)
    where id = p_connection_id returning * into v_row;
  return to_jsonb(v_row);
end;
$function$;

revoke all on function valtrim.defer_customer_service_email_sync(uuid,uuid,bigint,text,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function valtrim.defer_customer_service_email_sync(uuid,uuid,bigint,text,integer,text)
  to service_role;

notify pgrst, 'reload schema';
commit;
