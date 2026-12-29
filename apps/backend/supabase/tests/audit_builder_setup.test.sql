-- The Builder Setup is in Activity History (20270109105000). Everything rolls back.
-- It needs one active ADMIN.
begin;

create extension if not exists pgtap with schema extensions;

select plan(17);

create temporary table context as
select (select app_user.id from valtrim.app_users app_user
  where app_user.is_active and app_user.role = 'ADMIN' order by app_user.id limit 1) as admin_id;

select set_config('request.jwt.claims',
  jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true) from context;

insert into valtrim.builders (code, name, is_active) values ('ZZSET', 'ZZ Setup Builder', true);

create temporary view events as
select event.* from valtrim.audit_events event
where event.module = 'BUILDER_SETUP' and event.entity_label = 'ZZ Setup Builder';

create function pg_temp.builder_id() returns bigint language sql stable as $$
  select id from valtrim.builders where code = 'ZZSET'
$$;

create function pg_temp.finish_request() returns void language plpgsql as $$
begin
  set constraints all immediate;
  set constraints all deferred;
end;
$$;

create function pg_temp.next_step() returns void language sql as $$
  delete from valtrim.audit_events where module = 'BUILDER_SETUP' and entity_label = 'ZZ Setup Builder'
$$;

create function pg_temp.save_setup(p_config jsonb, p_draws jsonb, p_documents jsonb default '[]') returns bigint language sql as $$
  select valtrim.save_builder_billing_setup(pg_temp.builder_id(),
    '{"frequency": "MONTHLY", "cutoffDay": 20, "paymentTermsDays": 30, "optionsBillingDrawNumber": 2,
      "invoiceLineFormat": "LOT_SCOPE", "submissionMethod": "PORTAL", "submissionDestination": "Their portal"}'::jsonb || p_config,
    p_draws, p_documents)
$$;

-- Created ---------------------------------------------------------------------------------------

select lives_ok($$
  select pg_temp.save_setup('{}', '[{"drawNumber": 1, "percentage": 60, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 40, "eventType": "HW"}]')
$$, 'A first setup can be saved');
select pg_temp.finish_request();
select is((select array_agg(action::text) from events), array['BUILDER_SETUP_CREATED'], 'The first setup is one event');
select ok((select changes @> '[
  {"label": "Setup", "field": "Active version", "before": null, "after": "Version 1"},
  {"label": "Draw 1", "field": "Percentage", "before": null, "after": "60%"},
  {"label": "Billing dates", "field": "Cutoff", "before": null, "after": "Day 20"},
  {"label": "Retention", "field": "Percentage", "before": null, "after": "Off"}
]' from events), 'It lists the rules of the setup');
select ok((select actor_type = 'USER' and actor_user_id = (select admin_id from context)
  and metadata ->> 'builderCode' = 'ZZSET' from events), 'It names the person and the Builder');
select pg_temp.next_step();

-- Changed ---------------------------------------------------------------------------------------

select pg_temp.save_setup(
  '{"retentionEnabled": true, "retentionPercentage": 7.5, "paymentTermsDays": 45, "notes": "A private note"}',
  '[{"drawNumber": 1, "percentage": 50, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 30, "eventType": "HW"},
    {"drawNumber": 3, "percentage": 20, "eventType": "HW", "lagValue": 1, "lagUnit": "MONTHS"}]',
  '[{"type": "PURCHASE_ORDER", "label": "Purchase order", "required": true, "displayOrder": 1}]');
select pg_temp.finish_request();
select is((select array_agg(action::text) from events), array['BUILDER_SETUP_CHANGED'],
  'Replacing a version is one event, not two');
select is((select changes from events), '[
  {"label": "Setup", "change": "UPDATED", "field": "Active version", "before": "Version 1", "after": "Version 2"},
  {"label": "Draw 1", "change": "UPDATED", "field": "Percentage", "before": "60%", "after": "50%"},
  {"label": "Draw 2", "change": "UPDATED", "field": "Percentage", "before": "40%", "after": "30%"},
  {"label": "Draw 3", "change": "ADDED", "field": "Percentage", "before": null, "after": "20%"},
  {"label": "Draw 3", "change": "ADDED", "field": "Event", "before": null, "after": "HW"},
  {"label": "Draw 3", "change": "ADDED", "field": "Billed after the event", "before": null, "after": "1 month"},
  {"label": "Billing dates", "change": "UPDATED", "field": "Payment terms", "before": "Net 30 days", "after": "Net 45 days"},
  {"label": "Retention", "change": "UPDATED", "field": "Percentage", "before": "Off", "after": "7.5%"},
  {"label": "Retention", "change": "ADDED", "field": "Released", "before": null, "after": "Per Job"},
  {"label": "Required documents", "change": "ADDED", "field": "Purchase order", "before": null, "after": "Required"}
]'::jsonb, 'Only what changed is listed, in the order of the screen');
select ok((select (metadata ->> 'notesChanged')::boolean and position('private note' in to_jsonb(events)::text) = 0 from events),
  'Notes are marked as changed, without their text');
select pg_temp.next_step();

