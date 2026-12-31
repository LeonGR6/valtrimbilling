-- Purchasing Control (PO Check), stage 1: preview only.
--
-- The PO Check reads the Purchasing Log spreadsheet (read-only, outside the database) and matches it with
-- the scheduled DM and HW events. Stage 1 only calculates and shows the result: it writes nothing to
-- Google Calendar, sends no email and never changes the spreadsheet.
--
--   valtrim.purchasing_runs      one row per run: when, who, from which source, counts and the full result.
--   valtrim.purchasing_aliases   corrections approved once and reused by later runs: a community written
--                                differently in the log, or a Phase the log writes under another job number.
--
-- Admins only, through the functions below; nobody writes these tables directly from the API.

begin;

create table if not exists valtrim.purchasing_runs (
  id uuid primary key default gen_random_uuid(),
  run_date date not null,
  status text not null default 'RUNNING',
  trigger text not null default 'MANUAL',
  source text,
  started_by uuid references valtrim.app_users (id) on delete set null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  spreadsheet_title text,
  purchasing_rows integer,
  back_order_rows integer,
  counts jsonb not null default '{}'::jsonb,
  result jsonb,
  error text,
  constraint purchasing_runs_status check (status in ('RUNNING', 'SUCCESS', 'FAILED')),
  constraint purchasing_runs_trigger check (trigger in ('MANUAL', 'SCHEDULED')),
  constraint purchasing_runs_source check (source is null or source in ('GOOGLE_SHEETS', 'LOCAL_TEST')),
  constraint purchasing_runs_error_length check (error is null or char_length(error) <= 2000),
  constraint purchasing_runs_finished check ((status = 'RUNNING') = (finished_at is null))
);

comment on table valtrim.purchasing_runs is
  'One row per PO Check run (stage 1: preview only). result = matched POs, preview Calendar lines, exceptions and review items.';
comment on column valtrim.purchasing_runs.run_date is 'California business date the run calculated from.';
comment on column valtrim.purchasing_runs.source is
  'GOOGLE_SHEETS = the live Purchasing Log; LOCAL_TEST = a local stand-in used only for development.';

-- Only one run at a time.
create unique index if not exists purchasing_runs_one_running
  on valtrim.purchasing_runs ((true)) where status = 'RUNNING';
create index if not exists purchasing_runs_started_at_idx on valtrim.purchasing_runs (started_at desc);

create table if not exists valtrim.purchasing_aliases (
  id uuid primary key default gen_random_uuid(),
  alias_type text not null,
  job_id bigint not null references valtrim.jobs (id) on delete cascade,
  phase_id bigint references valtrim.phases (id) on delete cascade,
  sheet_value text not null,
  note text,
  is_active boolean not null default true,
  created_by uuid references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  deactivated_by uuid references valtrim.app_users (id) on delete set null,
  deactivated_at timestamptz,
  constraint purchasing_aliases_type check (alias_type in ('COMMUNITY', 'PHASE')),
  constraint purchasing_aliases_phase check ((alias_type = 'PHASE') = (phase_id is not null)),
  constraint purchasing_aliases_value check (char_length(btrim(sheet_value)) between 1 and 200),
  constraint purchasing_aliases_note check (note is null or char_length(note) <= 500),
  constraint purchasing_aliases_active check (is_active = (deactivated_at is null))
);

comment on table valtrim.purchasing_aliases is
  'PO Check corrections approved by an Admin. COMMUNITY: the Purchasing Log writes this Job''s community as sheet_value. '
  'PHASE: the log writes this Phase under the Job # sheet_value (for example Halo 1327 PM -> "1326-M", Althea P1.1 -> "1329-1").';

create unique index if not exists purchasing_aliases_active_uq
  on valtrim.purchasing_aliases (alias_type, job_id, coalesce(phase_id, 0), upper(btrim(sheet_value)))
  where is_active;

alter table valtrim.purchasing_runs enable row level security;
alter table valtrim.purchasing_aliases enable row level security;

revoke all on table valtrim.purchasing_runs from public, anon, authenticated;
revoke all on table valtrim.purchasing_aliases from public, anon, authenticated;
grant select on table valtrim.purchasing_runs to authenticated;
grant select on table valtrim.purchasing_aliases to authenticated;

drop policy if exists purchasing_runs_admin_read on valtrim.purchasing_runs;
create policy purchasing_runs_admin_read on valtrim.purchasing_runs
  for select to authenticated
  using ((select private.has_app_role('ADMIN')));

drop policy if exists purchasing_aliases_admin_read on valtrim.purchasing_aliases;
create policy purchasing_aliases_admin_read on valtrim.purchasing_aliases
  for select to authenticated
  using ((select private.has_app_role('ADMIN')));

