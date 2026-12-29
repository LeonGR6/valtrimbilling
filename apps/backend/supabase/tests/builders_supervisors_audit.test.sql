begin;

create extension if not exists pgtap with schema extensions;

select plan(11);

select has_function(
  'private',
  'audit_builder_change',
  array[]::text[],
  'The private Builder audit function exists'
);

select ok(
  (
    select function_record.prosecdef
    from pg_proc function_record
    where function_record.oid = 'private.audit_builder_change()'::regprocedure
  ),
  'The Builder audit function uses definer rights'
);

select has_trigger(
  'valtrim',
  'builders',
  'builders_audit',
  'Builder changes have an audit trigger'
);

select ok(
  not has_function_privilege(
    'authenticated',
    'private.audit_builder_change()',
    'execute'
  ),
  'Browser clients cannot invoke the Builder audit function'
);

insert into valtrim.builders (code, name, contact_email)
values ('AUDITBUILDER', 'Audit Builder', 'builder.audit@example.com');

select ok(
  exists (
    select 1
    from valtrim.audit_events event
    where event.action = 'BUILDER_CREATED'
      and event.entity_type = 'BUILDER'
      and event.entity_label = 'Audit Builder'
  ),
  'Creating a Builder records an audit event'
);

select ok(
  exists (
    select 1
    from valtrim.audit_events event
    where event.action = 'BUILDER_CREATED'
      and event.metadata ->> 'builderCode' = 'AUDITBUILDER'
      and event.new_values ->> 'contact_email' = 'builder.audit@example.com'
  ),
  'The Builder creation event includes its code and catalog values'
);

update valtrim.builders
set name = name
where code = 'AUDITBUILDER';

select is(
  (
    select count(*)
    from valtrim.audit_events event
    where event.action = 'BUILDER_UPDATED'
      and event.metadata ->> 'builderCode' = 'AUDITBUILDER'
  ),
  0::bigint,
  'Saving an unchanged Builder does not create an audit event'
);

update valtrim.builders
set name = 'Updated Audit Builder'
where code = 'AUDITBUILDER';

select ok(
  exists (
    select 1
    from valtrim.audit_events event
    where event.action = 'BUILDER_UPDATED'
      and event.previous_values ->> 'name' = 'Audit Builder'
      and event.new_values ->> 'name' = 'Updated Audit Builder'
  ),
  'Editing a Builder records its previous and new values'
);

update valtrim.builders
set is_active = false
where code = 'AUDITBUILDER';

select ok(
  exists (
    select 1
    from valtrim.audit_events event
    where event.action = 'BUILDER_DEACTIVATED'
      and event.metadata ->> 'builderCode' = 'AUDITBUILDER'
  ),
  'Deactivating a Builder records an audit event'
);

update valtrim.builders
set is_active = true
where code = 'AUDITBUILDER';

select ok(
  exists (
    select 1
    from valtrim.audit_events event
    where event.action = 'BUILDER_REACTIVATED'
      and event.metadata ->> 'builderCode' = 'AUDITBUILDER'
  ),
  'Reactivating a Builder records an audit event'
);

select ok(
  exists (
    select 1
    from valtrim.audit_events event
    where event.action = 'BUILDER_CREATED'
      and event.actor_type = 'SYSTEM'
      and event.actor_name = 'System'
  ),
  'Database maintenance without a user JWT is identified as System'
);

select * from finish();

rollback;
