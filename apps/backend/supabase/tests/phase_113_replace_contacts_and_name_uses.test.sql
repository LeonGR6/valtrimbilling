-- Contacts of active Jobs are replaced before they are deactivated, and what cannot be deleted says
-- where it is in use (20270108137430). It needs a database with an active Admin and an active Job with
-- a priced Plan and no Utility Building; everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temp table who as
  select id from valtrim.app_users where is_active and role::text = 'ADMIN' order by id limit 1;
create temp table picked as
  select job.id as job_id, job.builder_id, job.superintendent_id, job.supervisor_id
  from valtrim.jobs job
  join valtrim.billing_setup_versions version on version.id = job.billing_setup_version_id and not version.utility_building
  join valtrim.plans plan on plan.job_id = job.id and plan.is_active
  where job.is_active and private.current_plan_price_id(plan.id) is not null
    and exists (select 1 from valtrim.production_activities a where a.job_id = job.id and a.status = 'ACTIVE')
  order by job.id limit 1;
select set_config('request.jwt.claims', jsonb_build_object('sub', id, 'role', 'authenticated')::text, true) from who;
create function pg_temp.error(p_sql text) returns text language plpgsql as $$
declare v_hint text;
begin
  execute p_sql;
  return null;
exception when others then
  get stacked diagnostics v_hint = pg_exception_hint;
  return concat_ws(' # ', sqlerrm, nullif(v_hint, ''));
end;
$$;

-- Contacts -------------------------------------------------------------------------------------
create temp table old_super as select superintendent_id as id from picked;
create temp table super_jobs as select id from valtrim.jobs where is_active and superintendent_id = (select id from old_super);
insert into valtrim.builder_contacts (builder_id, type, name, email, phone)
select builder_id, 'JOBSITE_SUPERINTENDENT', 'Sample New Super', 'sample.new.super@example.com', '+15550100001' from picked;
create temp table new_super as select id from valtrim.builder_contacts where email = 'sample.new.super@example.com';

select matches(pg_temp.error($$ update valtrim.builder_contacts set is_active = false where id = (select id from old_super) $$),
  '^.+ is the Jobsite Superintendent of active Jobs \(.+\)\. Give those Jobs another one first # CONTACT_IN_USE$', 'A Superintendent with active Jobs is not deactivated, and the Jobs are named');
select matches(pg_temp.error($$ update valtrim.builder_contacts set type = 'AP_CONTACT' where id = (select id from old_super) $$), 'CONTACT_IN_USE$', 'Nor turned into another type');
select matches(pg_temp.error($$ select valtrim.deactivate_builder_contact((select id from old_super), null) $$), 'CONTACT_IN_USE$', 'Without a replacement it says so');
select is(pg_temp.error($$ select valtrim.deactivate_builder_contact((select id from old_super), (select id from old_super)) $$), 'Choose an active Jobsite Superintendent of the same Builder', 'The replacement is someone else');
select is(valtrim.deactivate_builder_contact((select id from old_super), (select id from new_super)), (select count(*)::integer from super_jobs), 'With one, its Jobs move');
select is((select count(*) from valtrim.jobs where id in (select id from super_jobs) and superintendent_id = (select id from new_super)), (select count(*) from super_jobs), 'All of them');
select is((select count(*) from valtrim.production_activities a join valtrim.jobs j on j.id = a.job_id where a.status = 'ACTIVE' and j.is_active and (a.superintendent_id, a.superintendent_name) is distinct from (j.superintendent_id, (select name from valtrim.builder_contacts c where c.id = j.superintendent_id))
  and j.id in (select id from super_jobs)), 0::bigint, 'And their Calendar activities');
select is((select is_active from valtrim.builder_contacts where id = (select id from old_super)), false, 'The contact is inactive');
insert into valtrim.builder_contacts (builder_id, type, name, email, phone)
select builder_id, 'JOBSITE_SUPERINTENDENT', 'Sample Free Super', 'sample.free.super@example.com', '+15550100002' from picked;
select is(valtrim.deactivate_builder_contact((select id from valtrim.builder_contacts where email = 'sample.free.super@example.com'), null), 0, 'One without Jobs needs no replacement');

