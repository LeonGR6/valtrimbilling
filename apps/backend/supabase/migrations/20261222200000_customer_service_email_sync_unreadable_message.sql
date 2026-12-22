-- Finding 8 (block 2 of the correction plan, 22 Dec 2026): an email Microsoft never lets the
-- app read must not block the whole Outlook folder.
--
-- Migration 20261207150000 counts an email's own failures and sets it aside, but a 403, a 5xx
-- or no answer never counted, since an outage says nothing about one email. An email that
-- always answers like that was tried for ever and the ones after it never came in. The
-- connection now also keeps which email Microsoft does not let the app read and since when,
-- counted only while the folder itself can be read. The Edge Function sets it aside once it
-- has lasted long enough; that limit lives there, not here.
begin;

alter table private.customer_service_email_connections
  add column unreadable_message_id text collate "C",
  add column unreadable_message_since timestamptz,
  add constraint customer_service_email_connections_unreadable_message_check check (
    (unreadable_message_id is null and unreadable_message_since is null)
    or (unreadable_message_id is not null and unreadable_message_since is not null
      and unreadable_message_id = btrim(unreadable_message_id)
      and octet_length(unreadable_message_id) between 1 and 2048
      and unreadable_message_id !~ '[[:cntrl:]]')
  );

comment on column private.customer_service_email_connections.unreadable_message_id is
  'Graph id of the email Microsoft refused or did not answer for in the last failed sync, while its folder could be read. Any other failure clears it.';
comment on column private.customer_service_email_connections.unreadable_message_since is
  'Since when every sync failed reading unreadable_message_id.';

-- Same signature and grants. The failing message can now come with FORBIDDEN or
-- GRAPH_UNAVAILABLE: it is then the email that could not be read, not one of its failures.
create or replace function valtrim.defer_customer_service_email_sync(
  p_connection_id uuid,p_sync_token uuid,p_expected_revision bigint,
  p_error_code text,p_retry_after_seconds integer,p_failing_message_id text default null
)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_row private.customer_service_email_connections%rowtype;
  v_unreadable boolean := p_failing_message_id is not null and p_error_code in ('FORBIDDEN','GRAPH_UNAVAILABLE');
  v_was_failing boolean;
begin
  if p_error_code is null or p_retry_after_seconds is null or p_retry_after_seconds < 0
    or (p_retry_after_seconds > 0 and p_error_code not in ('GRAPH_THROTTLED','GRAPH_UNAVAILABLE')) then
    raise exception 'Use a known connection error and a nonnegative retry delay' using errcode = '22023';
  end if;
  if p_failing_message_id is not null and (p_error_code not in ('SYNC_ERROR','SYNC_INTERRUPTED','FORBIDDEN','GRAPH_UNAVAILABLE')
    or p_failing_message_id <> btrim(p_failing_message_id)
    or octet_length(p_failing_message_id) not between 1 and 2048
    or p_failing_message_id ~ '[[:cntrl:]]') then
    raise exception 'A failing message needs a valid identity and a message-level error' using errcode = '22023';
  end if;
  -- A completed round clears the last error: a new failure then starts a new wait.
  select connection.last_error_code is not null into v_was_failing
  from private.customer_service_email_connections connection where connection.id = p_connection_id;
  -- Completion validates system identity, lease, exact revision and sanitized
  -- error codes. Every update commits together or not at all.
  perform valtrim.finish_customer_service_email_sync(
    p_connection_id,p_sync_token,p_expected_revision,p_error_code);
  update private.customer_service_email_connections set
    retry_not_before = case when p_retry_after_seconds > 0
      then clock_timestamp() + make_interval(secs => p_retry_after_seconds) else retry_not_before end,
    failing_message_attempts = case
      when p_failing_message_id is null or v_unreadable then failing_message_attempts
      when failing_message_id = p_failing_message_id then failing_message_attempts + 1
      else 1 end,
    failing_message_id = case when v_unreadable then failing_message_id
      else coalesce(p_failing_message_id,failing_message_id) end,
    unreadable_message_since = case
      when not v_unreadable then null
      when v_was_failing and unreadable_message_id = p_failing_message_id then unreadable_message_since
      else clock_timestamp() end,
    unreadable_message_id = case when v_unreadable then p_failing_message_id end
    where id = p_connection_id returning * into v_row;
  return to_jsonb(v_row);
end;
$function$;

notify pgrst, 'reload schema';
commit;
