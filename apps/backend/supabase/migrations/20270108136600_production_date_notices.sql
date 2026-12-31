-- The email that tells a Jobsite Superintendent that dates changed, and the answer.
--
-- One email per change, with every event that moved: the ones the person changed (`main`) and the ones that moved with
-- them. The Superintendent answers from a signed link, without an account (builder-follow-up-response function):
-- - Confirmed: the main events, still on the date of the email, are marked Confirmed.
-- - Not ready: they choose other dates; the main events move there, and the ones after them by the same days.
-- The answer only works while the dates are the ones of the email. Nothing is sent from the database.

begin;

create table if not exists valtrim.production_date_notices (
  id bigint generated always as identity primary key,
  public_id uuid not null default gen_random_uuid() unique,
  activity_id bigint not null references valtrim.production_activities (id) on delete cascade,
  -- [{ scheduleId, stageType, variant, lots, from, to, main }]
  items jsonb not null check (jsonb_typeof(items) = 'array' and jsonb_array_length(items) between 1 and 40),
  recipient_contact_id bigint not null references valtrim.builder_contacts (id) on delete restrict,
  recipient_name text not null,
  recipient_email text not null,
  request_id text not null unique check (request_id ~ '^[A-Za-z0-9_-]{8,100}$'),
  status text not null default 'SENDING' check (status in ('SENDING', 'SENT', 'FAILED')),
  subject text,
  provider_message_id text,
  last_error text,
  sent_by uuid references valtrim.app_users (id) on delete set null,
  sent_at timestamptz,
  expires_at timestamptz not null,
  responded_at timestamptz,
  response text check (response in ('CONFIRMED', 'NOT_READY')),
  response_note text check (char_length(response_note) <= 500),
  created_at timestamptz not null default now(),
  check ((responded_at is null) = (response is null))
);

create index if not exists production_date_notices_activity_idx on valtrim.production_date_notices (activity_id, created_at desc);
create index if not exists production_date_notices_contact_idx on valtrim.production_date_notices (recipient_contact_id);

comment on table valtrim.production_date_notices is
  'Emails to the Jobsite Superintendent about dates that changed on the Calendar, and their answers. Only through functions.';

alter table valtrim.production_date_notices enable row level security;
revoke all on valtrim.production_date_notices from public, anon, authenticated;

