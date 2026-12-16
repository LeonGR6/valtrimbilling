-- Purchasing Control (PO Check), stage 3: the purchasing exception reports by email.
--
-- 1. valtrim.purchasing_settings gets the report recipients (written by an Admin from the page, never in
--    the code: the repository is public) and report_emails_enabled. OFF (the default, while the outside PO
--    Check automation still sends the same reports): nothing goes to the recipients; an Admin can only send
--    a test copy to themselves. Turning it on is the cut-over (stage 4) and is done by hand.
-- 2. valtrim.purchasing_report_emails records every email: the report, its day, who it went to, and how it
--    ended (SENT, FAILED, UNCERTAIN when Microsoft did not confirm, SKIPPED_EMPTY). One report is sent once
--    a day; sending it again the same day takes an explicit "again", and never while one is being sent.
-- 3. begin_purchasing_report_email / finish_purchasing_report_email are what the purchasing-report-email
--    function calls, with the caller's own JWT: the database decides who may send (Admins) and to whom.

begin;

alter table valtrim.purchasing_settings
  add column report_emails_enabled boolean not null default false,
  add column report_recipients text[] not null default '{}';

alter table valtrim.purchasing_settings
  add constraint purchasing_settings_report_recipients_valid check (
    cardinality(report_recipients) <= 10
    and array_position(report_recipients, null) is null
  );

comment on column valtrim.purchasing_settings.report_emails_enabled is
  'The purchasing reports go to report_recipients (cut-over from the outside PO Check automation). Off: test copies only.';
comment on column valtrim.purchasing_settings.report_recipients is
  'Who receives every purchasing report; all of them get the same email.';