-- The same rules again: only the version moves.
select pg_temp.save_setup(
  '{"retentionEnabled": true, "retentionPercentage": 7.5, "paymentTermsDays": 45, "notes": "A private note"}',
  '[{"drawNumber": 1, "percentage": 50, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 30, "eventType": "HW"},
    {"drawNumber": 3, "percentage": 20, "eventType": "HW", "lagValue": 1, "lagUnit": "MONTHS"}]',
  '[{"type": "PURCHASE_ORDER", "label": "Purchase order", "required": true, "displayOrder": 1}]');
select pg_temp.finish_request();
select ok((select jsonb_array_length(changes) = 1 and changes -> 0 ->> 'after' = 'Version 3'
  and not metadata ? 'notesChanged' from events), 'Saving the same rules shows only the new version');
select pg_temp.next_step();

select pg_temp.save_setup(
  '{"frequency": "SEMIMONTHLY", "cutoffDay": null, "cutoffDays": [10, 25], "utilityBuilding": true, "utilityBillingMode": "BY_EVENT",
    "utilityExtPercentage": 50, "utilityDmPercentage": 25, "utilityHwPercentage": 25, "submissionMethod": "KB_IE", "submissionDestination": null}',
  '[{"drawNumber": 1, "percentage": 90, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 10, "eventType": "HW"}]');
select pg_temp.finish_request();
select ok((select changes @> '[
  {"label": "Billing dates", "field": "Cutoff", "before": "Day 20", "after": "Days 10 and 25"},
  {"label": "Utility building", "field": "Billed", "before": "Off", "after": "EXT 50% · DM 25% · HW 25%"},
  {"label": "Submission", "field": "Method", "before": "Portal", "after": "KB IE"},
  {"label": "Submission", "field": "Destination", "change": "DELETED", "before": "Their portal", "after": null},
  {"label": "Required documents", "field": "Purchase order", "change": "DELETED", "before": "Required", "after": null}
]' from events), 'Dates, Utility, submission and documents read as on the screen');
select pg_temp.next_step();

-- Deactivated and set up again ------------------------------------------------------------------

select valtrim.deactivate_builder_billing_setup(pg_temp.builder_id());
select pg_temp.finish_request();
select ok((select action = 'BUILDER_SETUP_DEACTIVATED' and changes -> 0 ->> 'before' = 'Version 4' from events),
  'Leaving a Builder without a setup is its own action');
select pg_temp.next_step();

alter table valtrim.billing_setup_versions disable trigger user;
update valtrim.billing_setup_versions set updated_at = now() - interval '1 day' where builder_id = pg_temp.builder_id();
alter table valtrim.billing_setup_versions enable trigger user;
select set_config('request.jwt.claims', '', true);
do $$
declare v_id bigint;
begin
  v_id := valtrim.save_billing_setup_version(pg_temp.builder_id(),
    '{"frequency": "WEEKLY", "cutoffWeekday": 5, "submissionMethod": "TEXTURA", "optionsBillingDrawNumber": 1}',
    '[{"drawNumber": 1, "percentage": 100, "eventType": "EXT"}]');
  set constraints all immediate;
  set constraints all deferred;
  if exists (select 1 from events) then raise exception 'A draft was recorded'; end if;
  perform valtrim.activate_billing_setup_version(v_id);
end $$;
select pg_temp.finish_request();
select is((select action::text from events), 'BUILDER_SETUP_REACTIVATED', 'A setup after none says it was set up again');
select ok((select changes @> '[{"label": "Billing dates", "field": "Cutoff", "after": "Friday"}]' from events),
  'A weekly cutoff names its day');
select ok((select actor_type = 'SYSTEM' and actor_name = 'System' from events),
  'A change without a signed-in person says System');
select pg_temp.next_step();

-- Nothing is left out ---------------------------------------------------------------------------

select is_empty($$
  select attribute.attrelid::regclass, attribute.attname
  from pg_attribute attribute
  where attribute.attrelid in ('valtrim.billing_setup_versions'::regclass, 'valtrim.billing_draws'::regclass,
      'valtrim.billing_required_documents'::regclass)
    and attribute.attnum > 0 and not attribute.attisdropped
    and attribute.attname not in ('id', 'setup_id', 'builder_id', 'status', 'notes', 'activated_by', 'activated_at',
      'created_by', 'created_at', 'updated_at', 'document_type')
    and pg_get_functiondef('private.billing_setup_settings(bigint)'::regprocedure) !~ ('\m' || attribute.attname || '\M')
$$, 'Every rule of a setup is compared: add a new column to private.billing_setup_settings');
select is_empty($$
  select version.id from valtrim.billing_setup_versions version
  where version.status = 'ACTIVE' and (
    select count(*) <> count(distinct (setting.label, setting.field)) or count(*) < 10
    from private.billing_setup_settings(version.id) setting)
$$, 'Every real setup reads as a list without repeated settings');
select ok(not has_function_privilege('authenticated', 'private.billing_setup_settings(bigint)', 'execute'),
  'Users cannot read a setup through the history');

alter table valtrim.audit_events add constraint zz_block check (module <> 'BUILDER_SETUP') not valid;
select set_config('request.jwt.claims',
  jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text, true) from context;
select throws_ok($$
  do $do$ begin
    perform valtrim.deactivate_builder_billing_setup(pg_temp.builder_id());
    set constraints all immediate;
  end $do$
$$, '23514', null, 'A setup is not saved without its event');

select * from finish();

rollback;
