-- AR (20270108137540): receiving, applying, opening again and voiding a check; differences; who can do it. It needs a
-- database with an unpaid production invoice; all is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temp table person as
select (select id from valtrim.app_users where role = 'ACCOUNTING' and is_active order by id limit 1) as accounting,
  (select id from valtrim.app_users where role = 'SCHEDULING' and is_active and not coalesce(extra_roles, '{}')::text[] && array['ADMIN', 'ACCOUNTING'] order by id limit 1) as scheduling;
create temp table sample as
select package.id as package_id, package.job_id, package.phase_id, job.builder_id, sync.qbo_total as total, line.lot_id, line.draw_number, line.phase_id as lot_phase_id,
  (select id from valtrim.jobs other where other.builder_id <> job.builder_id order by id limit 1) as other_job_id
from valtrim.draw_packages package join valtrim.jobs job on job.id = package.job_id
join valtrim.quickbooks_invoice_syncs sync on sync.package_id = package.id and sync.environment = 'production' and sync.status = 'CREATED' and sync.qbo_state is distinct from 'VOIDED'
join lateral (select lot_id, draw_number, phase_id from valtrim.package_draws where package_id = package.id and base_draw_amount > 0 order by lot_id limit 1) line on true
where package.status <> 'VOIDED' and sync.qbo_balance = sync.qbo_total and sync.qbo_total > 100 order by package.id limit 1;
create temp table made (name text primary key, id bigint);
grant all on made to authenticated;
grant select on person, sample to authenticated;
create function pg_temp.become(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true) $$;
create function pg_temp.header(p_number text, p_amount numeric) returns jsonb language sql as $$
  select jsonb_build_object('builderId', builder_id, 'checkNumber', p_number, 'amount', p_amount) from sample $$;
create function pg_temp.invoice_line(p_amount numeric) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'INVOICE', 'jobId', job_id, 'phaseId', phase_id, 'packageId', package_id, 'amount', p_amount) from sample $$;

select is((select count(*) from sample), 1::bigint, 'There is an unpaid invoice to try with');
select ok((select accounting is not null and scheduling is not null from person), 'And a person of each role');

-- The lines of every Package add up to its net amount.
select is((
  select count(*) from valtrim.draw_packages package join valtrim.invoices invoice on invoice.package_id = package.id
  left join (select package_id, sum(amount) as amount from private.ar_billed() group by 1) billed on billed.package_id = package.id
  where package.status <> 'VOIDED' and invoice.net_amount <> coalesce(billed.amount, 0)
), 0::bigint, 'What is billed adds up to every invoice');
select is((
  select count(*) from private.ar_unbilled() u join valtrim.lots l on l.id = u.lot_id join valtrim.phases p on p.id = l.phase_id where not p.is_active and u.kind <> 'PRICE'
), 0::bigint, 'Nothing is to be billed in a deleted Phase');

set local role authenticated;

select pg_temp.become((select scheduling from person));
select throws_ok('select valtrim.ar_facts()', '42501', null, 'Scheduling does not see what is owed');
select throws_ok('select valtrim.create_ar_check()', '42501', null, 'Nor receives checks');
select is((select count(*) from valtrim.ar_checks), 0::bigint, 'Nor reads them');

select pg_temp.become((select accounting from person));
insert into made select 'one', valtrim.create_ar_check();
select throws_ok(format('insert into valtrim.ar_checks default values'), '42501', null, 'The tables are not written by hand');
select throws_ok($$select valtrim.create_ar_check('[{"path":"00000000-0000-0000-0000-000000000000.pdf","name":"a.pdf","mimeType":"application/pdf","size":1,"sha256":"x"}]')$$,
  '23503', null, 'A file has to be uploaded first');
select throws_ok(format('select valtrim.apply_ar_check(%s)', (select id from made where name = 'one')), '23514', null, 'An empty check is not applied');
select throws_ok(format('select valtrim.save_ar_check(%s, %L, %L)', (select id from made where name = 'one'), pg_temp.header('T-1', 50),
  (select jsonb_build_array(jsonb_build_object('kind', 'PHASE', 'jobId', other_job_id, 'phaseId', phase_id, 'amount', 50)) from sample)),
  '23514', null, 'A line cannot pay another Builder');
select lives_ok(format('select valtrim.save_ar_check(%s, %L, %L)', (select id from made where name = 'one'), pg_temp.header('T-1', 50), jsonb_build_array(pg_temp.invoice_line(60))), 'It is saved');
select throws_ok(format('select valtrim.apply_ar_check(%s, true)', (select id from made where name = 'one')), '23514', null, 'Never more than the check');
select throws_ok(format('select valtrim.save_ar_check(%s, %L, %L, %L)', (select id from made where name = 'one'), pg_temp.header('T-1', 50), '[]', now() - interval '1 day'), '40001', null, 'Nor over the changes of another person');
select lives_ok(format('select valtrim.save_ar_check(%s, %L, %L)', (select id from made where name = 'one'), pg_temp.header('T-1', 50), jsonb_build_array(pg_temp.invoice_line(40))), 'Corrected');
select throws_ok(format('select valtrim.apply_ar_check(%s)', (select id from made where name = 'one')), '23514', null, 'Money without a place has to be accepted');
select lives_ok(format('select valtrim.apply_ar_check(%s, true)', (select id from made where name = 'one')), 'And then it is applied');
select is((select jsonb_array_length(valtrim.ar_facts() -> 'allocations') - (select count(*) from valtrim.ar_check_lines line join valtrim.ar_checks c on c.id = line.check_id where c.status = 'APPLIED' and line.kind <> 'UNASSIGNED' and c.id <> (select id from made where name = 'one'))::int), 1, 'It counts');
select throws_ok(format('select valtrim.save_ar_check(%s, %L, %L)', (select id from made where name = 'one'), pg_temp.header('T-1', 50), '[]'), '55000', null, 'An applied check is not changed');
select throws_ok(format('select valtrim.delete_ar_check(%s)', (select id from made where name = 'one')), '55000', null, 'Nor deleted');

