-- A Purchase Order PDF uploaded before its Job is known, against the real database, inside a transaction
-- that is rolled back. Run it after the migration 20270106140000; every row of the last result must have
-- ok = true.
-- It registers PDFs of its own (VAL-111-*.pdf, with Storage rows that exist only inside the transaction) as
-- one Admin, and uses a user of another role to check who is refused. Nothing is left.

begin;

create temporary table sp_results (
  step serial primary key,
  name text not null,
  ok boolean not null,
  detail text
) on commit drop;

create temporary table sp_ctx (
  admin_id uuid,
  other_id uuid,
  job_id bigint,
  job2_id bigint,
  path_a text,
  path_b text,
  path_c text,
  path_job text
) on commit drop;

create temporary table sp_ids (label text primary key, id uuid) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void
language sql
as $$
  insert into sp_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

-- Runs a statement as a signed-in user and gives back its first value, or the error.
create function pg_temp.run_as(p_user uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  v_result text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute p_sql into v_result;
    reset role;
    return 'ok:' || coalesce(v_result, '');
  exception when others then
    reset role;
    return 'err:' || sqlstate || ':' || sqlerrm;
  end;
end;
$$;

insert into sp_ctx (admin_id, other_id, job_id, job2_id, path_a, path_b, path_c, path_job)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  (select id from valtrim.app_users
   where role not in ('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING') and is_active order by created_at limit 1),
  (select id from valtrim.jobs where is_active order by id limit 1),
  (select id from valtrim.jobs where is_active order by id offset 1 limit 1),
  'inbox/' || gen_random_uuid() || '.pdf',
  'inbox/' || gen_random_uuid() || '.pdf',
  'inbox/' || gen_random_uuid() || '.pdf',
  null;

update sp_ctx set path_job = job_id || '/' || gen_random_uuid() || '.pdf';

select pg_temp.check_that('the validation has an Admin, a user of another role and two Jobs',
  (select admin_id is not null and other_id is not null and job_id is not null and job2_id is not null from sp_ctx)
);

-- Storage -----------------------------------------------------------------------------------------------------

select pg_temp.check_that('an Admin can put a PDF under inbox/',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$insert into storage.objects (bucket_id, name, owner_id) values ('change-order-pos', %L, %L) returning name$q$,
    (select path_a from sp_ctx), (select admin_id from sp_ctx))) like 'ok:inbox/%'
);

select pg_temp.check_that('but not under a folder that is neither inbox nor a Job',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$insert into storage.objects (bucket_id, name, owner_id) values ('change-order-pos', %L, %L) returning name$q$,
    'elsewhere/' || gen_random_uuid() || '.pdf', (select admin_id from sp_ctx))) like 'err:42501:%'
);

select pg_temp.check_that('a role that does not work Extras / COs cannot put a PDF under inbox/',
  pg_temp.run_as((select other_id from sp_ctx), format(
    $q$insert into storage.objects (bucket_id, name, owner_id) values ('change-order-pos', %L, %L) returning name$q$,
    'inbox/' || gen_random_uuid() || '.pdf', (select other_id from sp_ctx))) like 'err:42501:%'
);

select pg_temp.check_that('every active user can read a PDF under inbox/',
  pg_temp.run_as((select other_id from sp_ctx), format(
    $q$select count(*) from storage.objects where bucket_id = 'change-order-pos' and name = %L$q$,
    (select path_a from sp_ctx))) = 'ok:1'
);

-- The other Storage rows the checks below need.
insert into storage.objects (bucket_id, name, owner_id)
select 'change-order-pos', path, (select admin_id::text from sp_ctx)
from sp_ctx, unnest(array[path_b, path_c, path_job]) path;

-- Registering with no Job ---------------------------------------------------------------------------------------

insert into sp_ids
select 'a', substring(pg_temp.run_as((select admin_id from sp_ctx), format(
  $q$select valtrim.register_change_order_po_file(null, %L, 'VAL-111-a.pdf', 100, %L)$q$,
  (select path_a from sp_ctx), repeat('a', 64))) from 4)::uuid;

select pg_temp.check_that('a PDF is registered with no Job: it waits for one',
  (select file.job_id is null and file.read_status = 'UNREAD' and file.storage_path like 'inbox/%'
   from valtrim.change_order_po_files file where file.id = (select id from sp_ids where label = 'a'))
);

select pg_temp.check_that('the same PDF cannot wait twice',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$select valtrim.register_change_order_po_file(null, %L, 'VAL-111-again.pdf', 100, %L)$q$,
    (select path_b from sp_ctx), repeat('a', 64)))
  = 'err:23505:This PDF was already uploaded as VAL-111-a.pdf and is waiting for its Job'
);

