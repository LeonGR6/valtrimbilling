-- Extras / Change Orders: a builder's Purchase Order PDF can be uploaded before its Job is known.
--
-- Until now a PDF was uploaded into the Documents of a Job the person chose first. Now the PDF comes first:
-- it is uploaded, read (the builder, the project, the Lots, who asked for it) and the screen works out the
-- Job from what was read. A PDF whose Job could not be worked out waits with no Job until the person chooses
-- it; nothing is lost meanwhile.
--
--   change_order_po_files.job_id   may be empty: the PDF waits for a Job. Storage path "inbox/<uuid>.pdf".
--   change_order_pos.job_id        follows its PDF.
--   assign_change_order_po_file    gives a PDF (and the orders read from it) its Job, or moves it to another.
--   change_order_pos.community_text / requested_by_text, change_order_po_lines.place
--                                  more of what the reading finds: another name of the community printed on
--                                  the order, who at the builder asked for it, and where the work is when it
--                                  is not on a Lot ("Sales Office").
--
-- The same PDF cannot wait twice. Reading, uploading and deleting stay with the same roles as before.

begin;

set local lock_timeout = '5s';

alter table valtrim.change_order_po_files alter column job_id drop not null;
alter table valtrim.change_order_pos alter column job_id drop not null;

create unique index change_order_po_files_waiting_sha_idx
  on valtrim.change_order_po_files (content_sha256)
  where job_id is null;

alter table valtrim.change_order_pos
  add column community_text varchar(200),
  add column requested_by_text varchar(100);

alter table valtrim.change_order_po_lines
  add column place varchar(100);

comment on column valtrim.change_order_po_files.job_id is
  'The Job the PDF belongs to; empty while it waits for someone to choose it.';
comment on column valtrim.change_order_pos.community_text is
  'Another name of the community or subdivision printed on the order, as printed.';
comment on column valtrim.change_order_pos.requested_by_text is
  'Who at the builder asked for or issued the order, as printed.';
comment on column valtrim.change_order_po_lines.place is
  'Where the work is when it is not on a Lot (Sales Office, Design Center), as printed.';

-- Storage: the PDFs waiting for a Job live under "inbox/" ------------------------------------------------

alter policy change_order_pos_objects_select on storage.objects
using (
  bucket_id = 'change-order-pos'
  and (select private.is_active_user())
  and (
    (storage.foldername(name))[1] = 'inbox'
    or exists (
      select 1 from valtrim.jobs job
      where job.id::text = (storage.foldername(name))[1]
    )
  )
);

