-- Purchasing Control (PO Check), stage 4: the PO Check runs by itself every business morning.
--
-- 1. valtrim.purchasing_settings gets scheduled_runs_enabled (OFF by default) and scheduled_run_time
--    (08:00 California time, like the outside PO Check automation). The three switches (scheduled runs,
--    Calendar writes, report emails) and the time are changed by an Admin from the page; every change is
--    kept in valtrim.purchasing_setting_changes.
-- 2. Every 5 minutes, pg_cron asks private.purchasing_schedule_due() whether there is work: on a weekday
--    that is not a US federal holiday, from the run time on (2 hours at most), a run when today has no
--    scheduled run that finished (a failed one is tried again 15 minutes later, 3 times at most), then,
--    20 minutes after it finished, the Calendar Note Maintenance Exceptions report while Calendar writes and
--    report emails are on. Only then is the purchasing-check function called; with nothing due, nobody is.
-- 3. The function is called the way the Google sync is (20270106130000): its URL and a shared secret are in
--    Vault, under these names, and the same secret is the function's PURCHASING_CHECK_CRON_SECRET:
--
--      purchasing_check_function_url   https://<project-ref>.supabase.co/functions/v1/purchasing-check
--      purchasing_check_cron_secret    a long random string
--
--    Without them nothing is called (a local copy of production never runs on its own).
-- 4. The scheduled run has no signed-in user: the PO Check functions that only an Admin may call now also
--    accept the service role (the purchasing-check function, after the cron secret matched).

begin;

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

alter table valtrim.purchasing_settings
  add column scheduled_runs_enabled boolean not null default false,
  add column scheduled_run_time time not null default '08:00';

alter table valtrim.purchasing_settings
  add constraint purchasing_settings_run_time_morning check (scheduled_run_time between '05:00' and '11:00');

comment on column valtrim.purchasing_settings.scheduled_runs_enabled is
  'The PO Check runs by itself on business mornings (Monday to Friday, not on US federal holidays).';
comment on column valtrim.purchasing_settings.scheduled_run_time is
  'When the scheduled PO Check runs, California time.';

create table valtrim.purchasing_setting_changes (
  id bigint generated always as identity primary key,
  setting text not null,
  old_value text,
  new_value text,
  changed_by uuid references valtrim.app_users (id) on delete set null,
  changed_at timestamptz not null default now()
);

comment on table valtrim.purchasing_setting_changes is 'Who turned a PO Check switch on or off, or changed its time, and when.';

alter table valtrim.purchasing_setting_changes enable row level security;
revoke all on table valtrim.purchasing_setting_changes from public, anon, authenticated;
grant select on table valtrim.purchasing_setting_changes to authenticated;
create policy purchasing_setting_changes_admin_read on valtrim.purchasing_setting_changes
  for select to authenticated using ((select private.has_app_role('ADMIN')));

-- The maintenance report joins the six others in the email log.
alter table valtrim.purchasing_report_emails drop constraint purchasing_report_emails_report_key_check;
alter table valtrim.purchasing_report_emails add constraint purchasing_report_emails_report_key_check check (report_key in (
  'dmVendorDateGaps', 'missingVendorDates', 'activeBackOrders', 'possibleLatePos', 'lateMaterial', 'missingRecords',
  'calendarMaintenance'
));

-- ---------------------------------------------------------------------------------------------------------
-- Who may call the PO Check functions: an active Admin, or the service role (the scheduled run).

create function private.purchasing_caller_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select private.has_app_role('ADMIN'))
    or coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') = 'service_role'
$$;

revoke all on function private.purchasing_caller_allowed() from public, anon, authenticated;

-- Each function is read back, its one Admin check becomes purchasing_caller_allowed(), and it is created again.
-- The migration stops (and rolls back) if a function does not hold that check exactly once.
do $swap$
declare
  v_function text;
  v_definition text;
  v_old constant text := 'if not (select private.has_app_role(''ADMIN'')) then';
  v_new constant text := 'if not (select private.purchasing_caller_allowed()) then';
begin
  foreach v_function in array array[
    'valtrim.begin_purchasing_run(text)',
    'valtrim.finish_purchasing_run(uuid, text, text, text, integer, integer, jsonb, jsonb, text)',
    'valtrim.begin_purchasing_report_email(uuid, text, text, text, integer, boolean)',
    'valtrim.finish_purchasing_report_email(uuid, text, integer, text, text)'
  ] loop
    v_definition := pg_get_functiondef(v_function::regprocedure);
    if (length(v_definition) - length(replace(v_definition, v_old, ''))) / length(v_old) <> 1 then
      raise exception '% does not hold its Admin check exactly once.', v_function;
    end if;
    execute replace(v_definition, v_old, v_new);
  end loop;