select pg_temp.check_that('with no Job the path must be under inbox/',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$select valtrim.register_change_order_po_file(null, %L, 'VAL-111-x.pdf', 100, %L)$q$,
    (select path_job from sp_ctx), repeat('c', 64))) like 'err:23514:%'
);

select pg_temp.check_that('and with a Job it cannot be under inbox/',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$select valtrim.register_change_order_po_file(%s, %L, 'VAL-111-x.pdf', 100, %L)$q$,
    (select job_id from sp_ctx), (select path_b from sp_ctx), repeat('c', 64))) like 'err:23514:%'
);

select pg_temp.check_that('a role that does not work Extras / COs cannot register a PDF',
  pg_temp.run_as((select other_id from sp_ctx), format(
    $q$select valtrim.register_change_order_po_file(null, %L, 'VAL-111-x.pdf', 100, %L)$q$,
    (select path_b from sp_ctx), repeat('c', 64))) like 'err:42501:%'
);

insert into sp_ids
select 'job', substring(pg_temp.run_as((select admin_id from sp_ctx), format(
  $q$select valtrim.register_change_order_po_file(%s, %L, 'VAL-111-job.pdf', 100, %L)$q$,
  (select job_id from sp_ctx), (select path_job from sp_ctx), repeat('d', 64))) from 4)::uuid;

select pg_temp.check_that('a PDF is still registered straight into a Job, as before',
  (select file.job_id = (select job_id from sp_ctx)
   from valtrim.change_order_po_files file where file.id = (select id from sp_ids where label = 'job'))
);

-- Reading a PDF with no Job --------------------------------------------------------------------------------------

-- Each change is made in a statement of its own and looked at in the next one: a statement does not see
-- what a function it calls writes while it runs.
select pg_temp.check_that('a PDF with no Job is claimed for reading (the Job comes back empty)',
  (select valtrim.claim_change_order_po_read((select id from sp_ids where label = 'a'))) is null
);

select pg_temp.check_that('and it is marked as being read',
  (select read_status from valtrim.change_order_po_files where id = (select id from sp_ids where label = 'a')) = 'READING'
);

do $$
declare
  v_message text := '';
begin
  begin
    perform valtrim.claim_change_order_po_read(gen_random_uuid());
  exception when others then
    v_message := sqlstate || ':' || sqlerrm;
  end;
  perform pg_temp.check_that('a PDF that does not exist cannot be claimed',
    v_message = 'P0002:The Purchase Order PDF is no longer available', v_message);
end;
$$;

select pg_temp.check_that('what is read is saved with no Job, with the community, who asked and the place',
  (select valtrim.save_change_order_po_read(
    (select id from sp_ids where label = 'a'),
    jsonb_build_array(
      jsonb_build_object(
        'number', 'VAL-111-PO', 'kind', 'PURCHASE_ORDER', 'pages', jsonb_build_array(1), 'date', '2026-10-09',
        'builder', 'Validation Builder', 'project', 'Validation Project', 'community', 'Validation Community',
        'requested_by', 'Val Idation', 'total', 150.25,
        'lines', jsonb_build_array(
          jsonb_build_object('lots', jsonb_build_array('7'), 'lots_checked', true, 'description', 'On a Lot', 'amount', 100),
          jsonb_build_object('lots', jsonb_build_array(), 'place', 'Sales Office', 'description', 'No Lot', 'amount', 50.25)
        )
      ),
      jsonb_build_object('number', 'VAL-111-PO-2', 'kind', 'CHANGE_ORDER', 'lines', jsonb_build_array())
    ),
    'validation-model', 1, '{}'::integer[]
  )) = 2
);

select pg_temp.check_that('the orders read have no Job yet and keep what was read',
  (select count(*) = 2 and bool_and(po.job_id is null) from valtrim.change_order_pos po
   where po.file_id = (select id from sp_ids where label = 'a'))
  and (select po.community_text = 'Validation Community' and po.requested_by_text = 'Val Idation'
       from valtrim.change_order_pos po
       where po.file_id = (select id from sp_ids where label = 'a') and po.position = 1)
  and (select line.place = 'Sales Office' from valtrim.change_order_po_lines line
       join valtrim.change_order_pos po on po.id = line.po_id
       where po.file_id = (select id from sp_ids where label = 'a') and po.position = 1 and line.line_number = 2)
  and (select read_status = 'READ' from valtrim.change_order_po_files where id = (select id from sp_ids where label = 'a'))
);