create temp table boss as select supervisor_id as id from picked;
create temp table boss_jobs as select * from private.company_contact_jobs((select id from boss));
insert into valtrim.people (name, email, phone, territory) values ('Sample New Boss', 'sample.new.boss@example.com', '+15550100003', 'Sample');
create temp table new_boss as select id from valtrim.people where email = 'sample.new.boss@example.com';
select matches(pg_temp.error($$ update valtrim.people set is_active = false where id = (select id from boss) $$), '^.+ is on active Jobs \(.+\)\. Give those Jobs someone else first # CONTACT_IN_USE$', 'A Supervisor with active Jobs is not deactivated');
select matches(pg_temp.error($$ select valtrim.deactivate_company_contact((select id from boss), '{"SUPERVISOR":null}') $$), ' is the .+ of active Jobs .+ # CONTACT_IN_USE$', 'Jobs do not stay without a Supervisor');
select matches(pg_temp.error($$ select valtrim.deactivate_company_contact((select id from boss), (select jsonb_object_agg(role, (select id from new_boss)) from (select distinct role from boss_jobs) r)) $$), '^Choose an active ', 'The replacement needs that type');
insert into valtrim.person_roles (person_id, role) select (select id from new_boss), 'SUPERVISOR';
select is(valtrim.deactivate_company_contact((select id from boss), (select jsonb_object_agg(role, case when role = 'SUPERVISOR' then (select id from new_boss) end) from (select distinct role from boss_jobs) r)),
  (select count(distinct job_id)::integer from boss_jobs), 'With one for each part it is deactivated');
select is((select count(*) from private.company_contact_jobs((select id from boss))), 0::bigint, 'No active Job has it');
select is((select count(*) from valtrim.production_activities a join valtrim.jobs j on j.id = a.job_id where a.status = 'ACTIVE' and j.is_active and a.supervisor_id <> j.supervisor_id), 0::bigint, 'The Calendar has the new Supervisor');

-- Where something is in use ----------------------------------------------------------------------
create temp table plan_used as
  select plan.id, plan.code, plan.job_id from valtrim.plans plan where plan.is_active and private.lots_using_plan(plan.id) is not null
  and exists (select 1 from valtrim.jobs j where j.id = plan.job_id and j.is_active) order by plan.id limit 1;
select matches(pg_temp.error($$ select valtrim.deactivate_job_plan((select id from plan_used)) $$), '^Plan .+ cannot be deleted: Phase .+ \(Lots? .+\).* use it\. Give them another Plan or remove them first$', 'A Plan says which Lots use it');
select is(pg_temp.error($$ select valtrim.apply_plan_option_changes((select job_id from plan_used), jsonb_build_object('deleted_plans', jsonb_build_array((select id from plan_used)))) $$),
  pg_temp.error($$ select valtrim.deactivate_job_plan((select id from plan_used)) $$), 'The bulk edit says the same');
create temp table option_used as
  select option.id, plan.job_id from valtrim.plan_options option join valtrim.plans plan on plan.id = option.plan_id and plan.is_active
  join valtrim.jobs j on j.id = plan.job_id and j.is_active
  where option.is_active and private.lots_using_option(option.id) is not null order by option.id limit 1;
select matches(pg_temp.error($$ select valtrim.deactivate_plan_option((select id from option_used)) $$), '^Option .+ cannot be deleted: Phase .+ have it\. Take it off them first$', 'An Option too');
select is(pg_temp.error($$ select valtrim.apply_plan_option_changes((select job_id from option_used), jsonb_build_object('deleted_options', jsonb_build_array((select id from option_used)))) $$),
  pg_temp.error($$ select valtrim.deactivate_plan_option((select id from option_used)) $$), 'And in the bulk edit');
select matches(pg_temp.error($$ select valtrim.deactivate_sequence_sheet_phase((select line.phase_id from valtrim.package_draws line join valtrim.phases p on p.id = line.phase_id and p.is_active join valtrim.jobs j on j.id = p.job_id and j.is_active order by 1 limit 1)) $$),
  '^This Phase cannot be deleted because it is used by a Draw Package: .*DP-.+\. Take it out of there first$', 'A Phase names its Packages');
select matches(pg_temp.error($$ select valtrim.deactivate_sequence_sheet_phase((select a.phase_id from valtrim.production_activities a join valtrim.phases p on p.id = a.phase_id and p.is_active join valtrim.jobs j on j.id = p.job_id and j.is_active
  where a.status = 'ACTIVE' and not exists (select 1 from valtrim.package_draws d where d.phase_id = p.id) and not exists (select 1 from valtrim.draw_packages d where d.phase_id = p.id) and not exists (select 1 from valtrim.package_hardware_lines d where d.phase_id = p.id) and not exists (select 1 from valtrim.package_utility_lines d where d.phase_id = p.id) order by 1 limit 1)) $$),
  '^This Phase cannot be deleted because it is on the Calendar\. ', 'Or the Calendar');

-- Who ------------------------------------------------------------------------------------------
select ok(not has_function_privilege('anon', 'valtrim.deactivate_builder_contact(bigint,bigint)', 'execute') and not has_function_privilege('anon', 'valtrim.deactivate_company_contact(bigint,jsonb)', 'execute'), 'Not without signing in');
select set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
select throws_ok($$ select valtrim.deactivate_builder_contact((select id from new_super), null) $$, '42501', null, 'Only an Admin');
select throws_ok($$ select valtrim.deactivate_company_contact((select id from new_boss), '{}') $$, '42501', null, 'Also for Company Contacts');

select * from finish();
rollback;
