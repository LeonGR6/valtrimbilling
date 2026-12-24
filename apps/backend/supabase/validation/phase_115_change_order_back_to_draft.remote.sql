-- An approved Extra / Change Order goes back to Draft. Run it after migration 20270106180000; every row of the
-- last result must have ok = true. Everything happens in a transaction that is rolled back. It needs an
-- active Job with two Lots in an active Phase, the first with a Plan. The CO number and Package number sequences
-- are put back (a sequence is not rolled back: the invoice Package made here would leave a gap in the numbers).

begin;

create temporary table bd_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table bd_out (name text primary key, outcome text) on commit drop;
create temporary table bd_ctx (admin_id uuid, writer_id uuid, other_id uuid, job_id bigint, lot_a bigint, lot_b bigint,
  co_id bigint, package_id bigint, child_id bigint, co_seq_last bigint, co_seq_called boolean,
  package_seq_last bigint, package_seq_called boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into bd_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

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

insert into bd_ctx (admin_id, writer_id, other_id, job_id, lot_a, lot_b, co_seq_last, co_seq_called,
  package_seq_last, package_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  (select id from valtrim.app_users where role in ('PROJECT_MANAGEMENT', 'SCHEDULING') and is_active order by created_at limit 1),
  (select id from valtrim.app_users
   where role not in ('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING') and is_active order by created_at limit 1),
  pair.job_id, pair.lot_a, pair.lot_b,
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq),
  (select last_value from valtrim.draw_package_number_seq), (select is_called from valtrim.draw_package_number_seq)
from (
  select a.job_id, a.id as lot_a, b.id as lot_b
  from valtrim.lots a
  join valtrim.lots b on b.job_id = a.job_id and b.id > a.id
  join valtrim.phases phase_a on phase_a.id = a.phase_id and phase_a.is_active
  join valtrim.phases phase_b on phase_b.id = b.phase_id and phase_b.is_active
  join valtrim.jobs job on job.id = a.job_id and job.is_active
  where not a.is_utility_building and not b.is_utility_building and a.plan_id is not null
  order by a.id limit 1
) pair;

select pg_temp.check_that('the validation has an Admin, a Project Management or Scheduling user, another user and a Job with two Lots',
  (select admin_id is not null and writer_id is not null and other_id is not null and lot_b is not null from bd_ctx));

select pg_temp.check_that('an approved Change Order may become a Draft, and the other moves are as they were',
  private.change_order_transition_allowed('APPROVED', 'DRAFT')
  and private.change_order_transition_allowed('PENDING', 'DRAFT')
  and private.change_order_transition_allowed('APPROVED', 'CANCELLED')
  and not private.change_order_transition_allowed('CANCELLED', 'DRAFT')
  and not private.change_order_transition_allowed('APPROVED', 'PENDING'));

-- An approved Extra / CO with two Lots and an event of its own for the first.
insert into bd_out select 'create', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 115',
     p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
  job_id,
  jsonb_build_array(
    jsonb_build_object('lot_id', lot_a, 'scope_of_work', 'Door A', 'amount', 10),
    jsonb_build_object('lot_id', lot_b, 'scope_of_work', 'Door B', 'amount', 20)),
  jsonb_build_object('mode', 'lots', 'lotIds', jsonb_build_array(lot_a::text, lot_b::text))
)) from bd_ctx;
update bd_ctx set co_id = nullif(regexp_replace((select outcome from bd_out where name = 'create'), '^ok:', ''), '')::bigint;

insert into bd_out select 'approve', pg_temp.run_as(admin_id, format(
  $q$select valtrim.set_change_order_status(%s, 'APPROVED')$q$, co_id)) from bd_ctx;
insert into bd_out select 'event', pg_temp.run_as(admin_id, format(
  $q$select array_length(valtrim.create_change_order_events(%s, %L::jsonb), 1)$q$,
  co_id,
  jsonb_build_array(jsonb_build_object(
    'scheduled_date', (current_date + 10)::text,
    'line_ids', (select jsonb_agg(id) from valtrim.change_order_lines where change_order_id = bd_ctx.co_id and lot_id = bd_ctx.lot_a)))
)) from bd_ctx;
insert into valtrim.change_order_approval_emails (change_order_id, line_count, recipients, subject, sent_from, provider_message_id, sent_by)
select co_id, 2, array['someone@example.com'], 'Validation 115', 'office@example.com', 'microsoft:validation-115', admin_id from bd_ctx;

