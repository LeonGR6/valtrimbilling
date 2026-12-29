-- How long generating a Package took is kept (20270108137478). It needs a database with a Package, an active Admin and
-- an active user who is not one; all is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temp table picked as
select
  (select id from valtrim.draw_packages order by id limit 1) as package_id,
  (select id from valtrim.app_users where is_active and role::text = 'ADMIN' order by id limit 1) as admin_id,
  (select id from valtrim.app_users where is_active and role::text <> 'ADMIN' order by id limit 1) as other_id;
grant select on picked to authenticated;
create function pg_temp.sign_in(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;

set local role authenticated;
select pg_temp.sign_in(other_id) from picked;
select lives_ok($$
  select valtrim.record_package_generation(package_id, true, true, 4200,
    '[{"name":"release","start_ms":0,"ms":900,"ok":true,"file":"x"},{"name":"schedule","start_ms":1,"ms":700,"ok":false}]')
  from picked
$$, 'Someone who generates a Package keeps its times');
select is((select count(*)::integer from valtrim.package_generations), 0, 'Someone who is not an Admin does not read them');
select throws_ok($$
  insert into valtrim.package_generations (package_id, user_id, succeeded, created_invoice, total_ms, steps)
  select package_id, other_id, true, false, 1, '[]' from picked
$$, '42501', null, 'Nobody writes in the table directly');
select throws_ok($$ select valtrim.record_package_generation(package_id, true, true, 1, '{}') from picked $$, '22023', null, 'The steps are a list');

select pg_temp.sign_in(admin_id) from picked;
select is(
  (select steps from valtrim.package_generations where user_id = (select other_id from picked) order by id desc limit 1),
  '[{"name":"release","start_ms":0,"ms":900,"ok":true},{"name":"schedule","start_ms":1,"ms":700,"ok":false}]'::jsonb,
  'An Admin reads them, in order and only with the known fields'
);

select pg_temp.sign_in(null);
select throws_ok($$ select valtrim.record_package_generation(package_id, true, true, 1, '[]') from picked $$, '42501', null, 'Signed out, nothing is kept');

select * from finish();
rollback;
