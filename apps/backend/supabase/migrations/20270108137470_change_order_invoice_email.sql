-- A weekly email with the approved Extras / COs nobody invoiced yet: how much each one is, how long ago it was
-- approved, and whether its work is done by the Calendar.
--
--   change_order_invoice_email_settings   the switch (OFF by default), the day and who receives it
--   change_order_invoice_emails           every weekly email and test copy, and how it ended
--
-- pg_cron looks every hour. On the chosen day, from 8 AM in California, it opens the email of the week and calls the
-- change-order-invoice-email function with a single-use pass kept in that same row, so nobody else can make it send
-- (the same idea as 20270108132400; the project address is the one saved there). A failed one is tried again, three
-- times that day at most. One that Microsoft did not confirm is not repeated. With nothing to invoice there is no email.
--
-- Trust boundary: the tables are closed. An Admin decides the switch and the recipients, who must be active users or
-- people of the company, and can send a test copy to themselves only.

begin;

set local lock_timeout = '5s';

create table valtrim.change_order_invoice_email_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  recipients text[] not null default '{}' check (cardinality(recipients) <= 10 and array_position(recipients, null) is null),
  -- 1 = Monday ... 5 = Friday
  weekday smallint not null default 1 check (weekday between 1 and 5),
  updated_by uuid references valtrim.app_users (id) on delete set null,
  updated_at timestamptz not null default now(),
  check (not enabled or cardinality(recipients) > 0)
);
insert into valtrim.change_order_invoice_email_settings default values;

create table valtrim.change_order_invoice_emails (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('WEEKLY', 'TEST')),
  -- The Monday of its week.
  week date not null,
  recipients text[] not null check (cardinality(recipients) > 0),
  order_count integer not null,
  total_amount numeric(14, 2) not null,
  status text not null check (status in ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'UNCERTAIN')),
  pass uuid,
  subject text,
  error text,
  provider_id text,
  requested_by uuid references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((status in ('QUEUED', 'SENDING')) = (finished_at is null))
);
-- One a week, however many times the schedule runs.
create unique index change_order_invoice_emails_once_a_week
  on valtrim.change_order_invoice_emails (week) where kind = 'WEEKLY' and status <> 'FAILED';

alter table valtrim.change_order_invoice_email_settings enable row level security;
alter table valtrim.change_order_invoice_emails enable row level security;
revoke all on table valtrim.change_order_invoice_email_settings, valtrim.change_order_invoice_emails
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- What there is to invoice

-- The approved Extras / COs with no standing Package and a total above zero (a credit is not invoiced), as the
-- "To invoice" tab of Draw & Invoice. The work of a line is done on the date of its own event, else on the date of the
-- EXT, DM or HW it goes with, as the suggestions of Draw & Invoice read it:
--   DONE       every line has a date, and the last one is today or before
--   SCHEDULED  every line has a date, and the last one is still to come (`work_date`)
--   NO_DATE    a line has no date on the Calendar yet
create function private.change_orders_to_invoice(p_today date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with line_dates as (
    select line.change_order_id,
      coalesce(
        (select max(event.scheduled_date)
         from valtrim.change_order_event_lots link
         join valtrim.change_order_events event on event.id = link.event_id
         where link.line_id = line.id),
        line.billing_event_date
      ) as work_date
    from valtrim.change_order_lines line
  ),
  dates as (
    select change_order_id, max(work_date) as last_date, bool_and(work_date is not null) as all_dated
    from line_dates group by change_order_id
  ),
  pending as (
    select overview.id, overview.change_order_number, overview.po_co_number, overview.builder_name, overview.job_code,
      overview.community, overview.total_amount,
      (change_order.approved_at at time zone 'America/Los_Angeles')::date as approved_on,
      case when dates.all_dated then dates.last_date end as work_date,
      case
        when not coalesce(dates.all_dated, false) then 'NO_DATE'
        when dates.last_date <= p_today then 'DONE'
        else 'SCHEDULED'
      end as state
    from valtrim.change_order_overview overview
    join valtrim.change_orders change_order on change_order.id = overview.id
    left join dates on dates.change_order_id = overview.id
    where overview.status = 'APPROVED' and overview.invoice_package_id is null and overview.total_amount > 0
  )
  select jsonb_build_object(
    'count', count(*),
    'total', coalesce(sum(total_amount), 0),
    'orders', coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'number', change_order_number, 'poCoNumber', po_co_number, 'builder', builder_name, 'jobCode', job_code,
      'community', community, 'amount', total_amount, 'approvedOn', approved_on, 'daysApproved', p_today - approved_on,
      'workDate', work_date, 'state', state
    ) order by builder_name, job_code, approved_on, id), '[]')
  )
  from pending