select pg_temp.check_that('the Extra / CO was created, approved, scheduled and emailed',
  (select outcome from bd_out where name = 'approve') = 'ok:' and (select outcome from bd_out where name = 'event') = 'ok:1',
  (select string_agg(name || '=' || outcome, '; ') from bd_out));

-- What the page reads before asking.
insert into bd_out select 'preview', pg_temp.run_as(admin_id, format(
  $q$select valtrim.change_order_reopen_preview(%s)::text$q$, co_id)) from bd_ctx;
select pg_temp.check_that('an Admin reads what moving it back changes: one event, one email, two lines, nothing in the way',
  (select (regexp_replace(outcome, '^ok:', ''))::jsonb from bd_out where name = 'preview') @> jsonb_build_object(
    'status', 'APPROVED', 'blockers', jsonb_build_array(), 'line_count', 2, 'approval_emails', 1, 'event_emails', 0, 'plan_rule_count', 0)
  and jsonb_array_length((select (regexp_replace(outcome, '^ok:', ''))::jsonb -> 'events' from bd_out where name = 'preview')) = 1
  and (select (regexp_replace(outcome, '^ok:', ''))::jsonb ->> 'approved_by' from bd_out where name = 'preview') is not null,
  (select outcome from bd_out where name = 'preview'));

select pg_temp.check_that('no one else reads it',
  pg_temp.run_as((select writer_id from bd_ctx), format(
    $q$select valtrim.change_order_reopen_preview(%s)::text$q$, (select co_id from bd_ctx))) like 'err:42501:%'
  and pg_temp.run_as((select other_id from bd_ctx), format(
    $q$select valtrim.change_order_reopen_preview(%s)::text$q$, (select co_id from bd_ctx))) like 'err:42501:%');

-- Who may move it back, and only with a reason.
select pg_temp.check_that('Project Management and Scheduling cannot move an approved one back to Draft',
  pg_temp.run_as((select writer_id from bd_ctx), format(
    $q$select valtrim.set_change_order_status(%s, 'DRAFT', 'Wrong Lots')$q$, (select co_id from bd_ctx))) like 'err:42501:%');

select pg_temp.check_that('an Admin must write the reason',
  pg_temp.run_as((select admin_id from bd_ctx), format(
    $q$select valtrim.set_change_order_status(%s, 'DRAFT')$q$, (select co_id from bd_ctx))) like 'err:23514:%reason%'
  and pg_temp.run_as((select admin_id from bd_ctx), format(
    $q$select valtrim.set_change_order_status(%s, 'DRAFT', '   ')$q$, (select co_id from bd_ctx))) like 'err:23514:%reason%');

insert into bd_out select 'reopen', pg_temp.run_as(admin_id, format(
  $q$select valtrim.set_change_order_status(%s, 'DRAFT', 'Wrong Lots')$q$, co_id)) from bd_ctx;
select pg_temp.check_that('an Admin moves it back to Draft with a reason',
  (select outcome from bd_out where name = 'reopen') = 'ok:', (select outcome from bd_out where name = 'reopen'));

select pg_temp.check_that('it is a Draft without approval date or approver',
  (select status = 'DRAFT' and approved_at is null and approved_by is null
   from valtrim.change_orders where id = (select co_id from bd_ctx)));

select pg_temp.check_that('its history says it went from Approved to Draft, why and who did it',
  exists (
    select 1 from valtrim.change_order_status_history history
    where history.change_order_id = (select co_id from bd_ctx)
      and history.previous_status = 'APPROVED' and history.new_status = 'DRAFT'
      and history.note = 'Wrong Lots' and history.changed_by = (select admin_id from bd_ctx)));

select pg_temp.check_that('its event left the Calendar, and its lines and the record of the email stay',
  not exists (select 1 from valtrim.change_order_events where change_order_id = (select co_id from bd_ctx))
  and not exists (select 1 from valtrim.change_order_event_lots where change_order_id = (select co_id from bd_ctx))
  and (select count(*) from valtrim.change_order_lines where change_order_id = (select co_id from bd_ctx)) = 2
  and (select count(*) from valtrim.change_order_approval_emails where change_order_id = (select co_id from bd_ctx)) = 1);

select pg_temp.check_that('it no longer waits for an event',
  not exists (select 1 from valtrim.change_order_unscheduled where change_order_id = (select co_id from bd_ctx)));

select pg_temp.check_that('the reason is not left behind for the next move',
  coalesce(current_setting('valtrim.change_order_status_note', true), '') = '');

