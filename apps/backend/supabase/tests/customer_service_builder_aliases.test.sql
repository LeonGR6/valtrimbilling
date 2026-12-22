begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Other names of a Builder (finding 3, 8 Dec 2026): the names the code used to hold, one
-- Builder per name, added and removed by coordinators, audited, and read by everyone.

create temporary table builder_alias_fixture as
select gen_random_uuid() as scheduler_id, gen_random_uuid() as field_id,
  (select min(id) from valtrim.builders) as builder_a,
  (select max(id) from valtrim.builders) as builder_b;

select ok((select builder_a <> builder_b from builder_alias_fixture), 'Fixture: two Builders');

select has_table('valtrim', 'builder_aliases', 'Builders keep other names');
select ok(not has_column_privilege('authenticated', 'valtrim.builder_aliases', 'created_by', 'insert'),
  'The browser cannot choose who created a name');
select ok(not has_table_privilege('authenticated', 'valtrim.builder_aliases', 'update'),
  'Names are added or removed, never changed in place');

-- The names the code recognized are now rows, for the Builders this database has.
select is((
  select count(*) from valtrim.builder_aliases alias
  join valtrim.builders builder on builder.id = alias.builder_id
  where (builder.code, alias.alias_key) in (('PUL', 'pulte'), ('KBH', 'kb'), ('TPIE', 'tripointehomes'))
), (select count(*) from valtrim.builders where code in ('PUL', 'KBH', 'TPIE')),
  'The current names are copied: Pulte, KB and TriPointeHomes');
select ok(not exists (
  select 1 from valtrim.builder_aliases alias
  join valtrim.builders builder on builder.id = alias.builder_id
  where alias.alias_key = btrim(lower(regexp_replace(builder.name, '[^A-Za-z0-9]+', ' ', 'g')))
), 'A Builder''s own name is not copied as another name');
select ok(not exists (
  select 1 from valtrim.audit_events event where event.action = 'BUILDER_ALIAS_ADDED' and event.actor_type = 'SYSTEM'
), 'Copying the current names is not audited as a change');

insert into auth.users(id, email, raw_user_meta_data)
select scheduler_id, scheduler_id::text || '@example.com', '{"name":"Builder Alias Scheduler Test"}'::jsonb
from builder_alias_fixture
union all select field_id, field_id::text || '@example.com', '{"name":"Builder Alias Field Test"}'::jsonb
from builder_alias_fixture;
update valtrim.app_users set role = 'CUSTOMER_SERVICE', is_active = true where id = (select scheduler_id from builder_alias_fixture);
update valtrim.app_users set role = 'FIELD', is_active = true where id = (select field_id from builder_alias_fixture);
grant select on builder_alias_fixture to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', (select scheduler_id::text from builder_alias_fixture), true);

select lives_ok($$
  insert into valtrim.builder_aliases (builder_id, alias, alias_key)
  select builder_a, 'Pgtap Builder Homes', 'pgtap builder homes' from builder_alias_fixture
$$, 'A coordinator saves a name for a Builder');
select is((select created_by from valtrim.builder_aliases where alias_key = 'pgtap builder homes'),
  (select scheduler_id from builder_alias_fixture), 'The name records who saved it');

select throws_ok($$
  insert into valtrim.builder_aliases (builder_id, alias, alias_key)
  select builder_b, 'Pgtap-Builder  Homes', 'pgtap builder homes' from builder_alias_fixture
$$, '23505', null, 'The same name cannot point to a second Builder');

select throws_ok($$
  insert into valtrim.builder_aliases (builder_id, alias, alias_key)
  select builder_a, 'P', 'p' from builder_alias_fixture
$$, '23514', null, 'A one-character name is rejected');

select throws_ok($$
  insert into valtrim.builder_aliases (builder_id, alias, alias_key)
  select builder_a, '2603', '2603' from builder_alias_fixture
$$, '23514', null, 'A name without letters is rejected');

select throws_ok($$
  insert into valtrim.builder_aliases (builder_id, alias, alias_key)
  select builder_a, 'Pgtap Bad Key', 'Pgtap-Bad  Key' from builder_alias_fixture
$$, '23514', null, 'The comparison key must already be normalized');

select set_config('request.jwt.claim.sub', (select field_id::text from builder_alias_fixture), true);
select ok((select count(*) from valtrim.builder_aliases where alias_key = 'pgtap builder homes') = 1,
  'A field user reads the names, like the Builders');
select throws_ok($$
  insert into valtrim.builder_aliases (builder_id, alias, alias_key)
  select builder_b, 'Pgtap Field Builder', 'pgtap field builder' from builder_alias_fixture
$$, '42501', null, 'A field user cannot save a name');
delete from valtrim.builder_aliases where alias_key = 'pgtap builder homes';
select ok((select count(*) from valtrim.builder_aliases where alias_key = 'pgtap builder homes') = 1,
  'A field user cannot remove a name');

select set_config('request.jwt.claim.sub', (select scheduler_id::text from builder_alias_fixture), true);
delete from valtrim.builder_aliases where alias_key = 'pgtap builder homes';
select ok((select count(*) from valtrim.builder_aliases where alias_key = 'pgtap builder homes') = 0,
  'A coordinator removes a wrong name');

reset role;
select set_config('request.jwt.claim.sub', '', true);

select is((
  select count(*) from valtrim.audit_events event
  where event.action = 'BUILDER_ALIAS_ADDED' and event.new_values ->> 'alias' = 'Pgtap Builder Homes'
    and event.actor_user_id = (select scheduler_id from builder_alias_fixture)
    and event.entity_id = (select builder_a::text from builder_alias_fixture)
), 1::bigint, 'Each saved name is audited with who saved it');
select is((
  select count(*) from valtrim.audit_events event
  where event.action = 'BUILDER_ALIAS_REMOVED' and event.previous_values ->> 'alias' = 'Pgtap Builder Homes'
), 1::bigint, 'Each removed name is audited');

select * from finish();
rollback;