insert into made select 'two', valtrim.create_ar_check();
select lives_ok(format('select valtrim.save_ar_check(%s, %L, %L)', (select id from made where name = 'two'), pg_temp.header('00t-1', 10), jsonb_build_array(pg_temp.invoice_line(10))), 'Another one, saved');
select lives_ok(format('select valtrim.save_ar_check(%s, %L, %L)', (select id from made where name = 'two'), pg_temp.header('00T-1', 10), jsonb_build_array(pg_temp.invoice_line(10))), 'With the same number and zeros in front');
select throws_ok(format('select valtrim.apply_ar_check(%s)', (select id from made where name = 'two')), '23505', null, 'The same check is not applied twice');
select lives_ok(format('select valtrim.void_ar_check(%s, %L)', (select id from made where name = 'one'), 'It bounced'), 'A check can be voided');
select lives_ok(format('select valtrim.apply_ar_check(%s)', (select id from made where name = 'two')), 'And its replacement applied');
select lives_ok(format('select valtrim.reopen_ar_check(%s)', (select id from made where name = 'two')), 'And opened again');
select lives_ok(format('select valtrim.delete_ar_check(%s)', (select id from made where name = 'two')), 'A Draft is deleted');

insert into made select 'lot', valtrim.create_ar_check();
select lives_ok(format('select valtrim.save_ar_check(%s, %L, %L)', (select id from made where name = 'lot'), pg_temp.header('T-3', 5),
  (select jsonb_build_array(jsonb_build_object('kind', 'DRAW', 'jobId', job_id, 'phaseId', lot_phase_id, 'lotId', lot_id, 'drawNumber', draw_number, 'packageId', package_id, 'amount', 5)) from sample)), 'A line of a Lot is saved');

select lives_ok(format('select valtrim.remove_ar_differences(%L, %L)',
  (select jsonb_build_array(jsonb_build_object('jobId', job_id, 'phaseId', lot_phase_id, 'lotId', lot_id, 'kind', 'DRAW', 'drawNumber', draw_number, 'amount', 1.5)) from sample), 'Agreed with the Builder'), 'A difference is removed');
insert into made select 'adjustment', max(id) from valtrim.ar_adjustments;
select lives_ok(format('select valtrim.undo_ar_adjustment(%s)', (select id from made where name = 'adjustment')), 'And put back');
select throws_ok(format('select valtrim.undo_ar_adjustment(%s)', (select id from made where name = 'adjustment')), '55000', null, 'Only once');

reset role;
-- One scan with two checks becomes two Drafts; reading the second one again changes only that one.
insert into valtrim.ar_checks (created_by) select accounting from person;
insert into made select 'scan', max(id) from valtrim.ar_checks;
insert into valtrim.ar_check_files (check_id, storage_path, original_name, mime_type, size_bytes, content_sha256)
select id, '11111111-1111-4111-8111-111111111111.pdf', 'two.pdf', 'application/pdf', 10, repeat('a', 64) from made where name = 'scan';
select is(cardinality(valtrim.save_ar_check_reading((select id from made where name = 'scan'), '[{"checkNumber":"A1","amount":10},{"checkNumber":"A2","amount":20}]', 'test')), 2, 'Two checks in one scan');
insert into made select 'second', max(id) from valtrim.ar_checks;
select is(cardinality(valtrim.save_ar_check_reading((select id from made where name = 'second'), '[{"checkNumber":"A1","amount":10},{"checkNumber":"A2","amount":25}]', 'test')), 1, 'Read again, no new one');
select is((select check_number || ' ' || amount from valtrim.ar_checks where id = (select id from made where name = 'second')), 'A2 25.00', 'And it is still the second one');
select throws_ok(format('delete from valtrim.lots where id = %s', (select lot_id from sample)), '23503', null, 'A Lot with money of a check is not deleted');
select is((select array_agg(distinct action::text order by action::text) from valtrim.audit_events where module = 'AR' and (
    (entity_type = 'AR_CHECK' and entity_id in (select id::text from made)) or (entity_type = 'JOB' and entity_id = (select job_id::text from sample)))),
  array['AR_CHECK_APPLIED', 'AR_CHECK_REOPENED', 'AR_CHECK_VOIDED', 'AR_DIFFERENCE_REMOVED', 'AR_DIFFERENCE_RESTORED'], 'Activity History tells what happened');
select ok(not has_function_privilege('authenticated', 'valtrim.save_ar_check_reading(bigint, jsonb, text)', 'execute'), 'Only the function that reads saves what the AI said');
select ok(not has_function_privilege('anon', 'valtrim.ar_facts()', 'execute'), 'Nobody without a session sees AR');
select ok(not has_function_privilege('authenticated', 'private.ar_has_phase(valtrim.phases)', 'execute'), 'The rules are not called from the app');
select * from finish();
rollback;
