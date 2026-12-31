-- AR: the checks the Builders send, what each one pays, and what is still missing of every Lot and Phase.
--
-- A check is uploaded (photo, scan or PDF) or typed in. The Edge Function ar-check-read reads it with AI and saves
-- what it says in ar_checks.reading; the page proposes what every printed line pays (an invoice, an Extra / CO, or the
-- Draws and Options of a Lot when there is no invoice) and a person applies it. Nothing is applied by the AI.
--
-- What a Lot is worth is not stored here. valtrim.ar_facts() answers with what was billed (the lines of the Packages),
-- what is still to be billed (the prices of the Lot and the billing setup of the Job), what QuickBooks says was paid,
-- and the checks; the page adds it up (apps/frontend/src/features/ar/utils/arLedger.js).
--
-- The same money can be seen twice, in a check here and as a payment in QuickBooks. So each applied line keeps what
-- QuickBooks already said was paid of that invoice (paid_before), and a check can say it was recorded in QuickBooks
-- before (in_quickbooks). Nothing here is written to QuickBooks.
--
-- An Extra / CO either adds work to what is owed (EXTRA) or pays what was left short in the Draws (DIFFERENCE).
-- A difference can also be removed, with a reason (ar_adjustments); that can be undone.
--
-- Trust boundary: the tables are read by the roles that see accounts receivable (ADMIN, ACCOUNTING, READ_ONLY) and
-- written only by the functions below (ADMIN, ACCOUNTING). Bank account and routing numbers are never saved.

begin;

create function private.can_read_ar()
returns boolean language sql stable security definer set search_path = ''
as $$ select private.has_app_role('ADMIN', 'ACCOUNTING', 'READ_ONLY') $$;

create function private.require_ar_worker()
returns uuid language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'ACCOUNTING')) then
    raise exception 'You do not have permission to work on AR.' using errcode = '42501';
  end if;
  return (select auth.uid());
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Tables

create table valtrim.ar_checks (
  id bigint generated always as identity primary key,
  builder_id bigint references valtrim.builders (id) on delete restrict,
  check_number text check (check_number = btrim(check_number) and char_length(check_number) between 1 and 60),
  check_date date,
  received_on date not null default (now() at time zone 'America/Los_Angeles')::date,
  amount numeric(14, 2) check (amount > 0),
  payer text check (char_length(payer) <= 200),
  notes text check (char_length(notes) <= 1000),
  status text not null default 'DRAFT' check (status in ('DRAFT', 'APPLIED', 'VOIDED')),
  -- The payment was already in QuickBooks when the check was applied here.
  in_quickbooks boolean not null default false,
  read_status text not null default 'NONE' check (read_status in ('NONE', 'READING', 'READ', 'FAILED')),
  read_started_at timestamptz,
  read_error text check (char_length(read_error) <= 500),
  read_model text,
  -- What the AI read: { payer, checkNumber, date, amount, memo, lines: [...], warnings: [...] }.
  reading jsonb,
  created_by uuid references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references valtrim.app_users (id) on delete set null,
  updated_at timestamptz not null default now(),
  applied_by uuid references valtrim.app_users (id) on delete set null,
  applied_at timestamptz,
  voided_by uuid references valtrim.app_users (id) on delete set null,
  voided_at timestamptz,
  void_reason text check (char_length(void_reason) <= 500),
  check (status <> 'APPLIED' or (applied_at is not null and builder_id is not null and amount is not null))
);
create index ar_checks_status_idx on valtrim.ar_checks (status, received_on desc);
create index ar_checks_builder_idx on valtrim.ar_checks (builder_id);