$$;

create function private.california_today()
returns date
language sql
stable
set search_path = ''
as $$ select (now() at time zone 'America/Los_Angeles')::date $$;

-- The addresses of the list that are still of an active user or person of the company, in their order.
create function private.company_addresses(p_addresses text[])
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(address order by position), '{}')
  from unnest(p_addresses) with ordinality as item(address, position)
  where exists (select 1 from valtrim.app_users person where person.is_active and lower(btrim(person.email)) = address)
     or exists (select 1 from valtrim.people person where person.is_active and lower(btrim(person.email)) = address)
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Sending

create function private.dispatch_change_order_invoice_email()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings valtrim.change_order_invoice_email_settings;
  v_local timestamp := now() at time zone 'America/Los_Angeles';
  v_week date := date_trunc('week', v_local)::date;
  v_recipients text[];
  v_content jsonb;
  v_url text;
  v_id bigint;
  v_pass uuid := gen_random_uuid();
begin
  -- A call that never reached the function sent nothing. One cut off while sending may have.
  update valtrim.change_order_invoice_emails
  set status = case when status = 'QUEUED' then 'FAILED' else 'UNCERTAIN' end, finished_at = now(), pass = null,
      error = case when status = 'QUEUED' then 'The email did not start.' else 'The send stopped before it finished.' end
  where status in ('QUEUED', 'SENDING') and created_at < now() - interval '10 minutes';

  select * into v_settings from valtrim.change_order_invoice_email_settings;
  if not coalesce(v_settings.enabled, false)
     or extract(isodow from v_local) <> v_settings.weekday
     or extract(hour from v_local) not between 8 and 16
     or exists (
       select 1 from valtrim.change_order_invoice_emails email
       where email.kind = 'WEEKLY' and email.week = v_week and email.status <> 'FAILED'
     )
     or (select count(*) from valtrim.change_order_invoice_emails email
         where email.kind = 'WEEKLY' and email.week = v_week) >= 3 then
    return null;
  end if;

  v_content := private.change_orders_to_invoice(v_local::date);
  v_recipients := private.company_addresses(v_settings.recipients);
  if (v_content ->> 'count')::integer = 0 or cardinality(v_recipients) = 0 then
    return null;
  end if;

  select scheduler.project_url into v_url from private.customer_service_scheduler scheduler where scheduler.singleton;
  if v_url is null then
    raise warning 'The scheduler has no project address; the weekly Extras / COs email was not called';
    return null;
  end if;

  insert into valtrim.change_order_invoice_emails (kind, week, recipients, order_count, total_amount, status, pass)
  values ('WEEKLY', v_week, v_recipients, (v_content ->> 'count')::integer, (v_content ->> 'total')::numeric, 'QUEUED', v_pass)
  returning id into v_id;

  perform net.http_post(
    url := v_url || '/functions/v1/change-order-invoice-email',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-valtrim-scheduled-call', v_pass),
    body := jsonb_build_object('emailId', v_id),
    timeout_milliseconds := 60000
  );
  return v_id;
end;
$$;

-- The function shows the pass of the call. It works once, for 3 minutes. Null: there is nothing to send.
create function valtrim.begin_change_order_invoice_email(p_email_id bigint, p_pass uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recipients text[];
begin
  update valtrim.change_order_invoice_emails email
  set status = 'SENDING', pass = null
  where email.id = p_email_id and email.pass = p_pass and email.status = 'QUEUED'
    and email.created_at > now() - interval '3 minutes'
  returning email.recipients into v_recipients;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'emailId', p_email_id, 'recipients', v_recipients,
    'content', private.change_orders_to_invoice(private.california_today())
  );
end;
$$;

create function private.require_change_order_invoice_email_admin()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can manage this email.' using errcode = '42501';
  end if;
end;
$$;

-- A copy to the Admin who asks for it, whatever the switch says.
create function valtrim.begin_change_order_invoice_email_test()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_content jsonb;
  v_id bigint;
begin
  perform private.require_change_order_invoice_email_admin();
  select lower(btrim(email)) into v_email from valtrim.app_users where id = (select auth.uid());
  if coalesce(v_email, '') = '' then
    raise exception 'Your user has no email address for the test copy.' using errcode = '22023';
  end if;
  v_content := private.change_orders_to_invoice(private.california_today());
  insert into valtrim.change_order_invoice_emails (kind, week, recipients, order_count, total_amount, status, requested_by)
  values (
    'TEST', date_trunc('week', private.california_today())::date, array[v_email], (v_content ->> 'count')::integer,
    (v_content ->> 'total')::numeric, 'SENDING', (select auth.uid())
  )
  returning id into v_id;
  return jsonb_build_object('emailId', v_id, 'recipients', array[v_email], 'content', v_content);
