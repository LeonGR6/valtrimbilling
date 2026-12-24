-- Purchasing Control (PO Check), stage 2: the purchasing lines of each Calendar event.
--
-- 1. Every successful PO Check saves, for each DM / HW event of its window (today to 21 days ahead), the
--    purchasing lines that event should show: valtrim.purchasing_event_lines, one row per event. An event
--    outside the window keeps the lines it had (a past event keeps its last log).
-- 2. valtrim.purchasing_settings.calendar_writes_enabled decides who writes the purchasing section of the
--    Google events. OFF (the default, and while the outside PO Check automation still runs): the Google
--    sync keeps whatever was added under the ValtrimBilling details, as before. ON: the sync writes the
--    app's own lines there instead, for the events that have a row; an event without a row, or whose
--    match waits for review (its lines may be missing a PO), keeps what Google has. Turning it on is the
--    cut-over (stage 4) and is done by hand, not from the app.
-- 3. While it is ON, a change of the lines asks the Google sync to run, like a Calendar change does
--    (20270106130000_google_calendar_sync_on_change.sql).
-- 4. valtrim.purchasing_google_source() gives the purchasing-check function (service role only) the
--    calendar to READ, so the page can compare the app's lines with what Google shows today.

begin;

create table valtrim.purchasing_settings (
  id boolean primary key default true check (id),
  calendar_writes_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references valtrim.app_users (id) on delete set null
);

comment on table valtrim.purchasing_settings is
  'One row. calendar_writes_enabled: the Google sync writes the purchasing section of the events (cut-over from the outside PO Check automation).';

insert into valtrim.purchasing_settings (id) values (true);

