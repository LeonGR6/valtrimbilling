-- Company Contacts, sign-ins, Job documents and the PO Check are in Activity History (20270109110000).
-- Everything rolls back. It needs one active ADMIN.
begin;

create extension if not exists pgtap with schema extensions;

select plan(26);

create temporary table context as
select (select app_user.id from valtrim.app_users app_user
  where app_user.is_active and app_user.role = 'ADMIN' order by app_user.id limit 1) as admin_id;

create function pg_temp.sign_in(p_yes boolean) returns void language sql as $$
  select set_config('request.jwt.claims', case when p_yes
    then jsonb_build_object('sub', admin_id, 'role', 'authenticated')::text else '{}' end, true) from context
$$;
select pg_temp.sign_in(true);

-- A Builder with two Draws of 60% and 40%, 10% of Retention, and three Lots of $1,000.
insert into valtrim.builders (code, name, is_active) values ('ZZCON', 'ZZ Contacts Builder', true);
select valtrim.save_builder_billing_setup((select id from valtrim.builders where code = 'ZZCON'),
  '{"frequency": "MONTHLY", "cutoffDay": 20, "paymentTermsDays": 30, "invoiceLineFormat": "LOT_SCOPE",
    "submissionMethod": "PORTAL", "submissionDestination": "Their portal", "retentionEnabled": true, "retentionPercentage": 10}'::jsonb,
  '[{"drawNumber": 1, "percentage": 60, "eventType": "EXT"}, {"drawNumber": 2, "percentage": 40, "eventType": "DM"}]'::jsonb,
  '[]'::jsonb);
insert into valtrim.people (name, email, territory) values ('ZZ Contacts Supervisor', 'zzcontacts@example.test', 'North');
insert into valtrim.person_roles (person_id, role) select id, 'SUPERVISOR' from valtrim.people where name = 'ZZ Contacts Supervisor';
insert into valtrim.builder_contacts (builder_id, type, name, email)
select id, 'JOBSITE_SUPERINTENDENT', 'ZZ Superintendent', 'zzcontacts@builder.test' from valtrim.builders where code = 'ZZCON';
insert into valtrim.jobs (builder_id, code, community, supervisor_id, superintendent_id, billing_setup_version_id)
select builder.id, 'ZZCON-1', 'ZZ Community', person.id, contact.id, version.id
from valtrim.builders builder
join valtrim.billing_setup_versions version on version.builder_id = builder.id and version.status = 'ACTIVE'
join valtrim.builder_contacts contact on contact.builder_id = builder.id
join valtrim.people person on person.name = 'ZZ Contacts Supervisor'
where builder.code = 'ZZCON';
create function pg_temp.job_id() returns bigint language sql stable as $$
  select id from valtrim.jobs where code = 'ZZCON-1'
$$;
insert into valtrim.plans (job_id, code, name) values (pg_temp.job_id(), 'P1', 'Plan one');
insert into valtrim.plan_prices (plan_id, base_price, effective_from)
select id, 1000, current_date - 10 from valtrim.plans where job_id = pg_temp.job_id();
insert into valtrim.phases (job_id, code) values (pg_temp.job_id(), '1');
insert into valtrim.lots (phase_id, job_id, plan_id, lot_number, display_order)
select phase.id, phase.job_id, plan.id, lot.number, lot.number::integer
from valtrim.phases phase
join valtrim.plans plan on plan.job_id = phase.job_id
cross join (values ('11'), ('12'), ('13')) lot(number)
where phase.job_id = pg_temp.job_id();
insert into valtrim.job_documents (job_id, document_type, storage_path, original_name, size_bytes, uploaded_by, is_complete)
select pg_temp.job_id(), 'PRELIMINARY_NOTICE', 'zz-contacts/notice.pdf', 'notice.pdf', 10, admin_id, true from context;

create temporary table before_test as select id from valtrim.audit_events;
create temporary view events as
select event.* from valtrim.audit_events event where not exists (select 1 from before_test where before_test.id = event.id);
-- As a commit does: the work of the application first, and the history of all of it at the end.
create function pg_temp.finish_request() returns void language plpgsql as $$
declare
  v_name text;
begin
  for v_name in
    select format('%I.%I', namespace.nspname, own.conname)
    from pg_constraint own join pg_namespace namespace on namespace.oid = own.connamespace
    where own.contype = 't' and own.condeferrable and namespace.nspname = 'valtrim'
  loop
    execute format('set constraints %s immediate', v_name);
  end loop;
  set constraints all immediate;
  set constraints all deferred;