alter policy change_order_pos_objects_insert on storage.objects
with check (
  bucket_id = 'change-order-pos'
  and (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING'))
  and lower(right(name, 4)) = '.pdf'
  and (
    (storage.foldername(name))[1] = 'inbox'
    or exists (
      select 1 from valtrim.jobs job
      where job.id::text = (storage.foldername(name))[1]
        and job.is_active
    )
  )
);

alter policy change_order_pos_objects_delete on storage.objects
using (
  bucket_id = 'change-order-pos'
  and (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING'))
  and (
    (storage.foldername(name))[1] = 'inbox'
    or exists (
      select 1 from valtrim.jobs job
      where job.id::text = (storage.foldername(name))[1]
    )
  )
);

-- Registering a PDF: with a Job as before, or with none (p_job_id null) under "inbox/" ---------------------

create or replace function private.register_change_order_po_file(
  p_job_id bigint,
  p_storage_path text,
  p_original_name text,
  p_size_bytes bigint,
  p_content_sha256 text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_file_id uuid;
  v_existing_name text;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING')) then
    raise exception 'You do not have permission to upload Purchase Orders'
      using errcode = '42501';
  end if;

  if p_job_id is not null
     and not exists (select 1 from valtrim.jobs job where job.id = p_job_id and job.is_active) then
    raise exception 'Select an active Job'
      using errcode = '23503';
  end if;

  if p_storage_path is null
     or p_storage_path !~ (
       '^' || coalesce(p_job_id::text, 'inbox')
       || '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.]pdf$'
     ) then
    raise exception 'The Storage path does not match the Job'
      using errcode = '23514';
  end if;

  if p_original_name is null
     or btrim(p_original_name) = ''
     or char_length(btrim(p_original_name)) > 255
     or position('/' in p_original_name) > 0
     or position(chr(92) in p_original_name) > 0
     or lower(right(btrim(p_original_name), 4)) <> '.pdf' then
    raise exception 'Use a valid PDF file name with 255 characters or fewer'
      using errcode = '23514';
  end if;

  if p_size_bytes is null or p_size_bytes not between 1 and 26214400 then
    raise exception 'PDF files must be 25 MB or smaller'
      using errcode = '23514';
  end if;

  if p_content_sha256 is null or p_content_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The PDF fingerprint is not valid'
      using errcode = '23514';
  end if;

  select file.original_name into v_existing_name
  from valtrim.change_order_po_files file
  where file.job_id is not distinct from p_job_id and file.content_sha256 = p_content_sha256;

  if found then
    if p_job_id is null then
      raise exception 'This PDF was already uploaded as % and is waiting for its Job', v_existing_name
        using errcode = '23505';
    end if;
    raise exception 'This PDF was already uploaded to this Job as %', v_existing_name
      using errcode = '23505';
  end if;

  if not exists (
    select 1 from storage.objects object
    where object.bucket_id = 'change-order-pos'
      and object.name = p_storage_path
      and object.owner_id = v_actor_id::text
  ) then
    raise exception 'The uploaded PDF could not be found in private Storage'
      using errcode = '23503';
  end if;

  insert into valtrim.change_order_po_files (
    job_id, storage_path, original_name, size_bytes, content_sha256, uploaded_by
  ) values (
    p_job_id, p_storage_path, btrim(p_original_name), p_size_bytes, p_content_sha256, v_actor_id
  )
  returning id into v_file_id;

  return v_file_id;
end;
$$;

-- Giving a PDF its Job (or moving it to another): the orders read from it go along. The PDF stays where it
-- is in Storage; only the record says which Job it belongs to. Extras / COs already created are not moved.
create function private.assign_change_order_po_file(p_file_id uuid, p_job_id bigint)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_file valtrim.change_order_po_files%rowtype;
  v_existing_name text;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING')) then
    raise exception 'You do not have permission to manage Purchase Orders'
      using errcode = '42501';
  end if;

  if p_job_id is null
     or not exists (select 1 from valtrim.jobs job where job.id = p_job_id and job.is_active) then
    raise exception 'Select an active Job'
      using errcode = '23503';
  end if;

  select file.* into v_file
  from valtrim.change_order_po_files file
  where file.id = p_file_id
  for update;

  if not found then
    raise exception 'The Purchase Order PDF is no longer available'
      using errcode = 'P0002';
  end if;

  if v_file.job_id is not distinct from p_job_id then
    return v_file.id;
  end if;

  select file.original_name into v_existing_name
  from valtrim.change_order_po_files file
  where file.job_id = p_job_id
    and file.content_sha256 = v_file.content_sha256
    and file.id <> v_file.id;

  if found then
    raise exception 'This PDF is already in the Documents of that Job as %', v_existing_name
      using errcode = '23505';
  end if;

  update valtrim.change_order_po_files set job_id = p_job_id where id = v_file.id;
  update valtrim.change_order_pos set job_id = p_job_id where file_id = v_file.id;

  return v_file.id;
end;
$$;

create function valtrim.assign_change_order_po_file(p_file_id uuid, p_job_id bigint)
returns uuid
language sql
security invoker
set search_path = ''
as $$
  select private.assign_change_order_po_file(p_file_id, p_job_id);
$$;

revoke execute on function private.assign_change_order_po_file(uuid, bigint) from public, anon, authenticated;
revoke execute on function valtrim.assign_change_order_po_file(uuid, bigint) from public, anon, authenticated;
grant execute on function private.assign_change_order_po_file(uuid, bigint) to authenticated, service_role;
grant execute on function valtrim.assign_change_order_po_file(uuid, bigint) to authenticated, service_role;

comment on function valtrim.assign_change_order_po_file(uuid, bigint) is
  'Gives a Purchase Order PDF (and the orders read from it) its Job, or moves it to another. ADMIN, PROJECT_MANAGEMENT and SCHEDULING only.';

-- Reading: a PDF with no Job is read like any other ----------------------------------------------------

-- Marks a PDF as being read. Refused while another reading of it started less than five minutes ago.
-- Returns the Job of the PDF (empty while it waits for one).
create or replace function valtrim.claim_change_order_po_read(p_file_id uuid)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_id bigint;
begin
  update valtrim.change_order_po_files file
  set read_status = 'READING', read_started_at = now(), read_error = null
  where file.id = p_file_id
    and (file.read_status <> 'READING' or file.read_started_at < now() - interval '5 minutes')
  returning file.job_id into v_job_id;

  if not found then
    if exists (select 1 from valtrim.change_order_po_files where id = p_file_id) then
      raise exception 'This PDF is already being read. Wait a moment.'
        using errcode = '55P03';
    end if;
    raise exception 'The Purchase Order PDF is no longer available'
      using errcode = 'P0002';
  end if;
  return v_job_id;
end;
$$;

-- Saves what was read, replacing what an earlier reading found. p_orders: an array of
-- { number, number_label, kind, pages[], date, builder, project, community, requested_by, description,
--   total, net_total, other_numbers[], warnings[], lines: [{ lots[], lots_text, lots_checked, phase,
--   building, plan, place, description, amount }] } with amounts in dollars.
create or replace function valtrim.save_change_order_po_read(
  p_file_id uuid,
  p_orders jsonb,
  p_model text,
  p_page_count integer,
  p_ocr_pages integer[]
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_id bigint;
  v_order jsonb;
  v_line jsonb;
  v_po_id bigint;
  v_position integer := 0;
  v_line_number integer;
begin
  select file.job_id into v_job_id
  from valtrim.change_order_po_files file
  where file.id = p_file_id
  for update;
  if not found then
    raise exception 'The Purchase Order PDF is no longer available'
      using errcode = 'P0002';
  end if;
  if jsonb_typeof(p_orders) <> 'array' then
    raise exception 'The orders must be a list'
      using errcode = '22023';
  end if;

  delete from valtrim.change_order_pos where file_id = p_file_id;

  for v_order in select value from jsonb_array_elements(p_orders)
  loop
    v_position := v_position + 1;
    insert into valtrim.change_order_pos (
      file_id, job_id, position, po_number, number_label, document_kind, issued_date, pages,
      builder_text, project_text, community_text, requested_by_text, description,
      total_amount, net_amount, other_numbers, warnings
    ) values (
      p_file_id,
      v_job_id,
      v_position,
      nullif(btrim(v_order ->> 'number'), ''),
      nullif(btrim(v_order ->> 'number_label'), ''),
      coalesce(v_order ->> 'kind', 'OTHER'),
      (v_order ->> 'date')::date,
      coalesce(array(select jsonb_array_elements_text(coalesce(v_order -> 'pages', '[]'::jsonb))::integer), '{}'),
      nullif(btrim(v_order ->> 'builder'), ''),
      nullif(btrim(v_order ->> 'project'), ''),
      nullif(left(btrim(v_order ->> 'community'), 200), ''),
      nullif(left(btrim(v_order ->> 'requested_by'), 100), ''),
      nullif(btrim(v_order ->> 'description'), ''),
      (v_order ->> 'total')::numeric,
      (v_order ->> 'net_total')::numeric,
      coalesce(v_order -> 'other_numbers', '[]'::jsonb),
      coalesce(v_order -> 'warnings', '[]'::jsonb)
    )
    returning id into v_po_id;

    v_line_number := 0;
    for v_line in select value from jsonb_array_elements(coalesce(v_order -> 'lines', '[]'::jsonb))
    loop
      v_line_number := v_line_number + 1;
      insert into valtrim.change_order_po_lines (
        po_id, line_number, lots, lots_text, lots_checked, phase, building, plan, place, description, amount
      ) values (
        v_po_id,
        v_line_number,
        coalesce(array(select jsonb_array_elements_text(coalesce(v_line -> 'lots', '[]'::jsonb))), '{}'),
        nullif(btrim(v_line ->> 'lots_text'), ''),
        coalesce((v_line ->> 'lots_checked')::boolean, false),
        nullif(btrim(v_line ->> 'phase'), ''),
        nullif(btrim(v_line ->> 'building'), ''),
        nullif(btrim(v_line ->> 'plan'), ''),
        nullif(left(btrim(v_line ->> 'place'), 100), ''),
        nullif(btrim(v_line ->> 'description'), ''),
        (v_line ->> 'amount')::numeric
      );
    end loop;
  end loop;

  update valtrim.change_order_po_files
  set read_status = 'READ',
      read_at = now(),
      read_error = null,
      read_model = left(p_model, 80),
      page_count = p_page_count,
      ocr_pages = coalesce(p_ocr_pages, '{}')
  where id = p_file_id;

  return v_position;
end;
$$;

comment on table valtrim.change_order_po_files is
  'Builder Purchase Order PDFs uploaded for the Extras / Change Orders: in the Documents of a Job, or waiting for one.';
comment on function valtrim.register_change_order_po_file(bigint, text, text, bigint, text) is
  'Registers a Purchase Order PDF after its private Storage upload, for a Job or with none yet (waiting for one). ADMIN, PROJECT_MANAGEMENT and SCHEDULING only.';

notify pgrst, 'reload schema';

commit;
