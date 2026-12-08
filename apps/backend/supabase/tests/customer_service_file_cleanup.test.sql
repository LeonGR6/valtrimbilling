begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Nightly cleanup of Customer Service files without an owner (finding 4, 8 Dec 2026). The
-- files below are Storage metadata only: no binary is uploaded and nothing leaves the
-- transaction, which is rolled back.

-- A bucket outside Customer Service, to prove it is never read.
insert into storage.buckets (id, name, public) values ('pgtap-other-bucket', 'pgtap-other-bucket', false);

insert into storage.objects (bucket_id, name, metadata, created_at) values
  ('customer-service-photos', 'pgtap/orphan-photo.webp', '{"size":1000}', now() - interval '2 days'),
  ('customer-service-photos', 'pgtap/recent-photo.webp', '{"size":1000}', now() - interval '1 hour'),
  ('customer-service-photos', 'pgtap/.emptyFolderPlaceholder', '{"size":0}', now() - interval '2 days'),
  ('customer-service-sources', 'pgtap/orphan-source.pdf', '{"size":2000}', now() - interval '3 days'),
  ('customer-service-imports', 'pgtap/forgotten-email.pdf', '{"size":3000}', now() - interval '2 days'),
  ('customer-service-imports', 'pgtap/recent-email.pdf', '{"size":3000}', now() - interval '1 hour'),
  ('pgtap-other-bucket', 'pgtap/other-module.pdf', '{"size":4000}', now() - interval '2 days');

-- File records: one nothing uses any more (its request or email was deleted by hand) and
-- one just uploaded.
insert into valtrim.stored_files (bucket_id, object_path, original_filename, mime_type, size_bytes, created_at) values
  ('customer-service-imports', 'pgtap/forgotten-email.pdf', 'forgotten.pdf', 'application/pdf', 3000, now() - interval '2 days'),
  ('customer-service-imports', 'pgtap/recent-email.pdf', 'recent.pdf', 'application/pdf', 3000, now() - interval '1 hour');

create temporary table cleanup_before as
select count(*) filter (where bucket_id in ('customer-service-sources', 'customer-service-imports')) as cs_records
from valtrim.stored_files;

create temporary table cleanup_run as
select valtrim.prepare_customer_service_file_cleanup(500) as result;
create temporary table cleanup_paths as
select file ->> 'bucketId' as bucket_id, file ->> 'objectPath' as object_path, (file ->> 'sizeBytes')::bigint as size_bytes
from cleanup_run cross join lateral jsonb_array_elements(result -> 'files') file;

select ok(exists (select 1 from cleanup_paths where bucket_id = 'customer-service-photos' and object_path = 'pgtap/orphan-photo.webp'),
  'A photo without its photo record and older than a day is listed');
select is((select size_bytes from cleanup_paths where object_path = 'pgtap/orphan-photo.webp'), 1000::bigint,
  'with its size');
select ok(exists (select 1 from cleanup_paths where bucket_id = 'customer-service-sources' and object_path = 'pgtap/orphan-source.pdf'),
  'A source PDF without a file record is listed');
select ok(not exists (select 1 from cleanup_paths where object_path in ('pgtap/recent-photo.webp', 'pgtap/recent-email.pdf')),
  'A file less than a day old is never listed, even without an owner');
select ok(not exists (select 1 from cleanup_paths where object_path like '%.emptyFolderPlaceholder'),
  'The dashboard''s empty folder marker is left alone');
select ok(not exists (select 1 from cleanup_paths where bucket_id not in
    ('customer-service-photos', 'customer-service-sources', 'customer-service-imports')),
  'Only the three Customer Service buckets are read');

-- A record nothing uses is forgotten, so its file is listed; one still in use is kept.
select ok(not exists (select 1 from valtrim.stored_files where object_path = 'pgtap/forgotten-email.pdf'),
  'A file record of a deleted email is forgotten');
select ok(exists (select 1 from cleanup_paths where bucket_id = 'customer-service-imports' and object_path = 'pgtap/forgotten-email.pdf'),
  'and its file is listed in the same run');
select ok(exists (select 1 from valtrim.stored_files where object_path = 'pgtap/recent-email.pdf'),
  'A file record less than a day old is kept');
select is((select (result ->> 'recordsForgotten')::integer from cleanup_run), 1, 'Only that record is forgotten');
select is((select count(*) from valtrim.stored_files where bucket_id in ('customer-service-sources', 'customer-service-imports')),
  (select cs_records - 1 from cleanup_before), 'Every record still used by a request or an email is kept');

-- The real files in use are never listed.
select ok(not exists (select 1 from cleanup_paths path join valtrim.service_request_photos photo
    on photo.object_path = path.object_path and path.bucket_id = 'customer-service-photos'),
  'No stored email photo is listed');
select ok(not exists (select 1 from cleanup_paths path join valtrim.stored_files stored
    on stored.bucket_id = path.bucket_id and stored.object_path = path.object_path),
  'No file with a record is listed');
select ok(not exists (
  select 1 from cleanup_paths path
  join valtrim.service_request_imports import_row on true
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(import_row.source_manifest) = 'array' then import_row.source_manifest else '[]'::jsonb end) file
  where file ->> 'objectPath' = path.object_path
), 'No file an email import names is listed');

-- A second run in the same night forgets nothing more, and the limit holds.
select is((valtrim.prepare_customer_service_file_cleanup(500) ->> 'recordsForgotten')::integer, 0,
  'A second run finds no more records to forget');
select ok(jsonb_array_length(valtrim.prepare_customer_service_file_cleanup(1) -> 'files') <= 1, 'The limit caps the list');

-- Only the scheduled function runs it, every night, and System status follows it.
select ok(not has_function_privilege('authenticated', 'valtrim.prepare_customer_service_file_cleanup(integer)', 'execute'),
  'A signed-in user cannot run the cleanup');
select ok(has_function_privilege('service_role', 'valtrim.prepare_customer_service_file_cleanup(integer)', 'execute'),
  'The server can');
select ok(exists (select 1 from valtrim.service_automation_runs where job = 'FILE_CLEANUP'),
  'The cleanup is monitored with the other tasks');
select lives_ok($$
  insert into private.customer_service_scheduled_calls (job, pass, expires_at)
  values ('FILE_CLEANUP', gen_random_uuid(), now() + interval '1 minute')
  on conflict (job) do update set pass = excluded.pass
$$, 'The scheduler can issue its single-use pass');
select is((select schedule from cron.job where jobname = 'customer-service-file-cleanup'), '0 11 * * *',
  'It runs every night at 11:00 UTC');

select * from finish();
rollback;
