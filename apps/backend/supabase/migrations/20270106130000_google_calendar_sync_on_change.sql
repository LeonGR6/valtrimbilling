-- Every change to the Production calendar is copied to Google Calendar right away.
--
-- 1. A trigger writes down that there is something to send, once per
--    transaction, in `private.google_calendar_sync_requests`. The row is part
--    of the same transaction as the change: both are saved or neither is.
-- 2. The same trigger asks pg_net to call the `google-calendar-sync` Edge
--    Function. pg_net sends it only after the transaction commits, and a
--    problem there never stops the change from being saved.
-- 3. The function reads the pending requests BEFORE it reads the calendar,
--    syncs, and settles exactly the ones it read. A change made meanwhile has
--    a request of its own, so settling calls the function again for it.
-- 4. A request stays until Google has everything. What fails is tried again,
--    each time after a longer wait (1 minute up to 1 hour). A job looks every 5
--    minutes for requests that are due (a lost call, a retry, a reconnected
--    calendar). With nothing pending it calls nobody.
--
-- The URL and the shared secret are NOT in this file: each environment keeps
-- them in Vault, under these names, and the same secret must be set as the
-- function's GOOGLE_CALENDAR_SYNC_CRON_SECRET:
--
--   google_calendar_sync_function_url   https://<project-ref>.supabase.co/functions/v1/google-calendar-sync
--   google_calendar_sync_cron_secret    a long random string
--
-- Without them nothing is called (a local copy of production never writes to
-- the real Google calendar unless its own Vault says so).

begin;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create table private.google_calendar_sync_requests (
  id bigint generated always as identity primary key,
  requested_at timestamptz not null default clock_timestamp(),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default clock_timestamp()
);

comment on table private.google_calendar_sync_requests is
  'Production calendar changes not yet confirmed in Google Calendar, one row per transaction.';

alter table private.google_calendar_sync_requests enable row level security;
revoke all on table private.google_calendar_sync_requests
  from public, anon, authenticated;

-- Calls the Edge Function when a request is due and a calendar is connected.
create function private.dispatch_google_calendar_sync()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not exists (
    select 1
    from private.google_calendar_sync_requests request
    where request.next_attempt_at <= clock_timestamp()
  ) or not exists (
    select 1
    from valtrim.google_calendar_connections connection
    where connection.status = 'CONNECTED'
  ) then
    return null;
  end if;

  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'google_calendar_sync_function_url';
  select decrypted_secret into v_secret
  from vault.decrypted_secrets where name = 'google_calendar_sync_cron_secret';

  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    return null;
  end if;

  -- The function answers at once and works in the background, so this short
  -- wait never holds up the other pg_net calls.
  return net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', v_secret
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
end;
$$;

create function private.request_google_calendar_sync()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Saving one activity changes many rows: one request per transaction.
  if current_setting('valtrim.google_calendar_sync_requested', true) = '1' then
    return null;
  end if;

  if not exists (select 1 from valtrim.google_calendar_connections) then
    return null;
  end if;

  insert into private.google_calendar_sync_requests default values;
  perform set_config('valtrim.google_calendar_sync_requested', '1', true);

  begin
    perform private.dispatch_google_calendar_sync();
  exception when others then
    raise warning 'Google Calendar sync was not called and will be retried: %', sqlerrm;
  end;

  return null;
end;
$$;

revoke all on function private.dispatch_google_calendar_sync()
  from public, anon, authenticated;
revoke all on function private.request_google_calendar_sync()
  from public, anon, authenticated;

-- The events themselves. Deleting a stage or an activity deletes its schedules,
-- so their trigger covers it.
create trigger production_schedules_google_sync
after insert or delete on valtrim.production_schedules
for each row execute function private.request_google_calendar_sync();

create trigger production_schedules_google_sync_update
after update on valtrim.production_schedules
for each row
when (
  (old.stage_id, old.activity_id, old.variant, old.scheduled_date,
   old.date_owner, old.note, old.is_active, old.is_confirmed)
  is distinct from
  (new.stage_id, new.activity_id, new.variant, new.scheduled_date,
   new.date_owner, new.note, new.is_active, new.is_confirmed)
)
execute function private.request_google_calendar_sync();

