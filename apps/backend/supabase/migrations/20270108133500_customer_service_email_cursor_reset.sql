-- Customer Service: let an ADMIN restart the Outlook sync cursor.
--
-- When Microsoft expires the delta cursor, finish_customer_service_email_sync stores
-- CURSOR_EXPIRED, and from there the mailbox is deadlocked. Only a DELTA checkpoint
-- clears that code, a checkpoint needs a run, and every path into a run refuses to start
-- while the code is set: claim_customer_service_email_sync, the automation dispatcher and
-- the sync handler each check it first. No email comes in again, nothing says why, and
-- the only way out was an UPDATE by hand.
--
-- This clears the code together with the cursor, so the next scheduled round reads the
-- folder from a fresh one. Nothing is imported twice: a message that already has a
-- receipt comes back as replayed, and one recorded by the initial baseline stays skipped
-- (read_customer_service_email_baseline_matches), so the folder's history does not turn
-- into requests.
--
-- ADMIN only, and only while the connection really carries CURSOR_EXPIRED: it must not
-- become a way to discard a healthy cursor or to hide a different error.

begin;

create function valtrim.reset_customer_service_email_cursor()
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_actor_id uuid := (select auth.uid());
  v_actor_name text;
  v_actor_email valtrim.email_address;
  v_actor_role text;
  v_connection_id uuid;
  v_row private.customer_service_email_connections%rowtype;
begin
  if v_actor_id is null or not (select private.has_app_role('ADMIN')) then
    raise exception 'Restarting the Outlook sync cursor requires the ADMIN role'
      using errcode = '42501';
  end if;
  select app_user.name, app_user.email, app_user.role::text
    into v_actor_name, v_actor_email, v_actor_role
    from valtrim.app_users app_user where app_user.id = v_actor_id;

  select connection_id into v_connection_id
    from private.customer_service_email_automation where singleton;
  if v_connection_id is null then
    raise exception 'Automatic Outlook import is not configured' using errcode = 'P0002';
  end if;

  select * into v_row from private.customer_service_email_connections
    where id = v_connection_id for update;
  if not found then
    raise exception 'Email connection not found' using errcode = 'P0002';
  end if;
  if v_row.last_error_code is distinct from 'CURSOR_EXPIRED' then
    raise exception 'The Outlook sync cursor is not expired; nothing was restarted'
      using errcode = '22023';
  end if;
  -- An invocation still holding the lease owns the cursor until that lease expires.
  if v_row.sync_token is not null and v_row.sync_lease_expires_at > clock_timestamp() then
    raise exception 'A sync is running. Try again in a moment' using errcode = '55000';
  end if;

  update private.customer_service_email_connections
    set cursor_kind = null, cursor_url = null,
      sync_token = null, sync_lease_expires_at = null, retry_not_before = null,
      last_error_code = null, last_error_message = null, last_error_at = null
    where id = v_connection_id returning * into v_row;

  insert into valtrim.audit_events (
    module, action, result, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, previous_values, new_values, metadata
  )
  values (
    'CUSTOMER_SERVICE', 'EMAIL_SYNC_CURSOR_RESET', 'SUCCESS', 'USER',
    v_actor_id, coalesce(v_actor_name, 'System'), v_actor_email, v_actor_role,
    'EMAIL_CONNECTION', v_connection_id::text, 'Outlook import',
    'The Outlook sync cursor was restarted after Microsoft expired it.',
    jsonb_build_object('lastErrorCode', 'CURSOR_EXPIRED'),
    jsonb_build_object('lastErrorCode', null),
    jsonb_build_object('connectionId', v_connection_id, 'revision', v_row.revision)
  );

  return jsonb_build_object('connectionId', v_connection_id, 'revision', v_row.revision,
    'lastSuccessAt', v_row.last_success_at);
end;
$function$;

revoke all on function valtrim.reset_customer_service_email_cursor()
  from public, anon, authenticated, service_role;
grant execute on function valtrim.reset_customer_service_email_cursor() to authenticated;

comment on function valtrim.reset_customer_service_email_cursor() is
  'ADMIN-only exit from CURSOR_EXPIRED. Clears the code and the cursor so the next round reads the folder again; receipts and baseline records keep it from importing anything twice.';

commit;