create table valtrim.ar_check_files (
  id bigint generated always as identity primary key,
  check_id bigint not null references valtrim.ar_checks (id) on delete cascade,
  -- One scan can hold several checks, so several records can point to the same file.
  storage_path text not null check (storage_path ~ '^[0-9a-f-]{36}[.](pdf|jpg|jpeg|png|webp)$'),
  original_name text not null check (char_length(original_name) between 1 and 255),
  mime_type text not null check (mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  size_bytes bigint not null check (size_bytes between 1 and 26214400),
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  unique (check_id, storage_path)
);
create index ar_check_files_path_idx on valtrim.ar_check_files (storage_path);
create index ar_check_files_sha_idx on valtrim.ar_check_files (content_sha256);

-- What a check pays, line by line.
create table valtrim.ar_check_lines (
  id bigint generated always as identity primary key,
  check_id bigint not null references valtrim.ar_checks (id) on delete cascade,
  position integer not null,
  printed text check (char_length(printed) <= 500),
  -- INVOICE: a whole invoice. PHASE: money of a Phase with no Lot named. UNASSIGNED: nobody said yet.
  kind text not null check (kind in ('INVOICE', 'DRAW', 'OPTIONS', 'HARDWARE', 'UTILITY', 'PRICE', 'RETENTION', 'CHANGE_ORDER', 'PHASE', 'UNASSIGNED')),
  job_id bigint references valtrim.jobs (id) on delete restrict,
  phase_id bigint references valtrim.phases (id) on delete restrict,
  lot_id bigint references valtrim.lots (id) on delete restrict,
  draw_number integer check (draw_number between 1 and 20),
  event_type text check (event_type in ('EXT', 'DM', 'HW')),
  package_id bigint references valtrim.draw_packages (id) on delete set null,
  change_order_id bigint references valtrim.change_orders (id) on delete restrict,
  -- Negative for what the Builder deducted.
  amount numeric(14, 2) not null check (amount <> 0),
  -- What QuickBooks already said was paid of the invoice when the check was applied.
  paid_before numeric(14, 2) not null default 0,
  unique (check_id, position),
  check (kind = 'UNASSIGNED' or job_id is not null),
  check (kind not in ('DRAW', 'OPTIONS', 'HARDWARE', 'UTILITY', 'PRICE', 'RETENTION') or (lot_id is not null and phase_id is not null)),
  check (kind <> 'DRAW' or draw_number is not null),
  check (kind <> 'CHANGE_ORDER' or change_order_id is not null),
  check (kind <> 'PHASE' or phase_id is not null)
);
create index ar_check_lines_job_idx on valtrim.ar_check_lines (job_id);
create index ar_check_lines_phase_idx on valtrim.ar_check_lines (phase_id);
create index ar_check_lines_lot_idx on valtrim.ar_check_lines (lot_id);
create index ar_check_lines_package_idx on valtrim.ar_check_lines (package_id);
create index ar_check_lines_change_order_idx on valtrim.ar_check_lines (change_order_id);

-- Differences nobody will pay. A positive amount takes that much off what is missing.
create table valtrim.ar_adjustments (
  id bigint generated always as identity primary key,
  job_id bigint not null references valtrim.jobs (id) on delete restrict,
  phase_id bigint references valtrim.phases (id) on delete restrict,
  lot_id bigint references valtrim.lots (id) on delete restrict,
  kind text not null check (kind in ('DRAW', 'OPTIONS', 'HARDWARE', 'UTILITY', 'PRICE', 'RETENTION', 'CHANGE_ORDER', 'INVOICE', 'PHASE')),
  draw_number integer check (draw_number between 1 and 20),
  event_type text check (event_type in ('EXT', 'DM', 'HW')),
  package_id bigint references valtrim.draw_packages (id) on delete set null,
  change_order_id bigint references valtrim.change_orders (id) on delete restrict,
  amount numeric(14, 2) not null check (amount <> 0),
  reason text not null check (char_length(btrim(reason)) between 3 and 500),
  created_by uuid references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  undone_by uuid references valtrim.app_users (id) on delete set null,
  undone_at timestamptz
);
create index ar_adjustments_job_idx on valtrim.ar_adjustments (job_id) where undone_at is null;
create index ar_adjustments_lot_idx on valtrim.ar_adjustments (lot_id);
create index ar_adjustments_phase_idx on valtrim.ar_adjustments (phase_id);

-- How an Extra / CO counts. Without a row it is EXTRA, on the Phase of its Lots.
create table valtrim.ar_change_orders (
  change_order_id bigint primary key references valtrim.change_orders (id) on delete cascade,
  treatment text not null default 'EXTRA' check (treatment in ('EXTRA', 'DIFFERENCE')),
  -- The Phase of the lines that name no Lot.
  phase_id bigint references valtrim.phases (id) on delete set null,
  updated_by uuid references valtrim.app_users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index ar_change_orders_phase_idx on valtrim.ar_change_orders (phase_id);

do $$
declare
  v_table text;
begin
  foreach v_table in array array['ar_checks', 'ar_check_files', 'ar_check_lines', 'ar_adjustments', 'ar_change_orders'] loop
    execute format('alter table valtrim.%I enable row level security', v_table);
    execute format('revoke all on valtrim.%I from public, anon, authenticated', v_table);
    execute format('grant select on valtrim.%I to authenticated', v_table);
    execute format('create policy %I on valtrim.%I for select to authenticated using ((select private.can_read_ar()))', v_table || '_select', v_table);
  end loop;
end;
$$;
grant select on valtrim.ar_checks, valtrim.ar_check_files, valtrim.ar_check_lines to service_role;

-- A Lot or a Phase with money of a check says so, instead of a message of the database.
create function private.keep_ar_money()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_check text;
begin
  select coalesce('check ' || c.check_number, 'a check with no number') into v_check
  from valtrim.ar_check_lines line join valtrim.ar_checks c on c.id = line.check_id
  where case tg_table_name when 'lots' then line.lot_id = old.id else line.phase_id = old.id end
  order by c.id limit 1;
  if v_check is not null then
    raise exception 'It has money of % in AR. Take it off that check first.', v_check using errcode = '23503';
  end if;
  return old;
end;
$$;
create trigger keep_ar_money before delete on valtrim.lots for each row execute function private.keep_ar_money();
create trigger keep_ar_money before delete on valtrim.phases for each row execute function private.keep_ar_money();

-- ---------------------------------------------------------------------------------------------------------
-- The files: private, "<random uuid>.<extension>"

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ar-checks', 'ar-checks', false, 26214400, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy ar_checks_objects_select on storage.objects for select to authenticated
using (bucket_id = 'ar-checks' and (select private.can_read_ar()));

create policy ar_checks_objects_insert on storage.objects for insert to authenticated
with check (bucket_id = 'ar-checks' and (select private.has_app_role('ADMIN', 'ACCOUNTING'))
  and name ~ '^[0-9a-f-]{36}[.](pdf|jpg|jpeg|png|webp)$');

-- Only a file no check uses any more.
create function private.ar_file_is_free(p_path text)
returns boolean language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from valtrim.ar_check_files file where file.storage_path = p_path) $$;

create policy ar_checks_objects_delete on storage.objects for delete to authenticated
using (bucket_id = 'ar-checks' and (select private.has_app_role('ADMIN', 'ACCOUNTING')) and private.ar_file_is_free(name));

-- ---------------------------------------------------------------------------------------------------------
-- Activity History

create function private.record_ar_event(p_action text, p_entity_type text, p_entity_id text, p_label text, p_summary text, p_job_id bigint default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_actor record;
begin
  select u.id, u.name, u.email, u.role::text as role into v_actor from valtrim.app_users u where u.id = (select auth.uid());
  insert into valtrim.audit_events (module, action, result, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, metadata)
  values ('AR', p_action, 'SUCCESS', case when v_actor.id is null then 'SYSTEM' else 'USER' end, v_actor.id,
    coalesce(v_actor.name, 'System'), v_actor.email, v_actor.role, p_entity_type, p_entity_id, left(p_label, 200), p_summary,
    coalesce((
      select jsonb_strip_nulls(jsonb_build_object('jobId', job.id, 'jobCode', job.code, 'community', job.community, 'builderName', builder.name))
      from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id where job.id = p_job_id
    ), '{}'::jsonb));
exception when others then
  raise warning 'Activity History: % was not recorded: %', p_action, sqlerrm;
end;
$$;

create function private.ar_check_label(p_check valtrim.ar_checks)
returns text language sql stable set search_path = ''
as $$ select coalesce('Check ' || p_check.check_number, 'Check with no number') $$;

-- ---------------------------------------------------------------------------------------------------------
-- Working on a check

-- The check, locked, when it is a Draft nobody else saved in the meantime.
create function private.ar_draft_check(p_check_id bigint, p_updated_at timestamptz)
returns valtrim.ar_checks language plpgsql security definer set search_path = ''
as $$
declare
  v_check valtrim.ar_checks;
begin
  select * into v_check from valtrim.ar_checks c where c.id = p_check_id for update;
  if not found then
    raise exception 'The check is no longer available.' using errcode = 'P0002';
  end if;
  if v_check.status <> 'DRAFT' then
    raise exception 'The check is already %. Open it again to change it.', case v_check.status when 'APPLIED' then 'applied' else 'voided' end
      using errcode = '55000';
  end if;
  if p_updated_at is not null and v_check.updated_at <> p_updated_at then
    raise exception 'Someone else changed this check. Reload it to see the changes.' using errcode = '40001';
  end if;
  return v_check;
end;
$$;

-- p_files: [{ path, name, mimeType, size, sha256 }]; none when the check is typed in.
create function valtrim.create_ar_check(p_files jsonb default '[]')
returns bigint language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.require_ar_worker();
  v_id bigint;
  v_file record;
  v_other record;
begin
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files) > 10 then
    raise exception 'A check can have up to 10 files.' using errcode = '22023';
  end if;
  for v_file in select file ->> 'sha256' as sha, file ->> 'path' as path, file ->> 'name' as name from jsonb_array_elements(p_files) file loop
    select c.id, private.ar_check_label(c) as label into v_other
    from valtrim.ar_check_files known join valtrim.ar_checks c on c.id = known.check_id
    where known.content_sha256 = v_file.sha and c.status <> 'VOIDED' order by c.id limit 1;
    if found then
      raise exception '% is already here: %.', v_file.name, v_other.label using errcode = '23505';
    end if;
    if not exists (
      select 1 from storage.objects object
      where object.bucket_id = 'ar-checks' and object.name = v_file.path and object.owner_id = v_actor::text
    ) then
      raise exception 'The file could not be found after its upload. Try again.' using errcode = '23503';
    end if;
  end loop;

  insert into valtrim.ar_checks (created_by, updated_by) values (v_actor, v_actor) returning id into v_id;
  insert into valtrim.ar_check_files (check_id, storage_path, original_name, mime_type, size_bytes, content_sha256)
  select v_id, file ->> 'path', left(btrim(file ->> 'name'), 255), file ->> 'mimeType', (file ->> 'size')::bigint, file ->> 'sha256'
  from jsonb_array_elements(p_files) file;
  return v_id;
end;
$$;

create function valtrim.save_ar_check(p_check_id bigint, p_check jsonb, p_lines jsonb, p_updated_at timestamptz default null)
returns timestamptz language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.require_ar_worker();
  v_line record;
  v_updated timestamptz := clock_timestamp();
begin
  perform private.ar_draft_check(p_check_id, p_updated_at);
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) > 1000 then
    raise exception 'A check can pay up to 1,000 lines.' using errcode = '22023';
  end if;

  update valtrim.ar_checks c set
    builder_id = (p_check ->> 'builderId')::bigint,
    check_number = nullif(btrim(p_check ->> 'checkNumber'), ''),
    check_date = nullif(p_check ->> 'checkDate', '')::date,
    received_on = coalesce(nullif(p_check ->> 'receivedOn', '')::date, c.received_on),
    amount = (p_check ->> 'amount')::numeric,
    payer = nullif(btrim(p_check ->> 'payer'), ''),
    notes = nullif(btrim(p_check ->> 'notes'), ''),
    in_quickbooks = coalesce((p_check ->> 'inQuickbooks')::boolean, false),
    updated_by = v_actor, updated_at = v_updated
  where c.id = p_check_id;

  delete from valtrim.ar_check_lines line where line.check_id = p_check_id;
  insert into valtrim.ar_check_lines (check_id, position, printed, kind, job_id, phase_id, lot_id, draw_number, event_type,
    package_id, change_order_id, amount)
  select p_check_id, item.position, nullif(left(line."printed", 500), ''), line."kind", line."jobId", line."phaseId", line."lotId",
    line."drawNumber", line."eventType", line."packageId", line."changeOrderId", line."amount"
  from jsonb_array_elements(p_lines) with ordinality item(value, position)
  cross join lateral jsonb_to_record(item.value) as line(
    "printed" text, "kind" text, "jobId" bigint, "phaseId" bigint, "lotId" bigint, "drawNumber" integer, "eventType" text,
    "packageId" bigint, "changeOrderId" bigint, "amount" numeric
  );

  -- Every part of a line has to be of the same Job, and the Job of the Builder of the check.
  select line.position into v_line
  from valtrim.ar_check_lines line
  join valtrim.ar_checks c on c.id = line.check_id
  left join valtrim.jobs job on job.id = line.job_id
  left join valtrim.phases phase on phase.id = line.phase_id
  left join valtrim.lots lot on lot.id = line.lot_id
  left join valtrim.draw_packages package on package.id = line.package_id
  left join valtrim.change_orders change_order on change_order.id = line.change_order_id
  where line.check_id = p_check_id and line.kind <> 'UNASSIGNED' and (
    job.builder_id is distinct from c.builder_id
    or (phase.id is not null and phase.job_id <> line.job_id)
    or (lot.id is not null and (lot.job_id <> line.job_id or lot.phase_id is distinct from line.phase_id))
    or (package.id is not null and package.job_id <> line.job_id)
    or (change_order.id is not null and change_order.job_id <> line.job_id)
    or (line.kind = 'INVOICE' and package.id is null)
  )
  order by line.position limit 1;
  if found then
    raise exception 'Line % pays something of another Builder or Job.', v_line.position using errcode = '23514';
  end if;
  return v_updated;
