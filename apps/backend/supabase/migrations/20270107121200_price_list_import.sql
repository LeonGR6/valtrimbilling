-- Price list import: turning a Job's pricing documents into its Plans, Options and prices.
--
-- A person uploads the Job's documents (Valtrim proposals, builder Excel sheets, contracts,
-- exhibits, option lists, scans). The price-list-read Edge Function reads them, with code when it
-- knows the layout and with AI otherwise, checks every row with code and stores the result here
-- as a draft. Nothing reaches the catalog until a person reviews the rows, findings and questions
-- and applies them:
--
--   valtrim.price_list_settings        the decisions Valtrim made for a Job (Plan renames,
--                                      whether $0 Options are kept, notes for the reader), applied
--                                      on every read instead of being typed each time.
--   valtrim.price_list_imports         one read of a Job's documents: the files, what was read,
--                                      the findings, and whether it was applied.
--   price-list-documents (Storage)     the original files, private, {job_id}/{import_id}/{file}.
--   valtrim.apply_price_list_import    compares the rows with the Job's catalog (dry run) and, once
--                                      approved, creates the Plans and Options that are missing and
--                                      saves the prices in one transaction, through
--                                      apply_plan_option_changes and set_job_prices, so their rules
--                                      (effective-dated prices, pinned prices) do not change.
--
-- A Job can also start from its documents: they are read before the Job exists (job_id null, files
-- under new/{import_id}/), the Job form is filled with what they say, and
-- valtrim.attach_price_list_import ties the read to the Job once it is saved.
--
-- Everything is for Admin and Project Management, like the catalog and its prices. The rows that
-- are saved are the ones stored with the import, never rows sent by the browser: what was reviewed
-- is what is saved. Nothing is deleted: Plans and Options that the documents do not mention are
-- only reported.

begin;

-- Settings per Job ---------------------------------------------------------------------------

create table valtrim.price_list_settings (
  job_id bigint primary key references valtrim.jobs (id) on delete cascade,
  plan_renames jsonb not null default '[]'::jsonb,
  keep_zero_options boolean not null default false,
  notes text,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  constraint price_list_settings_renames_array check (jsonb_typeof(plan_renames) = 'array'),
  constraint price_list_settings_renames_count check (jsonb_array_length(plan_renames) <= 200),
  constraint price_list_settings_notes_length check (notes is null or char_length(notes) <= 4000)
);

comment on table valtrim.price_list_settings is
  'Decisions Valtrim made for a Job''s price list: Plan renames ([{from, to}]), whether $0 Options are kept, and notes the reader follows (Plans folded together, amounts split out as their own Option, finish variations).';

alter table valtrim.price_list_settings enable row level security;