end;
$swap$;

grant execute on function valtrim.begin_purchasing_run(text) to service_role;
grant execute on function valtrim.finish_purchasing_run(uuid, text, text, text, integer, integer, jsonb, jsonb, text) to service_role;
grant execute on function valtrim.begin_purchasing_report_email(uuid, text, text, text, integer, boolean) to service_role;
grant execute on function valtrim.finish_purchasing_report_email(uuid, text, integer, text, text) to service_role;

-- ---------------------------------------------------------------------------------------------------------
-- The eleven US federal holidays, on the day they are observed (Saturday -> Friday, Sunday -> Monday), the
-- same as federalHolidays() in _shared/purchasingDates.ts. private.is_us_federal_holiday (Extra / Change
-- Order business days, 20261201120000) keeps its own shorter list; these are the PO Check's own.

create function private.purchasing_federal_holidays(p_year integer)
returns setof date
language sql
immutable
set search_path = ''
as $$
  with observed(day) as (
    select case extract(isodow from fixed.day)
             when 6 then fixed.day - 1
             when 7 then fixed.day + 1
             else fixed.day
           end
    from (values
      (make_date(p_year, 1, 1)),
      (make_date(p_year, 6, 19)),
      (make_date(p_year, 7, 4)),
      (make_date(p_year, 11, 11)),
      (make_date(p_year, 12, 25)),
      (make_date(p_year + 1, 1, 1))
    ) as fixed(day)
  ),
  -- The nth given weekday (0 = Sunday) of a month.
  nth(month, dow, n) as (
    values (1, 1, 3), (2, 1, 3), (9, 1, 1), (10, 1, 2), (11, 4, 4)
  )
  select day from observed where extract(year from day) = p_year
  union
  select make_date(p_year, nth.month, 1)
    + ((nth.dow - extract(dow from make_date(p_year, nth.month, 1))::integer + 7) % 7)
    + (nth.n - 1) * 7
  from nth
  union
  -- Memorial Day, the last Monday of May.
  select make_date(p_year, 5, 31) - ((extract(dow from make_date(p_year, 5, 31))::integer - 1 + 7) % 7)
$$;

create function private.is_purchasing_federal_holiday(p_day date)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select exists (
    select 1 from private.purchasing_federal_holidays(extract(year from p_day)::integer) as holiday(day)
    where holiday.day = p_day
  )
$$;

revoke all on function private.purchasing_federal_holidays(integer) from public, anon, authenticated;
revoke all on function private.is_purchasing_federal_holiday(date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- What the schedule has to do now: 'RUN', 'MAINTENANCE' or null.

create function private.purchasing_schedule_due(p_now timestamptz default now())
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_settings valtrim.purchasing_settings;
  v_local timestamp := p_now at time zone 'America/Los_Angeles';
  v_day date := (p_now at time zone 'America/Los_Angeles')::date;
  v_success timestamptz;
  v_failed integer;
  v_last_failed timestamptz;
begin
  select * into v_settings from valtrim.purchasing_settings;
  if not coalesce(v_settings.scheduled_runs_enabled, false) then
    return null;
  end if;
  if extract(isodow from v_day) > 5 or private.is_purchasing_federal_holiday(v_day) then
    return null;
  end if;
  if v_local::time < v_settings.scheduled_run_time
     or v_local::time >= v_settings.scheduled_run_time + interval '2 hours' then
    return null;
  end if;

  if exists (
    select 1 from valtrim.purchasing_runs run
    where run.trigger = 'SCHEDULED' and run.run_date = v_day and run.status = 'RUNNING'
  ) then
    return null;
  end if;

  select max(run.finished_at) into v_success
  from valtrim.purchasing_runs run
  where run.trigger = 'SCHEDULED' and run.run_date = v_day and run.status = 'SUCCESS';

  if v_success is null then
    select count(*), max(run.started_at) into v_failed, v_last_failed
    from valtrim.purchasing_runs run
    where run.trigger = 'SCHEDULED' and run.run_date = v_day and run.status = 'FAILED';
    if v_failed >= 3 or (v_last_failed is not null and v_last_failed > p_now - interval '15 minutes') then
      return null;
    end if;
    return 'RUN';
  end if;

  if v_settings.calendar_writes_enabled
     and v_settings.report_emails_enabled
     and v_success <= p_now - interval '20 minutes'
     and not exists (
       select 1 from valtrim.purchasing_report_emails email
       where email.kind = 'REPORT' and email.report_key = 'calendarMaintenance' and email.report_date = v_day
     ) then
    return 'MAINTENANCE';
  end if;

  return null;
end;
$$;

revoke all on function private.purchasing_schedule_due(timestamptz) from public, anon, authenticated;

-- Calls the purchasing-check function when there is work and Vault says where.
create function private.dispatch_purchasing_schedule()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_due text := private.purchasing_schedule_due();
  v_url text;
  v_secret text;
begin
  if v_due is null then
    return null;
  end if;

  select decrypted_secret into v_url
  from vault.decrypted_secrets where name = 'purchasing_check_function_url';
  select decrypted_secret into v_secret
  from vault.decrypted_secrets where name = 'purchasing_check_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    return null;
  end if;

  -- The function answers at once and works in the background.
  return net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
    body := jsonb_build_object('scheduled', v_due),
    timeout_milliseconds := 10000
  );