end;
$$;

create function valtrim.apply_ar_check(p_check_id bigint, p_accept_unassigned boolean default false, p_updated_at timestamptz default null)
returns timestamptz language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.require_ar_worker();
  v_check valtrim.ar_checks := private.ar_draft_check(p_check_id, p_updated_at);
  v_assigned numeric;
  v_other text;
  v_updated timestamptz := clock_timestamp();
begin
  if v_check.builder_id is null or v_check.amount is null or v_check.check_number is null then
    raise exception 'Fill in the Builder, the check number and the amount first.' using errcode = '23514';
  end if;
  -- One at a time per Builder, so the same check cannot be applied twice at once.
  perform pg_advisory_xact_lock(hashtextextended('ar_check:' || v_check.builder_id, 0));
  if exists (
    select 1 from valtrim.ar_checks other
    where other.id <> v_check.id and other.status = 'APPLIED' and other.builder_id = v_check.builder_id
      and ltrim(upper(other.check_number), '0') = ltrim(upper(v_check.check_number), '0')
  ) then
    raise exception 'Check % of this Builder is already applied.', v_check.check_number using errcode = '23505';
  end if;

  select coalesce(sum(line.amount) filter (where line.kind <> 'UNASSIGNED'), 0) into v_assigned
  from valtrim.ar_check_lines line where line.check_id = v_check.id;
  if v_assigned > v_check.amount then
    raise exception 'The lines add up to %, more than the check (%).', private.audit_money(v_assigned), private.audit_money(v_check.amount)
      using errcode = '23514';
  end if;
  if v_assigned < v_check.amount and not coalesce(p_accept_unassigned, false) then
    raise exception '% of the check has no place yet.', private.audit_money(v_check.amount - v_assigned) using errcode = '23514';
  end if;
  select package.package_number into v_other
  from valtrim.ar_check_lines line join valtrim.draw_packages package on package.id = line.package_id
  where line.check_id = v_check.id and package.status = 'VOIDED' limit 1;
  if v_other is not null then
    raise exception 'Package % was cancelled. Choose again what its line pays.', v_other using errcode = '23514';
  end if;

  update valtrim.ar_check_lines line
  set paid_before = coalesce((
    select sync.qbo_total - sync.qbo_balance from valtrim.quickbooks_invoice_syncs sync
    where sync.package_id = line.package_id and sync.environment = 'production' and sync.status = 'CREATED'
      and sync.qbo_state is distinct from 'VOIDED'
  ), 0)
  where line.check_id = v_check.id;

  update valtrim.ar_checks c
  set status = 'APPLIED', applied_by = v_actor, applied_at = v_updated, updated_by = v_actor, updated_at = v_updated
  where c.id = v_check.id;
  perform private.record_ar_event('AR_CHECK_APPLIED', 'AR_CHECK', v_check.id::text, private.ar_check_label(v_check),
    format('%s for %s was applied%s.', private.ar_check_label(v_check), private.audit_money(v_check.amount),
      case when v_assigned < v_check.amount then format(', with %s without a place', private.audit_money(v_check.amount - v_assigned)) else '' end),
    (select line.job_id from valtrim.ar_check_lines line where line.check_id = v_check.id and line.job_id is not null order by line.position limit 1));
  return v_updated;