-- Approved again: a new date and approver, and nothing written as its reason.
insert into bd_out select 'approve again', pg_temp.run_as(admin_id, format(
  $q$select valtrim.set_change_order_status(%s, 'APPROVED')$q$, co_id)) from bd_ctx;
select pg_temp.check_that('it can be approved again',
  (select outcome from bd_out where name = 'approve again') = 'ok:'
  and (select status = 'APPROVED' and approved_at is not null and approved_by = (select admin_id from bd_ctx)
       from valtrim.change_orders where id = (select co_id from bd_ctx))
  and (select history.note is null from valtrim.change_order_status_history history
       where history.change_order_id = (select co_id from bd_ctx) order by history.id desc limit 1),
  (select outcome from bd_out where name = 'approve again'));

-- What stops it: an invoice Package that stands.
insert into bd_out select 'invoice', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order_package(%s)$q$, co_id)) from bd_ctx;
update bd_ctx set package_id = nullif(regexp_replace((select outcome from bd_out where name = 'invoice'), '^ok:', ''), '')::bigint
where (select outcome from bd_out where name = 'invoice') like 'ok:%';
select pg_temp.check_that('the validation made an invoice Package for it',
  (select package_id is not null from bd_ctx), (select outcome from bd_out where name = 'invoice'));

select pg_temp.check_that('with an invoice Package it is not moved back, and the page is told why',
  pg_temp.run_as((select admin_id from bd_ctx), format(
    $q$select valtrim.set_change_order_status(%s, 'DRAFT', 'Wrong Lots')$q$, (select co_id from bd_ctx))) like 'err:23514:Invoice Package%void that Package first.'
  and pg_temp.run_as((select admin_id from bd_ctx), format(
    $q$select valtrim.change_order_reopen_preview(%s) -> 'blockers' ->> 0$q$, (select co_id from bd_ctx))) like 'ok:Invoice Package%'
  and (select status from valtrim.change_orders where id = (select co_id from bd_ctx)) = 'APPROVED');

-- What stops it: a Package made it, or Packages charged Lots with its Plan rules.
insert into valtrim.change_orders (
  change_order_number, internal_number, builder_id, job_id, requested_by, request_date,
  status, coverage, approved_at, approved_by, created_by, updated_by, source_change_order_id, source_package_id
)
select private.next_change_order_number(), 'VAL-115', parent.builder_id, parent.job_id, 'Validation 115', current_date,
  'APPROVED', '{}'::jsonb, now(), bd_ctx.admin_id, bd_ctx.admin_id, bd_ctx.admin_id, parent.id, bd_ctx.package_id
from valtrim.change_orders parent, bd_ctx
where parent.id = bd_ctx.co_id and bd_ctx.package_id is not null;
update bd_ctx set child_id = (select id from valtrim.change_orders where source_change_order_id = bd_ctx.co_id and internal_number = 'VAL-115');

select pg_temp.check_that('one a Package made is not moved back',
  pg_temp.run_as((select admin_id from bd_ctx), format(
    $q$select valtrim.set_change_order_status(%s, 'DRAFT', 'Wrong Lots')$q$, (select child_id from bd_ctx))) like 'err:23514:Package % made it to charge the Plan rules of %');

insert into valtrim.change_order_plan_charges (source_change_order_id, change_order_id, package_id, lot_id, plan_id)
select co_id, child_id, package_id, lot_a, (select plan_id from valtrim.lots where id = bd_ctx.lot_a)
from bd_ctx where child_id is not null;
select pg_temp.check_that('one whose Plan rules already charged Lots names them',
  (select array_to_string(private.change_order_reopen_blockers(co_id), ' / ') from bd_ctx)
    like '%Packages already charged Lots with its Plan rules (CO-% in Package %): void those Packages first.');

select pg_temp.check_that('only signed-in users call the preview, and the reasons are not public',
  has_function_privilege('authenticated', 'valtrim.change_order_reopen_preview(bigint)', 'execute')
  and not has_function_privilege('anon', 'valtrim.change_order_reopen_preview(bigint)', 'execute')
  and not has_function_privilege('anon', 'private.change_order_reopen_preview(bigint)', 'execute')
  and not has_function_privilege('authenticated', 'private.change_order_reopen_blockers(bigint)', 'execute'));

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from bd_ctx;
select setval('valtrim.draw_package_number_seq', package_seq_last, package_seq_called) from bd_ctx;
select pg_temp.check_that('the CO and Package number sequences are back where they were',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from bd_ctx)
  and (select last_value from valtrim.draw_package_number_seq) = (select package_seq_last from bd_ctx));

select step, name, ok, detail from bd_results order by step;

rollback;
