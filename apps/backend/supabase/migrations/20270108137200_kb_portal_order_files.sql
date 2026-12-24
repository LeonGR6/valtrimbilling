-- The PDF of each KB Home order, what it says of the house, and what can be filled in Valtrim with it.
--
-- The list of orders only gives the total of the Options; the PDF of the order has one line per Option, and the Plan,
-- Elevation and address of the house. The Edge Function kb-portal-file downloads it (it never presses anything that
-- confirms or changes an order), checks that it names that order, Lot and amount, reads it without AI and saves it here.
--
--   kb_portal_order_files  every version of the PDF of an order; the newest one counts, none is deleted
--   kb_portal_file_runs    each time PDFs were downloaded: one at a time per division, one sign-in each
--   bucket kb-portal-orders  the files, private: Admins and the roles that invoice open them, only the function writes
--
-- Automatic downloads are OFF until an Admin turns them on, and then only the order that carries the Options of each Lot
-- that is in Valtrim. They use the Vault secrets of the reads: the address of the function is the same with
-- kb-portal-file at the end.
--
-- Nothing is changed in a Lot by itself: an Admin fills the address and the Elevation, and only where they are empty.
-- Plans, Options and prices are only compared.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------------------------------------------
-- Tables

alter table valtrim.kb_portal_settings add column scheduled_files_enabled boolean not null default false;

alter table valtrim.kb_portal_orders
  add column file_tries integer not null default 0,
  add column file_tried_at timestamptz,
  add column file_error_code text,
  add column file_error text;
comment on column valtrim.kb_portal_orders.file_tries is 'Times in a row the PDF could not be downloaded; 0 once it is saved.';

create table valtrim.kb_portal_file_runs (
  id bigint generated always as identity primary key,
  division text not null references valtrim.kb_portal_divisions (code),
  trigger text not null check (trigger in ('MANUAL', 'SCHEDULED')),
  status text not null default 'RUNNING' check (status in ('RUNNING', 'SUCCESS', 'FAILED')),
  order_numbers text[] not null,
  saved integer not null default 0,
  failed integer not null default 0,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  started_by uuid references valtrim.app_users (id) on delete set null,
  error_code text,
  error text,
  check ((status = 'RUNNING') = (finished_at is null))
);
create unique index kb_portal_file_runs_one_running on valtrim.kb_portal_file_runs (division) where status = 'RUNNING';
create index kb_portal_file_runs_division on valtrim.kb_portal_file_runs (division, id desc);

create table valtrim.kb_portal_order_files (
  id bigint generated always as identity primary key,
  order_number text not null references valtrim.kb_portal_orders (order_number),
  run_id bigint references valtrim.kb_portal_file_runs (id),
  storage_path text not null unique check (storage_path ~ '^[0-9]{4}/[0-9]+/[0-9a-f-]{36}[.]pdf$'),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint not null check (size_bytes between 1 and 10485760),
  page_count integer not null check (page_count > 0),
  -- READ: what it says can be used. REVIEW: it could not be read well. VIEW: not a Work Order, only to look at.
  status text not null check (status in ('READ', 'REVIEW', 'VIEW')),
  -- What _shared/kbOrderPdf.ts read: amounts in cents.
  content jsonb,
  problems text[] not null default '{}',
  fetched_at timestamptz not null default now(),
  -- The last time KB Home gave this very PDF.
  checked_at timestamptz not null default now(),
  check (status <> 'READ' or content is not null)
);
create index kb_portal_order_files_order on valtrim.kb_portal_order_files (order_number, id desc);
create index kb_portal_order_files_run on valtrim.kb_portal_order_files (run_id);

alter table valtrim.kb_portal_file_runs enable row level security;
alter table valtrim.kb_portal_order_files enable row level security;
revoke all on table valtrim.kb_portal_file_runs, valtrim.kb_portal_order_files from public, anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kb-portal-orders', 'kb-portal-orders', false, 10485760, array['application/pdf']::text[])
on conflict (id) do update
set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy kb_portal_orders_objects_select
on storage.objects for select to authenticated
using (bucket_id = 'kb-portal-orders' and (select private.has_app_role('ADMIN', 'ACCOUNTING', 'DRAW_INVOICE')));

-- ---------------------------------------------------------------------------------------------------------
-- The PDF of an order

create function private.kb_portal_last_file(p_order_number text)
returns valtrim.kb_portal_order_files
language sql
stable
security definer
set search_path = ''
as $$
  select file from valtrim.kb_portal_order_files file where file.order_number = p_order_number order by file.id desc limit 1
$$;

-- Whether KB Home changed the order after its PDF was last seen: then the PDF is an old version.
create function private.kb_portal_file_outdated(p_order valtrim.kb_portal_orders, p_file valtrim.kb_portal_order_files)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (p_file.status = 'READ' and (p_file.content ->> 'totalCents')::numeric / 100 <> p_order.amount)
    or exists (
      select 1 from valtrim.kb_portal_order_changes change
      where change.order_number = p_order.order_number and change.changed_at > p_file.checked_at
        and (change.kind = 'BACK' or change.fields ?| array['amount', 'description', 'lot', 'type', 'dateSent'])
    )