end;
$$;

-- An applied check goes back to Draft, to correct it.
create function valtrim.reopen_ar_check(p_check_id bigint)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.require_ar_worker();
  v_check valtrim.ar_checks;
begin
  update valtrim.ar_checks c
  set status = 'DRAFT', applied_at = null, applied_by = null, voided_at = null, voided_by = null, void_reason = null,
    updated_by = v_actor, updated_at = clock_timestamp()
  where c.id = p_check_id and c.status <> 'DRAFT' returning * into v_check;
  if not found then
    raise exception 'The check is already open.' using errcode = '55000';
  end if;
  perform private.record_ar_event('AR_CHECK_REOPENED', 'AR_CHECK', v_check.id::text, private.ar_check_label(v_check),
    format('%s was opened again: it pays nothing until it is applied.', private.ar_check_label(v_check)));
end;
$$;

-- Returned by the bank, or never cashed: it stays in the list and pays nothing.
create function valtrim.void_ar_check(p_check_id bigint, p_reason text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.require_ar_worker();
  v_check valtrim.ar_checks;
begin
  if char_length(btrim(coalesce(p_reason, ''))) not between 3 and 500 then
    raise exception 'Write why the check is voided (3 to 500 characters).' using errcode = '23514';
  end if;
  update valtrim.ar_checks c
  set status = 'VOIDED', voided_by = v_actor, voided_at = clock_timestamp(), void_reason = btrim(p_reason),
    updated_by = v_actor, updated_at = clock_timestamp()
  where c.id = p_check_id and c.status <> 'VOIDED' returning * into v_check;
  if not found then
    raise exception 'The check is already voided.' using errcode = '55000';
  end if;
  perform private.record_ar_event('AR_CHECK_VOIDED', 'AR_CHECK', v_check.id::text, private.ar_check_label(v_check),
    format('%s was voided: %s', private.ar_check_label(v_check), btrim(p_reason)));
end;
$$;

-- Deletes a Draft and answers with the files nobody else uses, for the page to remove from Storage.
create function valtrim.delete_ar_check(p_check_id bigint)
returns text[] language plpgsql security definer set search_path = ''
as $$
declare
  v_paths text[];
begin
  perform private.require_ar_worker();
  perform private.ar_draft_check(p_check_id, null);
  select coalesce(array_agg(file.storage_path), '{}') into v_paths from valtrim.ar_check_files file where file.check_id = p_check_id;
  delete from valtrim.ar_checks c where c.id = p_check_id;
  return array(select path from unnest(v_paths) path where private.ar_file_is_free(path));
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Differences and Extras / COs

-- p_items: [{ jobId, phaseId, lotId, kind, drawNumber, eventType, packageId, changeOrderId, amount }]
create function valtrim.remove_ar_differences(p_items jsonb, p_reason text)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.require_ar_worker();
  v_count integer;
  v_job bigint;
  v_total numeric;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Choose the differences to remove.' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 3 and 500 then
    raise exception 'Write why the difference is removed (3 to 500 characters).' using errcode = '23514';
  end if;
  with added as (
    insert into valtrim.ar_adjustments (job_id, phase_id, lot_id, kind, draw_number, event_type, package_id, change_order_id, amount, reason, created_by)
    select item."jobId", item."phaseId", item."lotId", item."kind", item."drawNumber", item."eventType", item."packageId",
      item."changeOrderId", item."amount", btrim(p_reason), v_actor
    from jsonb_to_recordset(p_items) as item("jobId" bigint, "phaseId" bigint, "lotId" bigint, "kind" text, "drawNumber" integer,
      "eventType" text, "packageId" bigint, "changeOrderId" bigint, "amount" numeric)
    returning *
  )
  select count(*), min(added.job_id), sum(added.amount) into v_count, v_job, v_total from added;
  if exists (
    select 1 from jsonb_to_recordset(p_items) as item("jobId" bigint, "phaseId" bigint, "lotId" bigint)
    where (item."phaseId" is not null and not exists (select 1 from valtrim.phases p where p.id = item."phaseId" and p.job_id = item."jobId"))
      or (item."lotId" is not null and not exists (select 1 from valtrim.lots l where l.id = item."lotId" and l.job_id = item."jobId"))
  ) then
    raise exception 'A difference is of another Job.' using errcode = '23514';
  end if;
  perform private.record_ar_event('AR_DIFFERENCE_REMOVED', 'JOB', v_job::text, 'AR difference',
    format('A difference of %s was removed from AR: %s', private.audit_money(v_total), btrim(p_reason)), v_job);
  return v_count;
end;
$$;

create function valtrim.undo_ar_adjustment(p_adjustment_id bigint)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.require_ar_worker();
  v_row valtrim.ar_adjustments;
begin
  update valtrim.ar_adjustments a set undone_at = now(), undone_by = v_actor
  where a.id = p_adjustment_id and a.undone_at is null returning * into v_row;
  if not found then
    raise exception 'That difference is already back.' using errcode = '55000';
  end if;
  perform private.record_ar_event('AR_DIFFERENCE_RESTORED', 'JOB', v_row.job_id::text, 'AR difference',
    format('A removed difference of %s counts again in AR.', private.audit_money(v_row.amount)), v_row.job_id);
end;
$$;

create function valtrim.set_ar_change_order(p_change_order_id bigint, p_treatment text, p_phase_id bigint default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.require_ar_worker();
  v_order valtrim.change_orders;
begin
  select * into v_order from valtrim.change_orders c where c.id = p_change_order_id;
  if not found then
    raise exception 'The Extra / CO is no longer available.' using errcode = 'P0002';
  end if;
  if p_treatment is null or p_treatment not in ('EXTRA', 'DIFFERENCE') then
    raise exception 'Choose how the Extra / CO counts.' using errcode = '22023';
  end if;
  if p_phase_id is not null and not exists (select 1 from valtrim.phases p where p.id = p_phase_id and p.job_id = v_order.job_id) then
    raise exception 'That Phase is of another Job.' using errcode = '23514';
  end if;
  insert into valtrim.ar_change_orders (change_order_id, treatment, phase_id, updated_by)
  values (p_change_order_id, p_treatment, p_phase_id, v_actor)
  on conflict (change_order_id) do update
  set treatment = excluded.treatment, phase_id = excluded.phase_id, updated_by = excluded.updated_by, updated_at = now();
  perform private.record_ar_event('AR_CHANGE_ORDER_SET', 'CHANGE_ORDER', v_order.id::text, v_order.change_order_number,
    format('%s now counts in AR as %s.', v_order.change_order_number,
      case p_treatment when 'DIFFERENCE' then 'the payment of a difference' else 'extra work' end), v_order.job_id);
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- The reading (only the Edge Function, with the service role)

create function valtrim.claim_ar_check_read(p_check_id bigint)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  update valtrim.ar_checks c set read_status = 'READING', read_started_at = now(), read_error = null
  where c.id = p_check_id and c.status = 'DRAFT'
    and (c.read_status <> 'READING' or c.read_started_at < now() - interval '4 minutes');
  if not found then
    raise exception 'The check is being read already, or is no longer a Draft.' using errcode = '55P03';
  end if;
end;
$$;

-- p_checks: one per check found in the files. The first one is this record; every other one becomes a Draft of its own
-- with the same files.
create function valtrim.save_ar_check_reading(p_check_id bigint, p_checks jsonb, p_model text)
returns bigint[] language plpgsql security definer set search_path = ''
as $$
declare
  v_check valtrim.ar_checks;
  v_id bigint;
  v_ids bigint[] := '{}';
  v_item record;
begin
  if jsonb_typeof(p_checks) is distinct from 'array' or jsonb_array_length(p_checks) not between 1 and 50 then
    raise exception 'No check was read.' using errcode = '22023';
  end if;
  select * into v_check from valtrim.ar_checks c where c.id = p_check_id for update;
  if not found or v_check.status <> 'DRAFT' then
    raise exception 'The check is no longer a Draft.' using errcode = 'P0002';
  end if;
  -- Its file was already split into several checks: reading it again is only about this one.
  if exists (
    select 1 from valtrim.ar_check_files own join valtrim.ar_check_files other on other.storage_path = own.storage_path and other.check_id <> own.check_id
    where own.check_id = p_check_id
  ) then
    select jsonb_agg(item) into p_checks from (
      select item from jsonb_array_elements(p_checks) item where btrim(item ->> 'checkNumber') = v_check.check_number limit 1
    ) same;
    if p_checks is null then
      raise exception 'This check was not found again in the file.' using errcode = '22023';
    end if;
  end if;
  for v_item in select value, ordinality from jsonb_array_elements(p_checks) with ordinality loop
    if v_item.ordinality = 1 then
      v_id := p_check_id;
    else
      insert into valtrim.ar_checks (received_on, created_by, updated_by)
      values (v_check.received_on, v_check.created_by, v_check.created_by) returning id into v_id;
      insert into valtrim.ar_check_files (check_id, storage_path, original_name, mime_type, size_bytes, content_sha256)
      select v_id, file.storage_path, file.original_name, file.mime_type, file.size_bytes, file.content_sha256
      from valtrim.ar_check_files file where file.check_id = p_check_id;
    end if;
    update valtrim.ar_checks c set
      reading = v_item.value, read_status = 'READ', read_error = null, read_model = left(p_model, 100),
      check_number = nullif(left(btrim(v_item.value ->> 'checkNumber'), 60), ''),
      check_date = (v_item.value ->> 'date')::date,
      amount = nullif(greatest((v_item.value ->> 'amount')::numeric, 0), 0),
      payer = nullif(left(btrim(v_item.value ->> 'payer'), 200), ''),
      updated_at = clock_timestamp()
    where c.id = v_id;
    delete from valtrim.ar_check_lines line where line.check_id = v_id;
    v_ids := v_ids || v_id;
  end loop;
  return v_ids;
end;
$$;

create function valtrim.fail_ar_check_read(p_check_id bigint, p_error text)
returns void language sql security definer set search_path = ''
as $$
  update valtrim.ar_checks c set read_status = 'FAILED', read_error = left(p_error, 500), updated_at = clock_timestamp()
  where c.id = p_check_id and c.read_status = 'READING'
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What the page adds up

-- What every Lot still has to be billed, net of WRAP and Retention, with today's prices of the Lot.
create function private.ar_unbilled()
returns table (lot_id bigint, kind text, draw_number integer, event_type text, amount numeric, retention numeric)
language sql stable security definer set search_path = ''
as $$
  with active as (select package.id from valtrim.draw_packages package where package.status <> 'VOIDED'),
  lot as (
    select l.id, l.is_utility_building as utility, price.base_price, coalesce(price.hardware_price, 0) as hardware_price, setup.*
    from valtrim.lots l
    -- A deleted Phase or Job keeps its Lots, and nobody will bill them.
    join valtrim.phases phase on phase.id = l.phase_id and phase.is_active
    join valtrim.jobs job on job.id = l.job_id and job.is_active
    join lateral (
      select v.id as setup_id, v.separate_hardware_price, v.hardware_billing_mode, v.utility_billing_mode,
        v.hardware_ext_percentage as hw_ext, v.hardware_dm_percentage as hw_dm, v.hardware_hw_percentage as hw_hw,
        v.utility_ext_percentage as ut_ext, v.utility_dm_percentage as ut_dm, v.utility_hw_percentage as ut_hw,
        case when v.wrap_enabled then v.wrap_percentage else 0 end as wrap,
        case when v.retention_enabled then v.retention_percentage else 0 end as held
      from valtrim.billing_setup_versions v where v.id = job.billing_setup_version_id
    ) setup on true
    left join valtrim.plan_prices price on price.id = coalesce(l.plan_price_id, private.current_plan_price_id(l.plan_id))
  ),
  drawn as (
    select line.lot_id, line.draw_number, line.hardware_amount, line.hardware_event_type::text as hw_event,
      line.utility_amount, line.utility_event_type::text as ut_event
    from valtrim.package_draws line join active on active.id = line.package_id
  ),
  events as (select * from (values ('EXT'), ('DM'), ('HW')) e(event)),
  gross as (
    select lot.id, 'DRAW' as kind, draw.draw_number::integer as draw_number, null::text as event,
      private.draw_allocation(lot.base_price, lot.setup_id, draw.draw_number, draw.percentage) as amount
    from lot join valtrim.billing_draws draw on draw.setup_version_id = lot.setup_id
    where not lot.utility and lot.base_price is not null
      and not exists (select 1 from drawn where drawn.lot_id = lot.id and drawn.draw_number = draw.draw_number)
    union all
    select lot.id, 'HARDWARE', null, null, lot.hardware_price from lot
    where not lot.utility and lot.separate_hardware_price and lot.hardware_billing_mode = 'FULL'
      and not exists (select 1 from drawn where drawn.lot_id = lot.id and drawn.hardware_amount > 0)
    union all
    select lot.id, 'HARDWARE', null, events.event,
      private.event_allocation(lot.hardware_price, events.event, lot.hw_ext, lot.hw_dm, lot.hw_hw)
    from lot cross join events
    where not lot.utility and lot.separate_hardware_price and lot.hardware_billing_mode <> 'FULL'
      and case events.event when 'EXT' then lot.hw_ext when 'DM' then lot.hw_dm else lot.hw_hw end > 0
      and not exists (select 1 from drawn where drawn.lot_id = lot.id and drawn.hardware_amount > 0 and coalesce(drawn.hw_event, events.event) = events.event)
      and not exists (
        select 1 from valtrim.package_hardware_lines line join active on active.id = line.package_id
        where line.lot_id = lot.id and line.hardware_event_type::text = events.event)
    union all
    select lot.id, 'UTILITY', null, null, lot.base_price from lot
    where lot.utility and lot.base_price is not null and lot.utility_billing_mode = 'FULL'
      and not exists (select 1 from drawn where drawn.lot_id = lot.id and drawn.utility_amount > 0)
      and not exists (select 1 from valtrim.package_utility_lines line join active on active.id = line.package_id where line.lot_id = lot.id)
    union all
    select lot.id, 'UTILITY', null, events.event,
      private.event_allocation(lot.base_price, events.event, lot.ut_ext, lot.ut_dm, lot.ut_hw)
    from lot cross join events
    where lot.utility and lot.base_price is not null and lot.utility_billing_mode <> 'FULL'
      and case events.event when 'EXT' then lot.ut_ext when 'DM' then lot.ut_dm else lot.ut_hw end > 0
      and not exists (select 1 from drawn where drawn.lot_id = lot.id and drawn.utility_amount > 0 and coalesce(drawn.ut_event, events.event) = events.event)
      and not exists (
        select 1 from valtrim.package_utility_lines line join active on active.id = line.package_id
        where line.lot_id = lot.id and line.utility_event_type::text = events.event)
    union all
    select lot.id, 'OPTIONS', null, null, sum(price.price * greatest(chosen.quantity - coalesce(billed.quantity, 0), 0))
    from lot join valtrim.lot_options chosen on chosen.lot_id = lot.id
    join valtrim.option_prices price on price.id = coalesce(chosen.option_price_id, private.current_option_price_id(chosen.option_id))
    left join lateral (
      select sum(o.quantity) as quantity from valtrim.package_options o join active on active.id = o.package_id
      where o.lot_id = lot.id and o.option_id = chosen.option_id
    ) billed on true
    group by lot.id
  )
  select gross.id, gross.kind, gross.draw_number, gross.event,
    gross.amount - round(gross.amount * lot.wrap / 100, 2) - round(gross.amount * lot.held / 100, 2),
    round(gross.amount * lot.held / 100, 2)
  from gross join lot on lot.id = gross.id
  where gross.amount > 0
  union all
  -- A price that changed after it was billed, and nobody billed or dismissed.
  select difference.lot_id, 'PRICE', null, null, sum(difference.delta_net), sum(difference.delta_retention)
  from valtrim.package_price_differences difference
  join active on active.id = difference.package_id
  join valtrim.lots l on l.id = difference.lot_id
  where difference.status = 'PENDING' group by difference.lot_id having sum(difference.delta_net) <> 0
$$;

-- Every line of the Packages that stand. They add up to the net amount of the invoice of each Package.
create function private.ar_billed()
returns table (package_id bigint, lot_id bigint, phase_id bigint, kind text, draw_number integer, event_type text, change_order_line bigint, amount numeric, retention numeric)
language sql stable security definer set search_path = ''
as $$
  with active as (select package.* from valtrim.draw_packages package where package.status <> 'VOIDED'),
  net as (
    select line.*,
      line.options_amount - round(line.options_amount * line.wrap_percentage / 100, 2) - round(line.options_amount * line.retention_percentage / 100, 2) as options_net,
      line.hardware_amount - round(line.hardware_amount * line.wrap_percentage / 100, 2) - round(line.hardware_amount * line.retention_percentage / 100, 2) as hardware_net,
      case when line.base_draw_amount > 0 then 'DRAW' when line.utility_amount > 0 then 'UTILITY'
        when line.hardware_amount > 0 then 'HARDWARE' when line.options_amount > 0 then 'OPTIONS' else 'DRAW' end as main
    from valtrim.package_draws line join active on active.id = line.package_id
  )
  select net.package_id, net.lot_id, net.phase_id, net.main,
    case when net.main = 'DRAW' then net.draw_number::integer end,
    case net.main when 'UTILITY' then net.utility_event_type::text when 'HARDWARE' then net.hardware_event_type::text end, null::bigint,
    -- What the rounding of each part leaves goes to the largest one.
    net.net_amount - case when net.main <> 'OPTIONS' then net.options_net else 0 end - case when net.main <> 'HARDWARE' then net.hardware_net else 0 end,
    net.retention_amount
  from net where net.net_amount <> 0
  union all
  select net.package_id, net.lot_id, net.phase_id, 'OPTIONS', null, null, null, net.options_net, 0 from net where net.main <> 'OPTIONS' and net.options_net <> 0
  union all
  select net.package_id, net.lot_id, net.phase_id, 'HARDWARE', null, net.hardware_event_type::text, null, net.hardware_net, 0
  from net where net.main <> 'HARDWARE' and net.hardware_net <> 0
  union all
  select o.package_id, o.lot_id, o.phase_id, 'OPTIONS', null, null, null,
    sum(o.option_price - o.retention_amount - o.wrap_amount), sum(o.retention_amount)
  from valtrim.package_options o join active on active.id = o.package_id where o.billing_lot_id is null group by 1, 2, 3
  union all
  select line.package_id, line.lot_id, line.phase_id, 'HARDWARE', null, line.hardware_event_type::text, null, line.net_amount, line.retention_amount
  from valtrim.package_hardware_lines line join active on active.id = line.package_id
  union all
  select line.package_id, line.lot_id, line.phase_id, 'UTILITY', null, line.utility_event_type::text, null, line.net_amount, line.retention_amount
  from valtrim.package_utility_lines line join active on active.id = line.package_id
  union all
  select difference.adjustment_package_id, difference.lot_id, difference.phase_id, 'PRICE', null, null, null, sum(difference.delta_net), 0
  from valtrim.package_price_differences difference join active on active.id = difference.adjustment_package_id group by 1, 2, 3
  union all
  select active.id, null, null, 'CHANGE_ORDER', null, null, line.id, line.amount, 0
  from active join valtrim.change_order_lines line on line.change_order_id = active.change_order_id
  union all
  select released.package_id, released.lot_id, released.phase_id, 'RETENTION', null, null, null, sum(released.amount), 0
  from (
    select package_id, source_lot_id as lot_id, phase_id, retention_amount as amount from valtrim.retention_release_lines
    union all select package_id, source_lot_id, phase_id, retention_amount from valtrim.retention_release_hardware_lines
    union all select package_id, source_lot_id, phase_id, retention_amount from valtrim.retention_release_utility_lines
    union all select package_id, source_lot_id, phase_id, retention_amount from valtrim.retention_release_option_lines
    union all select package_id, null, phase_id, retention_amount from valtrim.retention_release_adjustment_lines
  ) released join active on active.id = released.package_id group by 1, 2, 3
$$;

-- A deleted Phase stays only when it has money: billed, or of a check.
create function private.ar_has_phase(p_phase valtrim.phases)
returns boolean language sql stable security definer set search_path = ''
as $$
  select p_phase.is_active
    or exists (select 1 from valtrim.draw_packages package where package.phase_id = p_phase.id and package.status <> 'VOIDED')
    or exists (select 1 from valtrim.ar_check_lines line where line.phase_id = p_phase.id)
    or exists (select 1 from valtrim.ar_adjustments a where a.phase_id = p_phase.id)
$$;

create function valtrim.ar_facts()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (select private.can_read_ar()) then
    raise exception 'You do not have permission to see AR.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'jobs', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', job.id, 'code', job.code, 'community', job.community, 'isActive', job.is_active,
      'builderId', builder.id, 'builder', builder.name, 'optionsDraw', setup.options_billing_draw_number,
      'draws', (select jsonb_agg(jsonb_build_object('number', draw.draw_number, 'name', draw.name) order by draw.draw_number)
        from valtrim.billing_draws draw where draw.setup_version_id = setup.id)
    ) order by job.code), '[]') from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
      left join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id),
    'phases', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'jobId', p.job_id, 'code', p.code, 'building', p.building) order by p.id), '[]') from valtrim.phases p where private.ar_has_phase(p)),
    'lots', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', l.id, 'phaseId', l.phase_id, 'jobId', l.job_id, 'number', l.lot_number, 'address', l.address, 'plan', plan.code, 'utility', l.is_utility_building,
      'unpriced', coalesce(l.plan_price_id, private.current_plan_price_id(l.plan_id)) is null
    ) order by l.id), '[]') from valtrim.lots l join valtrim.plans plan on plan.id = l.plan_id
      join valtrim.phases p on p.id = l.phase_id where private.ar_has_phase(p)),
    'unbilled', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('lotId', u.lot_id, 'kind', u.kind, 'draw', u.draw_number, 'event', u.event_type,
      'amount', u.amount, 'retention', nullif(u.retention, 0)))), '[]') from private.ar_unbilled() u),
    'billed', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('packageId', b.package_id, 'lotId', b.lot_id, 'phaseId', b.phase_id, 'kind', b.kind,
      'draw', b.draw_number, 'event', b.event_type, 'changeOrderLine', b.change_order_line, 'amount', b.amount, 'retention', nullif(b.retention, 0)))), '[]') from private.ar_billed() b),
    'packages', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', p.id, 'number', p.package_number, 'jobId', p.job_id, 'phaseId', p.phase_id, 'type', p.package_type,
      'workflow', p.workflow_status, 'changeOrderId', p.change_order_id, 'net', invoice.net_amount,
      -- Only a real invoice that stands: not one of the Test company, nor one voided in QuickBooks.
      'invoiced', sync.package_id is not null,
      'invoiceNumber', coalesce(sync.qbo_doc_number, sync.invoice_number, p.quickbooks_reference),
      'invoiceDate', sync.qbo_invoice_date, 'dueDate', sync.qbo_due_date,
      'total', coalesce(sync.qbo_total, sync.total_amount), 'balance', sync.qbo_balance
    )) order by p.id), '[]') from valtrim.draw_packages p
      left join valtrim.invoices invoice on invoice.package_id = p.id
      left join valtrim.quickbooks_invoice_syncs sync on sync.package_id = p.id and sync.environment = 'production'
        and sync.status = 'CREATED' and sync.qbo_state is distinct from 'VOIDED'
      where p.status <> 'VOIDED'),
    'changeOrders', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', c.id, 'number', c.change_order_number, 'poNumber', c.po_co_number, 'title', c.title, 'jobId', c.job_id,
      'treatment', coalesce(setting.treatment, 'EXTRA'), 'phaseId', setting.phase_id,
      'lines', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'id', line.id, 'lotId', coalesce(line.lot_id, named.id), 'location', line.location, 'scope', line.scope_of_work,
        'poNumber', line.po_number, 'amount', line.amount)) order by line.line_number), '[]')
        from valtrim.change_order_lines line
        -- "Lot 12" written by hand is that Lot, when the Job has only one.
        left join lateral (
          select min(l.id) as id from valtrim.lots l join valtrim.phases p on p.id = l.phase_id and p.is_active
          where line.lot_id is null and l.job_id = c.job_id
            and private.change_order_lot_key(l.lot_number) = private.change_order_named_lot_key(line.location)
          having count(*) = 1
        ) named on true
        where line.change_order_id = c.id)
    )) order by c.id), '[]') from valtrim.change_orders c left join valtrim.ar_change_orders setting on setting.change_order_id = c.id
      where c.status = 'APPROVED' or exists (select 1 from valtrim.ar_check_lines line where line.change_order_id = c.id)),
    'options', (select coalesce(jsonb_agg(jsonb_build_object('lotId', o.lot_id, 'code', o.code, 'name', o.name, 'amount', o.amount)), '[]') from (
      select chosen.lot_id, option.code, option.name, price.price * chosen.quantity as amount
      from valtrim.lot_options chosen join valtrim.plan_options option on option.id = chosen.option_id
      join valtrim.option_prices price on price.id = coalesce(chosen.option_price_id, private.current_option_price_id(chosen.option_id))
      where price.price > 0 order by chosen.lot_id, option.code) o),
    'allocations', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', line.id, 'checkId', c.id, 'checkNumber', c.check_number, 'receivedOn', c.received_on, 'appliedAt', c.applied_at,
      'inQuickbooks', c.in_quickbooks, 'kind', line.kind, 'jobId', line.job_id, 'phaseId', line.phase_id, 'lotId', line.lot_id,
      'draw', line.draw_number, 'event', line.event_type, 'packageId', line.package_id, 'changeOrderId', line.change_order_id,
      'amount', line.amount, 'paidBefore', line.paid_before
    )) order by c.applied_at, line.position), '[]') from valtrim.ar_check_lines line join valtrim.ar_checks c on c.id = line.check_id
      where c.status = 'APPLIED' and line.kind <> 'UNASSIGNED'),
    'adjustments', (select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'id', a.id, 'jobId', a.job_id, 'phaseId', a.phase_id, 'lotId', a.lot_id, 'kind', a.kind, 'draw', a.draw_number, 'event', a.event_type,
      'packageId', a.package_id, 'changeOrderId', a.change_order_id, 'amount', a.amount, 'reason', a.reason, 'by', person.name, 'at', a.created_at
    )) order by a.id), '[]') from valtrim.ar_adjustments a left join valtrim.app_users person on person.id = a.created_by where a.undone_at is null)
  );