end;
$$;
create function pg_temp.next_step() returns void language sql as $$
  delete from valtrim.audit_events where id in (select id from events);
  select set_config('valtrim.audit_link_person', '', true), set_config('valtrim.change_order_synced_packages', '', true);
$$;
create function pg_temp.actions() returns text language sql stable as $$
  select string_agg(action || ' ' || actor_type || ' ' || result, ', ' order by action) from events
$$;
create function pg_temp.change(p_label text) returns text language sql stable as $$
  select string_agg(coalesce(change ->> 'before', 'none') || ' > ' || coalesce(change ->> 'after', 'none'), ', ')
  from events, jsonb_array_elements(metadata -> 'changes') change where change ->> 'label' = p_label
$$;
select pg_temp.finish_request();
select pg_temp.next_step();

-- Company Contacts ----------------------------------------------------------------------------------------

create temporary table contact as select private.create_company_contact_internal('ZZ Contact', 'zzcontact@example.test', null, null, 'North',
  array['SUPERVISOR', 'ESTIMATOR']::valtrim.person_role[]) as id;
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CONTACT_CREATED USER SUCCESS', 'A new contact with two roles is one event');
select is(pg_temp.change('Roles') || ', ' || pg_temp.change('Email'), 'none > Supervisor, Estimator, none > zzcontact@example.test', 'It has its data and its roles');
select ok((select actor_user_id = (select admin_id from context) and entity_label = 'ZZ Contact' and metadata ->> 'contactRoles' = 'Supervisor, Estimator' from events), 'And who made it');
select pg_temp.next_step();
select private.set_company_contact_roles_internal(id, array['ESTIMATOR', 'PURCHASING']::valtrim.person_role[]) from contact;
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CONTACT_UPDATED USER SUCCESS', 'Other roles are one event');
select is(pg_temp.change('Roles'), 'Supervisor, Estimator > Estimator, Purchasing', 'With the roles before and after');
select pg_temp.next_step();
select private.set_company_contact_roles_internal(id, array['ESTIMATOR', 'PURCHASING']::valtrim.person_role[]) from contact;
update valtrim.people set name = name where id = (select id from contact);
select pg_temp.finish_request();
select is(pg_temp.actions(), null, 'Saving the same is not an event');
update valtrim.people set phone = '+19515550124' where id = (select id from contact);
select pg_temp.finish_request();
select is(pg_temp.change('Phone'), 'none > +19515550124', 'A new phone is an event');
select pg_temp.next_step();
select valtrim.deactivate_company_contact(id, '{}') from contact;
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CONTACT_DEACTIVATED USER SUCCESS', 'A contact that is deactivated');
select pg_temp.next_step();
update valtrim.people set is_active = true where id = (select id from contact);
select pg_temp.finish_request();
select is(pg_temp.actions(), 'CONTACT_REACTIVATED USER SUCCESS', 'And one that is active again');
select pg_temp.next_step();
create temporary table technician as select private.create_service_technician_internal('ZZ Technician', null, null) as id;
select pg_temp.finish_request();
select is(pg_temp.actions() || ', ' || pg_temp.change('Roles'), 'CONTACT_CREATED USER SUCCESS, none > Service Technician', 'A service technician is a contact too');
select pg_temp.next_step();

-- Sign-ins ---------------------------------------------------------------------------------------------------

update valtrim.app_users set last_password_login_at = now() where id = (select admin_id from context);
select is(pg_temp.actions(), 'USER_SIGNED_IN USER SUCCESS', 'A sign-in with the password is an event');
select pg_temp.next_step();
update valtrim.app_users set last_password_login_at = now(), last_login_at = now() where id = (select admin_id from context);
select is(pg_temp.actions(), null, 'Opening the page again is not');

-- Documents of a Job --------------------------------------------------------------------------------------------