$$;

create function private.kb_portal_file_state(p_order valtrim.kb_portal_orders)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', file.id, 'path', file.storage_path, 'status', file.status, 'fetchedAt', file.fetched_at,
    'outdated', case when file.id is not null then private.kb_portal_file_outdated(p_order, file) end,
    'error', p_order.file_error
  )
  from (select 1) one
  left join lateral (select f.* from private.kb_portal_last_file(p_order.order_number) f where f.id is not null) file on true
$$;

-- The active orders that carry the Options of a Valtrim Lot, with their PDF.
create function private.kb_portal_option_orders(p_division text default null, p_community_id text default null, p_lot_key text default null)
returns table (order_row valtrim.kb_portal_orders, lot_id bigint, job_id bigint, file valtrim.kb_portal_order_files, usable boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select o, lot.id, c.job_id, last.file,
    coalesce((last.file).status = 'READ' and not private.kb_portal_file_outdated(o, last.file), false)
  from valtrim.kb_portal_orders o
  join valtrim.kb_portal_communities c on c.division = o.division and c.community_id = o.community_id
  join valtrim.jobs job on job.id = c.job_id
  join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id
  join private.kb_portal_draws() draw on draw.division = o.division and draw.pay_sequence = o.pay_sequence
    and draw.draw_number = setup.options_billing_draw_number
  join lateral (
    -- A repeated Lot number is left out: no order says which one it is for.
    select min(l.id) as id from valtrim.lots l
    where l.job_id = c.job_id and not l.is_utility_building and private.spconnect_lot_key(l.lot_number) = o.lot_key
    having count(*) = 1
  ) lot on true
  cross join lateral (select private.kb_portal_last_file(o.order_number) as file) last
  where o.type = 'Work Order' and o.gone_at is null
    and (p_division is null or o.division = p_division)
    and (p_community_id is null or o.community_id = p_community_id)
    and (p_lot_key is null or o.lot_key = p_lot_key)
$$;

-- The PDFs worth downloading: the ones of the Options that are missing or old, except those that failed three times.
create function private.kb_portal_files_wanted(p_division text)
returns table (order_number text, community_id text, type text)
language sql
stable
security definer
set search_path = ''
as $$
  select (found.order_row).order_number, (found.order_row).community_id, (found.order_row).type
  from private.kb_portal_option_orders(p_division) found
  where (
      (found.file).id is null
      or private.kb_portal_file_outdated(found.order_row, found.file)
    )
    and (
      (found.order_row).file_tries < 3
      or exists (
        select 1 from valtrim.kb_portal_order_changes change
        where change.order_number = (found.order_row).order_number and change.changed_at > (found.order_row).file_tried_at
      )
    )
  order by (found.order_row).file_tried_at nulls first, (found.order_row).date_sent desc nulls last, (found.order_row).order_number
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What the PDF says against the Lot

-- KB Home against Valtrim, Option by Option (amounts in dollars):
--   SAME · DIFFERENT (another amount) · ONLY_KB · ONLY_VALTRIM · NO_PRICE (Valtrim has none) · FREE (one side, for $0)
--   IN_BASE (KB Home has no such Option, but its base is higher by just what those Options cost in Valtrim)
create function private.kb_portal_compare_options(p_lot_id bigint, p_options jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with kb as (
    select upper(btrim(item ->> 'code')) as code, max(item ->> 'name') as name,
      sum((item ->> 'amountCents')::numeric) / 100 as amount, sum((item ->> 'quantity')::numeric) as quantity
    from jsonb_array_elements(p_options) item group by 1
  ),
  ours as (
    select upper(btrim(plan_option.code)) as code, max(plan_option.name) as name,
      sum(price.price * lot_option.quantity) as amount, sum(lot_option.quantity) as quantity, bool_or(price.id is null) as unpriced
    from valtrim.lot_options lot_option
    join valtrim.plan_options plan_option on plan_option.id = lot_option.option_id
    left join valtrim.option_prices price on price.id = lot_option.option_price_id
    where lot_option.lot_id = p_lot_id group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'code', coalesce(kb.code, ours.code), 'name', coalesce(kb.name, ours.name),
    'kb', kb.amount, 'kbQuantity', kb.quantity, 'valtrim', ours.amount, 'valtrimQuantity', ours.quantity,
    'state', case
      when ours.code is null then case when kb.amount = 0 then 'FREE' else 'ONLY_KB' end
      when ours.unpriced then 'NO_PRICE'
      when kb.code is null then case when ours.amount = 0 then 'FREE' else 'ONLY_VALTRIM' end
      -- KB Home rounds to the dollar.
      when abs(kb.amount - ours.amount) <= 1 then 'SAME'
      else 'DIFFERENT'
    end
  ) order by coalesce(kb.code, ours.code)), '[]')
  from kb full join ours on ours.code = kb.code
$$;