end;
$$;

-- The order numbers printed on a check: what each one is of. KB Home and Hyphen send an order per Lot, so a check with
-- no invoice still says which Lot (and, for KB Home, which Draw) it pays.
create function valtrim.ar_find_references(p_numbers text[])
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if not (select private.can_read_ar()) then
    raise exception 'You do not have permission to see AR.' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_numbers), 0) > 1000 then
    raise exception 'Up to 1,000 numbers at a time.' using errcode = '22023';
  end if;
  return (
    with wanted as (
      select distinct regexp_replace(upper(number), '[^A-Z0-9]', '', 'g') as key from unnest(p_numbers) number
      where char_length(regexp_replace(number, '[^A-Za-z0-9]', '', 'g')) >= 3
    ),
    found as (
      select wanted.key, 'KB' as source, community.job_id, lot.id as lot_id, draw.draw_number, o.amount, null::bigint as change_order_id, o.type as detail
      from wanted join valtrim.kb_portal_orders o on o.order_number = wanted.key
      join valtrim.kb_portal_communities community on community.division = o.division and community.community_id = o.community_id
      left join private.kb_portal_draws() draw on draw.division = o.division and draw.pay_sequence = o.pay_sequence and o.type = 'Work Order'
      left join lateral (
        select min(l.id) as id from valtrim.lots l join valtrim.phases p on p.id = l.phase_id and p.is_active
        where l.job_id = community.job_id and private.spconnect_lot_key(l.lot_number) = o.lot_key having count(*) = 1
      ) lot on true
      where community.job_id is not null
      union all
      select wanted.key, 'HYPHEN', o.job_id, o.lot_id, null, o.order_total, null, o.task_name
      from wanted join valtrim.spconnect_orders o on regexp_replace(upper(o.po_number), '[^A-Z0-9]', '', 'g') = wanted.key
      where o.job_id is not null and o.cancelled_at is null and o.environment = 'PROD'
      union all
      select distinct wanted.key, 'CHANGE_ORDER', c.job_id, null::bigint, null::integer, null::numeric, c.id, c.change_order_number::text
      from wanted join valtrim.change_orders c on c.status = 'APPROVED' and (
        regexp_replace(upper(c.change_order_number), '[^A-Z0-9]', '', 'g') = wanted.key
        or regexp_replace(upper(c.po_co_number), '[^A-Z0-9]', '', 'g') = wanted.key
        or exists (select 1 from valtrim.change_order_lines line where line.change_order_id = c.id
          and regexp_replace(upper(line.po_number), '[^A-Z0-9]', '', 'g') = wanted.key))
    )
    select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('key', key, 'source', source, 'jobId', job_id, 'lotId', lot_id,
      'draw', draw_number, 'amount', amount, 'changeOrderId', change_order_id, 'detail', detail))), '[]') from found
  );
