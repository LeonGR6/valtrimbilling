-- Saving a Builder must keep working with its history (20270108131900). Everything rolls back.
begin;

create extension if not exists pgtap with schema extensions;

select plan(8);

select lives_ok(
  $$insert into valtrim.builders (code, name, is_active, address_line1, city, zip_code)
    values ('ZZTAP', 'ZZ pgTAP Builder', true, '1 Test Street', 'Irvine', '92602')$$,
  'A Builder can be created');
select lives_ok($$update valtrim.builders set city = 'Riverside', zip_code = '92501' where code = 'ZZTAP'$$,
  'Its address can be edited');
select lives_ok($$update valtrim.builders set is_active = false where code = 'ZZTAP'$$,
  'It can be deactivated');
select lives_ok($$update valtrim.builders set is_active = true where code = 'ZZTAP'$$,
  'It can be reactivated');

create temporary view builder_events as
select event.* from valtrim.audit_events event
join valtrim.builders builder on builder.id::text = event.entity_id
where event.module = 'BUILDERS' and builder.code = 'ZZTAP';

select is((select count(*) from builder_events), 4::bigint, 'Each change is in the history');
select is((select new_values ->> 'city' from builder_events where action = 'BUILDER_CREATED'), 'Irvine',
  'The history keeps the address fields of a new Builder');
select is((select previous_values from builder_events where action = 'BUILDER_UPDATED'),
  '{"city": "Irvine", "zip_code": "92602"}'::jsonb, 'An edit keeps only the previous values that changed');

-- A history trigger that reads a column its table does not have stops every save.
select is_empty($$
  select trigger_table.relname, proc.proname, field.name[1]
  from pg_trigger trg
  join pg_proc proc on proc.oid = trg.tgfoid
  join pg_class trigger_table on trigger_table.oid = trg.tgrelid
  join pg_namespace namespace on namespace.oid = trigger_table.relnamespace
  cross join lateral regexp_matches(proc.prosrc, '\m(?:new|old)\.([a-z_0-9]+)', 'gi') as field(name)
  where namespace.nspname = 'valtrim'
    and not trg.tgisinternal
    and proc.proname like 'audit\_%'
    and not exists (
      select 1 from pg_attribute attribute
      where attribute.attrelid = trg.tgrelid and attribute.attname = field.name[1]
        and attribute.attnum > 0 and not attribute.attisdropped
    )
$$, 'No history trigger reads a column that does not exist');

select * from finish();

rollback;