-- Starts a run and returns what it needs: the run id, today's California date, the DM and HW events from
-- today on, and the active aliases. A run left RUNNING for 15 minutes (a function that died) is closed first.
create or replace function valtrim.begin_purchasing_run(p_trigger text default 'MANUAL')
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_run_id uuid;
  v_events jsonb;
  v_aliases jsonb;
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can run the PO Check.' using errcode = '42501';
  end if;
  if p_trigger not in ('MANUAL', 'SCHEDULED') then
    raise exception 'Unknown trigger %.', p_trigger using errcode = '22023';
  end if;

  update valtrim.purchasing_runs
  set status = 'FAILED', finished_at = now(), error = 'The run stopped without finishing.'
  where status = 'RUNNING' and started_at < now() - interval '15 minutes';

  begin
    insert into valtrim.purchasing_runs (run_date, trigger, started_by)
    values (v_today, p_trigger, v_user)
    returning id into v_run_id;
  exception when unique_violation then
    raise exception 'A PO Check is already running.' using errcode = '55P03';
  end;

  select coalesce(jsonb_agg(jsonb_build_object(
      'scheduleId', schedule.id::text,
      'jobId', job.id::text,
      'phaseId', phase.id::text,
      'stageType', stage.stage_type::text,
      'variant', schedule.variant::text,
      'scheduledDate', schedule.scheduled_date::text,
      'confirmed', schedule.is_confirmed,
      'builderName', builder.name,
      'jobCode', job.code,
      'community', job.community,
      'phaseCode', phase.code,
      'building', coalesce(phase.building, ''),
      'lotNumbers', (
        select coalesce(jsonb_agg(lot.lot_number order by lot.display_order, lot.id), '[]'::jsonb)
        from valtrim.production_schedule_lots schedule_lot
        join valtrim.lots lot on lot.id = schedule_lot.lot_id
        where schedule_lot.schedule_id = schedule.id
      )
    ) order by schedule.scheduled_date, schedule.id), '[]'::jsonb)
  into v_events
  from valtrim.production_schedules schedule
  join valtrim.production_stages stage on stage.id = schedule.stage_id and stage.is_enabled
  join valtrim.production_activities activity on activity.id = schedule.activity_id and activity.status = 'ACTIVE'
  join valtrim.jobs job on job.id = activity.job_id
  join valtrim.phases phase on phase.id = activity.phase_id
  join valtrim.builders builder on builder.id = job.builder_id
  where schedule.is_active
    and stage.stage_type::text in ('DM', 'HW')
    and schedule.scheduled_date >= v_today;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', alias.id::text,
      'aliasType', alias.alias_type,
      'jobId', alias.job_id::text,
      'phaseId', alias.phase_id::text,
      'sheetValue', alias.sheet_value
    ) order by alias.created_at), '[]'::jsonb)
  into v_aliases
  from valtrim.purchasing_aliases alias
  where alias.is_active;

  return jsonb_build_object('runId', v_run_id, 'today', v_today, 'events', v_events, 'aliases', v_aliases);
end;
$$;

-- Closes a run with its result (SUCCESS) or the reason it stopped (FAILED).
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
end;
$$;

-- Approves a correction for later runs. A PHASE alias needs a Phase of that Job.
create or replace function valtrim.approve_purchasing_alias(
  p_alias_type text,
  p_job_id bigint,
  p_phase_id bigint,
  p_sheet_value text,
  p_note text default null
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_value text := btrim(coalesce(p_sheet_value, ''));
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can approve PO Check corrections.' using errcode = '42501';
  end if;
  if p_alias_type not in ('COMMUNITY', 'PHASE') then
    raise exception 'Unknown correction type %.', p_alias_type using errcode = '22023';
  end if;
  if v_value = '' then
    raise exception 'Write the value used in the Purchasing Log.' using errcode = '22023';
  end if;
  if not exists (select 1 from valtrim.jobs job where job.id = p_job_id) then
    raise exception 'The Job does not exist.' using errcode = 'P0002';
  end if;
  if p_alias_type = 'PHASE' and not exists (
    select 1 from valtrim.phases phase where phase.id = p_phase_id and phase.job_id = p_job_id
  ) then
    raise exception 'The Phase does not belong to that Job.' using errcode = '22023';
  end if;

  select alias.id into v_id
  from valtrim.purchasing_aliases alias
  where alias.is_active
    and alias.alias_type = p_alias_type
    and alias.job_id = p_job_id
    and coalesce(alias.phase_id, 0) = coalesce(case when p_alias_type = 'PHASE' then p_phase_id end, 0)
    and upper(btrim(alias.sheet_value)) = upper(v_value);
  if v_id is not null then
    return v_id;
  end if;

  insert into valtrim.purchasing_aliases (alias_type, job_id, phase_id, sheet_value, note, created_by)
  values (
    p_alias_type,
    p_job_id,
    case when p_alias_type = 'PHASE' then p_phase_id end,
    v_value,
    nullif(btrim(coalesce(p_note, '')), ''),
    (select auth.uid())
  )
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function valtrim.deactivate_purchasing_alias(p_alias_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can change PO Check corrections.' using errcode = '42501';
  end if;
  update valtrim.purchasing_aliases
  set is_active = false, deactivated_at = now(), deactivated_by = (select auth.uid())
  where id = p_alias_id and is_active;
  if not found then
    raise exception 'The correction does not exist or is already removed.' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function valtrim.begin_purchasing_run(text) from public, anon;
revoke all on function valtrim.finish_purchasing_run(uuid, text, text, text, integer, integer, jsonb, jsonb, text) from public, anon;
revoke all on function valtrim.approve_purchasing_alias(text, bigint, bigint, text, text) from public, anon;
revoke all on function valtrim.deactivate_purchasing_alias(uuid) from public, anon;
grant execute on function valtrim.begin_purchasing_run(text) to authenticated;
grant execute on function valtrim.finish_purchasing_run(uuid, text, text, text, integer, integer, jsonb, jsonb, text) to authenticated;
grant execute on function valtrim.approve_purchasing_alias(text, bigint, bigint, text, text) to authenticated;
grant execute on function valtrim.deactivate_purchasing_alias(uuid) to authenticated;

commit;