create trigger production_schedule_lots_google_sync
after insert or update or delete on valtrim.production_schedule_lots
for each row execute function private.request_google_calendar_sync();

create trigger production_stages_google_sync
after update on valtrim.production_stages
for each row
when (
  (old.stage_type, old.is_enabled, old.order_material)
  is distinct from
  (new.stage_type, new.is_enabled, new.order_material)
)
execute function private.request_google_calendar_sync();

create trigger production_activities_google_sync
after update on valtrim.production_activities
for each row
when (
  (old.status, old.job_id, old.phase_id, old.supervisor_name,
   old.superintendent_name, old.notes)
  is distinct from
  (new.status, new.job_id, new.phase_id, new.supervisor_name,
   new.superintendent_name, new.notes)
)
execute function private.request_google_calendar_sync();

-- What an event shows from the rest of the app. Only these columns count:
-- saving a Job for any other reason sends nothing.
create trigger jobs_google_sync
after update on valtrim.jobs
for each row
when (
  (old.code, old.community, old.builder_id)
  is distinct from
  (new.code, new.community, new.builder_id)
)
execute function private.request_google_calendar_sync();

create trigger phases_google_sync
after update on valtrim.phases
for each row
when ((old.code, old.building) is distinct from (new.code, new.building))
execute function private.request_google_calendar_sync();

create trigger builders_google_sync
after update on valtrim.builders
for each row
when (old.name is distinct from new.name)
execute function private.request_google_calendar_sync();

create trigger lots_google_sync
after update on valtrim.lots
for each row
when (
  (old.lot_number, old.display_order)
  is distinct from
  (new.lot_number, new.display_order)
)
execute function private.request_google_calendar_sync();

-- For the Edge Function only. It must read these before it reads the calendar.
create function valtrim.pending_google_calendar_sync_requests()
returns bigint[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(request.id order by request.id), '{}'::bigint[])
  from private.google_calendar_sync_requests request;
$$;

-- DONE      Google has everything those requests asked for.
-- PROGRESS  Time ran out with more to send: go on now. After 12 rounds in a
--           row it waits like a failure, so it can never loop without end.
-- RETRY     Something failed: wait, longer each time.
--
-- Then it calls the function again if anything is due. The exact ids matter: a
-- lower id can be committed after a higher one, so "up to the last id" could
-- drop a change that was never read. An empty list only checks what is due.
create function valtrim.settle_google_calendar_sync_requests(
  p_request_ids bigint[],
  p_result text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_request_ids is null
     or p_result is null
     or p_result not in ('DONE', 'PROGRESS', 'RETRY') then
    raise exception 'Invalid Google Calendar sync result'
      using errcode = '22023';
  end if;

  if p_result = 'DONE' then
    delete from private.google_calendar_sync_requests request
    where request.id = any(p_request_ids);
  else
    update private.google_calendar_sync_requests request
    set attempts = request.attempts + 1,
        next_attempt_at = case
          when p_result = 'PROGRESS' and request.attempts + 1 < 12
            then clock_timestamp()
          else clock_timestamp()
            + least(interval '1 minute' * power(2, least(request.attempts, 6)), interval '1 hour')
        end
    where request.id = any(p_request_ids);
  end if;

  begin
    perform private.dispatch_google_calendar_sync();
  exception when others then
    raise warning 'Google Calendar sync was not called and will be retried: %', sqlerrm;
  end;
end;
$$;

revoke all on function valtrim.pending_google_calendar_sync_requests()
  from public, anon, authenticated;
revoke all on function valtrim.settle_google_calendar_sync_requests(bigint[], text)
  from public, anon, authenticated;
grant execute on function valtrim.pending_google_calendar_sync_requests()
  to service_role;
grant execute on function valtrim.settle_google_calendar_sync_requests(bigint[], text)
  to service_role;

select cron.schedule(
  'google-calendar-sync-pending',
  '*/5 * * * *',
  'select private.dispatch_google_calendar_sync()'
);

commit;