-- A line at the end of an event's note. A note holds 100 characters: the oldest lines leave first.
create or replace function private.production_note_with_line(p_note text, p_line text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_lines text[] := array(
    select line from unnest(string_to_array(coalesce(p_note, ''), E'\n')) with ordinality as l (line, position)
    where btrim(line) <> '' order by position
  ) || p_line;
begin
  while cardinality(v_lines) > 1 and char_length(array_to_string(v_lines, E'\n')) > 100 loop
    v_lines := v_lines[2:];
  end loop;
  return left(array_to_string(v_lines, E'\n'), 100);
end;
$$;

revoke all on function private.production_note_with_line(text, text) from public, anon, authenticated;

-- What the email says, read from the Calendar: p_items only names the events, their earlier date and which ones the
-- person changed. Fails when the Superintendent has no email or an event is not on the Calendar anymore.
create or replace function private.production_date_notice_snapshot(p_activity_id bigint, p_items jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_header jsonb;
  v_items jsonb;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 40 then
    raise exception 'Choose the dates that changed.' using errcode = '22023';
  end if;

  select jsonb_build_object(
    'activityId', activity.id::text,
    'jobId', job.id::text,
    'jobCode', job.code,
    'community', job.community,
    'builderName', builder.name,
    'phaseCode', phase.code,
    'building', coalesce(phase.building, ''),
    'contactId', superintendent.id::text,
    'recipientName', superintendent.name,
    'recipientEmail', lower(btrim(superintendent.email::text))
  ) into v_header
  from valtrim.production_activities activity
  join valtrim.jobs job on job.id = activity.job_id and job.is_active
  join valtrim.builders builder on builder.id = job.builder_id
  join valtrim.phases phase on phase.id = activity.phase_id
  join valtrim.builder_contacts superintendent
    on superintendent.id = job.superintendent_id and superintendent.is_active
  where activity.id = p_activity_id and activity.status = 'ACTIVE';
  if v_header is null then
    raise exception 'This Job has no active Jobsite Superintendent.' using errcode = 'P0002';
  end if;
  if nullif(v_header ->> 'recipientEmail', '') is null then
    raise exception '% has no email. Add it in Builder Contacts to send this.', v_header ->> 'recipientName' using errcode = 'P0002';
  end if;

  select jsonb_agg(jsonb_build_object(
    'scheduleId', schedule.id::text,
    'stageType', stage.stage_type,
    'variant', schedule.variant,
    'lots', (
      select string_agg(lot.lot_number, ', ' order by lot.display_order, lot.id)
      from valtrim.production_schedule_lots schedule_lot
      join valtrim.lots lot on lot.id = schedule_lot.lot_id
      where schedule_lot.schedule_id = schedule.id
    ),
    'from', (wanted.item ->> 'from')::date,
    'to', schedule.scheduled_date,
    'main', coalesce((wanted.item ->> 'main')::boolean, false)
  ) order by schedule.scheduled_date, schedule.id)
  into v_items
  from (select distinct on (value ->> 'scheduleId') value as item from jsonb_array_elements(p_items)) wanted
  join valtrim.production_schedules schedule
    on schedule.id = (wanted.item ->> 'scheduleId')::bigint
   and schedule.activity_id = p_activity_id
   and schedule.is_active
  join valtrim.production_stages stage on stage.id = schedule.stage_id
  where schedule.scheduled_date <> (wanted.item ->> 'from')::date;
  if v_items is null or not exists (select 1 from jsonb_array_elements(v_items) i where (i ->> 'main')::boolean) then
    raise exception 'Those dates are not on the Calendar anymore. Close this and check it again.' using errcode = 'P0002';
  end if;

  return v_header || jsonb_build_object('items', v_items);
end;
$$;

revoke all on function private.production_date_notice_snapshot(bigint, jsonb) from public, anon, authenticated;

create or replace function valtrim.preview_production_date_notice(p_activity_id bigint, p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to write to the Superintendent.' using errcode = '42501';
  end if;
  return private.production_date_notice_snapshot(p_activity_id, p_items);
end;
$$;

revoke all on function valtrim.preview_production_date_notice(bigint, jsonb) from public, anon;
grant execute on function valtrim.preview_production_date_notice(bigint, jsonb) to authenticated;

-- Records the email before it leaves. The same request again: one already sent is told, one that failed goes again.
create or replace function valtrim.begin_production_date_notice(p_activity_id bigint, p_items jsonb, p_request_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_snapshot jsonb;
  v_notice valtrim.production_date_notices%rowtype;
begin
  if not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to write to the Superintendent.' using errcode = '42501';
  end if;

  select * into v_notice from valtrim.production_date_notices notice where notice.request_id = p_request_id for update;
  if found then
    if v_notice.status = 'SENT' then
      return jsonb_build_object('alreadySent', true, 'id', v_notice.id::text, 'sentAt', v_notice.sent_at);
    end if;
    if v_notice.status = 'SENDING' and v_notice.created_at > now() - interval '2 minutes' then
      raise exception 'This email is being sent. Wait a moment.' using errcode = '55P03';
    end if;
  end if;

  v_snapshot := private.production_date_notice_snapshot(p_activity_id, p_items);
  if v_notice.id is null then
    insert into valtrim.production_date_notices (
      activity_id, items, recipient_contact_id, recipient_name, recipient_email, request_id, sent_by, expires_at
    ) values (
      p_activity_id,
      v_snapshot -> 'items',
      (v_snapshot ->> 'contactId')::bigint,
      v_snapshot ->> 'recipientName',
      v_snapshot ->> 'recipientEmail',
      p_request_id,
      (select auth.uid()),
      -- Until the day of the last main event ends in California.
      ((select max((i ->> 'to')::date) from jsonb_array_elements(v_snapshot -> 'items') i where (i ->> 'main')::boolean) + 1)::timestamp
        at time zone 'America/Los_Angeles'
    ) returning * into v_notice;
  else
    update valtrim.production_date_notices notice
    set status = 'SENDING', items = v_snapshot -> 'items', last_error = null, created_at = now()
    where notice.id = v_notice.id
    returning * into v_notice;
  end if;

  return v_snapshot || jsonb_build_object(
    'alreadySent', false, 'id', v_notice.id::text, 'publicId', v_notice.public_id::text
  );
end;
$$;

revoke all on function valtrim.begin_production_date_notice(bigint, jsonb, text) from public, anon;
grant execute on function valtrim.begin_production_date_notice(bigint, jsonb, text) to authenticated;

create or replace function valtrim.finish_production_date_notice(
  p_id bigint, p_success boolean, p_subject text default null, p_provider_message_id text default null, p_error text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce((select auth.jwt() ->> 'role') = 'service_role', false) is not true then
    raise exception 'Only the email service can do this' using errcode = '42501';
  end if;
  update valtrim.production_date_notices notice
  set status = case when p_success then 'SENT' else 'FAILED' end,
      sent_at = case when p_success then now() end,
      subject = left(p_subject, 300),
      provider_message_id = p_provider_message_id,
      last_error = left(p_error, 1000)
  where notice.id = p_id and notice.status = 'SENDING';
end;
$$;

revoke all on function valtrim.finish_production_date_notice(bigint, boolean, text, text, text) from public, anon, authenticated;
grant execute on function valtrim.finish_production_date_notice(bigint, boolean, text, text, text) to service_role;

-- What the Superintendent sees behind the link.
create or replace function valtrim.get_production_date_notice(p_public_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_notice valtrim.production_date_notices%rowtype;
  v_result jsonb;
begin
  if coalesce((select auth.jwt() ->> 'role') = 'service_role', false) is not true then
    raise exception 'Only the response service can do this' using errcode = '42501';
  end if;
  select * into v_notice from valtrim.production_date_notices notice
  where notice.public_id = p_public_id and notice.status <> 'FAILED';
  if not found then
    raise exception 'The link is invalid' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
    'jobCode', job.code, 'community', job.community, 'builderName', builder.name,
    'phaseCode', phase.code, 'building', coalesce(phase.building, ''),
    'recipientName', v_notice.recipient_name,
    'answered', v_notice.responded_at is not null,
    'response', v_notice.response,
    'today', (now() at time zone 'America/Los_Angeles')::date,
    'items', (
      select jsonb_agg(item.value || jsonb_build_object('currentDate', schedule.scheduled_date) order by item.position)
      from jsonb_array_elements(v_notice.items) with ordinality as item (value, position)
      left join valtrim.production_schedules schedule
        on schedule.id = (item.value ->> 'scheduleId')::bigint and schedule.is_active
    )
  ) into v_result
  from valtrim.production_activities activity
  join valtrim.jobs job on job.id = activity.job_id
  join valtrim.builders builder on builder.id = job.builder_id
  join valtrim.phases phase on phase.id = activity.phase_id
  where activity.id = v_notice.activity_id;

  if v_notice.responded_at is null and (
    v_notice.expires_at <= now()
    or exists (
      select 1 from jsonb_array_elements(v_result -> 'items') item
      where (item ->> 'main')::boolean and item ->> 'currentDate' is distinct from item ->> 'to'
    )
  ) then
    raise exception 'The dates changed after this email' using errcode = 'P0002';
  end if;
  return v_result;
end;
$$;

revoke all on function valtrim.get_production_date_notice(uuid) from public, anon, authenticated;
grant execute on function valtrim.get_production_date_notice(uuid) to service_role;

-- p_dates: { "<scheduleId>": "2027-01-15" } for the main events, only with NOT_READY.
create or replace function valtrim.answer_production_date_notice(
  p_public_id uuid, p_response text, p_dates jsonb default null, p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_notice valtrim.production_date_notices%rowtype;
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_item jsonb;
  v_date date;
  v_to date;
  v_shift integer;
  v_moved boolean := false;
begin
  if coalesce((select auth.jwt() ->> 'role') = 'service_role', false) is not true then
    raise exception 'Only the response service can do this' using errcode = '42501';
  end if;
  if p_response is null or p_response not in ('CONFIRMED', 'NOT_READY') then
    raise exception 'Select Confirmed or Not ready' using errcode = '22023';
  end if;
  if char_length(coalesce(p_note, '')) > 500 then
    raise exception 'The note must contain 500 characters or fewer' using errcode = '22023';
  end if;

  select * into v_notice from valtrim.production_date_notices notice where notice.public_id = p_public_id for update;
  if not found or v_notice.status = 'FAILED' then
    raise exception 'The link is invalid' using errcode = 'P0002';
  end if;
  -- The same answer twice (a double click, the link opened again) is fine.
  if v_notice.responded_at is not null then
    if v_notice.response <> p_response then
      raise exception 'A different answer was already sent with this link. Please contact ValTrim scheduling.' using errcode = '23505';
    end if;
    return valtrim.get_production_date_notice(p_public_id);
  end if;

  perform 1 from valtrim.production_schedules schedule
  where schedule.id in (select (i ->> 'scheduleId')::bigint from jsonb_array_elements(v_notice.items) i)
  order by schedule.id for update;
  if v_notice.expires_at <= now() or exists (
    select 1 from jsonb_array_elements(v_notice.items) i
    left join valtrim.production_schedules schedule on schedule.id = (i ->> 'scheduleId')::bigint and schedule.is_active
    left join valtrim.production_activities activity on activity.id = schedule.activity_id and activity.status = 'ACTIVE'
    where (i ->> 'main')::boolean and (activity.id is null or schedule.scheduled_date <> (i ->> 'to')::date)
  ) then
    raise exception 'The dates changed after this email' using errcode = 'P0002';
  end if;

  for v_item in select value from jsonb_array_elements(v_notice.items) where (value ->> 'main')::boolean loop
    v_to := (v_item ->> 'to')::date;
    if p_response = 'CONFIRMED' then
      update valtrim.production_schedules schedule
      set is_confirmed = true, date_owner = 'SUPERVISOR', updated_by = null,
          note = private.production_note_with_line(
            schedule.note, 'Super confirmed on ' || to_char(v_today, 'FMMM/FMDD') || ' to ' || to_char(v_to, 'FMMM/FMDD'))
      where schedule.id = (v_item ->> 'scheduleId')::bigint;
      continue;
    end if;

    v_date := coalesce(nullif(p_dates ->> (v_item ->> 'scheduleId'), '')::date, v_to);
    if v_date <= v_today or v_date > v_today + 365 then
      raise exception 'Choose a date after today and within one year' using errcode = '22023';
    end if;
    -- With several events, one may stay on its date.
    if v_date = v_to then continue; end if;
    v_moved := true;
    v_shift := v_date - v_to;
    update valtrim.production_schedules schedule
    set scheduled_date = v_date, is_confirmed = false, date_owner = 'SUPERVISOR', updated_by = null,
        note = private.production_note_with_line(
          schedule.note, 'Super rescheduled on ' || to_char(v_today, 'FMMM/FMDD') || ' to ' || to_char(v_date, 'FMMM/FMDD'))
    where schedule.id = (v_item ->> 'scheduleId')::bigint;

    -- The builder's own date in Hyphen is not proposed again over what the Superintendent asked for.
    insert into valtrim.spconnect_acknowledgements (kind, key)
    values ('DATE', (v_item ->> 'scheduleId') || '|' || v_to::text)
    on conflict (kind, key) do nothing;
  end loop;

  if p_response = 'NOT_READY' then
    if not v_moved then
      raise exception 'Choose another date, or select Confirmed' using errcode = '22023';
    end if;
    -- What moved with them moves again by the same days, never to a weekend; only if nobody touched it since.
    update valtrim.production_schedules schedule
    set scheduled_date = case extract(isodow from schedule.scheduled_date + v_shift)
          when 6 then schedule.scheduled_date + v_shift + 2
          when 7 then schedule.scheduled_date + v_shift + 1
          else schedule.scheduled_date + v_shift end,
        is_confirmed = false,
        note = left(schedule.note, 100),
        updated_by = null
    from jsonb_array_elements(v_notice.items) i
    where not (i ->> 'main')::boolean
      and schedule.id = (i ->> 'scheduleId')::bigint
      and schedule.is_active
      and schedule.scheduled_date = (i ->> 'to')::date
      and schedule.scheduled_date + v_shift > v_today;
  end if;

  update valtrim.production_date_notices notice
  set responded_at = now(), response = p_response, response_note = nullif(btrim(p_note), '')
  where notice.id = v_notice.id;
  return valtrim.get_production_date_notice(p_public_id);
end;
$$;

revoke all on function valtrim.answer_production_date_notice(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function valtrim.answer_production_date_notice(uuid, text, jsonb, text) to service_role;

-- The emails of the last 30 days and their answers, for the Calendar.
create or replace function valtrim.list_production_date_notices()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to read these emails.' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', notice.id::text,
      'jobCode', job.code,
      'community', job.community,
      'phaseCode', phase.code,
      'recipientName', notice.recipient_name,
      'sentAt', notice.sent_at,
      'respondedAt', notice.responded_at,
      'response', notice.response,
      'note', notice.response_note,
      'expired', notice.responded_at is null and notice.expires_at <= now(),
      'items', (
        select jsonb_agg(item.value || jsonb_build_object('currentDate', schedule.scheduled_date) order by item.position)
        from jsonb_array_elements(notice.items) with ordinality as item (value, position)
        left join valtrim.production_schedules schedule
          on schedule.id = (item.value ->> 'scheduleId')::bigint and schedule.is_active
        where (item.value ->> 'main')::boolean
      )
    ) order by coalesce(notice.responded_at, notice.sent_at) desc), '[]'::jsonb)
    from valtrim.production_date_notices notice
    join valtrim.production_activities activity on activity.id = notice.activity_id
    join valtrim.jobs job on job.id = activity.job_id
    join valtrim.phases phase on phase.id = activity.phase_id
    where notice.status = 'SENT' and notice.sent_at > now() - interval '30 days'
  );
end;
$$;

revoke all on function valtrim.list_production_date_notices() from public, anon;
grant execute on function valtrim.list_production_date_notices() to authenticated;

notify pgrst, 'reload schema';

commit;
