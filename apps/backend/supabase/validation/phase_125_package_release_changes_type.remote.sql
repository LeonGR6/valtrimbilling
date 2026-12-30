-- The Release of a Package saved again with the other type, against the real database, inside a transaction that is
-- rolled back. Run it after the migration 20270108137560; every row of the last result must have ok = true.
-- It uses the Package of an Extra / CO that has a saved Release and Storage rows of its own; nothing is left.

begin;

set local lock_timeout = '5s';

create temporary table sp_results (step serial primary key, name text not null, ok boolean not null, detail text)
on commit drop;

create temporary table sp_ctx on commit drop as
select document.package_id, document.id as document_id, document.file_id, file.object_path as first_path,
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1) as admin_id,
  document.package_id || '/release/' || gen_random_uuid() || '.pdf' as final_path,
  document.package_id || '/release/' || gen_random_uuid() || '.pdf' as final_again_path,
  document.package_id || '/release/' || gen_random_uuid() || '.pdf' as progress_path
from valtrim.package_documents document
join valtrim.stored_files file on file.id = document.file_id
join valtrim.draw_packages package on package.id = document.package_id
where document.document_type = 'RELEASE' and package.change_order_id is not null and package.status <> 'VOIDED'
  and document.label = private.release_type_label('ConditionalWaiverAndReleaseOnProgressPayment')
  and (select count(distinct template.release_type) from valtrim.release_templates template
    where template.job_id = package.job_id and template.status = 'confirmed' and template.release_type in
      ('ConditionalWaiverAndReleaseOnProgressPayment', 'ConditionalWaiverAndReleaseOnFinalPayment')) = 2
order by document.id
limit 1;

create temporary table sp_before on commit drop as
select id, document_type, label, file_id from valtrim.package_documents
where package_id = (select package_id from sp_ctx) and document_type <> 'RELEASE';

insert into storage.objects (bucket_id, name, owner_id, metadata)
select 'package-documents', path, admin_id::text, '{"size": 10, "mimetype": "application/pdf"}'
from sp_ctx, unnest(array[final_path, final_again_path, progress_path]) as path;

create function pg_temp.save_release(p_type text, p_path text) returns text language plpgsql as $$
declare
  v_ctx sp_ctx%rowtype;
  v_result jsonb;
begin
  select * into v_ctx from sp_ctx;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ctx.admin_id, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute 'select valtrim.register_package_release($1, $2::valtrim.release_type, $3, $4, 10, null)'
      into v_result using v_ctx.package_id, p_type, p_path, 'Release.pdf';
    reset role;
    return 'ok:' || (v_result ->> 'replaced_storage_path');
  exception when others then
    reset role;
    return 'err:' || sqlerrm;
  end;
end;
$$;

create function pg_temp.releases() returns text language sql as $$
  select string_agg(document.id || ':' || (document.label like '%Final%') || ':' || file.object_path, ', ')
  from valtrim.package_documents document join valtrim.stored_files file on file.id = document.file_id
  where document.package_id = (select package_id from sp_ctx) and document.document_type = 'RELEASE';
$$;

insert into sp_results (name, ok) select 'There is an Extra / CO Package to try with', count(*) = 1 from sp_ctx;

insert into sp_results (name, ok, detail)
select 'A Final takes the place of the saved Progress', result = 'ok:' || first_path, result
from sp_ctx, lateral (select pg_temp.save_release('ConditionalWaiverAndReleaseOnFinalPayment', final_path) as result) saved;

insert into sp_results (name, ok, detail)
select 'The Package has that one Release only, now Final', pg_temp.releases() = document_id || ':true:' || final_path, pg_temp.releases()
from sp_ctx;

insert into sp_results (name, ok)
select 'The replaced file is no longer registered', not exists (select 1 from valtrim.stored_files where id = file_id) from sp_ctx;

insert into sp_results (name, ok, detail)
select 'The same type is still replaced', result = 'ok:' || final_path, result
from sp_ctx, lateral (select pg_temp.save_release('ConditionalWaiverAndReleaseOnFinalPayment', final_again_path) as result) saved;

insert into sp_results (name, ok, detail)
select 'It goes back to Progress', result = 'ok:' || final_again_path, result
from sp_ctx, lateral (select pg_temp.save_release('ConditionalWaiverAndReleaseOnProgressPayment', progress_path) as result) saved;

insert into sp_results (name, ok, detail)
select 'And is Progress again', pg_temp.releases() = document_id || ':false:' || progress_path, pg_temp.releases() from sp_ctx;

insert into sp_results (name, ok)
select 'The other documents of the Package did not change', not exists (
  (select * from sp_before except select id, document_type, label, file_id from valtrim.package_documents)
);

select step, name, ok, detail from sp_results order by step;

rollback;