create table valtrim.purchasing_report_emails (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references valtrim.purchasing_runs (id) on delete cascade,
  report_key text not null check (report_key in (
    'dmVendorDateGaps', 'missingVendorDates', 'activeBackOrders', 'possibleLatePos', 'lateMaterial', 'missingRecords'
  )),
  report_date date not null,
  kind text not null check (kind in ('REPORT', 'TEST')),
  recipients text[] not null default '{}',
  subject text not null,
  row_count integer not null default 0 check (row_count >= 0),
  status text not null check (status in ('SENDING', 'SENT', 'FAILED', 'UNCERTAIN', 'SKIPPED_EMPTY')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  error text,
  provider_id text,
  requested_by uuid references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

comment on table valtrim.purchasing_report_emails is
  'Every purchasing report email (and test copy) the app sent or tried to send.';

create index purchasing_report_emails_day_idx
  on valtrim.purchasing_report_emails (report_date desc, report_key);

-- Never two sends of the same report at once.
create unique index purchasing_report_emails_one_sending_idx
  on valtrim.purchasing_report_emails (report_key, report_date, kind, coalesce(requested_by, '00000000-0000-0000-0000-000000000000'::uuid))
  where status = 'SENDING';

alter table valtrim.purchasing_report_emails enable row level security;
revoke all on table valtrim.purchasing_report_emails from public, anon, authenticated;
grant select on table valtrim.purchasing_report_emails to authenticated;

create policy purchasing_report_emails_admin_read on valtrim.purchasing_report_emails
  for select to authenticated using ((select private.has_app_role('ADMIN')));

-- The recipients, from the page. Each one a plain email address, no repeats, at most 10.
create function valtrim.set_purchasing_report_recipients(p_recipients text[])
returns text[]
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_clean text[];
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can change the report recipients.' using errcode = '42501';
  end if;

  select coalesce(array_agg(address order by first_position), '{}')
  into v_clean
  from (
    select lower(btrim(value)) as address, min(position) as first_position
    from unnest(coalesce(p_recipients, '{}')) with ordinality as item(value, position)
    where btrim(coalesce(value, '')) <> ''
    group by lower(btrim(value))
  ) addresses;

  if exists (
    select 1 from unnest(v_clean) as address
    where address !~ '^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$'
  ) then
    raise exception 'Write each recipient as one email address.' using errcode = '22023';
  end if;
  if cardinality(v_clean) > 10 then
    raise exception 'At most 10 recipients.' using errcode = '22023';
  end if;

  update valtrim.purchasing_settings
  set report_recipients = v_clean,
      updated_at = now(),
      updated_by = (select auth.uid())
  where id;

  return v_clean;
end;
$$;

-- Starts one email of a report of a run. REPORT goes to the recipients and only while report emails are
-- on; TEST goes to the caller alone. Answers { emailId, status, recipients }: status SENDING (send it now),
-- SKIPPED_EMPTY (nothing to report: recorded, nothing sent) or ALREADY_SENT (this report already went out
-- that day, or may have: nothing recorded).
create function valtrim.begin_purchasing_report_email(
  p_run_id uuid,
  p_report_key text,
  p_kind text,
  p_subject text,
  p_row_count integer,
  p_again boolean default false
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_run_date date;
  v_recipients text[];
  v_enabled boolean;
  v_id uuid;
  v_caller uuid := (select auth.uid());
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can send the purchasing reports.' using errcode = '42501';
  end if;
  if p_kind not in ('REPORT', 'TEST') then
    raise exception 'Unknown email kind %.', p_kind using errcode = '22023';
  end if;

  select run.run_date into v_run_date
  from valtrim.purchasing_runs run
  where run.id = p_run_id and run.status = 'SUCCESS';
  if v_run_date is null then
    raise exception 'Only a PO Check run that finished can be emailed.' using errcode = 'P0002';
  end if;

  -- A send cut off before it finished may have gone out.
  update valtrim.purchasing_report_emails
  set status = 'UNCERTAIN',
      finished_at = now(),
      error = 'The send stopped before it finished; it may have gone out. Check Sent Items before sending it again.'
  where status = 'SENDING' and created_at < now() - interval '15 minutes';

  if p_kind = 'TEST' then
    select array[lower(app_user.email)] into v_recipients
    from valtrim.app_users app_user
    where app_user.id = v_caller and nullif(btrim(app_user.email), '') is not null;
    if v_recipients is null then
      raise exception 'Your user has no email address for the test copy.' using errcode = '22023';
    end if;
  else
    select setting.report_emails_enabled, setting.report_recipients
    into v_enabled, v_recipients
    from valtrim.purchasing_settings setting;
    if not coalesce(v_enabled, false) then
      raise exception 'Purchasing report emails are off: only a test copy can be sent.' using errcode = '55000';
    end if;
    if coalesce(cardinality(v_recipients), 0) = 0 then
      raise exception 'Add the report recipients first.' using errcode = '22023';
    end if;
    if not coalesce(p_again, false) and exists (
      select 1 from valtrim.purchasing_report_emails email
      where email.kind = 'REPORT'
        and email.report_key = p_report_key
        and email.report_date = v_run_date
        and email.status in ('SENT', 'UNCERTAIN', 'SENDING')
    ) then
      return jsonb_build_object('emailId', null, 'status', 'ALREADY_SENT', 'recipients', to_jsonb(v_recipients));
    end if;
  end if;

  insert into valtrim.purchasing_report_emails (
    run_id, report_key, report_date, kind, recipients, subject, row_count, status, requested_by, finished_at
  )
  values (
    p_run_id, p_report_key, v_run_date, p_kind, v_recipients, left(coalesce(p_subject, ''), 300),
    greatest(coalesce(p_row_count, 0), 0),
    case when coalesce(p_row_count, 0) > 0 then 'SENDING' else 'SKIPPED_EMPTY' end,
    v_caller,
    case when coalesce(p_row_count, 0) > 0 then null else now() end
  )
  returning id into v_id;

  return jsonb_build_object(
    'emailId', v_id,
    'status', case when coalesce(p_row_count, 0) > 0 then 'SENDING' else 'SKIPPED_EMPTY' end,
    'recipients', to_jsonb(v_recipients)
  );
exception
  when unique_violation then
    raise exception 'This report is being sent right now. Try again in a minute.' using errcode = '55P03';
end;
$$;

create function valtrim.finish_purchasing_report_email(
  p_email_id uuid,
  p_status text,
  p_attempts integer,
  p_error text default null,
  p_provider_id text default null
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can send the purchasing reports.' using errcode = '42501';
  end if;
  if p_status not in ('SENT', 'FAILED', 'UNCERTAIN') then
    raise exception 'An email finishes as SENT, FAILED or UNCERTAIN.' using errcode = '22023';
  end if;

  update valtrim.purchasing_report_emails
  set status = p_status,
      attempts = least(greatest(coalesce(p_attempts, 0), 0), 3),
      error = left(p_error, 1000),
      provider_id = left(p_provider_id, 200),
      finished_at = now()
  where id = p_email_id and status = 'SENDING';

  if not found then
    raise exception 'This email is not being sent any more.' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function valtrim.set_purchasing_report_recipients(text[]) from public, anon;
revoke all on function valtrim.begin_purchasing_report_email(uuid, text, text, text, integer, boolean) from public, anon;
revoke all on function valtrim.finish_purchasing_report_email(uuid, text, integer, text, text) from public, anon;
grant execute on function valtrim.set_purchasing_report_recipients(text[]) to authenticated;
grant execute on function valtrim.begin_purchasing_report_email(uuid, text, text, text, integer, boolean) to authenticated;
grant execute on function valtrim.finish_purchasing_report_email(uuid, text, integer, text, text) to authenticated;

commit;
