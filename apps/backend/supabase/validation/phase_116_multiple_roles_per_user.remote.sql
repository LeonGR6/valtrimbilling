-- Several roles per user, and the role CHANGE_ORDERS. Run it after migrations 20270106190000 and 20270106200000;
-- every row of the last result must have ok = true. Everything happens in a transaction that is rolled back: the two
-- users it borrows get their roles back, and the CO number sequence is put back (a sequence is not rolled back).
-- It needs two active users that are not Admins and an active Job with a Lot in an active Phase.
--
-- The checks that give a user the role CHANGE_ORDERS can only run once 20270106190000 is committed (a new enum value
-- cannot be used in the transaction that adds it): run in the same transaction as that migration, they say so and
-- count as skipped.

begin;

create temporary table mr_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table mr_out (name text primary key, outcome text) on commit drop;
create temporary table mr_ctx (one_id uuid, two_id uuid, admin_id uuid, job_id bigint, lot_id bigint, co_id bigint,
  approved_id bigint, co_seq_last bigint, co_seq_called boolean, change_orders_usable boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into mr_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

-- p_sql as the signed-in p_user: 'ok:<result>' or 'err:<sqlstate>:<message>'.
create function pg_temp.run_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare v_result text;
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

-- p_sql as the database owner (the way the service role calls): 'ok:<result>' or 'err:<sqlstate>:<message>'.
create function pg_temp.attempt(p_sql text)
returns text language plpgsql as $$
declare v_result text;
begin
  execute p_sql into v_result;
  return 'ok:' || coalesce(v_result, '');
exception when others then
  return 'err:' || sqlstate || ':' || sqlerrm;
end;
$$;

-- Whether the signed-in p_user has one of the roles, through the check the policies use.
create function pg_temp.has_role_as(p_user uuid, variadic p_roles text[])
returns boolean language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  return private.has_app_role(variadic p_roles);
end;
$$;

create function pg_temp.set_roles(p_user uuid, p_role text, p_extra text[])
returns text language sql as $$
  select pg_temp.attempt(format(
    'update valtrim.app_users set role = %L::valtrim.app_role, extra_roles = %L::valtrim.app_role[], is_active = true where id = %L returning array_to_string(extra_roles, %L)',
    p_role, p_extra, p_user, ','));
$$;

create function pg_temp.keys_of(p_function regprocedure)
returns text[] language sql as $$
  select coalesce(array_agg((
    select string_agg(distinct token[1], ',' order by token[1])
    from regexp_matches(call[1], '''([A-Z_]+)''', 'g') as token)), '{}')
  from regexp_matches(pg_get_functiondef(p_function), '(has_app_role\s*\([^()]*\))', 'g') as call
$$;

insert into mr_ctx (one_id, two_id, admin_id, job_id, lot_id, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role <> 'ADMIN' and is_active order by created_at limit 1),
  (select id from valtrim.app_users where role <> 'ADMIN' and is_active order by created_at offset 1 limit 1),
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  lot.job_id, lot.id,
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from (
  select a.job_id, a.id
  from valtrim.lots a
  join valtrim.phases phase on phase.id = a.phase_id and phase.is_active
  join valtrim.jobs job on job.id = a.job_id and job.is_active
  where not a.is_utility_building and a.plan_id is not null
  order by a.id limit 1
) lot;

select pg_temp.check_that('the validation has two active users that are not Admins, an Admin and a Job with a Lot',
  (select one_id is not null and two_id is not null and admin_id is not null and lot_id is not null from mr_ctx));

-- The column, its rules and its tidying.
select pg_temp.check_that('app_users has extra_roles, empty unless given',
  exists (
    select 1 from information_schema.columns
    where table_schema = 'valtrim' and table_name = 'app_users' and column_name = 'extra_roles'
      and is_nullable = 'NO' and column_default like '''{}''%'));

select pg_temp.check_that('the extra roles are kept sorted, once each, without nulls and without the main role',
  pg_temp.set_roles(one_id, 'SCHEDULING', array['PROJECT_MANAGEMENT', 'ACCOUNTING', 'PROJECT_MANAGEMENT', 'SCHEDULING', null])
    = 'ok:ACCOUNTING,PROJECT_MANAGEMENT',
  pg_temp.set_roles(one_id, 'SCHEDULING', array['PROJECT_MANAGEMENT', 'ACCOUNTING', 'PROJECT_MANAGEMENT', 'SCHEDULING', null]))
from mr_ctx;

select pg_temp.check_that('ADMIN, FIELD and READ_ONLY are never extra roles, and an Admin has none',
  pg_temp.set_roles(one_id, 'SCHEDULING', array['ADMIN']) like 'err:23514:%'
  and pg_temp.set_roles(one_id, 'SCHEDULING', array['READ_ONLY']) like 'err:23514:%'
  and pg_temp.set_roles(one_id, 'SCHEDULING', array['FIELD']) like 'err:23514:%'
  and pg_temp.set_roles(one_id, 'ADMIN', array['SCHEDULING']) like 'err:23514:%')
from mr_ctx;

-- The check behind the policies counts the extra roles.
select pg_temp.set_roles(one_id, 'READ_ONLY', array['SCHEDULING']) from mr_ctx;
select pg_temp.check_that('a Read Only user with the extra role Scheduling works as Scheduling and as nothing else',
  pg_temp.has_role_as(one_id, 'SCHEDULING')
  and pg_temp.has_role_as(one_id, 'ADMIN', 'SCHEDULING')
  and pg_temp.has_role_as(one_id, 'READ_ONLY')
  and not pg_temp.has_role_as(one_id, 'ACCOUNTING')
  and not pg_temp.has_role_as(one_id, 'ADMIN'))
from mr_ctx;

update valtrim.app_users set is_active = false where id = (select one_id from mr_ctx);
select pg_temp.check_that('an inactive user works as none of their roles',
  not pg_temp.has_role_as(one_id, 'SCHEDULING') and not pg_temp.has_role_as(one_id, 'READ_ONLY'))
from mr_ctx;
update valtrim.app_users set is_active = true where id = (select one_id from mr_ctx);

-- An Extra / CO: the extra role is what lets a Read Only user write one.
select pg_temp.set_roles(one_id, 'READ_ONLY', array[]::text[]) from mr_ctx;
insert into mr_out select 'create alone', pg_temp.run_as(one_id, format(
  $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 116',
     p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
  job_id,
  jsonb_build_array(jsonb_build_object('lot_id', lot_id, 'scope_of_work', 'Door A', 'amount', 10)),
  jsonb_build_object('mode', 'lots', 'lotIds', jsonb_build_array(lot_id::text))
)) from mr_ctx;

select pg_temp.set_roles(one_id, 'READ_ONLY', array['PROJECT_MANAGEMENT']) from mr_ctx;
insert into mr_out select 'create with extra', pg_temp.run_as(one_id, format(
  $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 116',
     p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
  job_id,
  jsonb_build_array(jsonb_build_object('lot_id', lot_id, 'scope_of_work', 'Door A', 'amount', 10)),
  jsonb_build_object('mode', 'lots', 'lotIds', jsonb_build_array(lot_id::text))
)) from mr_ctx;
update mr_ctx set co_id = nullif(regexp_replace((select outcome from mr_out where name = 'create with extra'), '^ok:', ''), '')::bigint;

select pg_temp.check_that('a Read Only user cannot create an Extra / CO, and with the extra role Project Management can',
  (select outcome from mr_out where name = 'create alone') like 'err:42501:%'
  and (select co_id from mr_ctx) is not null,
  (select string_agg(name || '=' || outcome, '; ') from mr_out where name like 'create%'));

select pg_temp.check_that('Project Management, as an extra role, still does not approve',
  pg_temp.run_as(one_id, format($q$select valtrim.set_change_order_status(%s, 'APPROVED')$q$, co_id))
    like 'err:42501:Only an Admin or an Extra / Change Orders user approves%')
from mr_ctx;

-- The two functions of Draw & Invoice that read the role themselves (called by the service role with the actor):
-- with the extra role the person gets past the role check and stops at the Package that does not exist.
select pg_temp.set_roles(one_id, 'READ_ONLY', array[]::text[]) from mr_ctx;
insert into mr_out select 'difference alone', pg_temp.attempt(format(
  $q$select valtrim.set_invoice_difference(%L::uuid, -1, null, null, null, false)::text$q$, one_id)) from mr_ctx;
insert into mr_out select 'edit alone', pg_temp.attempt(format(
  $q$select valtrim.edit_invoiced_draw_package(%L::uuid, -1, null, null, null, null, null, false, null)::text$q$, one_id)) from mr_ctx;
select pg_temp.set_roles(one_id, 'READ_ONLY', array['DRAW_INVOICE']) from mr_ctx;
insert into mr_out select 'difference with extra', pg_temp.attempt(format(
  $q$select valtrim.set_invoice_difference(%L::uuid, -1, null, null, null, false)::text$q$, one_id)) from mr_ctx;
insert into mr_out select 'edit with extra', pg_temp.attempt(format(
  $q$select valtrim.edit_invoiced_draw_package(%L::uuid, -1, null, null, null, null, null, false, null)::text$q$, one_id)) from mr_ctx;

select pg_temp.check_that('editing an invoiced Package and its difference count the extra role Draw & Invoice',
  (select outcome from mr_out where name = 'difference alone') like 'err:42501:%'
  and (select outcome from mr_out where name = 'edit alone') like 'err:42501:%'
  and (select outcome from mr_out where name = 'difference with extra') like 'err:%'
  and (select outcome from mr_out where name = 'difference with extra') not like 'err:42501:%'
  and (select outcome from mr_out where name = 'edit with extra') like 'err:%'
  and (select outcome from mr_out where name = 'edit with extra') not like 'err:42501:%',
  (select string_agg(name || '=' || outcome, '; ') from mr_out where name like 'difference%' or name like 'edit%'));

-- Where the role CHANGE_ORDERS is named.
select pg_temp.check_that('every Extra / CO function that Project Management and Scheduling work with names CHANGE_ORDERS too',
  (select bool_and('ADMIN,CHANGE_ORDERS,PROJECT_MANAGEMENT,SCHEDULING' = any (pg_temp.keys_of(p.oid::regprocedure))
     and not 'ADMIN,PROJECT_MANAGEMENT,SCHEDULING' = any (pg_temp.keys_of(p.oid::regprocedure)))
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'private' and p.proname in ('assign_change_order_po_file', 'create_change_order', 'delete_change_order',
     'delete_change_order_po_file', 'peek_change_order_number', 'register_change_order_po_file',
     'require_change_order_event_writer', 'set_change_order_po_co_number', 'set_change_order_status', 'update_change_order'))
  and (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.proname in ('assign_change_order_po_file', 'create_change_order', 'delete_change_order',
         'delete_change_order_po_file', 'peek_change_order_number', 'register_change_order_po_file',
         'require_change_order_event_writer', 'set_change_order_po_co_number', 'set_change_order_status', 'update_change_order')) = 10);

select pg_temp.check_that('what only an Admin did is now ADMIN and CHANGE_ORDERS',
  (select bool_and('ADMIN,CHANGE_ORDERS' = any (pg_temp.keys_of(p.oid::regprocedure))
     and not 'ADMIN' = any (pg_temp.keys_of(p.oid::regprocedure)))
   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'private' and p.proname in ('change_order_reopen_preview', 'create_change_order', 'set_change_order_status')));

select pg_temp.check_that('the PO PDFs of the Extras / COs are uploaded and deleted by the same roles',
  (select count(*) from pg_policies policy
   where policy.schemaname = 'storage' and policy.tablename = 'objects'
     and policy.policyname in ('change_order_pos_objects_insert', 'change_order_pos_objects_delete')
     and coalesce(policy.qual, '') || coalesce(policy.with_check, '') like '%CHANGE_ORDERS%') = 2);

select pg_temp.check_that('the tidying function is not callable, the role check still is',
  not has_function_privilege('authenticated', 'private.normalize_app_user_extra_roles()', 'execute')
  and has_function_privilege('authenticated', 'private.has_app_role(text[])', 'execute'));

-- The role CHANGE_ORDERS itself, as an extra role of a Read Only user.
update mr_ctx set change_orders_usable = pg_temp.set_roles(two_id, 'READ_ONLY', array['CHANGE_ORDERS']) like 'ok:%';

insert into mr_out select 'approved', pg_temp.run_as(two_id, format(
  $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 116',
     p_lines => %L::jsonb, p_coverage => %L::jsonb, p_status => 'APPROVED')$q$,
  job_id,
  jsonb_build_array(jsonb_build_object('lot_id', lot_id, 'scope_of_work', 'Door B', 'amount', 20)),
  jsonb_build_object('mode', 'lots', 'lotIds', jsonb_build_array(lot_id::text))
)) from mr_ctx where change_orders_usable;
update mr_ctx set approved_id = nullif(regexp_replace((select outcome from mr_out where name = 'approved'), '^ok:', ''), '')::bigint
where change_orders_usable;

insert into mr_out select 'event', pg_temp.run_as(two_id, format(
  $q$select array_length(valtrim.create_change_order_events(%s, %L::jsonb), 1)$q$,
  approved_id,
  jsonb_build_array(jsonb_build_object(
    'scheduled_date', (current_date + 10)::text,
    'line_ids', (select jsonb_agg(id) from valtrim.change_order_lines where change_order_id = mr_ctx.approved_id))))
) from mr_ctx where change_orders_usable;
insert into mr_out select 'preview', pg_temp.run_as(two_id, format(
  $q$select valtrim.change_order_reopen_preview(%s) ->> 'status'$q$, approved_id)) from mr_ctx where change_orders_usable;
insert into mr_out select 'back to draft', pg_temp.run_as(two_id, format(
  $q$select valtrim.set_change_order_status(%s, 'DRAFT', 'Validation 116')$q$, approved_id)) from mr_ctx where change_orders_usable;
insert into mr_out select 'approve', pg_temp.run_as(two_id, format(
  $q$select valtrim.set_change_order_status(%s, 'APPROVED')$q$, approved_id)) from mr_ctx where change_orders_usable;
insert into mr_out select 'cancel approved', pg_temp.run_as(two_id, format(
  $q$select valtrim.set_change_order_status(%s, 'CANCELLED', 'Validation 116')$q$, approved_id)) from mr_ctx where change_orders_usable;
insert into mr_out select 'approve the other', pg_temp.run_as(two_id, format(
  $q$select valtrim.set_change_order_status(%s, 'APPROVED')$q$, co_id)) from mr_ctx where change_orders_usable;

select pg_temp.check_that(
  case when change_orders_usable
    then 'with the extra role CHANGE_ORDERS a Read Only user creates one approved, schedules it, reads what moving it back changes, moves it back to Draft, approves it, cancels it, and approves another'
    else 'SKIPPED: CHANGE_ORDERS was added in this same transaction; run this file again once 20270106190000 is committed' end,
  not change_orders_usable or (
    (select approved_id from mr_ctx) is not null
    and (select outcome from mr_out where name = 'event') = 'ok:1'
    and (select outcome from mr_out where name = 'preview') = 'ok:APPROVED'
    and (select outcome from mr_out where name = 'back to draft') = 'ok:'
    and (select outcome from mr_out where name = 'approve') = 'ok:'
    and (select outcome from mr_out where name = 'cancel approved') = 'ok:'
    and (select outcome from mr_out where name = 'approve the other') = 'ok:'
    and (select status from valtrim.change_orders where id = (select co_id from mr_ctx)) = 'APPROVED'
    and (select approved_by from valtrim.change_orders where id = (select co_id from mr_ctx)) = two_id),
  (select string_agg(name || '=' || outcome, '; ' order by name) from mr_out
   where name in ('approved', 'event', 'preview', 'back to draft', 'approve', 'cancel approved', 'approve the other')))
from mr_ctx;

select pg_temp.check_that(
  case when change_orders_usable
    then 'CHANGE_ORDERS as the main role writes Extras / COs and nothing of Draw & Invoice'
    else 'SKIPPED: CHANGE_ORDERS as the main role (run again once 20270106190000 is committed)' end,
  not change_orders_usable or (
    pg_temp.set_roles(two_id, 'CHANGE_ORDERS', array[]::text[]) = 'ok:'
    and pg_temp.has_role_as(two_id, 'ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS')
    and not pg_temp.has_role_as(two_id, 'ADMIN', 'ACCOUNTING', 'DRAW_INVOICE')
    and pg_temp.run_as(two_id, $q$select valtrim.next_change_order_number()$q$) like 'ok:CO-%'))
from mr_ctx;

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from mr_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from mr_ctx));

select step, name, ok, detail from mr_results order by step;

rollback;