create table valtrim.purchasing_event_lines (
  schedule_id bigint primary key references valtrim.production_schedules (id) on delete cascade,
  lines text[] not null default '{}',
  needs_review boolean not null default false,
  run_id uuid references valtrim.purchasing_runs (id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table valtrim.purchasing_event_lines is
  'The purchasing lines each Calendar event shows, from the last successful PO Check that had the event in its window.';

alter table valtrim.purchasing_settings enable row level security;
alter table valtrim.purchasing_event_lines enable row level security;

revoke all on table valtrim.purchasing_settings from public, anon, authenticated;
revoke all on table valtrim.purchasing_event_lines from public, anon, authenticated;
grant select on table valtrim.purchasing_settings to authenticated;
grant select on table valtrim.purchasing_event_lines to authenticated;

create policy purchasing_settings_admin_read on valtrim.purchasing_settings
  for select to authenticated using ((select private.has_app_role('ADMIN')));
create policy purchasing_event_lines_admin_read on valtrim.purchasing_event_lines
  for select to authenticated using ((select private.has_app_role('ADMIN')));

-- One purchasing line as it may be written in Google: one line, no invisible marks (a blank-looking line
-- would read as the start of the purchasing section), at most 300 characters.
create function private.purchasing_line_text(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select left(btrim(regexp_replace(regexp_replace(
    coalesce(p_value, ''),
    '[\u0001-\u001f\u007f\u00a0\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]+', ' ', 'g'
  ), ' {2,}', ' ', 'g')), 300)
$$;

revoke all on function private.purchasing_line_text(text) from public, anon, authenticated;

create or replace function valtrim.finish_purchasing_run(
  p_run_id uuid,
  p_status text,
  p_source text default null,
  p_spreadsheet_title text default null,
  p_purchasing_rows integer default null,
  p_back_order_rows integer default null,
  p_counts jsonb default '{}'::jsonb,
  p_result jsonb default null,
  p_error text default null
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can run the PO Check.' using errcode = '42501';
  end if;
  if p_status not in ('SUCCESS', 'FAILED') then
    raise exception 'A run finishes as SUCCESS or FAILED.' using errcode = '22023';
  end if;

  update valtrim.purchasing_runs
  set status = p_status,
      finished_at = now(),
      source = p_source,
      spreadsheet_title = left(p_spreadsheet_title, 200),
      purchasing_rows = p_purchasing_rows,
      back_order_rows = p_back_order_rows,
      counts = coalesce(p_counts, '{}'::jsonb),
      result = p_result,
      error = left(p_error, 2000)
  where id = p_run_id and status = 'RUNNING';

  if not found then
    raise exception 'This PO Check run is not running any more.' using errcode = 'P0002';
  end if;

  if p_status <> 'SUCCESS' or jsonb_typeof(p_result -> 'events') is distinct from 'array' then
    return;
  end if;

  -- The events of the window, with their lines (at most 40 each). Only rows that change are written, so
  -- a run with nothing new does not ask Google for anything.
  with window_events as (
    select
      (event ->> 'scheduleId')::bigint as schedule_id,
      coalesce((
        select array_agg(private.purchasing_line_text(line ->> 'text') order by position)
        from jsonb_array_elements(
          case when jsonb_typeof(event -> 'lines') = 'array' then event -> 'lines' else '[]'::jsonb end
        ) with ordinality as item(line, position)
        where position <= 40
          and private.purchasing_line_text(line ->> 'text') <> ''
      ), '{}') as lines,
      -- Waiting for review: nothing matched yet, or a row that may belong to the event is still open
      -- (another phase or community name). A PO number not confirmed yet does not hold the lines back.
      coalesce(event ->> 'status', '') = 'REVIEW' or exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(event -> 'review') = 'array' then event -> 'review' else '[]'::jsonb end
        ) as item(review)
        where coalesce(review ->> 'kind', '') <> 'PO_NOT_CONFIRMED'
      ) as needs_review
    from jsonb_array_elements(p_result -> 'events') as event
    where coalesce((event ->> 'inWindow')::boolean, false)
      and coalesce(event ->> 'scheduleId', '') ~ '^\d+$'
  )
  insert into valtrim.purchasing_event_lines (schedule_id, lines, needs_review, run_id, updated_at)
  select window_events.schedule_id, window_events.lines, window_events.needs_review, p_run_id, now()
  from window_events
  join valtrim.production_schedules schedule on schedule.id = window_events.schedule_id
  on conflict (schedule_id) do update
  set lines = excluded.lines,
      needs_review = excluded.needs_review,
      run_id = excluded.run_id,
      updated_at = excluded.updated_at
  where purchasing_event_lines.lines is distinct from excluded.lines
     or purchasing_event_lines.needs_review is distinct from excluded.needs_review;
end;
$$;

-- While the app writes the purchasing section, a change of the lines (or turning writes on or off) asks
-- the Google sync to run, the same way a Calendar change does.
create function private.request_purchasing_calendar_sync()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_table_name = 'purchasing_event_lines' and not exists (
    select 1 from valtrim.purchasing_settings setting where setting.calendar_writes_enabled
  ) then
    return null;
  end if;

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

revoke all on function private.request_purchasing_calendar_sync() from public, anon, authenticated;

create trigger purchasing_event_lines_google_sync
after insert or update or delete on valtrim.purchasing_event_lines
for each statement execute function private.request_purchasing_calendar_sync();

create trigger purchasing_settings_google_sync
after update of calendar_writes_enabled on valtrim.purchasing_settings
for each statement execute function private.request_purchasing_calendar_sync();

-- The sync snapshot carries, per event, the lines the app writes (purchasingLines) only while writes are ON
-- and only for events with a row that needs no review; null means "keep what Google has". The rest is
-- unchanged.
create or replace function valtrim.begin_google_calendar_sync(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_calendar_id text;
  v_refresh_token_secret_id uuid;
  v_refresh_token text;
  v_sync_started_at timestamptz;
  v_schedules jsonb;
  v_links jsonb;
  v_purchasing_writes boolean;
begin
  if p_user_id is null
     or not exists (
       select 1
       from valtrim.app_users app_user
       where app_user.id = p_user_id
         and app_user.is_active
         and app_user.role = 'ADMIN'
     ) then
    raise exception 'Only an active administrator can synchronize Google Calendar'
      using errcode = '42501';
  end if;

  select
    connection.google_calendar_id,
    connection.refresh_token_secret_id,
    connection.sync_started_at
  into
    v_calendar_id,
    v_refresh_token_secret_id,
    v_sync_started_at
  from valtrim.google_calendar_connections connection
  where connection.user_id = p_user_id
    and connection.status = 'CONNECTED'
  for update;

  if v_calendar_id is null then
    raise exception 'Connect Google Calendar before synchronizing'
      using errcode = 'P0002';
  end if;

  if v_sync_started_at is not null
     and v_sync_started_at > now() - interval '15 minutes' then
    raise exception 'A Google Calendar synchronization is already running'
      using errcode = '55P03';
  end if;

  select secret.decrypted_secret
  into v_refresh_token
  from vault.decrypted_secrets secret
  where secret.id = v_refresh_token_secret_id;

  if nullif(v_refresh_token, '') is null then
    raise exception 'The Google Calendar refresh token is unavailable; reconnect Google Calendar'
      using errcode = 'P0002';
  end if;

  update valtrim.google_calendar_connections connection
  set sync_started_at = now(),
      last_error = null
  where connection.user_id = p_user_id;

  select coalesce(bool_or(setting.calendar_writes_enabled), false)
  into v_purchasing_writes
  from valtrim.purchasing_settings setting;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'scheduleId', schedule.id::text,
        'activityId', activity.id::text,
        'stageType', stage.stage_type::text,
        'variant', schedule.variant::text,
        'scheduledDate', schedule.scheduled_date::text,
        'dateOwner', schedule.date_owner::text,
        'confirmed', schedule.is_confirmed,
        'scheduleNote', coalesce(schedule.note, ''),
        'activityNotes', coalesce(activity.notes, ''),
        'orderMaterial', stage.order_material,
        'jobCode', job.code,
        'community', job.community,
        'builderName', builder.name,
        'phaseCode', phase.code,
        'building', coalesce(phase.building, ''),
        'supervisorName', activity.supervisor_name,
        'superintendentName', activity.superintendent_name,
        'lotNumbers', (
          select coalesce(
            jsonb_agg(lot.lot_number order by lot.display_order, lot.id),
            '[]'::jsonb
          )
          from valtrim.production_schedule_lots schedule_lot
          join valtrim.lots lot on lot.id = schedule_lot.lot_id
          where schedule_lot.schedule_id = schedule.id
        ),
        'purchasingLines', case
          when v_purchasing_writes and purchasing.schedule_id is not null and not purchasing.needs_review
            then to_jsonb(purchasing.lines)
          else null
        end,
        'sourceUpdatedAt', greatest(
          schedule.updated_at,
          activity.updated_at,
          job.updated_at,
          phase.updated_at,
          builder.updated_at
        )::text
      )
      order by schedule.id
    ),
    '[]'::jsonb
  )
  into v_schedules
  from valtrim.production_schedules schedule
  join valtrim.production_stages stage
    on stage.id = schedule.stage_id
   and stage.is_enabled
  join valtrim.production_activities activity
    on activity.id = schedule.activity_id
   and activity.status = 'ACTIVE'
  join valtrim.jobs job on job.id = activity.job_id
  join valtrim.phases phase on phase.id = activity.phase_id
  join valtrim.builders builder on builder.id = job.builder_id
  left join valtrim.purchasing_event_lines purchasing on purchasing.schedule_id = schedule.id
  where schedule.is_active;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'scheduleId', link.schedule_id::text,
        'googleEventId', link.google_event_id,
        'payloadHash', link.payload_hash,
        'status', link.status
      )
      order by link.schedule_id
    ),
    '[]'::jsonb
  )
  into v_links
  from valtrim.google_calendar_event_links link
  where link.user_id = p_user_id;

  return jsonb_build_object(
    'calendarId', v_calendar_id,
    'refreshToken', v_refresh_token,
    'schedules', v_schedules,
    'links', v_links
  );
end;
$$;

-- The calendar the PO Check READS to compare its lines with Google: the connection synced longest ago
-- among the connected ones (there is one). Service role only: it returns the refresh token.
create function valtrim.purchasing_google_source()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_source jsonb;
begin
  select jsonb_build_object(
    'calendarId', connection.google_calendar_id,
    'refreshToken', secret.decrypted_secret,
    'writesEnabled', coalesce((
      select setting.calendar_writes_enabled from valtrim.purchasing_settings setting
    ), false)
  )
  into v_source
  from valtrim.google_calendar_connections connection
  join vault.decrypted_secrets secret on secret.id = connection.refresh_token_secret_id
  where connection.status = 'CONNECTED'
    and nullif(secret.decrypted_secret, '') is not null
  order by connection.last_sync_at nulls first, connection.user_id
  limit 1;

  return v_source;
end;
$$;

revoke all on function valtrim.purchasing_google_source() from public, anon, authenticated;
grant execute on function valtrim.purchasing_google_source() to service_role;

commit;