end;
$$;

revoke all on function private.dispatch_purchasing_schedule() from public, anon, authenticated;

select cron.schedule(
  'purchasing-check-schedule',
  '*/5 * * * *',
  'select private.dispatch_purchasing_schedule()'
);

-- ---------------------------------------------------------------------------------------------------------
-- The switches and the time, from the page.

create function valtrim.set_purchasing_switch(p_switch text, p_enabled boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_settings valtrim.purchasing_settings;
  v_old boolean;
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can change the PO Check automation.' using errcode = '42501';
  end if;
  if p_switch not in ('scheduled_runs_enabled', 'calendar_writes_enabled', 'report_emails_enabled') or p_enabled is null then
    raise exception 'Unknown PO Check switch %.', p_switch using errcode = '22023';
  end if;

  select * into v_settings from valtrim.purchasing_settings for update;
  if p_switch = 'report_emails_enabled' and p_enabled and cardinality(v_settings.report_recipients) = 0 then
    raise exception 'Add the report recipients before turning report emails on.' using errcode = '22023';
  end if;

  v_old := case p_switch
    when 'scheduled_runs_enabled' then v_settings.scheduled_runs_enabled
    when 'calendar_writes_enabled' then v_settings.calendar_writes_enabled
    else v_settings.report_emails_enabled
  end;
  if v_old = p_enabled then
    return;
  end if;

  update valtrim.purchasing_settings
  set scheduled_runs_enabled = case when p_switch = 'scheduled_runs_enabled' then p_enabled else scheduled_runs_enabled end,
      calendar_writes_enabled = case when p_switch = 'calendar_writes_enabled' then p_enabled else calendar_writes_enabled end,
      report_emails_enabled = case when p_switch = 'report_emails_enabled' then p_enabled else report_emails_enabled end,
      updated_at = now(),
      updated_by = (select auth.uid())
  where id;

  insert into valtrim.purchasing_setting_changes (setting, old_value, new_value, changed_by)
  values (p_switch, v_old::text, p_enabled::text, (select auth.uid()));
end;
$$;

create function valtrim.set_purchasing_run_time(p_time time)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_old time;
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can change the PO Check automation.' using errcode = '42501';
  end if;
  if p_time is null or p_time not between '05:00' and '11:00' then
    raise exception 'Choose a time between 5:00 and 11:00 AM.' using errcode = '22023';
  end if;

  select scheduled_run_time into v_old from valtrim.purchasing_settings for update;
  if v_old = p_time then
    return;
  end if;

  update valtrim.purchasing_settings
  set scheduled_run_time = p_time, updated_at = now(), updated_by = (select auth.uid())
  where id;

  insert into valtrim.purchasing_setting_changes (setting, old_value, new_value, changed_by)
  values ('scheduled_run_time', to_char(v_old, 'HH24:MI'), to_char(p_time, 'HH24:MI'), (select auth.uid()));
end;
$$;

revoke all on function valtrim.set_purchasing_switch(text, boolean) from public, anon;
revoke all on function valtrim.set_purchasing_run_time(time) from public, anon;
grant execute on function valtrim.set_purchasing_switch(text, boolean) to authenticated;
grant execute on function valtrim.set_purchasing_run_time(time) to authenticated;

commit;
