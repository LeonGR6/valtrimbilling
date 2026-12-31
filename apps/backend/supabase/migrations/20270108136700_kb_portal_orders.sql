-- KB Orders: the orders of the KB Home trade partner portal, kept in Valtrim and compared with each Lot.
--
-- The portal has no API. The kb-portal-read Edge Function signs in, reads the lists of orders (READ ONLY: see
-- functions/_shared/kbPortal.ts) and saves them here. Nothing here bills, or changes a Job, Lot, price or
-- Package: it only stores what KB Home shows and says where it differs from Valtrim.
--
--   kb_portal_divisions     one KB Home account (each division has its own sign-in) -> Valtrim Builder
--   kb_portal_draw_rules    which Draw each "Pay Seq" of a division is
--   kb_portal_communities   the communities of the portal -> Valtrim Job (guessed by name; an Admin can change it)
--   kb_portal_orders        one row per KB order number, as last seen
--   kb_portal_order_changes what changed in an order, and when
--   kb_portal_lot_checks    differences a person already looked at
--   kb_portal_runs          each read, or part of one
--   kb_portal_settings      the switch of the scheduled reads (OFF by default)
--   kb_portal_rules         what an Admin decided once for every case like it (see 20270108136800)
--   kb_portal_page_samples  the list of orders as KB Home showed it, when its columns were not the known ones
--   kb_portal_layouts       another way to read the list, checked against saved orders and approved by an Admin
--
-- How KB Home orders relate to a Lot: no order says "Option". Each Draw is one order for a percentage of the
-- Plan price, and all the Options of the Lot are inside one of them. The percentages, and the Draw that carries
-- the Options, are the ones of the Job's own billing setup, so the comparison follows the setup.
--
-- The first time a community is read its orders are the starting point: they are not marked as new.
-- An order that is no longer in the list is marked GONE, never deleted.
--
-- Schedule: every 5 minutes pg_cron asks private.kb_portal_schedule_due(). On business days, 7 AM to 6 PM
-- California time, communities with a Valtrim Job are read every hour and the others once a day, in parts.
-- A refused sign-in or a changed page stops the schedule of that division until an Admin reads it by hand, so
-- the account is never locked by trying again. The function's URL and secret are in Vault, under these names
-- (the same secret is the function's KB_PORTAL_CRON_SECRET); without them nothing is called:
--
--      kb_portal_read_function_url   https://<project-ref>.supabase.co/functions/v1/kb-portal-read
--      kb_portal_read_cron_secret    a long random string
--
-- Trust boundary: every table is closed (RLS on, no grants). Admins read and decide through the functions
-- below; only the service role (the Edge Function) saves what was read.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- ---------------------------------------------------------------------------------------------------------
-- Tables

create table valtrim.kb_portal_settings (
  id boolean primary key default true check (id),
  scheduled_reads_enabled boolean not null default false,
  updated_by uuid references valtrim.app_users (id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into valtrim.kb_portal_settings default values;

create table valtrim.kb_portal_divisions (
  code text primary key check (code ~ '^[0-9]{4}$'),
  name text not null,
  builder_id bigint references valtrim.builders (id) on delete set null
);
insert into valtrim.kb_portal_divisions (code, name, builder_id)
select division.code, division.name, (select min(b.id) from valtrim.builders b where upper(btrim(b.name)) = division.builder)
from (values
  ('3020', 'Los Angeles-Ventura', 'KB HOMES LOS ANGELES'),
  ('3022', 'Inland Empire', 'KB HOMES INLAND EMPIRE')
) as division(code, name, builder);

create table valtrim.kb_portal_draw_rules (
  division text not null references valtrim.kb_portal_divisions (code),
  pay_sequence text not null check (pay_sequence ~ '^[0-9]+$'),
  draw_number integer not null check (draw_number between 1 and 20),
  description text not null,
  primary key (division, pay_sequence)
);
insert into valtrim.kb_portal_draw_rules (division, pay_sequence, draw_number, description) values
  ('3020', '330', 1, 'Trim Carpentry Material'),
  ('3020', '700', 2, 'Trim Carpentry Labor Draw 1'),
  ('3020', '780', 3, 'Trim Carpentry Labor Draw 2'),
  ('3022', '300', 1, 'Trim Carpentry Labor Draw 1'),
  ('3022', '500', 2, 'Trim Carpentry Labor Draw 2'),
  ('3022', '880', 3, 'Trim Carpentry Labor Draw 3');

create table valtrim.kb_portal_runs (
  id bigint generated always as identity primary key,
  division text not null references valtrim.kb_portal_divisions (code),
  -- null = the communities that are due; set = only this one, asked for by hand.
  community_id text,
  trigger text not null check (trigger in ('MANUAL', 'SCHEDULED')),
  status text not null default 'RUNNING' check (status in ('RUNNING', 'SUCCESS', 'FAILED')),
  -- A read by hand covers every community not tried since this moment, over as many parts as it needs.
  read_since timestamptz not null default now(),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  started_by uuid references valtrim.app_users (id) on delete set null,
  communities_read integer not null default 0,
  communities_failed integer not null default 0,
  communities_left integer not null default 0,
  orders_read integer not null default 0,
  orders_new integer not null default 0,
  orders_changed integer not null default 0,
  orders_gone integer not null default 0,
  error_code text,
  error text,
  check ((status = 'RUNNING') = (finished_at is null))
);
create unique index kb_portal_runs_one_running on valtrim.kb_portal_runs (division) where status = 'RUNNING';
create index kb_portal_runs_division on valtrim.kb_portal_runs (division, id desc);

create table valtrim.kb_portal_communities (
  division text not null references valtrim.kb_portal_divisions (code),
  community_id text not null check (community_id ~ '^[0-9]+$'),
  name text not null,
  job_id bigint references valtrim.jobs (id) on delete set null,
  -- null = guessed by the name; set = an Admin chose it (a Job, or none), never guessed again.
  job_chosen_by uuid,
  -- Whether the portal still offers it in its list of communities.
  is_offered boolean not null default true,
  first_read_at timestamptz,
  last_read_at timestamptz,
  last_tried_at timestamptz,
  last_error_code text,
  last_error text,
  created_at timestamptz not null default now(),
  primary key (division, community_id)
);
create index kb_portal_communities_job on valtrim.kb_portal_communities (job_id);

create table valtrim.kb_portal_orders (
  order_number text primary key check (order_number ~ '^[0-9]+$'),
  division text not null,
  community_id text not null,
  lot text not null,
  -- '024' -> '24', the way Valtrim writes a Lot number.
  lot_key text not null,
  tract text not null default '',
  address text not null default '',
  description text not null,
  type text not null,
  amount numeric(14, 2) not null,
  date_sent date,
  date_viewed date,
  current_sequence text not null default '',
  pay_sequence text not null default '',
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  gone_at timestamptz,
  -- What a person has to look at; null when there is nothing, or once reviewed.
  attention text check (attention in ('NEW', 'CHANGED', 'GONE')),
  attention_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references valtrim.app_users (id) on delete set null,
  foreign key (division, community_id) references valtrim.kb_portal_communities (division, community_id)
);
create index kb_portal_orders_lot on valtrim.kb_portal_orders (division, community_id, lot_key);
create index kb_portal_orders_attention on valtrim.kb_portal_orders (attention_at desc) where attention is not null;

create table valtrim.kb_portal_order_changes (
  id bigint generated always as identity primary key,
  order_number text not null references valtrim.kb_portal_orders (order_number),
  run_id bigint references valtrim.kb_portal_runs (id),
  kind text not null check (kind in ('CHANGED', 'GONE', 'BACK')),
  -- { "amount": { "from": 100.00, "to": 120.00 } }
  fields jsonb not null default '{}',
  changed_at timestamptz not null default now()
);
create index kb_portal_order_changes_order on valtrim.kb_portal_order_changes (order_number, id desc);

create table valtrim.kb_portal_lot_checks (
  division text not null,
  community_id text not null,
  lot_key text not null,
  -- The check holds only while the Lot shows the same status and the same difference.
  status text not null,
  difference numeric(14, 2),
  note text check (char_length(note) <= 2000),
  checked_by uuid references valtrim.app_users (id) on delete set null,
  checked_at timestamptz not null default now(),
  primary key (division, community_id, lot_key),
  foreign key (division, community_id) references valtrim.kb_portal_communities (division, community_id)
);

-- A rule is applied when the page is read, never written into an order or a Lot: stopping it brings back everything
-- it took care of. Its shape is the one private.kb_portal_rule() gives (20270108136800); the kinds are
--   ACCEPT_DIFFERENCE  a difference this small does not have to be looked into
--   NO_REVIEW          orders like these do not have to be reviewed; a changed amount always does
--   DRAW               which Draw a "Pay Seq" is
--   NOTE               words to show next to the orders to review that fit
create table valtrim.kb_portal_rules (
  id bigint generated always as identity primary key,
  -- What the Admin asked for, in their own words.
  instruction text not null check (char_length(instruction) between 1 and 1000),
  rule jsonb not null check (rule ->> 'kind' in ('ACCEPT_DIFFERENCE', 'NO_REVIEW', 'DRAW', 'NOTE')),
  created_by uuid references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  stopped_by uuid references valtrim.app_users (id) on delete set null,
  stopped_at timestamptz
);
create unique index kb_portal_rules_one_active on valtrim.kb_portal_rules (md5(rule::text)) where stopped_at is null;
create unique index kb_portal_rules_one_draw on valtrim.kb_portal_rules ((rule ->> 'division'), (rule ->> 'paySequence'))
  where stopped_at is null and rule ->> 'kind' = 'DRAW';

create table valtrim.kb_portal_page_samples (
  id bigint generated always as identity primary key,
  division text not null references valtrim.kb_portal_divisions (code),
  columns text[] not null unique check (cardinality(columns) between 1 and 60),
  -- The text of the first rows: [["", "Sample Oaks - 177", "024", ...], ...]
  rows jsonb not null,
  taken_at timestamptz not null default now()
);

create table valtrim.kb_portal_layouts (
  id bigint generated always as identity primary key,
  sample_id bigint not null references valtrim.kb_portal_page_samples (id),
  columns text[] not null unique,
  -- { "orderNumber": 8, "amount": 6, ... }: the position of each field, from 0.
  fields jsonb not null,
  approved_by uuid references valtrim.app_users (id) on delete set null,
  approved_at timestamptz not null default now()
);

comment on table valtrim.kb_portal_orders is 'Orders of the KB Home trade partner portal, one row per order number, as last seen by the kb-portal-read function.';
comment on column valtrim.kb_portal_orders.gone_at is 'When a complete read of its community no longer showed the order. The row is kept.';

do $closed$
declare
  v_table text;
begin
  foreach v_table in array array[
    'kb_portal_settings', 'kb_portal_divisions', 'kb_portal_draw_rules', 'kb_portal_runs', 'kb_portal_communities',
    'kb_portal_orders', 'kb_portal_order_changes', 'kb_portal_lot_checks', 'kb_portal_rules',
    'kb_portal_page_samples', 'kb_portal_layouts'
  ] loop
    execute format('alter table valtrim.%I enable row level security', v_table);
    execute format('revoke all on table valtrim.%I from public, anon, authenticated', v_table);
  end loop;
end;
$closed$;

-- ---------------------------------------------------------------------------------------------------------
-- Who is calling

create function private.require_kb_portal_admin()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an active administrator can use KB Orders.' using errcode = '42501';
  end if;
end;
$$;

create function private.require_kb_portal_service()
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') <> 'service_role' then
    raise exception 'Only the KB Home reader can save orders.' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What the rules do

create function private.kb_portal_rule_covers(p_rule jsonb, p_division text, p_community_id text, p_lot_key text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_rule ->> 'division' is null or p_rule ->> 'division' = p_division)
    and (p_rule ->> 'communityId' is null or p_rule ->> 'communityId' = p_community_id)
    and (jsonb_array_length(p_rule -> 'lots') = 0 or p_rule -> 'lots' ? p_lot_key)
$$;

create function private.kb_portal_rule_fits(p_rule jsonb, p_order valtrim.kb_portal_orders)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select private.kb_portal_rule_covers(p_rule, p_order.division, p_order.community_id, p_order.lot_key)
    and (jsonb_array_length(p_rule -> 'types') = 0 or p_rule -> 'types' ? p_order.type)
    and (p_rule ->> 'contains' is null or strpos(lower(p_order.description), lower(p_rule ->> 'contains')) > 0)
    and (p_rule ->> 'minAmount' is null or p_order.amount >= (p_rule ->> 'minAmount')::numeric)
    and (p_rule ->> 'maxAmount' is null or p_order.amount <= (p_rule ->> 'maxAmount')::numeric)
$$;

-- Whether a NO_REVIEW rule takes care of what happened to an order. Never of an amount that changed, nor of an
-- order that went away and came back.
create function private.kb_portal_rule_reviews(p_rule jsonb, p_order valtrim.kb_portal_orders)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_rule ->> 'kind' = 'NO_REVIEW'
    and p_order.attention is not null
    and p_rule -> 'events' ? p_order.attention
    and private.kb_portal_rule_fits(p_rule, p_order)
    and (p_order.attention = 'GONE' or not exists (
      select 1 from valtrim.kb_portal_order_changes change
      where change.order_number = p_order.order_number
        and (p_order.reviewed_at is null or change.changed_at > p_order.reviewed_at)
        and (
          change.kind = 'BACK' or change.fields ? 'amount'
          or (p_order.attention = 'CHANGED' and jsonb_array_length(p_rule -> 'onlyFields') > 0 and exists (
            select 1 from jsonb_object_keys(change.fields) as field where not p_rule -> 'onlyFields' ? field
          ))
        )
    ))
$$;

-- The rule that takes care of an order somebody would have to review, or null.
create function private.kb_portal_order_rule(p_order valtrim.kb_portal_orders)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select r.id from valtrim.kb_portal_rules r
  where p_order.attention is not null and r.stopped_at is null and private.kb_portal_rule_reviews(r.rule, p_order)
  order by r.id limit 1
$$;

-- Whether an ACCEPT_DIFFERENCE rule covers a Lot: its total and every one of its Draws are within the amount.
create function private.kb_portal_rule_accepts(
  p_rule jsonb, p_division text, p_community_id text, p_lot_key text, p_status text, p_difference numeric, p_draws jsonb
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_rule ->> 'kind' = 'ACCEPT_DIFFERENCE'
    and p_status = 'DIFFERENT'
    and private.kb_portal_rule_covers(p_rule, p_division, p_community_id, p_lot_key)
    and abs(p_difference) <= (p_rule ->> 'maxDifference')::numeric
    and case p_rule ->> 'direction' when 'KB_LOWER' then p_difference < 0 when 'KB_HIGHER' then p_difference > 0 else true end
    and not exists (
      select 1 from jsonb_array_elements(p_draws) as draw
      where (draw ->> 'orders')::integer > 0
        and abs((draw ->> 'kb')::numeric - (draw ->> 'expected')::numeric) > (p_rule ->> 'maxDifference')::numeric
    )
$$;

-- The Draw of each "Pay Seq": the known ones, and the ones an Admin added with a rule.
create function private.kb_portal_draws()
returns table (division text, pay_sequence text, draw_number integer)
language sql
stable
security definer
set search_path = ''
as $$
  select known.division, known.pay_sequence, known.draw_number from valtrim.kb_portal_draw_rules known
  union all
  select r.rule ->> 'division', r.rule ->> 'paySequence', (r.rule ->> 'drawNumber')::integer
  from valtrim.kb_portal_rules r
  where r.stopped_at is null and r.rule ->> 'kind' = 'DRAW'
    and not exists (
      select 1 from valtrim.kb_portal_draw_rules known
      where known.division = r.rule ->> 'division' and known.pay_sequence = r.rule ->> 'paySequence'
    )
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Community -> Job

-- The only active Job of the division's Builder whose community is in the portal's name. The same three levels
-- as Hyphen (whole words, plurals, one letter apart), so "Somerset 350631 - 124" finds SOMMERSET.
create function private.kb_portal_guess_job(p_division text, p_name text)
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_level integer;
  v_job_ids bigint[];
begin
  for v_level in 1..3 loop
    select array_agg(job.id order by job.id) into v_job_ids
    from valtrim.kb_portal_divisions division
    join valtrim.jobs job on job.builder_id = division.builder_id and job.is_active
    where division.code = p_division
      and btrim(job.community) <> ''
      -- SMITH'S LANDING is "Smiths Landing" in the portal.
      and private.spconnect_community_matches(replace(job.community, '''', ''), replace(p_name, '''', ''), v_level);
    if cardinality(v_job_ids) = 1 then
      return v_job_ids[1];
    elsif cardinality(v_job_ids) > 1 then
      return null;
    end if;
  end loop;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What has to be read

-- The communities a run has to read, the most urgent first.
create function private.kb_portal_due_communities(p_division text, p_trigger text, p_since timestamptz, p_now timestamptz)
returns table (community_id text, name text)
language sql
stable
security definer
set search_path = ''
as $$
  select c.community_id, c.name
  from valtrim.kb_portal_communities c
  where c.division = p_division
    and c.is_offered
    and (
      c.last_tried_at is null
      or (c.job_id is not null and c.last_tried_at < case when p_trigger = 'MANUAL' then p_since else date_trunc('hour', p_now) end)
      -- A person who reads by hand also wants the ones that failed.
      or (p_trigger = 'MANUAL' and c.last_error_code is not null and c.last_tried_at < p_since)
      or c.last_tried_at < (date_trunc('day', p_now at time zone 'America/Los_Angeles')) at time zone 'America/Los_Angeles'
    )
  order by c.job_id is null, c.last_tried_at nulls first, c.community_id
$$;

-- The hours the schedule may use the portal: working days, 7:00 to 18:00 in Los Angeles.
create function private.kb_portal_open_now(p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select extract(isodow from clock.local) <= 5 and not private.is_purchasing_federal_holiday(clock.local::date)
    and clock.local::time >= '07:00' and clock.local::time < '18:00'
  from (select p_now at time zone 'America/Los_Angeles' as local) clock
$$;

-- True when the schedule should read this division now.
create function private.kb_portal_schedule_due(p_division text, p_now timestamptz default now())
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_last valtrim.kb_portal_runs;
begin
  if not coalesce((select scheduled_reads_enabled from valtrim.kb_portal_settings), false) or not private.kb_portal_open_now(p_now) then
    return false;
  end if;

  select * into v_last from valtrim.kb_portal_runs run
  where run.division = p_division order by run.id desc limit 1;
  if v_last.status = 'RUNNING' and v_last.started_at > p_now - interval '10 minutes' then
    return false;
  end if;
  if v_last.status = 'FAILED' then
    -- Trying again would not help, or could lock the account: an Admin has to read it by hand first.
    if v_last.error_code in ('LOGIN_FAILED', 'WRONG_DIVISION', 'NOT_SET_UP', 'PORTAL_CHANGED', 'NOT_ALLOWED') then
      return false;
    end if;
    if v_last.finished_at > p_now - interval '15 minutes' then
      return false;
    end if;
  end if;

  return not exists (select 1 from valtrim.kb_portal_communities c where c.division = p_division)
    or exists (select 1 from private.kb_portal_due_communities(p_division, 'SCHEDULED', p_now, p_now));
end;
$$;

create function private.dispatch_kb_portal_reads()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_division text;
  v_url text;
  v_secret text;
  v_calls integer := 0;
begin
  for v_division in select code from valtrim.kb_portal_divisions order by code loop
    if not private.kb_portal_schedule_due(v_division) then
      continue;
    end if;
    if v_url is null then
      select decrypted_secret into v_url from vault.decrypted_secrets where name = 'kb_portal_read_function_url';
      select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kb_portal_read_cron_secret';
      if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
        return 0;
      end if;
    end if;
    -- The function answers at once and works in the background.
    perform net.http_post(
      url := v_url,
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', v_secret),
      body := jsonb_build_object('division', v_division),
      timeout_milliseconds := 10000
    );
    v_calls := v_calls + 1;
  end loop;
  return v_calls;
end;
$$;

select cron.schedule('kb-portal-read-schedule', '*/5 * * * *', 'select private.dispatch_kb_portal_reads()');

-- ---------------------------------------------------------------------------------------------------------
-- The read, step by step (kb-portal-read)

-- Opens a read. An Admin opens a MANUAL one, the service role a SCHEDULED one. One at a time per division.
create function valtrim.begin_kb_portal_run(p_division text, p_community_id text default null, p_since timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_scheduled boolean := coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') = 'service_role';
  v_run valtrim.kb_portal_runs;
begin
  if not v_scheduled then
    perform private.require_kb_portal_admin();
  end if;
  if not exists (select 1 from valtrim.kb_portal_divisions where code = p_division) then
    raise exception 'Unknown KB Home division.' using errcode = '22023';
  end if;
  if p_community_id is not null and not exists (
    select 1 from valtrim.kb_portal_communities c where c.division = p_division and c.community_id = p_community_id
  ) then
    raise exception 'Unknown KB Home community.' using errcode = '22023';
  end if;

  -- A read that died without closing itself does not block the next one.
  update valtrim.kb_portal_runs
  set status = 'FAILED', finished_at = now(), error_code = 'TIMED_OUT', error = 'The read stopped before it finished.'
  where division = p_division and status = 'RUNNING' and started_at < now() - interval '10 minutes';

  begin
    insert into valtrim.kb_portal_runs (division, community_id, trigger, read_since, started_by)
    values (
      p_division, p_community_id, case when v_scheduled then 'SCHEDULED' else 'MANUAL' end,
      least(coalesce(p_since, now()), now()), case when v_scheduled then null else (select auth.uid()) end
    )
    returning * into v_run;
  exception when unique_violation then
    raise exception 'KB Home is already being read. Wait for it to finish.' using errcode = '55P03';
  end;
  return jsonb_build_object(
    'runId', v_run.id, 'since', v_run.read_since,
    'layouts', coalesce((
      select jsonb_agg(jsonb_build_object('columns', layout.columns, 'fields', layout.fields) order by layout.id)
      from valtrim.kb_portal_layouts layout
    ), '[]')
  );
end;
$$;

-- Saves the list of communities of the portal and answers the ones this run has to read.
create function valtrim.save_kb_portal_communities(p_run_id bigint, p_communities jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run valtrim.kb_portal_runs;
  v_due jsonb;
begin
  perform private.require_kb_portal_service();
  select * into v_run from valtrim.kb_portal_runs where id = p_run_id and status = 'RUNNING';
  if not found then
    raise exception 'That read is not open.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_communities) is distinct from 'array' or jsonb_array_length(p_communities) = 0 then
    raise exception 'The list of communities is empty.' using errcode = '22023';
  end if;

  insert into valtrim.kb_portal_communities as c (division, community_id, name)
  select v_run.division, item.id, btrim(item.name)
  from jsonb_to_recordset(p_communities) as item(id text, name text)
  on conflict (division, community_id) do update set name = excluded.name, is_offered = true;

  update valtrim.kb_portal_communities c
  set is_offered = false
  where c.division = v_run.division and c.is_offered
    and not exists (select 1 from jsonb_to_recordset(p_communities) as item(id text) where item.id = c.community_id);

  -- Communities without a Job are guessed again every time: the Job may have been created since.
  update valtrim.kb_portal_communities c
  set job_id = private.kb_portal_guess_job(c.division, c.name)
  where c.division = v_run.division and c.job_id is null and c.job_chosen_by is null and c.is_offered;

  if v_run.community_id is not null then
    select jsonb_agg(jsonb_build_object('id', c.community_id, 'name', c.name)) into v_due
    from valtrim.kb_portal_communities c
    where c.division = v_run.division and c.community_id = v_run.community_id and c.is_offered;
  else
    select jsonb_agg(jsonb_build_object('id', due.community_id, 'name', due.name) order by due.position) into v_due
    from private.kb_portal_due_communities(v_run.division, v_run.trigger, v_run.read_since, now())
      with ordinality as due(community_id, name, position);
  end if;

  update valtrim.kb_portal_runs set communities_left = coalesce(jsonb_array_length(v_due), 0) where id = v_run.id;
  return coalesce(v_due, '[]'::jsonb);
end;
$$;

-- Saves every order of one community, read completely, and says what is new, changed or gone.
create function valtrim.save_kb_portal_orders(p_run_id bigint, p_community_id text, p_orders jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run valtrim.kb_portal_runs;
  v_community valtrim.kb_portal_communities;
  v_item record;
  v_old valtrim.kb_portal_orders;
  v_fields jsonb;
  v_known integer;
  v_missing integer;
  v_new integer := 0;
  v_changed integer := 0;
  v_gone integer := 0;
begin
  perform private.require_kb_portal_service();
  select * into v_run from valtrim.kb_portal_runs where id = p_run_id and status = 'RUNNING' for update;
  if not found then
    raise exception 'That read is not open.' using errcode = '22023';
  end if;
  select * into v_community from valtrim.kb_portal_communities c
  where c.division = v_run.division and c.community_id = p_community_id for update;
  if not found or jsonb_typeof(p_orders) is distinct from 'array' then
    raise exception 'The orders of the community are not as expected.' using errcode = '22023';
  end if;

  select count(*), count(*) filter (where not exists (
    select 1 from jsonb_array_elements(p_orders) as item where item ->> 'orderNumber' = o.order_number
  )) into v_known, v_missing
  from valtrim.kb_portal_orders o
  where o.division = v_run.division and o.community_id = p_community_id and o.gone_at is null;
  -- Many orders vanishing at once looks more like a bad page than like KB Home cancelling them.
  if v_missing >= 5 and v_missing * 2 > v_known and v_run.community_id is null then
    raise exception '% of % orders are no longer in the KB Home list. Read this community by hand to accept it.', v_missing, v_known
      using errcode = 'P0001', detail = 'TOO_MANY_GONE';
  end if;

  for v_item in
    select item."orderNumber" as order_number, item.lot, coalesce(item.tract, '') as tract, coalesce(item.address, '') as address,
      item.description, item.type, (item."amountCents" / 100.0)::numeric(14, 2) as amount, item."dateSent" as date_sent,
      item."dateViewed" as date_viewed, coalesce(item."currentSequence", '') as current_sequence,
      coalesce(item."paySequence", '') as pay_sequence
    from jsonb_to_recordset(p_orders) as item(
      "orderNumber" text, lot text, tract text, address text, description text, type text, "amountCents" bigint,
      "dateSent" date, "dateViewed" date, "currentSequence" text, "paySequence" text
    )
  loop
    if v_item.amount is null then
      raise exception 'An order came without an amount.' using errcode = '22023';
    end if;
    select * into v_old from valtrim.kb_portal_orders o where o.order_number = v_item.order_number;

    if not found then
      insert into valtrim.kb_portal_orders (
        order_number, division, community_id, lot, lot_key, tract, address, description, type, amount,
        date_sent, date_viewed, current_sequence, pay_sequence, attention, attention_at
      ) values (
        v_item.order_number, v_run.division, p_community_id, v_item.lot, coalesce(private.spconnect_lot_key(v_item.lot), ''),
        v_item.tract, v_item.address, v_item.description, v_item.type, v_item.amount,
        v_item.date_sent, v_item.date_viewed, v_item.current_sequence, v_item.pay_sequence,
        case when v_community.first_read_at is not null then 'NEW' end,
        case when v_community.first_read_at is not null then now() end
      );
      if v_community.first_read_at is not null then
        v_new := v_new + 1;
      end if;
      continue;
    end if;

    if v_old.division <> v_run.division then
      raise exception 'Order % belongs to another division.', v_item.order_number using errcode = '22023';
    end if;

    -- The date KB Home shows as viewed and the current sequence move on their own: they are kept, not reported.
    select coalesce(jsonb_object_agg(field.name, jsonb_build_object('from', field.old, 'to', field.new)), '{}') into v_fields
    from (values
      ('community', to_jsonb(v_old.community_id), to_jsonb(p_community_id)),
      ('lot', to_jsonb(v_old.lot), to_jsonb(v_item.lot)),
      ('address', to_jsonb(v_old.address), to_jsonb(v_item.address)),
      ('description', to_jsonb(v_old.description), to_jsonb(v_item.description)),
      ('type', to_jsonb(v_old.type), to_jsonb(v_item.type)),
      ('amount', to_jsonb(v_old.amount), to_jsonb(v_item.amount)),
      ('dateSent', to_jsonb(v_old.date_sent), to_jsonb(v_item.date_sent)),
      ('paySequence', to_jsonb(v_old.pay_sequence), to_jsonb(v_item.pay_sequence))
    ) as field(name, old, new)
    where field.old is distinct from field.new;

    if v_fields <> '{}' or v_old.gone_at is not null then
      insert into valtrim.kb_portal_order_changes (order_number, run_id, kind, fields)
      values (v_item.order_number, v_run.id, case when v_old.gone_at is not null then 'BACK' else 'CHANGED' end, v_fields);
      v_changed := v_changed + 1;
    end if;

    update valtrim.kb_portal_orders o
    set community_id = p_community_id, lot = v_item.lot, lot_key = coalesce(private.spconnect_lot_key(v_item.lot), ''),
        tract = v_item.tract, address = v_item.address, description = v_item.description, type = v_item.type,
        amount = v_item.amount, date_sent = v_item.date_sent, date_viewed = v_item.date_viewed,
        current_sequence = v_item.current_sequence, pay_sequence = v_item.pay_sequence,
        last_seen_at = now(), gone_at = null,
        -- A new order nobody looked at stays new when it changes.
        attention = case
          when v_fields = '{}' and v_old.gone_at is null then o.attention
          when o.attention = 'NEW' then 'NEW'
          else 'CHANGED' end,
        attention_at = case when v_fields = '{}' and v_old.gone_at is null then o.attention_at else now() end
    where o.order_number = v_item.order_number;
  end loop;

  with gone as (
    update valtrim.kb_portal_orders o
    set gone_at = now(), attention = 'GONE', attention_at = now()
    where o.division = v_run.division and o.community_id = p_community_id and o.gone_at is null
      and not exists (select 1 from jsonb_array_elements(p_orders) as item where item ->> 'orderNumber' = o.order_number)
    returning o.order_number
  )
  insert into valtrim.kb_portal_order_changes (order_number, run_id, kind)
  select order_number, v_run.id, 'GONE' from gone;
  get diagnostics v_gone = row_count;

  update valtrim.kb_portal_communities c
  set first_read_at = coalesce(c.first_read_at, now()), last_read_at = now(), last_tried_at = now(),
      last_error_code = null, last_error = null
  where c.division = v_run.division and c.community_id = p_community_id;

  update valtrim.kb_portal_runs
  set communities_read = communities_read + 1, communities_left = greatest(communities_left - 1, 0),
      orders_read = orders_read + jsonb_array_length(p_orders),
      orders_new = orders_new + v_new, orders_changed = orders_changed + v_changed, orders_gone = orders_gone + v_gone
  where id = v_run.id;

  return jsonb_build_object('new', v_new, 'changed', v_changed, 'gone', v_gone);
end;
$$;

-- One community could not be read: its orders stay as they were, and the page says so.
create function valtrim.fail_kb_portal_community(p_run_id bigint, p_community_id text, p_code text, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_run valtrim.kb_portal_runs;
begin
  perform private.require_kb_portal_service();
  update valtrim.kb_portal_runs
  set communities_failed = communities_failed + 1, communities_left = greatest(communities_left - 1, 0)
  where id = p_run_id and status = 'RUNNING'
  returning * into v_run;
  if not found then
    raise exception 'That read is not open.' using errcode = '22023';
  end if;
  update valtrim.kb_portal_communities c
  set last_tried_at = now(), last_error_code = left(p_code, 60), last_error = left(p_error, 500)
  where c.division = v_run.division and c.community_id = p_community_id;
end;
$$;

-- The list of orders came with columns nobody approved: its headings and first rows are kept, to propose how to
-- read them. One sample per set of headings.
create function valtrim.save_kb_portal_page_sample(p_run_id bigint, p_columns text[], p_rows jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_division text;
begin
  perform private.require_kb_portal_service();
  select run.division into v_division from valtrim.kb_portal_runs run where run.id = p_run_id and run.status = 'RUNNING';
  if not found then
    raise exception 'That read is not open.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 20 or pg_column_size(p_rows) > 100000 then
    raise exception 'The sample of the page is not as expected.' using errcode = '22023';
  end if;
  insert into valtrim.kb_portal_page_samples as sample (division, columns, rows)
  values (v_division, p_columns, p_rows)
  -- The sample with more orders is worth more: there are more to compare with.
  on conflict (columns) do update set taken_at = now(),
    division = case when jsonb_array_length(excluded.rows) >= jsonb_array_length(sample.rows) then excluded.division else sample.division end,
    rows = case when jsonb_array_length(excluded.rows) >= jsonb_array_length(sample.rows) then excluded.rows else sample.rows end;
end;
$$;

create function valtrim.finish_kb_portal_run(p_run_id bigint, p_error_code text default null, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_service();
  update valtrim.kb_portal_runs
  set status = case when p_error_code is null then 'SUCCESS' else 'FAILED' end, finished_at = now(),
      error_code = left(p_error_code, 60), error = left(p_error, 500)
  where id = p_run_id and status = 'RUNNING';
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- KB Home against Valtrim, Lot by Lot

-- One row per Lot of each community with a Job: the Lots with Work Orders, and the Valtrim Lots without any.
--   MATCHES       every Draw arrived for the amount Valtrim expects (KB Home rounds each order to the dollar)
--   DIFFERENT     a Draw that arrived has another amount
--   WAITING       what arrived is right, and some Draw has no order yet
--   NOT_ORDERED   KB Home has no order for the Lot
--   UNKNOWN_ORDER a Work Order with a Pay Seq that is no known Draw
--   NO_LOT        the Lot is not in the Valtrim Job
--   SEVERAL_LOTS  the Job has that Lot number more than once
--   NO_PRICE      Valtrim has no price or billing setup to compare with
create function private.kb_portal_lots(p_division text default null, p_community_id text default null, p_lot_key text default null)
returns table (
  division text, community_id text, community_name text, job_id bigint, job_code text, job_community text,
  lot_key text, lot_id bigint, phase_code text, plan_name text, address text,
  plan_price numeric, options_amount numeric, options_draw integer, expected_total numeric, kb_total numeric,
  difference numeric, draws jsonb, last_sent date, status text
)
language sql
stable
security definer
set search_path = ''
as $$
  with linked as (
    select c.division, c.community_id, c.name, job.id as job_id, job.code, job.community,
      setup.id as setup_id, setup.options_billing_draw_number as options_draw, setup.separate_hardware_price
    from valtrim.kb_portal_communities c
    join valtrim.jobs job on job.id = c.job_id
    left join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id
    where (p_division is null or c.division = p_division) and (p_community_id is null or c.community_id = p_community_id)
  ),
  orders as (
    select o.division, o.community_id, o.lot_key, rule.draw_number, o.amount, o.address, o.date_sent
    from valtrim.kb_portal_orders o
    join linked on linked.division = o.division and linked.community_id = o.community_id
    left join private.kb_portal_draws() rule on rule.division = o.division and rule.pay_sequence = o.pay_sequence
    -- An order of the whole community has no Lot to compare.
    where o.type = 'Work Order' and o.gone_at is null and o.lot_key <> '' and (p_lot_key is null or o.lot_key = p_lot_key)
  ),
  kb_lots as (
    select o.division, o.community_id, o.lot_key, sum(o.amount) as total, max(o.address) as address,
      max(o.date_sent) as last_sent, count(*) filter (where o.draw_number is null) as unknown
    from orders o group by 1, 2, 3
  ),
  valtrim_lots as (
    select lot.id, lot.job_id, private.spconnect_lot_key(lot.lot_number) as lot_key, phase.code as phase_code,
      plan.name as plan_name, lot.address, price.base_price,
      coalesce((
        select sum(option_price.price * lot_option.quantity)
        from valtrim.lot_options lot_option
        join valtrim.option_prices option_price on option_price.id = lot_option.option_price_id
        where lot_option.lot_id = lot.id
      ), 0) as options_amount,
      exists (select 1 from valtrim.lot_options lot_option where lot_option.lot_id = lot.id and lot_option.option_price_id is null) as unpriced,
      count(*) over (partition by lot.job_id, private.spconnect_lot_key(lot.lot_number)) as same_number
    from valtrim.lots lot
    join valtrim.phases phase on phase.id = lot.phase_id
    join valtrim.plans plan on plan.id = lot.plan_id
    left join valtrim.plan_prices price on price.id = lot.plan_price_id
    where not lot.is_utility_building
      and lot.job_id in (select linked.job_id from linked)
      and (p_lot_key is null or private.spconnect_lot_key(lot.lot_number) = p_lot_key)
  ),
  pairs as (
    select linked.*, kb.lot_key, kb.total, kb.address as kb_address, kb.last_sent, kb.unknown,
      lot.id as lot_id, lot.phase_code, lot.plan_name, lot.address as lot_address, lot.base_price, lot.options_amount,
      lot.unpriced, coalesce(several.lots, 0) as lots_found, true as ordered
    from linked
    join kb_lots kb on kb.division = linked.division and kb.community_id = linked.community_id
    left join valtrim_lots lot on lot.job_id = linked.job_id and lot.lot_key = kb.lot_key and lot.same_number = 1
    left join lateral (
      select max(same.same_number) as lots from valtrim_lots same where same.job_id = linked.job_id and same.lot_key = kb.lot_key
    ) several on true
    union all
    -- A Job can be two communities of the portal (houses and models): the Lot is shown in the first one.
    select linked.*, lot.lot_key, null, null, null, 0, lot.id, lot.phase_code, lot.plan_name, lot.address, lot.base_price,
      lot.options_amount, lot.unpriced, lot.same_number, false
    from valtrim_lots lot
    join lateral (
      select * from linked l where l.job_id = lot.job_id order by l.division, l.community_id limit 1
    ) linked on true
    where not exists (
      select 1
      from valtrim.kb_portal_orders o
      join valtrim.kb_portal_communities c on c.division = o.division and c.community_id = o.community_id
      where c.job_id = lot.job_id and o.lot_key = lot.lot_key and o.type = 'Work Order' and o.gone_at is null
    )
  ),
  compared as (
    select pairs.*, per_draw.*
    from pairs
    left join lateral (
      select
        jsonb_agg(jsonb_build_object(
          'draw', draw.draw_number, 'name', draw.name, 'percentage', draw.percentage,
          'expected', amounts.expected, 'kb', kb.amount, 'orders', coalesce(kb.orders, 0),
          'options', draw.draw_number = pairs.options_draw
        ) order by draw.draw_number) as draws,
        sum(amounts.expected) as expected_total,
        count(*) filter (where kb.orders is null) as missing,
        count(*) filter (where abs(kb.amount - amounts.expected) > 1) as wrong
      from valtrim.billing_draws draw
      cross join lateral (
        select round(pairs.base_price * draw.percentage / 100, 2)
          + case when draw.draw_number = pairs.options_draw then pairs.options_amount else 0 end as expected
      ) amounts
      left join lateral (
        select sum(o.amount) as amount, nullif(count(*), 0) as orders
        from orders o
        where o.division = pairs.division and o.community_id = pairs.community_id and o.lot_key = pairs.lot_key
          and o.draw_number = draw.draw_number
      ) kb on true
      where draw.setup_version_id = pairs.setup_id
    ) per_draw on true
  )
  select division, community_id, name, job_id, code, community, lot_key, lot_id, phase_code, plan_name,
    coalesce(nullif(kb_address, ''), lot_address), base_price, options_amount, options_draw, expected_total, total,
    -- Only over the Draws that already have an order: a Draw still to come is not a difference.
    (select round(sum((d ->> 'kb')::numeric - (d ->> 'expected')::numeric), 2) from jsonb_array_elements(draws) d where (d ->> 'orders')::integer > 0),
    draws, last_sent,
    case
      when lots_found > 1 then 'SEVERAL_LOTS'
      when lot_id is null then 'NO_LOT'
      when not ordered then 'NOT_ORDERED'
      when unknown > 0 then 'UNKNOWN_ORDER'
      when base_price is null or unpriced or draws is null or options_draw is null or separate_hardware_price then 'NO_PRICE'
      when wrong > 0 then 'DIFFERENT'
      when missing > 0 then 'WAITING'
      else 'MATCHES'
    end
  from compared
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What the page reads (Admins)

-- The newest sample of a list nobody approved how to read, while there are communities that failed for it (it is
-- saved right after they fail); null when there is none.
create function private.kb_portal_open_sample()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select sample.id
  from valtrim.kb_portal_page_samples sample
  where not exists (select 1 from valtrim.kb_portal_layouts layout where layout.columns = sample.columns)
    and exists (
      select 1 from valtrim.kb_portal_communities c
      where c.is_offered and c.last_error_code = 'PORTAL_CHANGED' and c.last_tried_at <= sample.taken_at
    )
  order by sample.taken_at desc limit 1
$$;

create function valtrim.kb_portal_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return jsonb_build_object(
    'scheduledReads', (select scheduled_reads_enabled from valtrim.kb_portal_settings),
    'toReview', (
      select count(*) from valtrim.kb_portal_orders o where o.attention is not null and private.kb_portal_order_rule(o) is null
    ),
    'changedPage', private.kb_portal_open_sample(),
    'divisions', (
      select jsonb_agg(jsonb_build_object(
        'code', division.code, 'name', division.name, 'builderId', division.builder_id, 'lastRun', run.data
      ) order by division.name)
      from valtrim.kb_portal_divisions division
      left join lateral (
        select jsonb_build_object(
          'id', r.id, 'status', r.status, 'trigger', r.trigger, 'startedAt', r.started_at, 'finishedAt', r.finished_at,
          'since', r.read_since, 'communityId', r.community_id,
          'read', r.communities_read, 'failed', r.communities_failed, 'left', r.communities_left,
          'orders', r.orders_read, 'new', r.orders_new, 'changed', r.orders_changed, 'gone', r.orders_gone,
          'errorCode', r.error_code, 'error', r.error
        ) as data
        from valtrim.kb_portal_runs r where r.division = division.code order by r.id desc limit 1
      ) run on true
    ),
    'communities', coalesce((
      select jsonb_agg(jsonb_build_object(
        'division', c.division, 'id', c.community_id, 'name', c.name, 'offered', c.is_offered,
        'jobId', c.job_id, 'jobCode', job.code, 'jobCommunity', job.community, 'jobChosen', c.job_chosen_by is not null,
        'lastReadAt', c.last_read_at, 'errorCode', c.last_error_code, 'error', c.last_error,
        'orders', orders.total, 'lots', orders.lots, 'toReview', orders.attention
      ) order by c.job_id is null, c.name)
      from valtrim.kb_portal_communities c
      left join valtrim.jobs job on job.id = c.job_id
      cross join lateral (
        select count(*) filter (where o.gone_at is null) as total, count(distinct o.lot_key) filter (where o.gone_at is null) as lots,
          count(*) filter (where o.attention is not null and private.kb_portal_order_rule(o) is null) as attention
        from valtrim.kb_portal_orders o where o.division = c.division and o.community_id = c.community_id
      ) orders
    ), '[]')
  );
end;
$$;

-- One order the way the page shows it.
create function private.kb_portal_order_json(p_order valtrim.kb_portal_orders)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'orderNumber', p_order.order_number, 'division', p_order.division, 'communityId', p_order.community_id,
    'community', c.name, 'lot', p_order.lot, 'lotKey', p_order.lot_key, 'address', p_order.address,
    'description', p_order.description, 'type', p_order.type, 'amount', p_order.amount,
    'dateSent', p_order.date_sent, 'dateViewed', p_order.date_viewed, 'paySequence', p_order.pay_sequence,
    'drawNumber', case when p_order.type = 'Work Order' then rule.draw_number end,
    'jobId', c.job_id, 'jobCode', job.code, 'jobCommunity', job.community,
    'firstSeenAt', p_order.first_seen_at, 'goneAt', p_order.gone_at,
    'attention', p_order.attention, 'attentionAt', p_order.attention_at,
    'reviewedAt', p_order.reviewed_at, 'reviewedBy', reviewer.name,
    -- The instruction that takes care of it, so nobody has to review it.
    'rule', (select r.instruction from valtrim.kb_portal_rules r where r.id = private.kb_portal_order_rule(p_order)),
    'notes', coalesce((
      select jsonb_agg(r.rule ->> 'note' order by r.id) from valtrim.kb_portal_rules r
      where p_order.attention is not null and r.stopped_at is null and r.rule ->> 'kind' = 'NOTE'
        and private.kb_portal_rule_fits(r.rule, p_order)
    ), '[]'),
    'changes', coalesce((
      select jsonb_agg(jsonb_build_object('kind', change.kind, 'fields', change.fields, 'at', change.changed_at) order by change.id desc)
      from valtrim.kb_portal_order_changes change where change.order_number = p_order.order_number
    ), '[]')
  )
  from valtrim.kb_portal_communities c
  left join valtrim.jobs job on job.id = c.job_id
  left join private.kb_portal_draws() rule on rule.division = p_order.division and rule.pay_sequence = p_order.pay_sequence
  left join valtrim.app_users reviewer on reviewer.id = p_order.reviewed_by
  where c.division = p_order.division and c.community_id = p_order.community_id
$$;

-- p_view REVIEW: what nobody has looked at yet. ALL: every order that fits the search. Newest first, 500 at most.
create function valtrim.kb_portal_order_list(p_view text default 'REVIEW', p_search text default null, p_community_id text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_words text[] := regexp_split_to_array(lower(btrim(coalesce(p_search, ''))), '\s+');
begin
  perform private.require_kb_portal_admin();
  if p_view is null or p_view not in ('REVIEW', 'ALL') then
    raise exception 'Unknown view.' using errcode = '22023';
  end if;
  return (
    with found as (
      select o as order_row, coalesce(o.attention_at, o.first_seen_at) as moment, o.date_sent, o.order_number
      from valtrim.kb_portal_orders o
      join valtrim.kb_portal_communities c on c.division = o.division and c.community_id = o.community_id
      left join valtrim.jobs job on job.id = c.job_id
      where (p_view = 'ALL' or (o.attention is not null and private.kb_portal_order_rule(o) is null))
        and (p_community_id is null or o.community_id = p_community_id)
        and not exists (
          select 1 from unnest(v_words) as word
          where strpos(lower(concat_ws(' ', o.order_number, c.name, job.code, job.community, 'lot ' || o.lot_key, o.lot, o.address, o.description, o.type)), word) = 0
        )
    )
    select jsonb_build_object(
      'total', (select count(*) from found),
      'orders', coalesce((
        select jsonb_agg(private.kb_portal_order_json(page.order_row) order by page.position)
        from (
          select found.order_row, row_number() over (
            order by case when p_view = 'REVIEW' then found.moment end desc, found.date_sent desc nulls last, found.order_number desc
          ) as position
          from found
          order by position limit 500
        ) page
      ), '[]')
    )
  );
end;
$$;

create function valtrim.kb_portal_lot_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'division', lot.division, 'communityId', lot.community_id, 'community', lot.community_name,
      'jobId', lot.job_id, 'jobCode', lot.job_code, 'jobCommunity', lot.job_community,
      'lotKey', lot.lot_key, 'lotId', lot.lot_id, 'phase', lot.phase_code,
      'phaseId', (select own.phase_id from valtrim.lots own where own.id = lot.lot_id), 'plan', lot.plan_name, 'address', lot.address,
      'planPrice', lot.plan_price, 'options', lot.options_amount, 'optionsDraw', lot.options_draw,
      'expected', lot.expected_total, 'kb', lot.kb_total, 'difference', lot.difference, 'draws', coalesce(lot.draws, '[]'),
      'lastSent', lot.last_sent, 'status', lot.status,
      'checkedAt', done.checked_at, 'checkedBy', person.name, 'note', done.note,
      'rule', accepted.instruction
    ))
    from private.kb_portal_lots() lot
    left join valtrim.kb_portal_lot_checks done
      on done.division = lot.division and done.community_id = lot.community_id and done.lot_key = lot.lot_key
      and done.status = lot.status and done.difference is not distinct from lot.difference
    left join valtrim.app_users person on person.id = done.checked_by
    left join lateral (
      select r.instruction from valtrim.kb_portal_rules r
      where r.stopped_at is null
        and private.kb_portal_rule_accepts(r.rule, lot.division, lot.community_id, lot.lot_key, lot.status, lot.difference, lot.draws)
      order by r.id limit 1
    ) accepted on true
  ), '[]');
end;
$$;

-- Every order of one Lot, of any type, and the Valtrim Options it is compared with.
create function valtrim.kb_portal_lot(p_division text, p_community_id text, p_lot_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lot_id bigint;
begin
  perform private.require_kb_portal_admin();
  select lot.lot_id into v_lot_id from private.kb_portal_lots(p_division, p_community_id, p_lot_key) lot limit 1;
  return jsonb_build_object(
    'orders', coalesce((
      select jsonb_agg(private.kb_portal_order_json(o) order by o.date_sent, o.order_number)
      from valtrim.kb_portal_orders o
      where o.division = p_division and o.community_id = p_community_id and o.lot_key = p_lot_key
    ), '[]'),
    'options', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', plan_option.code, 'name', plan_option.name, 'quantity', lot_option.quantity, 'price', option_price.price
      ) order by plan_option.code, plan_option.name)
      from valtrim.lot_options lot_option
      join valtrim.plan_options plan_option on plan_option.id = lot_option.option_id
      left join valtrim.option_prices option_price on option_price.id = lot_option.option_price_id
      where lot_option.lot_id = v_lot_id
    ), '[]')
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What an Admin decides

create function valtrim.review_kb_portal_orders(p_order_numbers text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform private.require_kb_portal_admin();
  update valtrim.kb_portal_orders
  set attention = null, reviewed_at = now(), reviewed_by = (select auth.uid())
  where order_number = any (p_order_numbers) and attention is not null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- "I looked at this difference." It comes back by itself when the difference changes.
create function valtrim.check_kb_portal_lot(p_division text, p_community_id text, p_lot_key text, p_checked boolean, p_note text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lot record;
begin
  perform private.require_kb_portal_admin();
  if not coalesce(p_checked, false) then
    delete from valtrim.kb_portal_lot_checks
    where division = p_division and community_id = p_community_id and lot_key = p_lot_key;
    return;
  end if;
  select * into v_lot from private.kb_portal_lots(p_division, p_community_id, p_lot_key) limit 1;
  if not found then
    raise exception 'That Lot is no longer in the comparison.' using errcode = '22023';
  end if;
  insert into valtrim.kb_portal_lot_checks (division, community_id, lot_key, status, difference, note, checked_by)
  values (p_division, p_community_id, p_lot_key, v_lot.status, v_lot.difference, nullif(btrim(p_note), ''), (select auth.uid()))
  on conflict (division, community_id, lot_key) do update
  set status = excluded.status, difference = excluded.difference, note = excluded.note,
      checked_by = excluded.checked_by, checked_at = now();
end;
$$;

-- p_job_id null: the community has no Valtrim Job. Either way it is not guessed again.
create function valtrim.set_kb_portal_community_job(p_division text, p_community_id text, p_job_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  if p_job_id is not null and not exists (
    select 1 from valtrim.jobs job
    join valtrim.kb_portal_divisions division on division.builder_id = job.builder_id
    where job.id = p_job_id and division.code = p_division
  ) then
    raise exception 'Choose a Job of the same KB Home division.' using errcode = '22023';
  end if;
  update valtrim.kb_portal_communities
  set job_id = p_job_id, job_chosen_by = (select auth.uid())
  where division = p_division and community_id = p_community_id;
  if not found then
    raise exception 'Unknown KB Home community.' using errcode = '22023';
  end if;
end;
$$;

create function valtrim.set_kb_portal_schedule(p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  update valtrim.kb_portal_settings
  set scheduled_reads_enabled = coalesce(p_enabled, false), updated_by = (select auth.uid()), updated_at = now()
  where id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Grants

do $grants$
declare
  v_function regprocedure;
begin
  for v_function in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace in ('valtrim'::regnamespace, 'private'::regnamespace) and p.proname like '%kb\_portal%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_function);
  end loop;
end;
$grants$;

grant execute on function valtrim.kb_portal_overview() to authenticated;
grant execute on function valtrim.kb_portal_order_list(text, text, text) to authenticated;
grant execute on function valtrim.kb_portal_lot_list() to authenticated;
grant execute on function valtrim.kb_portal_lot(text, text, text) to authenticated;
grant execute on function valtrim.review_kb_portal_orders(text[]) to authenticated;
grant execute on function valtrim.check_kb_portal_lot(text, text, text, boolean, text) to authenticated;
grant execute on function valtrim.set_kb_portal_community_job(text, text, bigint) to authenticated;
grant execute on function valtrim.set_kb_portal_schedule(boolean) to authenticated;
grant execute on function valtrim.begin_kb_portal_run(text, text, timestamptz) to authenticated, service_role;
grant execute on function valtrim.save_kb_portal_communities(bigint, jsonb) to service_role;
grant execute on function valtrim.save_kb_portal_orders(bigint, text, jsonb) to service_role;
grant execute on function valtrim.fail_kb_portal_community(bigint, text, text, text) to service_role;
grant execute on function valtrim.save_kb_portal_page_sample(bigint, text[], jsonb) to service_role;
grant execute on function valtrim.finish_kb_portal_run(bigint, text, text) to service_role;

commit;