-- What the PDFs of one Lot say, or null when it has no order with Options. `state`:
--   READY    every order with its Options was read, so they are compared
--   PENDING  some PDF is missing, old or could not be read: `missing` says which orders
create function private.kb_portal_lot_pdf(p_division text, p_community_id text, p_lot_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lot valtrim.lots;
  v_plan text;
  v_plan_code text;
  v_plan_elevation text;
  v_content jsonb;
  v_options jsonb;
  v_base numeric;
  v_our_base numeric;
  v_alone numeric;
  v_missing jsonb;
  v_lot_id bigint;
  v_read_at timestamptz;
  v_kb_numbers text[];
  v_our_numbers text[];
  v_elevation text;
  v_address text;
begin
  select min(found.lot_id),
    coalesce(jsonb_agg((found.order_row).order_number order by (found.order_row).order_number) filter (where not found.usable), '[]'),
    -- The house is the one of the newest PDF; the money is the sum of all of them.
    (array_agg((found.file).content order by (found.file).id desc) filter (where found.usable))[1],
    sum(((found.file).content ->> 'baseCents')::numeric) filter (where found.usable) / 100,
    min((found.file).checked_at) filter (where found.usable)
  into v_lot_id, v_missing, v_content, v_base, v_read_at
  from private.kb_portal_option_orders(p_division, p_community_id, p_lot_key) found;
  if v_lot_id is null then
    return null;
  end if;
  if v_content is null then
    return jsonb_build_object('state', 'PENDING', 'missing', v_missing);
  end if;

  select coalesce(jsonb_agg(item), '[]') into v_options
  from private.kb_portal_option_orders(p_division, p_community_id, p_lot_key) found
  cross join lateral jsonb_array_elements((found.file).content -> 'options') item
  where found.usable;

  -- What the Draw is without the Options.
  select (draw ->> 'expected')::numeric - ours.options_amount into v_our_base
  from private.kb_portal_lots(p_division, p_community_id, p_lot_key) ours
  cross join lateral jsonb_array_elements(ours.draws) draw
  where (draw ->> 'options')::boolean limit 1;
  if v_missing = '[]' then
    v_options := private.kb_portal_compare_options(v_lot_id, v_options);
    select sum((item ->> 'valtrim')::numeric) into v_alone from jsonb_array_elements(v_options) item where item ->> 'state' = 'ONLY_VALTRIM';
    if v_alone > 1 and abs(v_base - v_our_base - v_alone) <= 1.5 then
      select jsonb_agg(case when item ->> 'state' = 'ONLY_VALTRIM' then item || '{"state": "IN_BASE"}' else item end order by position)
      into v_options from jsonb_array_elements(v_options) with ordinality as list(item, position);
      v_our_base := v_our_base + v_alone;
    end if;
  end if;

  select * into v_lot from valtrim.lots where id = v_lot_id;
  select plan.name, plan.code into v_plan, v_plan_code from valtrim.plans plan where plan.id = v_lot.plan_id;
  -- "150.2140-D" and "1719-224 Elev B" already say the elevation; "1923" and "3A1-1" do not.
  v_plan_elevation := coalesce(
    substring(upper(v_plan) from '(?:[-. ]|ELEV\.? ?|ELEVATION )([A-Z])$'), substring(upper(v_plan_code) from '(?:[-. ]|ELEV\.? ?)([A-Z])$')
  );
  v_elevation := v_content ->> 'elevation';
  v_address := v_content ->> 'address';
  -- The model is a number both write in their own way: "2140-150" and "150.2140-D". The shorter number is the series,
  -- which many models share.
  select array_agg(m[1] order by length(m[1]) desc, at) into v_kb_numbers from regexp_matches(coalesce(v_content ->> 'plan', ''), '(\d{3,})', 'g') with ordinality as found(m, at);
  select array_agg(m[1]) into v_our_numbers from regexp_matches(concat_ws(' ', v_plan, v_plan_code), '(\d{3,})', 'g') m;

  return jsonb_build_object(
    'state', case when v_missing = '[]' then 'READY' else 'PENDING' end,
    'missing', v_missing,
    'readAt', v_read_at,
    'lotId', v_lot.id,
    -- With several orders missing one, the base is not whole either.
    'base', case when v_missing = '[]' then jsonb_build_object('kb', v_base, 'valtrim', v_our_base, 'state', case
      when v_our_base is null then 'UNKNOWN' when abs(v_base - v_our_base) <= 1 then 'SAME' else 'DIFFERENT' end) end,
    'options', case when v_missing = '[]' then v_options end,
    'plan', jsonb_build_object('kb', v_content ->> 'plan', 'valtrim', v_plan, 'state', case
      when v_kb_numbers is null or v_our_numbers is null then 'UNKNOWN'
      when v_kb_numbers[1] = any (v_our_numbers) then 'SAME'
      else 'DIFFERENT' end),
    -- EMPTY is offered to be filled. A DIFFERENT value of the Lot itself can be changed for the one of KB Home, one by one;
    -- an Elevation that is part of the Plan cannot: then the Plan is what may be wrong (`ofPlan`).
    'elevation', jsonb_build_object('kb', v_elevation, 'valtrim', coalesce(v_lot.elevation, v_plan_elevation),
      'ofPlan', v_lot.elevation is null and v_plan_elevation is not null, 'state', case
      when v_elevation is null then 'NONE'
      when v_lot.elevation is not null then case when v_lot.elevation = v_elevation then 'SAME' else 'DIFFERENT' end
      when v_plan_elevation is not null then case when v_plan_elevation = v_elevation then 'IN_PLAN' else 'DIFFERENT' end
      else 'EMPTY' end),
    'address', jsonb_build_object('kb', v_address, 'valtrim', v_lot.address, 'state', case
      when v_address is null then 'NONE'
      when v_lot.address is null then 'EMPTY'
      when private.spconnect_words(v_lot.address) = private.spconnect_words(v_address) then 'SAME'
      else 'DIFFERENT' end),
    'orientation', v_content ->> 'orientation',
    'colorScheme', v_content ->> 'colorScheme'
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What of the money is not the same, inside the Draw with the Options

-- The base and the Options of a Lot that are not the same, by its PDFs; '[]' when they are, or there is no PDF to say.
create function private.kb_portal_money_differences(p_division text, p_community_id text, p_lot_key text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    case when pdf.data #>> '{base,state}' = 'DIFFERENT' then jsonb_build_array((pdf.data -> 'base') || '{"code": "Base house"}') else '[]' end
    || coalesce((
      select jsonb_agg(item order by position)
      from jsonb_array_elements(case when pdf.data ->> 'state' = 'READY' then pdf.data -> 'options' else '[]' end) with ordinality as list(item, position)
      where item ->> 'state' not in ('SAME', 'FREE', 'IN_BASE')
    ), '[]'), '[]')
  from (select private.kb_portal_lot_pdf(p_division, p_community_id, p_lot_key) as data) pdf
$$;

-- A total can match while its Options do not. Checking such a Lot holds only while the same ones differ.
alter table valtrim.kb_portal_lot_checks add column money_differences jsonb not null default '[]';

-- ---------------------------------------------------------------------------------------------------------
-- The downloads

-- True when the schedule should download PDFs of this division now.
create function private.kb_portal_files_due(p_division text, p_now timestamptz default now())
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c_needs_a_person constant text[] := array['LOGIN_FAILED', 'WRONG_DIVISION', 'NOT_SET_UP', 'PORTAL_CHANGED', 'NOT_ALLOWED'];
  v_read valtrim.kb_portal_runs;
  v_last valtrim.kb_portal_file_runs;
begin
  if not coalesce((select scheduled_reads_enabled and scheduled_files_enabled from valtrim.kb_portal_settings), false)
     or not private.kb_portal_open_now(p_now) then
    return false;
  end if;
  select * into v_read from valtrim.kb_portal_runs run where run.division = p_division order by run.id desc limit 1;
  if v_read.id is null or v_read.status = 'RUNNING' or (v_read.status = 'FAILED' and v_read.error_code = any (c_needs_a_person)) then
    return false;
  end if;
  select * into v_last from valtrim.kb_portal_file_runs run where run.division = p_division order by run.id desc limit 1;
  if v_last.status = 'RUNNING' and v_last.started_at > p_now - interval '10 minutes' then
    return false;
  end if;
  -- After one of these an Admin has to download a PDF by hand first.
  if v_last.status = 'FAILED' and (v_last.error_code = any (c_needs_a_person) or v_last.finished_at > p_now - interval '15 minutes') then
    return false;
  end if;
  return exists (select 1 from private.kb_portal_files_wanted(p_division));
end;
$$;

create function private.dispatch_kb_portal_files()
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
    if not private.kb_portal_files_due(v_division) then
      continue;
    end if;
    if v_url is null then
      select regexp_replace(decrypted_secret, 'kb-portal-read$', 'kb-portal-file') into v_url
      from vault.decrypted_secrets where name = 'kb_portal_read_function_url' and decrypted_secret ~ 'kb-portal-read$';
      select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'kb_portal_read_cron_secret';
      if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
        return 0;
      end if;
    end if;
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

select cron.schedule('kb-portal-file-schedule', '2-59/5 * * * *', 'select private.dispatch_kb_portal_files()');

-- Opens a download: of one order, or (p_order_number null) of the next PDFs of the Options of the division.
create function valtrim.begin_kb_portal_files(p_division text, p_order_number text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- What fits in one call of the function.
  c_part constant integer := 8;
  v_scheduled boolean := coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', '') = 'service_role';
  v_division text := p_division;
  v_orders jsonb;
  v_run_id bigint;
begin
  if not v_scheduled then
    perform private.require_kb_portal_admin();
  end if;
  if p_order_number is not null then
    select o.division, jsonb_build_array(jsonb_build_object('orderNumber', o.order_number, 'communityId', o.community_id, 'type', o.type))
    into v_division, v_orders
    from valtrim.kb_portal_orders o where o.order_number = p_order_number and o.gone_at is null;
    if v_orders is null then
      raise exception 'KB Home no longer lists this order, so its PDF cannot be downloaded.' using errcode = '22023';
    end if;
  else
    if not exists (select 1 from valtrim.kb_portal_divisions where code = p_division) then
      raise exception 'Unknown KB Home division.' using errcode = '22023';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('orderNumber', w.order_number, 'communityId', w.community_id, 'type', w.type) order by w.position), '[]')
    into v_orders
    from (select *, row_number() over () as position from private.kb_portal_files_wanted(p_division) limit c_part) w;
    if v_orders = '[]' then
      return jsonb_build_object('runId', null, 'division', p_division, 'orders', v_orders);
    end if;
  end if;

  update valtrim.kb_portal_file_runs
  set status = 'FAILED', finished_at = now(), error_code = 'TIMED_OUT', error = 'The download stopped before it finished.'
  where division = v_division and status = 'RUNNING' and started_at < now() - interval '10 minutes';
  if exists (
    select 1 from valtrim.kb_portal_runs run
    where run.division = v_division and run.status = 'RUNNING' and run.started_at > now() - interval '10 minutes'
  ) then
    raise exception 'KB Home is being read. Wait for it to finish.' using errcode = '55P03';
  end if;
  begin
    insert into valtrim.kb_portal_file_runs (division, trigger, order_numbers, started_by)
    values (
      v_division, case when v_scheduled then 'SCHEDULED' else 'MANUAL' end,
      (select array_agg(item ->> 'orderNumber') from jsonb_array_elements(v_orders) item),
      case when v_scheduled then null else (select auth.uid()) end
    )
    returning id into v_run_id;
  exception when unique_violation then
    raise exception 'A PDF is already being downloaded. Wait for it to finish.' using errcode = '55P03';
  end;
  return jsonb_build_object(
    'runId', v_run_id, 'division', v_division, 'orders', v_orders,
    'layouts', coalesce((
      select jsonb_agg(jsonb_build_object('columns', layout.columns, 'fields', layout.fields) order by layout.id)
      from valtrim.kb_portal_layouts layout
    ), '[]')
  );
end;
$$;

create function private.open_kb_portal_file_run(p_run_id bigint, p_order_number text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_service();
  if not exists (
    select 1 from valtrim.kb_portal_file_runs run
    where run.id = p_run_id and run.status = 'RUNNING' and p_order_number = any (run.order_numbers)
  ) then
    raise exception 'That download is not open.' using errcode = '22023';
  end if;
end;
$$;

-- Registers a PDF the function already uploaded. Answers { kept }: false when the last one says the very same, and then
-- the function deletes the copy.
create function valtrim.save_kb_portal_file(
  p_run_id bigint, p_order_number text, p_path text, p_sha256 text, p_size bigint, p_pages integer, p_status text,
  p_content jsonb, p_problems text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_last valtrim.kb_portal_order_files;
  v_kept boolean;
begin
  perform private.open_kb_portal_file_run(p_run_id, p_order_number);
  if p_path is null or split_part(p_path, '/', 2) <> p_order_number
     or (p_status = 'READ' and p_content ->> 'orderNumber' is distinct from p_order_number) then
    raise exception 'The PDF is not the one of order %.', p_order_number using errcode = '22023';
  end if;
  select * into v_last from private.kb_portal_last_file(p_order_number);
  -- Each time KB Home writes the file again, so the same order can come with other bytes.
  v_kept := v_last.id is null or not (
    v_last.content_sha256 = p_sha256 or (v_last.status = p_status and p_content is not null and v_last.content = p_content)
  );
  if v_kept then
    insert into valtrim.kb_portal_order_files (
      order_number, run_id, storage_path, content_sha256, size_bytes, page_count, status, content, problems
    ) values (
      p_order_number, p_run_id, p_path, p_sha256, p_size, p_pages, p_status, p_content, coalesce(p_problems, '{}')
    );
  else
    update valtrim.kb_portal_order_files set checked_at = now() where id = v_last.id;
  end if;
  update valtrim.kb_portal_orders
  set file_tries = 0, file_tried_at = now(), file_error_code = null, file_error = null where order_number = p_order_number;
  update valtrim.kb_portal_file_runs set saved = saved + 1 where id = p_run_id;
  return jsonb_build_object('kept', v_kept);
end;
$$;

create function valtrim.fail_kb_portal_file(p_run_id bigint, p_order_number text, p_code text, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.open_kb_portal_file_run(p_run_id, p_order_number);
  update valtrim.kb_portal_orders
  set file_tries = file_tries + 1, file_tried_at = now(), file_error_code = left(p_code, 60), file_error = left(p_error, 500)
  where order_number = p_order_number;
  update valtrim.kb_portal_file_runs set failed = failed + 1 where id = p_run_id;
end;
$$;

create function valtrim.finish_kb_portal_files(p_run_id bigint, p_error_code text default null, p_error text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_service();
  update valtrim.kb_portal_file_runs
  set status = case when p_error_code is null then 'SUCCESS' else 'FAILED' end, finished_at = now(),
      error_code = left(p_error_code, 60), error = left(p_error, 500)
  where id = p_run_id and status = 'RUNNING';
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What the pages read

-- One order with its PDF, for Admins and the roles that invoice. Null when there is no such order.
create function valtrim.kb_portal_order_file(p_order_number text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_order valtrim.kb_portal_orders;
  v_file valtrim.kb_portal_order_files;
begin
  if not (select private.has_app_role('ADMIN', 'ACCOUNTING', 'DRAW_INVOICE')) then
    raise exception 'You do not have permission to open the KB Home orders.' using errcode = '42501';
  end if;
  select * into v_order from valtrim.kb_portal_orders where order_number = p_order_number;
  if not found then
    return null;
  end if;
  select * into v_file from private.kb_portal_last_file(p_order_number);
  return jsonb_build_object(
    'orderNumber', v_order.order_number, 'description', v_order.description, 'type', v_order.type, 'amount', v_order.amount,
    'lotKey', v_order.lot_key, 'dateSent', v_order.date_sent, 'dateViewed', v_order.date_viewed, 'goneAt', v_order.gone_at,
    'community', (select c.name from valtrim.kb_portal_communities c where c.division = v_order.division and c.community_id = v_order.community_id),
    -- Only an Admin asks KB Home for a PDF.
    'canDownload', (select private.has_app_role('ADMIN')) and v_order.gone_at is null,
    'error', v_order.file_error,
    'file', case when v_file.id is not null then jsonb_build_object(
      'id', v_file.id, 'path', v_file.storage_path, 'status', v_file.status, 'problems', to_jsonb(v_file.problems),
      'fetchedAt', v_file.fetched_at, 'checkedAt', v_file.checked_at,
      'outdated', private.kb_portal_file_outdated(v_order, v_file),
      'content', case when v_file.status = 'READ' then v_file.content end
    ) end,
    'older', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'path', f.storage_path, 'fetchedAt', f.fetched_at) order by f.id desc)
      from valtrim.kb_portal_order_files f where f.order_number = p_order_number and f.id <> v_file.id
    ), '[]')
  );
end;
$$;

-- What the PDFs say of every Lot, and how many are still to be downloaded (Admins).
create function valtrim.kb_portal_lot_details()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return jsonb_build_object(
    'automatic', (select scheduled_files_enabled from valtrim.kb_portal_settings),
    'waiting', (
      select jsonb_object_agg(d.code, (select count(*) from private.kb_portal_files_wanted(d.code))) from valtrim.kb_portal_divisions d
    ),
    'problems', coalesce((
      select jsonb_agg(jsonb_build_object('division', d.code, 'name', d.name, 'errorCode', run.error_code, 'error', run.error) order by d.name)
      from valtrim.kb_portal_divisions d
      cross join lateral (select * from valtrim.kb_portal_file_runs r where r.division = d.code order by r.id desc limit 1) run
      where run.status = 'FAILED'
    ), '[]'),
    'lots', coalesce((
      select jsonb_agg(jsonb_build_object(
        'division', lot.division, 'communityId', lot.community_id, 'lotKey', lot.lot_key, 'community', c.name,
        'jobId', c.job_id, 'jobCode', job.code, 'jobCommunity', job.community,
        'orderNumbers', lot.order_numbers, 'saved', lot.saved, 'error', lot.error, 'pdf', private.kb_portal_lot_pdf(lot.division, lot.community_id, lot.lot_key)
      ) order by job.code, lot.lot_key)
      from (
        select (found.order_row).division, (found.order_row).community_id, (found.order_row).lot_key,
          jsonb_agg((found.order_row).order_number order by (found.order_row).order_number) as order_numbers,
          -- The ones whose PDF is here, also when it could not be read well.
          coalesce(jsonb_agg((found.order_row).order_number) filter (where (found.file).id is not null), '[]') as saved,
          max(coalesce((found.order_row).file_error, nullif(array_to_string((found.file).problems, ' '), ''))) filter (where not found.usable) as error
        from private.kb_portal_option_orders() found group by 1, 2, 3
      ) lot
      join valtrim.kb_portal_communities c on c.division = lot.division and c.community_id = lot.community_id
      join valtrim.jobs job on job.id = c.job_id
    ), '[]')
  );
end;
$$;

-- Fills the address and the Elevation of some Lots with what their PDF says. The values are taken from the saved PDF,
-- never from the caller, and only where the Lot has none. p_items: [{ division, communityId, lotKey, address, elevation }]
create function valtrim.fill_kb_portal_lot_details(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item record;
  v_pdf jsonb;
  v_addresses integer := 0;
  v_elevations integer := 0;
  v_skipped integer := 0;
begin
  perform private.require_kb_portal_admin();
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Choose the Lots to fill.' using errcode = '22023';
  end if;
  for v_item in
    select * from jsonb_to_recordset(p_items) as item(division text, "communityId" text, "lotKey" text, address boolean, elevation boolean)
  loop
    v_pdf := private.kb_portal_lot_pdf(v_item.division, v_item."communityId", v_item."lotKey");
    perform 1 from valtrim.lots lot where lot.id = (v_pdf ->> 'lotId')::bigint for update;
    if coalesce(v_item.address, false) then
      if v_pdf #>> '{address,state}' = 'EMPTY' then
        perform valtrim.set_lot_address((v_pdf ->> 'lotId')::bigint, v_pdf #>> '{address,kb}');
        v_addresses := v_addresses + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    end if;
    if coalesce(v_item.elevation, false) then
      if v_pdf #>> '{elevation,state}' = 'EMPTY' then
        update valtrim.lots set elevation = v_pdf #>> '{elevation,kb}' where id = (v_pdf ->> 'lotId')::bigint and elevation is null;
        v_elevations := v_elevations + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('addresses', v_addresses, 'elevations', v_elevations, 'skipped', v_skipped);
end;
$$;

-- Changes the address or the Elevation of one Lot for the one of its PDF, when a person chose it. p_from and p_to are what
-- that person saw: if either is another one by now, nothing is changed.
create function valtrim.use_kb_portal_lot_value(
  p_division text, p_community_id text, p_lot_key text, p_field text, p_from text, p_to text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lot_id bigint;
  v_value jsonb;
begin
  perform private.require_kb_portal_admin();
  if p_field is null or p_field not in ('address', 'elevation') then
    raise exception 'Only the address and the Elevation can be taken from KB Home.' using errcode = '22023';
  end if;
  v_lot_id := (private.kb_portal_lot_pdf(p_division, p_community_id, p_lot_key) ->> 'lotId')::bigint;
  perform 1 from valtrim.lots lot where lot.id = v_lot_id for update;
  v_value := private.kb_portal_lot_pdf(p_division, p_community_id, p_lot_key) -> p_field;
  if v_lot_id is null or v_value ->> 'state' is distinct from 'DIFFERENT' or coalesce((v_value ->> 'ofPlan')::boolean, false)
     or v_value ->> 'valtrim' is distinct from p_from or v_value ->> 'kb' is distinct from p_to then
    raise exception 'This Lot or its KB Home order changed meanwhile. Look at it again.' using errcode = '22023';
  end if;
  if p_field = 'address' then
    perform valtrim.set_lot_address(v_lot_id, p_to);
  else
    update valtrim.lots set elevation = p_to where id = v_lot_id;
  end if;
end;
$$;

create function valtrim.set_kb_portal_files_schedule(p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  update valtrim.kb_portal_settings
  set scheduled_files_enabled = coalesce(p_enabled, false), updated_by = (select auth.uid()), updated_at = now()
  where id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- The pages that were already there also get the PDF

create function pg_temp.patch_function(p_signature regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_definition text := pg_catalog.pg_get_functiondef(p_signature);
begin
  if (length(v_definition) - length(replace(v_definition, p_old, ''))) / length(p_old) <> 1 then
    raise exception 'Cannot patch %: "%" is not there once.', p_signature, left(p_old, 60);
  end if;
  execute replace(v_definition, p_old, p_new);
end;
$$;

-- A read waits for the PDFs, as the PDFs wait for a read: one sign-in of the division at a time.
select pg_temp.patch_function('valtrim.begin_kb_portal_run(text, text, timestamptz)',
  E'  begin\n    insert into valtrim.kb_portal_runs (',
  E'  if exists (\n    select 1 from valtrim.kb_portal_file_runs files\n'
  || E'    where files.division = p_division and files.status = ''RUNNING'' and files.started_at > now() - interval ''10 minutes''\n  ) then\n'
  || E'    raise exception ''PDFs are being downloaded from KB Home. Wait for them to finish.'' using errcode = ''55P03'';\n  end if;\n'
  || E'  begin\n    insert into valtrim.kb_portal_runs (');
-- The list and the Lot of KB Orders: each order says whether its PDF is here.
select pg_temp.patch_function('private.kb_portal_order_json(valtrim.kb_portal_orders)',
  E'    ''firstSeenAt'', p_order.first_seen_at,',
  E'    ''file'', private.kb_portal_file_state(p_order),\n    ''firstSeenAt'', p_order.first_seen_at,');
select pg_temp.patch_function('valtrim.kb_portal_lot(text, text, text)',
  E'  return jsonb_build_object(\n    ''orders'',',
  E'  return jsonb_build_object(\n    ''pdf'', private.kb_portal_lot_pdf(p_division, p_community_id, p_lot_key),\n    ''orders'',');
-- KB vs Valtrim has all of the money: the Lots whose total hides Options that are not the same, too.
select pg_temp.patch_function('valtrim.kb_portal_lot_list()',
  E'''status'', lot.status,', E'''status'', lot.status, ''moneyDifferences'', money.differences,');
select pg_temp.patch_function('valtrim.kb_portal_lot_list()',
  E'    from private.kb_portal_lots() lot\n',
  E'    from private.kb_portal_lots() lot\n    cross join lateral (\n'
  || E'      select case when lot.lot_id is not null then private.kb_portal_money_differences(lot.division, lot.community_id, lot.lot_key) else ''[]'' end as differences\n    ) money\n');
select pg_temp.patch_function('valtrim.kb_portal_lot_list()',
  E'done.difference is not distinct from lot.difference\n',
  E'done.difference is not distinct from lot.difference\n      and (lot.status not in (''MATCHES'', ''WAITING'') or done.money_differences = money.differences)\n');
select pg_temp.patch_function('valtrim.check_kb_portal_lot(text, text, text, boolean, text)',
  'difference, note, checked_by)', 'difference, money_differences, note, checked_by)');
select pg_temp.patch_function('valtrim.check_kb_portal_lot(text, text, text, boolean, text)',
  'v_lot.difference, nullif', 'v_lot.difference, private.kb_portal_money_differences(p_division, p_community_id, p_lot_key), nullif');
select pg_temp.patch_function('valtrim.check_kb_portal_lot(text, text, text, boolean, text)',
  'difference = excluded.difference,', 'difference = excluded.difference, money_differences = excluded.money_differences,');
-- The emails tell them too, once while the same ones differ. A Lot already told by its amount is not told again when its PDF
-- arrives: the next email that has it just says which Option it is.
select pg_temp.patch_function('private.kb_portal_matters()',
  E'  from private.kb_portal_lots() lot\n',
  E'  from private.kb_portal_lots() lot\n  cross join lateral (\n'
  || E'    select case when lot.lot_id is not null then private.kb_portal_money_differences(lot.division, lot.community_id, lot.lot_key) else ''[]'' end as differences\n  ) money\n'
  || E'  cross join lateral (select lot.status in (''MATCHES'', ''WAITING'') and money.differences <> ''[]'' as hidden) only_options\n');
select pg_temp.patch_function('private.kb_portal_matters()',
  E'lot.lot_key, lot.status, coalesce(lot.difference, 0)),',
  E'lot.lot_key,\n      case when hidden then ''OPTIONS'' else lot.status end, case when hidden then md5(money.differences::text) else coalesce(lot.difference, 0)::text end),');
select pg_temp.patch_function('private.kb_portal_matters()',
  E'done.difference is not distinct from lot.difference\n',
  E'done.difference is not distinct from lot.difference\n        and (not hidden or done.money_differences = money.differences)\n');
select pg_temp.patch_function('private.kb_portal_matters()',
  E'''status'', lot.status, ''difference'', lot.difference\n',
  E'''status'', case when hidden then ''OPTIONS'' else lot.status end, ''difference'', lot.difference,\n      ''moneyDifferences'', money.differences\n');
select pg_temp.patch_function('private.kb_portal_matters()',
  E'''SEVERAL_LOTS'', ''NO_PRICE'')\n', E'''SEVERAL_LOTS'', ''NO_PRICE'') or hidden\n');
-- The AI knows what each Option costs KB Home.
select pg_temp.patch_function('valtrim.kb_portal_lot_facts(text, text, text)', 
  E'    ''otherPlanPrices'', coalesce((',
  E'    ''pdf'', private.kb_portal_lot_pdf(p_division, p_community_id, p_lot_key),\n    ''otherPlanPrices'', coalesce((');
-- The notice of a Draw Package: which Option is not right.
select pg_temp.patch_function('valtrim.kb_portal_package_orders(bigint)',
  E'        ''orders'', coalesce(orders.list, ''[]'')',
  E'        ''optionDifferences'', case when lots.places = 1 then coalesce((\n'
  || E'          select jsonb_agg(item) from jsonb_array_elements(private.kb_portal_lot_pdf(lots.division, lots.community_id, lots.lot_key) -> ''options'') item\n'
  || E'          where item ->> ''state'' not in (''SAME'', ''FREE'', ''IN_BASE'')\n'
  || E'        ), ''[]'') else ''[]'' end,\n        ''orders'', coalesce(orders.list, ''[]'')');

-- ---------------------------------------------------------------------------------------------------------
-- Grants

revoke all on function
  private.kb_portal_last_file(text), private.kb_portal_file_outdated(valtrim.kb_portal_orders, valtrim.kb_portal_order_files),
  private.kb_portal_file_state(valtrim.kb_portal_orders), private.kb_portal_option_orders(text, text, text),
  private.kb_portal_files_wanted(text), private.kb_portal_compare_options(bigint, jsonb), private.kb_portal_lot_pdf(text, text, text),
  private.kb_portal_money_differences(text, text, text),
  private.kb_portal_files_due(text, timestamptz), private.dispatch_kb_portal_files(), private.open_kb_portal_file_run(bigint, text),
  valtrim.begin_kb_portal_files(text, text),
  valtrim.save_kb_portal_file(bigint, text, text, text, bigint, integer, text, jsonb, text[]),
  valtrim.fail_kb_portal_file(bigint, text, text, text), valtrim.finish_kb_portal_files(bigint, text, text),
  valtrim.kb_portal_order_file(text), valtrim.kb_portal_lot_details(), valtrim.fill_kb_portal_lot_details(jsonb),
  valtrim.set_kb_portal_files_schedule(boolean), valtrim.use_kb_portal_lot_value(text, text, text, text, text, text)
from public, anon, authenticated;

grant execute on function valtrim.begin_kb_portal_files(text, text) to authenticated, service_role;
grant execute on function valtrim.save_kb_portal_file(bigint, text, text, text, bigint, integer, text, jsonb, text[]) to service_role;
grant execute on function valtrim.fail_kb_portal_file(bigint, text, text, text) to service_role;
grant execute on function valtrim.finish_kb_portal_files(bigint, text, text) to service_role;
grant execute on function valtrim.kb_portal_order_file(text) to authenticated;
grant execute on function valtrim.kb_portal_lot_details() to authenticated;
grant execute on function valtrim.fill_kb_portal_lot_details(jsonb) to authenticated;
grant execute on function valtrim.set_kb_portal_files_schedule(boolean) to authenticated;
grant execute on function valtrim.use_kb_portal_lot_value(text, text, text, text, text, text) to authenticated;

notify pgrst, 'reload schema';

commit;
