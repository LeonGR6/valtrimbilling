-- Generating the Release of a Package again with the other type (Progress / Final).
--
-- A Package holds one document of each kind (package_documents_fixed_type_uq), but this function looked for the saved
-- Release by its type too. With a Progress saved and a Final generated it found none, tried to add a second Release and
-- failed with "duplicate key value violates unique constraint". It happened on the Extra / COs, whose type is chosen by
-- hand, and on any Package whose Release changes of type.
--
-- Now the saved Release is found whatever its type is, and the new one takes its place: file, type and date. The path of
-- the replaced PDF is returned as before, so the app removes it from Storage. Nothing else changes.

begin;

set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.register_package_release(p_package_id bigint, p_release_type valtrim.release_type, p_storage_path text, p_original_name text, p_size_bytes bigint, p_sha256 text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor_id uuid := (select auth.uid());
  v_package valtrim.draw_packages%rowtype;
  v_label text;
  v_document_id bigint;
  v_old_file_id bigint;
  v_old_path text;
  v_file_id bigint;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'ACCOUNTING', 'DRAW_INVOICE')) then
    raise exception 'You do not have permission to save Package documents'
      using errcode = '42501';
  end if;

  if p_release_type is null then
    raise exception 'Select the Release type'
      using errcode = '23514';
  end if;

  select package.*
    into v_package
  from valtrim.draw_packages package
  where package.id = p_package_id;

  if not found then
    raise exception 'The Package is no longer available'
      using errcode = '23503';
  end if;

  if not exists (
    select 1
    from valtrim.release_templates template
    where template.job_id = v_package.job_id
      and template.release_type = p_release_type
      and template.status = 'confirmed'
  ) then
    raise exception 'The Job has no confirmed template for this Release type'
      using errcode = '23514';
  end if;

  if p_storage_path is null
     or p_storage_path !~ (
       '^'
       || p_package_id::text
       || '/release/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.]pdf$'
     ) then
    raise exception 'The Storage path does not match the Package'
      using errcode = '23514';
  end if;

  if p_original_name is null
     or btrim(p_original_name) = ''
     or char_length(p_original_name) > 255
     or position('/' in p_original_name) > 0
     or position(chr(92) in p_original_name) > 0
     or lower(right(p_original_name, 4)) <> '.pdf' then
    raise exception 'Use a valid PDF file name with 255 characters or fewer'
      using errcode = '23514';
  end if;

  if p_size_bytes is null or p_size_bytes not between 1 and 26214400 then
    raise exception 'PDF files must be 25 MB or smaller'
      using errcode = '23514';
  end if;

  if p_sha256 is not null and p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'The file checksum is not valid'
      using errcode = '23514';
  end if;

  if not exists (
    select 1
    from storage.objects object
    where object.bucket_id = 'package-documents'
      and object.name = p_storage_path
      and object.owner_id = v_actor_id::text
  ) then
    raise exception 'The uploaded PDF could not be found in private Storage'
      using errcode = '23503';
  end if;

  v_label := private.release_type_label(p_release_type);

  -- A Package has one Release (package_documents_fixed_type_uq): whatever its type, the new one takes its place.
  select document.id, document.file_id, file.object_path
    into v_document_id, v_old_file_id, v_old_path
  from valtrim.package_documents document
  left join valtrim.stored_files file on file.id = document.file_id
  where document.package_id = p_package_id
    and document.document_type = 'RELEASE'
  for update of document;

  insert into valtrim.stored_files (
    bucket_id,
    object_path,
    original_filename,
    mime_type,
    size_bytes,
    sha256,
    uploaded_by
  ) values (
    'package-documents',
    p_storage_path,
    btrim(p_original_name),
    'application/pdf',
    p_size_bytes,
    p_sha256,
    v_actor_id
  )
  returning id into v_file_id;

  if v_document_id is null then
    insert into valtrim.package_documents (
      package_id,
      document_type,
      label,
      is_required,
      status,
      file_id,
      completed_at,
      completed_by
    ) values (
      p_package_id,
      'RELEASE',
      v_label,
      false,
      'COMPLETE',
      v_file_id,
      now(),
      v_actor_id
    )
    returning id into v_document_id;
  else
    update valtrim.package_documents document
    set label = v_label,
        status = 'COMPLETE',
        file_id = v_file_id,
        completed_at = now(),
        completed_by = v_actor_id,
        updated_at = now()
    where document.id = v_document_id;

    delete from valtrim.stored_files file
    where file.id = v_old_file_id;
  end if;

  return jsonb_build_object(
    'document_id', v_document_id,
    'replaced_storage_path', v_old_path
  );
end;
$function$;

commit;