create policy price_list_settings_select
on valtrim.price_list_settings for select to authenticated
using ((select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')));

revoke all on table valtrim.price_list_settings from anon, authenticated;
grant select on table valtrim.price_list_settings to authenticated;
grant all on table valtrim.price_list_settings to service_role;

-- Imports ------------------------------------------------------------------------------------

create table valtrim.price_list_imports (
  id uuid primary key default gen_random_uuid(),
  job_id bigint references valtrim.jobs (id) on delete cascade,
  status text not null default 'reading',
  method text,
  files jsonb not null default '[]'::jsonb,
  result jsonb,
  checks jsonb not null default '[]'::jsonb,
  model text,
  error text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  applied_by uuid,
  applied_at timestamptz,
  applied_summary jsonb,
  constraint price_list_imports_status check (status in ('reading', 'needs_review', 'failed', 'applied', 'discarded')),
  constraint price_list_imports_method check (method is null or method in ('code', 'ai', 'pasted', 'code_and_ai')),
  constraint price_list_imports_files_array check (jsonb_typeof(files) = 'array'),
  constraint price_list_imports_checks_array check (jsonb_typeof(checks) = 'array'),
  constraint price_list_imports_error_length check (error is null or char_length(error) <= 1000),
  constraint price_list_imports_applied_job check (status <> 'applied' or job_id is not null)
);

create index price_list_imports_job_created_idx on valtrim.price_list_imports (job_id, created_at desc);
create index price_list_imports_new_job_idx on valtrim.price_list_imports (created_at desc) where job_id is null;

comment on column valtrim.price_list_imports.job_id is
  'The Job the documents belong to; null while the Job they describe has not been created (attach_price_list_import sets it).';

comment on table valtrim.price_list_imports is
  'One read of a Job''s pricing documents: files (name, Storage path, type, size), result (rows, removed, billing_terms, findings, questions as the reader returned them), checks (findings from the code checks), and whether it was applied to the catalog.';

alter table valtrim.price_list_imports enable row level security;

create policy price_list_imports_select
on valtrim.price_list_imports for select to authenticated
using ((select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')));

revoke all on table valtrim.price_list_imports from anon, authenticated;
grant select on table valtrim.price_list_imports to authenticated;
grant all on table valtrim.price_list_imports to service_role;

-- The original files -------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'price-list-documents',
  'price-list-documents',
  false,
  26214400,
  array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'application/vnd.ms-excel.sheet.macroEnabled.12',
    'text/csv',
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/heic',
    'image/heif'
  ]::text[]
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create policy price_list_documents_objects_select
on storage.objects for select to authenticated
using (
  bucket_id = 'price-list-documents'
  and (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT'))
);

create policy price_list_documents_objects_insert
on storage.objects for insert to authenticated
with check (
  bucket_id = 'price-list-documents'
  and (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT'))
  and (
    (storage.foldername(name))[1] = 'new'
    or exists (
      select 1 from valtrim.jobs job
      where job.id::text = (storage.foldername(name))[1]
        and job.is_active
    )
  )
);

create policy price_list_documents_objects_delete
on storage.objects for delete to authenticated
using (
  bucket_id = 'price-list-documents'
  and (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT'))
);

-- AI usage counts this feature too -------------------------------------------------------------

alter table valtrim.ai_usage drop constraint ai_usage_feature;
alter table valtrim.ai_usage add constraint ai_usage_feature
  check (feature in ('po_read', 'billing_assistant', 'payment_schedule', 'release_template', 'price_list'));

comment on column valtrim.ai_usage.feature is
  'po_read = Purchase Order reader, billing_assistant = Ask Valtrim, payment_schedule = Payment Schedule reading, release_template = Release template analysis, price_list = Price list import.';

-- Saving the settings ------------------------------------------------------------------------

create function valtrim.save_price_list_settings(
  p_job_id bigint,
  p_plan_renames jsonb default '[]'::jsonb,
  p_keep_zero_options boolean default false,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_renames jsonb := coalesce(p_plan_renames, '[]'::jsonb);
  v_clean jsonb;
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
begin
  if (select auth.uid()) is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to change the price list settings'
      using errcode = '42501';
  end if;

  perform 1 from valtrim.jobs job where job.id = p_job_id and job.is_active;
  if not found then
    raise exception 'Select an active Job' using errcode = '23503';
  end if;

  if jsonb_typeof(v_renames) <> 'array' then
    raise exception 'The Plan renames are not in the expected format' using errcode = '23514';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(v_renames) item(value)
    where jsonb_typeof(item.value) <> 'object'
       or btrim(coalesce(item.value ->> 'from', '')) = ''
       or btrim(coalesce(item.value ->> 'to', '')) = ''
       or char_length(btrim(item.value ->> 'from')) > 40
       or char_length(btrim(item.value ->> 'to')) > 40
  ) then
    raise exception 'Each Plan rename needs a Plan and its new code (40 characters or fewer)'
      using errcode = '23514';
  end if;

  select coalesce(
    jsonb_agg(jsonb_build_object('from', btrim(item.value ->> 'from'), 'to', btrim(item.value ->> 'to'))
              order by item.ordinality),
    '[]'::jsonb
  )
  into v_clean
  from jsonb_array_elements(v_renames) with ordinality item(value, ordinality);

  if (
    select count(*) <> count(distinct upper(entry.value ->> 'from'))
    from jsonb_array_elements(v_clean) entry(value)
  ) then
    raise exception 'A Plan is renamed twice' using errcode = '23514';
  end if;

  if v_notes is not null and char_length(v_notes) > 4000 then
    raise exception 'The notes are over 4000 characters' using errcode = '23514';
  end if;

  insert into valtrim.price_list_settings (job_id, plan_renames, keep_zero_options, notes, updated_by, updated_at)
  values (p_job_id, v_clean, coalesce(p_keep_zero_options, false), v_notes, (select auth.uid()), now())
  on conflict (job_id) do update
  set plan_renames = excluded.plan_renames,
      keep_zero_options = excluded.keep_zero_options,
      notes = excluded.notes,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at;

  return jsonb_build_object(
    'job_id', p_job_id,
    'plan_renames', v_clean,
    'keep_zero_options', coalesce(p_keep_zero_options, false),
    'notes', v_notes
  );
end;
$$;

-- Leaving a read aside -----------------------------------------------------------------------

create function valtrim.discard_price_list_import(p_import_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to change price list imports'
      using errcode = '42501';
  end if;

  update valtrim.price_list_imports
  set status = 'discarded', updated_at = now()
  where id = p_import_id
    and status in ('reading', 'needs_review', 'failed');

  if not found then
    raise exception 'This read was already applied or set aside' using errcode = '23514';
  end if;
end;
$$;

-- A read that came before its Job ---------------------------------------------------------------

create function valtrim.attach_price_list_import(p_import_id uuid, p_job_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_import valtrim.price_list_imports%rowtype;
begin
  if (select auth.uid()) is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to change price list imports'
      using errcode = '42501';
  end if;

  select * into v_import from valtrim.price_list_imports where id = p_import_id for update;
  if not found then
    raise exception 'This read no longer exists' using errcode = '23503';
  end if;

  -- The same Job again (a retry after a lost answer) is not a problem.
  if v_import.job_id = p_job_id then
    return;
  end if;

  if v_import.job_id is not null or v_import.status <> 'needs_review' then
    raise exception 'This read already belongs to a Job or was set aside' using errcode = '23514';
  end if;

  perform 1 from valtrim.jobs job where job.id = p_job_id and job.is_active;
  if not found then
    raise exception 'Select an active Job' using errcode = '23503';
  end if;

  update valtrim.price_list_imports
  set job_id = p_job_id, updated_at = now()
  where id = p_import_id;
end;
$$;

-- Comparing with the catalog and applying ------------------------------------------------------
--
-- p_excluded: the indexes (0-based, in result.rows) of the rows the person left out.
-- p_dry_run:  true compares only and changes nothing; false applies.
--
-- Rows: kind plan | utility is a Plan line (plan = code, plan_name = name, price, hardware_price);
-- kind option is an Option of the Plan in its plan column (option = OPT #, description, price).
-- A Plan is matched by code (case ignored). An Option is matched in its Plan by OPT #; when the
-- Plan has several with that OPT #, by description. What does not match is created.
--
-- Returns { rows: [{ index, kind, action, plan_id, option_id, current_price,
-- current_hardware_price, price, hardware_price, note }], not_in_documents: [...], counts: {...},
-- applied: bool }. action: new | price_change | same.

create function valtrim.apply_price_list_import(
  p_import_id uuid,
  p_excluded integer[] default '{}'::integer[],
  p_dry_run boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_money constant text := '^-?[0-9]{1,12}(\.[0-9]{1,2})?$';
  v_actor_id uuid := (select auth.uid());
  v_import valtrim.price_list_imports%rowtype;
  v_excluded integer[] := coalesce(p_excluded, '{}'::integer[]);
  v_rows jsonb;
  v_bad record;
  v_plans jsonb;
  v_options jsonb;
  v_missing jsonb;
  v_counts jsonb;
  v_new_plans jsonb;
  v_option_adds jsonb;
  v_plan_updates jsonb;
  v_plan_prices jsonb;
  v_option_prices jsonb;
  v_catalog_result jsonb := null;
  v_price_result jsonb := null;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to change Plans, Options or prices'
      using errcode = '42501';
  end if;

  if coalesce(p_dry_run, true) then
    select * into v_import from valtrim.price_list_imports where id = p_import_id;
  else
    select * into v_import from valtrim.price_list_imports where id = p_import_id for update;
  end if;

  if not found then
    raise exception 'This read no longer exists' using errcode = '23503';
  end if;

  if v_import.status <> 'needs_review' then
    raise exception 'This read is % and cannot be applied', replace(v_import.status, '_', ' ')
      using errcode = '23514';
  end if;

  if v_import.job_id is null then
    raise exception 'Create the Job of this read first' using errcode = '23514';
  end if;

  perform 1 from valtrim.jobs job where job.id = v_import.job_id and job.is_active;
  if not found then
    raise exception 'The Job of this read is no longer active' using errcode = '23503';
  end if;

  v_rows := coalesce(v_import.result -> 'rows', '[]'::jsonb);
  if jsonb_typeof(v_rows) <> 'array' then
    raise exception 'The read has no rows' using errcode = '23514';
  end if;

  -- The rows that are kept, cleaned ------------------------------------------------------------

  create temporary table if not exists pg_temp.price_import_rows (
    idx integer primary key,
    kind text,
    plan_code text,
    option_code text,
    description text,
    plan_name text,
    price_text text,
    hardware_text text
  ) on commit drop;
  truncate pg_temp.price_import_rows;

  insert into pg_temp.price_import_rows
  select
    (src.ordinality - 1)::integer,
    lower(btrim(coalesce(src.value ->> 'kind', ''))),
    btrim(coalesce(src.value ->> 'plan', '')),
    btrim(coalesce(src.value ->> 'option', '')),
    btrim(coalesce(src.value ->> 'description', '')),
    btrim(coalesce(src.value ->> 'plan_name', '')),
    nullif(btrim(coalesce(src.value ->> 'price', '')), ''),
    nullif(btrim(coalesce(src.value ->> 'hardware_price', '')), '')
  from jsonb_array_elements(v_rows) with ordinality src(value, ordinality)
  where jsonb_typeof(src.value) = 'object'
    and not ((src.ordinality - 1)::integer = any (v_excluded));

  if not exists (select 1 from pg_temp.price_import_rows) then
    raise exception 'Every row is left out: nothing to apply' using errcode = '23514';
  end if;

  -- An Option without a description takes its OPT #, as the bulk edit does.
  update pg_temp.price_import_rows
  set description = option_code
  where kind = 'option' and description = '';

  -- Each kept row must be complete ----------------------------------------------------------

  select r.idx, r.kind, r.plan_code, r.option_code into v_bad
  from pg_temp.price_import_rows r
  where r.kind not in ('plan', 'utility', 'option')
  order by r.idx limit 1;
  if found then
    raise exception 'Row % is not a Plan, Utility or Option line. Leave it out', v_bad.idx + 1
      using errcode = '23514';
  end if;

  select r.idx into v_bad
  from pg_temp.price_import_rows r
  where r.plan_code = '' or char_length(r.plan_code) > 40
  order by r.idx limit 1;
  if found then
    raise exception 'Row % needs a Plan of 40 characters or fewer', v_bad.idx + 1
      using errcode = '23514';
  end if;

  select r.idx into v_bad
  from pg_temp.price_import_rows r
  where r.kind = 'option'
    and (r.option_code = '' or char_length(r.option_code) > 40 or char_length(r.description) > 240)
  order by r.idx limit 1;
  if found then
    raise exception 'Row % needs an OPT # (40 characters or fewer) and a description of 240 characters or fewer', v_bad.idx + 1
      using errcode = '23514';
  end if;

  select r.idx into v_bad
  from pg_temp.price_import_rows r
  where r.kind <> 'option' and char_length(r.plan_name) > 100
  order by r.idx limit 1;
  if found then
    raise exception 'Row % has a Plan name over 100 characters', v_bad.idx + 1
      using errcode = '23514';
  end if;

  select r.idx, r.plan_code, r.option_code into v_bad
  from pg_temp.price_import_rows r
  where r.price_text is null or r.price_text !~ c_money
  order by r.idx limit 1;
  if found then
    raise exception 'Row % (% %) has no price that can be saved. Leave it out or read again',
      v_bad.idx + 1, v_bad.plan_code, v_bad.option_code
      using errcode = '23514';
  end if;

  select r.idx into v_bad
  from pg_temp.price_import_rows r
  where r.kind <> 'option'
    and (
      r.price_text::numeric < 0
      or case
           when r.hardware_text is null then false
           when r.hardware_text !~ c_money then true
           else r.hardware_text::numeric < 0
         end
    )
  order by r.idx limit 1;
  if found then
    raise exception 'Row % is a Plan line with a negative or unreadable price', v_bad.idx + 1
      using errcode = '23514';
  end if;

  select upper(r.plan_code) as code into v_bad
  from pg_temp.price_import_rows r
  where r.kind <> 'option'
  group by upper(r.plan_code)
  having count(*) > 1
  limit 1;
  if found then
    raise exception 'Plan % has more than one Plan line. Leave one out', v_bad.code
      using errcode = '23514';
  end if;

  select upper(r.plan_code) as plan_code, r.option_code into v_bad
  from pg_temp.price_import_rows r
  where r.kind = 'option'
  group by upper(r.plan_code), r.option_code, lower(r.description)
  having count(*) > 1
  limit 1;
  if found then
    raise exception 'Option % of Plan % is repeated with the same description. Leave one out',
      v_bad.option_code, v_bad.plan_code
      using errcode = '23514';
  end if;

  select r.idx, r.plan_code into v_bad
  from pg_temp.price_import_rows r
  where r.kind = 'option'
    and not exists (
      select 1 from pg_temp.price_import_rows p
      where p.kind <> 'option' and upper(p.plan_code) = upper(r.plan_code)
    )
    and not exists (
      select 1 from valtrim.plans plan
      where plan.job_id = v_import.job_id and plan.is_active and upper(plan.code) = upper(r.plan_code)
    )
  order by r.idx limit 1;
  if found then
    raise exception 'Row % is an Option of Plan %, which has no Plan line and is not in the Job',
      v_bad.idx + 1, v_bad.plan_code
      using errcode = '23514';
  end if;

  -- Matching with the catalog ------------------------------------------------------------------

  select coalesce(jsonb_agg(entry order by (entry ->> 'index')::integer), '[]'::jsonb)
  into v_plans
  from (
    select jsonb_build_object(
      'index', r.idx,
      'kind', r.kind,
      'plan', r.plan_code,
      'plan_name', r.plan_name,
      'plan_id', cur.id,
      'current_code', cur.code,
      'current_name', cur.name,
      'current_price', cur.base_price,
      'current_hardware_price', cur.hardware_price,
      'price', r.price_text::numeric,
      'hardware_price', r.hardware_text::numeric,
      'action', case
        when cur.id is null then 'new'
        when cur.base_price is distinct from r.price_text::numeric
          or cur.hardware_price is distinct from r.hardware_text::numeric then 'price_change'
        else 'same'
      end,
      'rename', (
        cur.id is not null and r.plan_name <> ''
        and upper(btrim(cur.name)) = upper(btrim(cur.code))
        and r.plan_name <> cur.name
      ),
      'note', case
        when cur.id is not null and r.plan_name <> '' and r.plan_name <> cur.name
          and upper(btrim(cur.name)) <> upper(btrim(cur.code))
        then format('The Job calls it %s; the documents, %s. The name is kept.', cur.name, r.plan_name)
        else null
      end
    ) as entry
    from pg_temp.price_import_rows r
    left join lateral (
      select plan.id, plan.code, plan.name, price.base_price, price.hardware_price
      from valtrim.plans plan
      left join lateral (
        select pp.base_price, pp.hardware_price
        from valtrim.plan_prices pp
        where pp.plan_id = plan.id and pp.effective_to is null
        order by pp.effective_from desc
        limit 1
      ) price on true
      where plan.job_id = v_import.job_id
        and plan.is_active
        and upper(plan.code) = upper(r.plan_code)
      order by plan.id
      limit 1
    ) cur on true
    where r.kind <> 'option'
  ) matched(entry);

  select coalesce(jsonb_agg(entry order by (entry ->> 'index')::integer), '[]'::jsonb)
  into v_options
  from (
    select jsonb_build_object(
      'index', r.idx,
      'kind', r.kind,
      'plan', r.plan_code,
      'option', r.option_code,
      'description', r.description,
      'plan_id', plan.id,
      'option_id', cur.id,
      'current_description', cur.current_description,
      'current_price', cur.price,
      'current_not_applicable', coalesce(cur.is_not_applicable, false),
      'price', r.price_text::numeric,
      'action', case
        when cur.id is null then 'new'
        when cur.is_not_applicable or cur.price is distinct from r.price_text::numeric then 'price_change'
        else 'same'
      end,
      'note', case
        when cur.id is not null and lower(cur.current_description) <> lower(r.description)
        then format('The Job describes it as "%s". The description is kept.', cur.current_description)
        else null
      end
    ) as entry
    from pg_temp.price_import_rows r
    left join valtrim.plans plan
      on plan.job_id = v_import.job_id
     and plan.is_active
     and upper(plan.code) = upper(r.plan_code)
    left join lateral (
      select option.id,
             btrim(coalesce(option.description, option.name)) as current_description,
             price.price,
             price.is_not_applicable
      from valtrim.plan_options option
      left join lateral (
        select op.price, op.is_not_applicable
        from valtrim.option_prices op
        where op.option_id = option.id and op.effective_to is null
        order by op.effective_from desc
        limit 1
      ) price on true
      where option.plan_id = plan.id
        and option.is_active
        and upper(btrim(option.code)) = upper(r.option_code)
        and (
          (
            select count(*)
            from valtrim.plan_options same_code
            where same_code.plan_id = plan.id
              and same_code.is_active
              and upper(btrim(same_code.code)) = upper(r.option_code)
          ) = 1
          or lower(btrim(coalesce(option.description, option.name))) = lower(r.description)
        )
      order by option.id
      limit 1
    ) cur on true
    where r.kind = 'option'
  ) matched(entry);

  select entry ->> 'option' as option_code, entry ->> 'plan' as plan_code into v_bad
  from jsonb_array_elements(v_options) entry
  where entry ->> 'option_id' is not null
  group by entry ->> 'option_id', entry ->> 'option', entry ->> 'plan'
  having count(*) > 1
  limit 1;
  if found then
    raise exception 'Two rows are Option % of Plan %. Leave one out', v_bad.option_code, v_bad.plan_code
      using errcode = '23514';
  end if;

  -- What the Job has and the documents do not mention: reported, never deleted.
  select coalesce(jsonb_agg(entry), '[]'::jsonb)
  into v_missing
  from (
    select jsonb_build_object('kind', 'plan', 'plan', plan.code, 'plan_id', plan.id) as entry
    from valtrim.plans plan
    where plan.job_id = v_import.job_id
      and plan.is_active
      and not exists (
        select 1 from pg_temp.price_import_rows r where r.kind <> 'option' and upper(r.plan_code) = upper(plan.code)
      )
    union all
    select jsonb_build_object(
      'kind', 'option',
      'plan', plan.code,
      'option', option.code,
      'description', btrim(coalesce(option.description, option.name)),
      'option_id', option.id
    )
    from valtrim.plans plan
    join valtrim.plan_options option on option.plan_id = plan.id and option.is_active
    where plan.job_id = v_import.job_id
      and plan.is_active
      and exists (
        select 1 from pg_temp.price_import_rows r where r.kind <> 'option' and upper(r.plan_code) = upper(plan.code)
      )
      and not exists (
        select 1 from jsonb_array_elements(v_options) entry
        where (entry ->> 'option_id')::bigint = option.id
      )
  ) listed(entry);

  v_counts := jsonb_build_object(
    'plans_new', (select count(*) from jsonb_array_elements(v_plans) e where e ->> 'action' = 'new'),
    'plans_changed', (select count(*) from jsonb_array_elements(v_plans) e where e ->> 'action' = 'price_change'),
    'plans_same', (select count(*) from jsonb_array_elements(v_plans) e where e ->> 'action' = 'same'),
    'plans_renamed', (select count(*) from jsonb_array_elements(v_plans) e where (e ->> 'rename')::boolean),
    'options_new', (select count(*) from jsonb_array_elements(v_options) e where e ->> 'action' = 'new'),
    'options_changed', (select count(*) from jsonb_array_elements(v_options) e where e ->> 'action' = 'price_change'),
    'options_same', (select count(*) from jsonb_array_elements(v_options) e where e ->> 'action' = 'same'),
    'excluded', cardinality(v_excluded),
    'not_in_documents', jsonb_array_length(v_missing)
  );

  if coalesce(p_dry_run, true) then
    return jsonb_build_object(
      'rows', v_plans || v_options,
      'not_in_documents', v_missing,
      'counts', v_counts,
      'applied', false
    );
  end if;

  -- Applying: the catalog first, then the prices -------------------------------------------------

  select coalesce(jsonb_agg(jsonb_build_object(
    'code', p.value ->> 'plan',
    'name', p.value ->> 'plan_name',
    'options', coalesce((
      select jsonb_agg(jsonb_build_object('code', o.value ->> 'option', 'description', o.value ->> 'description')
                       order by (o.value ->> 'index')::integer)
      from jsonb_array_elements(v_options) o(value)
      where o.value ->> 'action' = 'new'
        and upper(o.value ->> 'plan') = upper(p.value ->> 'plan')
    ), '[]'::jsonb)
  ) order by (p.value ->> 'index')::integer), '[]'::jsonb)
  into v_new_plans
  from jsonb_array_elements(v_plans) p(value)
  where p.value ->> 'action' = 'new';

  select coalesce(jsonb_agg(jsonb_build_object(
    'plan_id', (o.value ->> 'plan_id')::bigint,
    'code', o.value ->> 'option',
    'description', o.value ->> 'description'
  ) order by (o.value ->> 'index')::integer), '[]'::jsonb)
  into v_option_adds
  from jsonb_array_elements(v_options) o(value)
  where o.value ->> 'action' = 'new'
    and o.value ->> 'plan_id' is not null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', (p.value ->> 'plan_id')::bigint,
    'code', p.value ->> 'current_code',
    'name', p.value ->> 'plan_name'
  )), '[]'::jsonb)
  into v_plan_updates
  from jsonb_array_elements(v_plans) p(value)
  where (p.value ->> 'rename')::boolean;

  if jsonb_array_length(v_new_plans) + jsonb_array_length(v_option_adds) + jsonb_array_length(v_plan_updates) > 0 then
    v_catalog_result := valtrim.apply_plan_option_changes(
      v_import.job_id,
      jsonb_build_object(
        'new_plans', v_new_plans,
        'option_adds', v_option_adds,
        'plan_updates', v_plan_updates
      )
    );
  end if;

  -- The ids of what was just created, then every price that is new or changed.
  select coalesce(jsonb_agg(jsonb_build_object(
    'plan_id', plan.id,
    'base_price', (p.value ->> 'price')::numeric,
    'hardware_price', (p.value ->> 'hardware_price')::numeric
  ) order by plan.id), '[]'::jsonb)
  into v_plan_prices
  from jsonb_array_elements(v_plans) p(value)
  join lateral (
    select plan.id
    from valtrim.plans plan
    where plan.job_id = v_import.job_id
      and plan.is_active
      and upper(plan.code) = upper(p.value ->> 'plan')
    order by plan.id
    limit 1
  ) plan on true
  where p.value ->> 'action' in ('new', 'price_change');

  select coalesce(jsonb_agg(jsonb_build_object(
    'option_id', option_id,
    'price', price,
    'not_applicable', false
  ) order by option_id), '[]'::jsonb)
  into v_option_prices
  from (
    select coalesce(
             (o.value ->> 'option_id')::bigint,
             (
               select option.id
               from valtrim.plans plan
               join valtrim.plan_options option on option.plan_id = plan.id and option.is_active
               where plan.job_id = v_import.job_id
                 and plan.is_active
                 and upper(plan.code) = upper(o.value ->> 'plan')
                 and upper(btrim(option.code)) = upper(o.value ->> 'option')
                 and lower(btrim(coalesce(option.description, option.name))) = lower(o.value ->> 'description')
               order by option.id desc
               limit 1
             )
           ) as option_id,
           (o.value ->> 'price')::numeric as price
    from jsonb_array_elements(v_options) o(value)
    where o.value ->> 'action' in ('new', 'price_change')
  ) resolved;

  if exists (
    select 1 from jsonb_array_elements(v_option_prices) e where e ->> 'option_id' is null
  ) then
    raise exception 'An Option could not be created. Nothing was saved'
      using errcode = 'P0001';
  end if;

  if jsonb_array_length(v_plan_prices) + jsonb_array_length(v_option_prices) > 0 then
    v_price_result := valtrim.set_job_prices(v_import.job_id, v_plan_prices, v_option_prices);
  end if;

  update valtrim.price_list_imports
  set status = 'applied',
      applied_by = v_actor_id,
      applied_at = now(),
      updated_at = now(),
      applied_summary = jsonb_build_object(
        'counts', v_counts,
        'excluded', to_jsonb(v_excluded),
        'catalog', v_catalog_result,
        'prices', v_price_result
      )
  where id = v_import.id;

  return jsonb_build_object(
    'rows', v_plans || v_options,
    'not_in_documents', v_missing,
    'counts', v_counts,
    'applied', true
  );
end;
$$;

revoke execute on function valtrim.save_price_list_settings(bigint, jsonb, boolean, text) from public, anon;
revoke execute on function valtrim.discard_price_list_import(uuid) from public, anon;
revoke execute on function valtrim.attach_price_list_import(uuid, bigint) from public, anon;
revoke execute on function valtrim.apply_price_list_import(uuid, integer[], boolean) from public, anon;
grant execute on function valtrim.save_price_list_settings(bigint, jsonb, boolean, text) to authenticated;
grant execute on function valtrim.discard_price_list_import(uuid) to authenticated;
grant execute on function valtrim.attach_price_list_import(uuid, bigint) to authenticated;
grant execute on function valtrim.apply_price_list_import(uuid, integer[], boolean) to authenticated;

commit;