insert into valtrim.job_documents (job_id, document_type, storage_path, original_name, size_bytes, uploaded_by, is_complete)
select pg_temp.job_id(), 'BACKUP', 'zz-contacts/backup.pdf', 'backup.pdf', 10, admin_id, true from context;
select is(pg_temp.actions() || ', ' || pg_temp.change('Backup'), 'JOB_DOCUMENT_ADDED USER SUCCESS, none > backup.pdf', 'A document added to a Job');
select is((select metadata ->> 'jobCode' from events), 'ZZCON-1', 'It has its Job');
select pg_temp.next_step();
delete from valtrim.job_documents where storage_path = 'zz-contacts/backup.pdf';
select is(pg_temp.actions() || ', ' || pg_temp.change('Backup'), 'JOB_DOCUMENT_REMOVED USER SUCCESS, backup.pdf > none', 'And one removed');
select pg_temp.next_step();

-- PO Check ---------------------------------------------------------------------------------------------------------

create temporary table correction as select valtrim.approve_purchasing_alias('PHASE', pg_temp.job_id(),
  (select id from valtrim.phases where job_id = pg_temp.job_id()), 'PH-1', 'As they write it') as id;
select valtrim.approve_purchasing_alias('PHASE', pg_temp.job_id(), (select id from valtrim.phases where job_id = pg_temp.job_id()), 'PH-1', null);
select is(pg_temp.actions(), 'PURCHASING_CORRECTION_APPROVED USER SUCCESS', 'A correction is one event, also approved twice');
select is((select summary from events), '"PH-1" in the Purchasing Log now counts as Job ZZCON-1 · Phase 1.', 'It says what counts as what');
select pg_temp.next_step();
select valtrim.deactivate_purchasing_alias(id) from correction;
select is(pg_temp.actions(), 'PURCHASING_CORRECTION_REMOVED USER SUCCESS', 'Taking it off is an event');
select pg_temp.next_step();

update valtrim.purchasing_settings set report_recipients = '{}', report_emails_enabled = false, scheduled_run_time = '08:00';
select pg_temp.next_step();
select valtrim.set_purchasing_report_recipients(array['a@example.test', 'b@example.test']);
select is(pg_temp.actions() || ', ' || pg_temp.change('Report recipients'), 'PURCHASING_SETTINGS_CHANGED USER SUCCESS, none > a@example.test, b@example.test', 'New recipients');
select pg_temp.next_step();
select valtrim.set_purchasing_report_recipients(array['a@example.test', 'b@example.test']);
select is(pg_temp.actions(), null, 'Saving the same recipients is not an event');
select valtrim.set_purchasing_run_time('09:30');
select is(pg_temp.change('Time of the run'), '8:00 AM > 9:30 AM', 'A new time');
select pg_temp.next_step();
select valtrim.set_purchasing_switch('report_emails_enabled', true);
select is(pg_temp.change('Report emails'), 'Off > On', 'A switch');
select pg_temp.next_step();

insert into valtrim.purchasing_runs (run_date, trigger, status, finished_at) values (current_date, 'MANUAL', 'SUCCESS', now());
insert into valtrim.purchasing_report_emails (run_id, report_key, report_date, kind, recipients, subject, row_count, status, requested_by)
select run.id, 'possibleLatePos', current_date + 300, 'REPORT', array['a@example.test'], 'Possible late POs', 3, 'SENDING', admin_id
from valtrim.purchasing_runs run, context where run.finished_at = now() limit 1;
select is(pg_temp.actions(), null, 'A run and an email that starts are not events');
update valtrim.purchasing_report_emails set status = 'FAILED', error = 'No mailbox', finished_at = now() where report_date = current_date + 300;
select is(pg_temp.actions() || ', ' || pg_temp.change('Error'), 'PURCHASING_REPORT_EMAILED USER FAILED, none > No mailbox', 'A report that could not go out has its error');
select pg_temp.next_step();

-- If the history fails --------------------------------------------------------------------------------------------------

alter table valtrim.audit_events add constraint zz_audit_fails check (module not in ('PEOPLE', 'SIGN_INS', 'PURCHASING')) not valid;
select lives_ok($$
  do $do$ begin
    update valtrim.people set name = 'ZZ Contact two' where id = (select id from contact);
    update valtrim.app_users set last_password_login_at = now() + interval '1 second' where id = (select admin_id from context);
    perform valtrim.set_purchasing_run_time('10:00');
    set constraints all immediate;
  end $do$
$$, 'Signing in and saving still work when the history fails');
alter table valtrim.audit_events drop constraint zz_audit_fails;

select ok(not has_function_privilege('authenticated', 'private.add_activity(uuid,text,text,text,text,text,text,jsonb,bigint,text)', 'execute'),
  'Users cannot write events themselves');

select * from finish();

rollback;