end;
$$;

alter table valtrim.ai_usage drop constraint ai_usage_feature;
alter table valtrim.ai_usage add constraint ai_usage_feature
  check (feature in ('po_read', 'billing_assistant', 'payment_schedule', 'release_template', 'price_list', 'kb_orders', 'ar_checks'));

-- ---------------------------------------------------------------------------------------------------------
-- Who can call what

do $$
declare
  v_function regprocedure;
begin
  for v_function in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname = 'valtrim' and p.proname in ('create_ar_check', 'save_ar_check', 'apply_ar_check', 'reopen_ar_check', 'void_ar_check',
        'delete_ar_check', 'remove_ar_differences', 'undo_ar_adjustment', 'set_ar_change_order', 'ar_facts', 'ar_find_references',
        'claim_ar_check_read', 'save_ar_check_reading', 'fail_ar_check_read'))
      or (n.nspname = 'private' and p.proname in ('can_read_ar', 'require_ar_worker', 'keep_ar_money', 'ar_file_is_free', 'record_ar_event',
        'ar_check_label', 'ar_draft_check', 'ar_unbilled', 'ar_billed', 'ar_has_phase'))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_function);
    if v_function::text ~ '(claim_ar_check_read|save_ar_check_reading|fail_ar_check_read)' then
      execute format('grant execute on function %s to service_role', v_function);
    elsif v_function::text like 'valtrim.%' or v_function::text ~ '(can_read_ar|ar_file_is_free)' then
      execute format('grant execute on function %s to authenticated', v_function);
    end if;
  end loop;
end;
$$;

notify pgrst, 'reload schema';

commit;
