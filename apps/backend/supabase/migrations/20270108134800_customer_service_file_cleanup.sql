-- Nightly cleanup of Customer Service files without an owner (finding 4, decided 8 Dec 2026).
--
-- The app cannot delete a request, and the database keeps one that came from an email. But a
-- request or an email import deleted by hand in SQL (for example, test data removed before
-- going live) leaves its files in Storage: Supabase does not let SQL delete them
-- (storage.protect_delete), so photos of homes and customer emails would stay there forever,
-- with no screen that shows them.
--
-- Each night pg_cron calls the Edge Function customer-service-file-cleanup. It asks
-- prepare_customer_service_file_cleanup which files no longer have an owner and removes them
-- through the Storage API. Only the three Customer Service buckets are read, and a file is
-- removed only when nothing refers to it and it is more than 24 hours old, so a file being
-- uploaded right now is never touched. The run shows in System status like the other tasks.
begin;

-- 1. The task joins the scheduled tasks and the monitoring.
alter table private.customer_service_scheduled_calls drop constraint customer_service_scheduled_calls_job_check;
alter table private.customer_service_scheduled_calls add constraint customer_service_scheduled_calls_job_check
  check (job in ('APPOINTMENT_TRANSITIONS', 'EMAIL_PHOTOS', 'PROPOSAL_REMINDERS', 'VISIT_REMINDERS', 'TRAVEL_CHECK',
    'FILE_CLEANUP'));

alter table valtrim.service_automation_runs drop constraint service_automation_runs_job_check;
alter table valtrim.service_automation_runs add constraint service_automation_runs_job_check
  check (job in ('APPOINTMENT_TRANSITIONS', 'EMAIL_PHOTOS', 'PROPOSAL_REMINDERS', 'VISIT_REMINDERS', 'TRAVEL_CHECK',
    'EMAIL_SYNC', 'EMAIL_IMPORTS', 'FILE_CLEANUP'));
insert into valtrim.service_automation_runs (job) values ('FILE_CLEANUP')
on conflict (job) do nothing;

-- 2. What the night's cleanup removes. First it forgets the file records of the PDF and
-- email buckets that nothing uses any more (their request or email import was deleted);
-- a record that any table still refers to is kept, because its foreign key refuses the
-- delete. Then it lists the files of the three buckets that have no record, or no photo,
-- pointing to them. The Edge Function removes those through the Storage API; a file it
-- could not remove has no record left, so the next night lists it again.
create function valtrim.prepare_customer_service_file_cleanup(p_limit integer default 500)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cutoff timestamptz := clock_timestamp() - interval '24 hours';
  v_limit integer := least(greatest(coalesce(p_limit, 500), 1), 1000);
  v_record record;
  v_forgotten integer := 0;
  v_files jsonb;
  v_import_file_ids bigint[];
  v_import_paths text[];
begin
  -- Files an email import still names, by record or by path, even before it is linked.
  select
    coalesce(array_agg((ref ->> 'fileId')::bigint) filter (where ref ->> 'fileId' ~ '^[0-9]{1,18}$'), '{}'),
    coalesce(array_agg(ref ->> 'objectPath') filter (where ref ->> 'objectPath' is not null), '{}')
  into v_import_file_ids, v_import_paths
  from valtrim.service_request_imports import_row
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(import_row.attachment_refs) = 'array' then import_row.attachment_refs else '[]'::jsonb end
    || case when jsonb_typeof(import_row.source_manifest) = 'array' then import_row.source_manifest else '[]'::jsonb end
  ) ref
  where jsonb_typeof(ref) = 'object';

  for v_record in
    select stored.id
    from valtrim.stored_files stored
    where stored.bucket_id in ('customer-service-sources', 'customer-service-imports')
      and stored.created_at < v_cutoff
      and not exists (select 1 from valtrim.service_request_sources used where used.file_id = stored.id)
      and not exists (select 1 from valtrim.service_request_attachments used where used.file_id = stored.id)
      and not exists (select 1 from valtrim.service_request_import_files used where used.file_id = stored.id)
      and not (stored.id = any(v_import_file_ids) or stored.object_path = any(v_import_paths))
    order by stored.id
    limit v_limit
  loop
    begin
      delete from valtrim.stored_files where id = v_record.id;
      v_forgotten := v_forgotten + 1;
    exception when foreign_key_violation then
      -- Another table still uses it: it is not an orphan.
      null;
    end;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object(
      'bucketId', orphan.bucket_id,
      'objectPath', orphan.name,
      'sizeBytes', orphan.size_bytes
    ) order by orphan.bucket_id, orphan.name), '[]'::jsonb)
  into v_files
  from (
    select stored_object.bucket_id, stored_object.name,
      coalesce((stored_object.metadata ->> 'size')::bigint, 0) as size_bytes
    from storage.objects stored_object
    where stored_object.bucket_id in ('customer-service-photos', 'customer-service-sources', 'customer-service-imports')
      and stored_object.created_at < v_cutoff
      -- The empty marker the Supabase dashboard leaves in a folder it created.
      and stored_object.name !~ '(^|/)[.]emptyFolderPlaceholder$'
      and case stored_object.bucket_id
        when 'customer-service-photos' then not exists (
          select 1 from valtrim.service_request_photos photo where photo.object_path = stored_object.name)
        else not exists (
          select 1 from valtrim.stored_files stored
          where stored.bucket_id = stored_object.bucket_id and stored.object_path = stored_object.name)
          and not stored_object.name = any(v_import_paths)
      end
    order by stored_object.bucket_id, stored_object.name
    limit v_limit
  ) orphan;

  return jsonb_build_object('recordsForgotten', v_forgotten, 'files', v_files, 'limit', v_limit);
end;
$$;

revoke all on function valtrim.prepare_customer_service_file_cleanup(integer) from public, anon, authenticated;
grant execute on function valtrim.prepare_customer_service_file_cleanup(integer) to service_role;
comment on function valtrim.prepare_customer_service_file_cleanup(integer) is
  'Service role only. Forgets unused Customer Service file records and lists files of the three Customer Service buckets that nothing refers to and are older than 24 hours, for the nightly cleanup (finding 4, 8 Dec 2026).';

-- 3. Every night at 11:00 UTC: 3:00 AM in California in winter, 4:00 AM in summer.
select cron.schedule('customer-service-file-cleanup', '0 11 * * *', $cron$
  select private.call_customer_service_scheduled_task('FILE_CLEANUP', 'customer-service-file-cleanup', 60000);
  delete from cron.job_run_details
  where jobid = (select jobid from cron.job where jobname = 'customer-service-file-cleanup')
    and end_time < now() - interval '30 days';
$cron$);

notify pgrst, 'reload schema';

commit;
