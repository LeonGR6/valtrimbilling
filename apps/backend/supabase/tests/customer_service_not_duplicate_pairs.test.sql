begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Possible duplicate warning (2 Dec 2026): a coordinator marks a pair of requests "Not a
-- duplicate"; the pair is stored once, cannot be changed or removed, and is audited.

create temporary table pair_fixture as
select gen_random_uuid() as scheduler_id, gen_random_uuid() as field_id, pair.low_id, pair.high_id
from (
  select min(request.id) as low_id, max(request.id) as high_id
  from (select id from valtrim.service_requests order by id limit 2) request
) pair;

select ok((select low_id < high_id from pair_fixture), 'Fixture: two requests');

select has_table('valtrim', 'service_request_not_duplicate_pairs', 'Requests keep the pairs marked Not a duplicate');
select ok(not has_column_privilege('authenticated', 'valtrim.service_request_not_duplicate_pairs', 'created_by', 'insert'),
  'The browser cannot choose who marked a pair');
select ok(not has_table_privilege('authenticated', 'valtrim.service_request_not_duplicate_pairs', 'update'),
  'A pair is never changed');
select ok(not has_table_privilege('authenticated', 'valtrim.service_request_not_duplicate_pairs', 'delete'),
  'A pair is never removed');

insert into auth.users(id, email, raw_user_meta_data)
select scheduler_id, scheduler_id::text || '@example.com', '{"name":"Pair Scheduler Test"}'::jsonb from pair_fixture
union all select field_id, field_id::text || '@example.com', '{"name":"Pair Field Test"}'::jsonb from pair_fixture;
update valtrim.app_users set role = 'CUSTOMER_SERVICE', is_active = true where id = (select scheduler_id from pair_fixture);
update valtrim.app_users set role = 'FIELD', is_active = true where id = (select field_id from pair_fixture);
grant select on pair_fixture to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', (select field_id::text from pair_fixture), true);
select throws_ok($$
  insert into valtrim.service_request_not_duplicate_pairs (request_id, other_request_id)
  select low_id, high_id from pair_fixture
$$, '42501', null, 'A field user cannot mark a pair');

select set_config('request.jwt.claim.sub', (select scheduler_id::text from pair_fixture), true);
select throws_ok($$
  insert into valtrim.service_request_not_duplicate_pairs (request_id, other_request_id)
  select high_id, low_id from pair_fixture
$$, '23514', null, 'The lower request id goes first, so a pair is stored once');
select lives_ok($$
  insert into valtrim.service_request_not_duplicate_pairs (request_id, other_request_id)
  select low_id, high_id from pair_fixture
$$, 'A coordinator marks a pair Not a duplicate');
select is((select created_by from valtrim.service_request_not_duplicate_pairs
  where request_id = (select low_id from pair_fixture)), (select scheduler_id from pair_fixture),
  'The pair records who marked it');
select throws_ok($$
  insert into valtrim.service_request_not_duplicate_pairs (request_id, other_request_id)
  select low_id, high_id from pair_fixture
$$, '23505', null, 'The same pair is marked once');

select set_config('request.jwt.claim.sub', (select field_id::text from pair_fixture), true);
select is((select count(*) from valtrim.service_request_not_duplicate_pairs), 0::bigint,
  'A field user does not read the pairs');

reset role;
select set_config('request.jwt.claim.sub', '', true);

select is((
  select count(*) from valtrim.audit_events event
  where event.action = 'SERVICE_REQUEST_NOT_DUPLICATE'
    and event.entity_id = (select low_id::text from pair_fixture)
    and event.actor_user_id = (select scheduler_id from pair_fixture)
), 1::bigint, 'Each marked pair is audited with who marked it');

select * from finish();
rollback;