select pg_temp.check_that('every active user reads the PDF waiting and its orders',
  pg_temp.run_as((select other_id from sp_ctx), format(
    $q$select (select count(*) from valtrim.change_order_po_files where id = %L and job_id is null)
            + (select count(*) from valtrim.change_order_pos where file_id = %L)$q$,
    (select id from sp_ids where label = 'a'), (select id from sp_ids where label = 'a'))) = 'ok:3'
);

-- Giving it its Job ---------------------------------------------------------------------------------------------

select pg_temp.check_that('a role that does not work Extras / COs cannot file a PDF under a Job',
  pg_temp.run_as((select other_id from sp_ctx), format(
    $q$select valtrim.assign_change_order_po_file(%L, %s)$q$,
    (select id from sp_ids where label = 'a'), (select job_id from sp_ctx))) like 'err:42501:%'
);

select pg_temp.check_that('a Job that does not exist is refused',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$select valtrim.assign_change_order_po_file(%L, -1)$q$,
    (select id from sp_ids where label = 'a'))) = 'err:23503:Select an active Job'
);

select pg_temp.check_that('a PDF that does not exist is refused',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$select valtrim.assign_change_order_po_file(%L, %s)$q$,
    gen_random_uuid(), (select job_id from sp_ctx))) = 'err:P0002:The Purchase Order PDF is no longer available'
);

select pg_temp.check_that('an Admin files the PDF under its Job',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$select valtrim.assign_change_order_po_file(%L, %s)$q$,
    (select id from sp_ids where label = 'a'), (select job_id from sp_ctx)))
  = 'ok:' || (select id from sp_ids where label = 'a')
);

select pg_temp.check_that('the PDF and every order read from it now have that Job',
  (select file.job_id = (select job_id from sp_ctx) from valtrim.change_order_po_files file
   where file.id = (select id from sp_ids where label = 'a'))
  and (select count(*) = 2 and bool_and(po.job_id = (select job_id from sp_ctx)) from valtrim.change_order_pos po
       where po.file_id = (select id from sp_ids where label = 'a'))
);

-- The same PDF uploaded again waits, but cannot be filed under the Job that already has it.
insert into sp_ids
select 'b', substring(pg_temp.run_as((select admin_id from sp_ctx), format(
  $q$select valtrim.register_change_order_po_file(null, %L, 'VAL-111-b.pdf', 100, %L)$q$,
  (select path_b from sp_ctx), repeat('a', 64))) from 4)::uuid;

select pg_temp.check_that('a copy of a PDF already in a Job cannot be filed under that Job',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$select valtrim.assign_change_order_po_file(%L, %s)$q$,
    (select id from sp_ids where label = 'b'), (select job_id from sp_ctx)))
  = 'err:23505:This PDF is already in the Documents of that Job as VAL-111-a.pdf'
);

select pg_temp.check_that('a PDF filed under the wrong Job can be moved to another',
  pg_temp.run_as((select admin_id from sp_ctx), format(
    $q$select valtrim.assign_change_order_po_file(%L, %s)$q$,
    (select id from sp_ids where label = 'a'), (select job2_id from sp_ctx))) like 'ok:%'
);

select pg_temp.check_that('and its orders move with it',
  (select file.job_id = (select job2_id from sp_ctx) from valtrim.change_order_po_files file
   where file.id = (select id from sp_ids where label = 'a'))
  and (select bool_and(po.job_id = (select job2_id from sp_ctx)) from valtrim.change_order_pos po
       where po.file_id = (select id from sp_ids where label = 'a'))
);

select pg_temp.check_that('only signed-in users call the new function, and reading stays with the service role',
  has_function_privilege('authenticated', 'valtrim.assign_change_order_po_file(uuid, bigint)', 'execute')
  and not has_function_privilege('anon', 'valtrim.assign_change_order_po_file(uuid, bigint)', 'execute')
  and not has_function_privilege('anon', 'private.assign_change_order_po_file(uuid, bigint)', 'execute')
  and not has_function_privilege('authenticated', 'valtrim.save_change_order_po_read(uuid, jsonb, text, integer, integer[])', 'execute')
  and not has_function_privilege('authenticated', 'valtrim.claim_change_order_po_read(uuid)', 'execute')
);

select pg_temp.check_that('the PDFs and orders that were there before still have their Job',
  (select count(*) from valtrim.change_order_po_files where original_name not like 'VAL-111-%' and job_id is null) = 0
  and (select count(*) from valtrim.change_order_pos po
       join valtrim.change_order_po_files file on file.id = po.file_id
       where file.original_name not like 'VAL-111-%' and po.job_id is distinct from file.job_id) = 0
);

select step, name, ok, detail from sp_results order by step;

rollback;