end;
$$;

create function valtrim.finish_change_order_invoice_email(
  p_email_id bigint, p_status text, p_subject text, p_error text default null, p_provider_id text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_status is null or p_status not in ('SENT', 'FAILED', 'UNCERTAIN') then
    raise exception 'An email ends as SENT, FAILED or UNCERTAIN.' using errcode = '22023';
  end if;
  update valtrim.change_order_invoice_emails
  set status = p_status, finished_at = now(), subject = left(p_subject, 300), error = left(p_error, 500),
      provider_id = left(p_provider_id, 200)
  where id = p_email_id and status = 'SENDING';
  if not found then
    raise exception 'That email is not being sent any more.' using errcode = 'P0002';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What the dialog reads and an Admin decides

create function valtrim.change_order_invoice_email_preview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_change_order_invoice_email_admin();
  return private.change_orders_to_invoice(private.california_today());
end;
$$;

create function valtrim.change_order_invoice_email_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_change_order_invoice_email_admin();
  return (
    select jsonb_build_object(
      'enabled', setting.enabled, 'recipients', setting.recipients, 'weekday', setting.weekday,
      'emails', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', email.id, 'kind', email.kind, 'recipients', email.recipients, 'subject', email.subject,
          'status', email.status, 'error', email.error, 'createdAt', email.created_at
        ) order by email.id desc)
        from (select * from valtrim.change_order_invoice_emails order by id desc limit 10) email
      ), '[]')
    )
    from valtrim.change_order_invoice_email_settings setting
  );
end;
$$;

create function valtrim.set_change_order_invoice_email(p_enabled boolean, p_recipients text[], p_weekday integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clean text[];
  v_outside text;
begin
  perform private.require_change_order_invoice_email_admin();
  select coalesce(array_agg(address order by first_position), '{}') into v_clean
  from (
    select lower(btrim(value)) as address, min(position) as first_position
    from unnest(p_recipients) with ordinality as item(value, position)
    where btrim(coalesce(value, '')) <> ''
    group by 1
  ) addresses;
  select string_agg(address, ', ') into v_outside
  from unnest(v_clean) as address where not address = any (private.company_addresses(v_clean));
  if v_outside is not null then
    raise exception 'Not an active user or person of the company: %.', v_outside using errcode = '22023';
  end if;
  if cardinality(v_clean) > 10 then
    raise exception 'At most 10 recipients.' using errcode = '22023';
  end if;
  if coalesce(p_enabled, false) and cardinality(v_clean) = 0 then
    raise exception 'Add who receives the email first.' using errcode = '22023';
  end if;
  if p_weekday is null or p_weekday not between 1 and 5 then
    raise exception 'Choose a day from Monday to Friday.' using errcode = '22023';
  end if;
  update valtrim.change_order_invoice_email_settings
  set enabled = coalesce(p_enabled, false), recipients = v_clean, weekday = p_weekday,
      updated_by = (select auth.uid()), updated_at = now()
  where id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Grants and schedule

revoke all on function
  private.change_orders_to_invoice(date), private.california_today(), private.company_addresses(text[]),
  private.dispatch_change_order_invoice_email(), private.require_change_order_invoice_email_admin(),
  valtrim.begin_change_order_invoice_email(bigint, uuid), valtrim.begin_change_order_invoice_email_test(),
  valtrim.finish_change_order_invoice_email(bigint, text, text, text, text),
  valtrim.change_order_invoice_email_preview(), valtrim.change_order_invoice_email_settings(),
  valtrim.set_change_order_invoice_email(boolean, text[], integer)
from public, anon, authenticated;

grant execute on function
  valtrim.begin_change_order_invoice_email(bigint, uuid),
  valtrim.finish_change_order_invoice_email(bigint, text, text, text, text)
to service_role;
grant execute on function
  valtrim.begin_change_order_invoice_email_test(), valtrim.change_order_invoice_email_preview(),
  valtrim.change_order_invoice_email_settings(), valtrim.set_change_order_invoice_email(boolean, text[], integer)
to authenticated;

select cron.schedule(
  'change-order-invoice-email', '5 * * * *', 'select private.dispatch_change_order_invoice_email()'
);

commit;

notify pgrst, 'reload schema';
