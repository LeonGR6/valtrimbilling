-- What follows the approval of an Extra / Change Order: the list of the ones still waiting for an event of their
-- own, several events created in one go, and the record of the approval email. Run it after migration
-- 20270106170000; every row of the last result must have ok = true. Everything happens in a transaction that
-- is rolled back. It needs an active Job with two Lots in an active Phase. The CO number sequence is put back.

begin;

create temporary table ap_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table ap_out (name text primary key, outcome text) on commit drop;
create temporary table ap_ctx (admin_id uuid, other_id uuid, job_id bigint, lot_a bigint, lot_b bigint,
  co_id bigint, line_a bigint, line_b bigint, line_place bigint, co_seq_last bigint, co_seq_called boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into ap_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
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

insert into ap_ctx (admin_id, other_id, job_id, lot_a, lot_b, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  (select id from valtrim.app_users
   where role not in ('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING') and is_active order by created_at limit 1),
  pair.job_id, pair.lot_a, pair.lot_b,
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from (
  select a.job_id, a.id as lot_a, b.id as lot_b
  from valtrim.lots a
  join valtrim.lots b on b.job_id = a.job_id and b.id > a.id
  join valtrim.phases phase_a on phase_a.id = a.phase_id and phase_a.is_active
  join valtrim.phases phase_b on phase_b.id = b.phase_id and phase_b.is_active
  join valtrim.jobs job on job.id = a.job_id and job.is_active
  where not a.is_utility_building and not b.is_utility_building
  order by a.id limit 1
) pair;

select pg_temp.check_that('the validation has an Admin, a user of another role and a Job with two Lots',
  (select admin_id is not null and other_id is not null and lot_b is not null from ap_ctx));

-- An Extra / CO with two Lots and a line without a Lot, none charged with EXT, DM or HW.
insert into ap_out select 'create', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 114',
     p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
  job_id,
  jsonb_build_array(
    jsonb_build_object('lot_id', lot_a, 'scope_of_work', 'Door A', 'amount', 10),
    jsonb_build_object('lot_id', lot_b, 'scope_of_work', 'Door B', 'amount', 20),
    jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'Counter', 'amount', 30)),
  jsonb_build_object('mode', 'lots', 'lotIds', jsonb_build_array(lot_a::text, lot_b::text))
)) from ap_ctx;
update ap_ctx set co_id = nullif(regexp_replace((select outcome from ap_out where name = 'create'), '^ok:', ''), '')::bigint;
update ap_ctx set
  line_a = (select id from valtrim.change_order_lines where change_order_id = ap_ctx.co_id and lot_id = ap_ctx.lot_a),
  line_b = (select id from valtrim.change_order_lines where change_order_id = ap_ctx.co_id and lot_id = ap_ctx.lot_b),
  line_place = (select id from valtrim.change_order_lines where change_order_id = ap_ctx.co_id and lot_id is null);

select pg_temp.check_that('the Extra / CO was created with its three lines',
  (select co_id is not null and line_a is not null and line_b is not null and line_place is not null from ap_ctx),
  (select outcome from ap_out where name = 'create'));

select pg_temp.check_that('a Draft is not listed as waiting for an event',
  not exists (select 1 from valtrim.change_order_unscheduled where change_order_id = (select co_id from ap_ctx)));

select pg_temp.check_that('several events cannot be created for a Change Order that is not approved',
  pg_temp.run_as((select admin_id from ap_ctx), format(
    $q$select valtrim.create_change_order_events(%s, %L::jsonb)$q$,
    (select co_id from ap_ctx),
    (select jsonb_build_array(jsonb_build_object('scheduled_date', (current_date + 10)::text, 'line_ids', jsonb_build_array(line_a))) from ap_ctx)
  )) like 'err:23514:%');

insert into ap_out select 'approve', pg_temp.run_as(admin_id, format(
  $q$select valtrim.set_change_order_status(%s, 'APPROVED')$q$, co_id)) from ap_ctx;

insert into ap_out select 'listed', pg_temp.run_as(admin_id, format(
  $q$select line_count::text || ':' || jsonb_array_length(lines)::text || ':' || (lines -> 2 ->> 'location')
     from valtrim.change_order_unscheduled where change_order_id = %s$q$, co_id)) from ap_ctx;
select pg_temp.check_that('once approved it is listed with its three lines waiting, the last one by its place',
  (select outcome from ap_out where name = 'listed') = 'ok:3:3:Sales Office',
  (select outcome from ap_out where name = 'listed'));

select pg_temp.check_that('every active user reads the list',
  pg_temp.run_as((select other_id from ap_ctx), format(
    $q$select count(*) from valtrim.change_order_unscheduled where change_order_id = %s$q$, (select co_id from ap_ctx))) = 'ok:1');

-- Several events in one go.
select pg_temp.check_that('a role that does not schedule cannot create them',
  pg_temp.run_as((select other_id from ap_ctx), format(
    $q$select valtrim.create_change_order_events(%s, %L::jsonb)$q$,
    (select co_id from ap_ctx),
    (select jsonb_build_array(jsonb_build_object('scheduled_date', (current_date + 10)::text, 'line_ids', jsonb_build_array(line_a))) from ap_ctx)
  )) like 'err:42501:%');

select pg_temp.check_that('something that is not a list of events is refused',
  pg_temp.run_as((select admin_id from ap_ctx), format(
    $q$select valtrim.create_change_order_events(%s, '{}'::jsonb)$q$, (select co_id from ap_ctx))) like 'err:23514:%'
  and pg_temp.run_as((select admin_id from ap_ctx), format(
    $q$select valtrim.create_change_order_events(%s, '[]'::jsonb)$q$, (select co_id from ap_ctx))) like 'err:23514:%'
  and pg_temp.run_as((select admin_id from ap_ctx), format(
    $q$select valtrim.create_change_order_events(%s, %L::jsonb)$q$,
    (select co_id from ap_ctx),
    (select jsonb_build_array(jsonb_build_object('scheduled_date', 'tomorrow', 'line_ids', jsonb_build_array(line_a))) from ap_ctx)
  )) like 'err:23514:%');

-- The second event repeats a line of the first: nothing must be created.
select pg_temp.check_that('if one event cannot be created, none is',
  pg_temp.run_as((select admin_id from ap_ctx), format(
    $q$select valtrim.create_change_order_events(%s, %L::jsonb)$q$,
    (select co_id from ap_ctx),
    (select jsonb_build_array(
      jsonb_build_object('scheduled_date', (current_date + 10)::text, 'line_ids', jsonb_build_array(line_a)),
      jsonb_build_object('scheduled_date', (current_date + 11)::text, 'line_ids', jsonb_build_array(line_a))) from ap_ctx)
  )) like 'err:23505:%');
select pg_temp.check_that('and no event was left behind',
  not exists (select 1 from valtrim.change_order_events where change_order_id = (select co_id from ap_ctx)));

insert into ap_out select 'events', pg_temp.run_as(admin_id, format(
  $q$select array_length(valtrim.create_change_order_events(%s, %L::jsonb), 1)$q$,
  co_id,
  jsonb_build_array(
    jsonb_build_object('scheduled_date', (current_date + 10)::text, 'line_ids', jsonb_build_array(line_a), 'note', 'First'),
    jsonb_build_object('scheduled_date', (current_date + 12)::text, 'line_ids', jsonb_build_array(line_place)))
)) from ap_ctx;
select pg_temp.check_that('an Admin creates two events in one go, one of a Lot and one of a line without a Lot',
  (select outcome from ap_out where name = 'events') = 'ok:2',
  (select outcome from ap_out where name = 'events'));

select pg_temp.check_that('each event has its date, its line and its note',
  (select count(*) from valtrim.change_order_events event
   join valtrim.change_order_event_lots event_lot on event_lot.event_id = event.id
   where event.change_order_id = (select co_id from ap_ctx)
     and ((event.scheduled_date = current_date + 10 and event_lot.line_id = (select line_a from ap_ctx) and event.note = 'First')
       or (event.scheduled_date = current_date + 12 and event_lot.line_id = (select line_place from ap_ctx) and event.note is null))) = 2);

insert into ap_out select 'left', pg_temp.run_as(admin_id, format(
  $q$select line_count::text || ':' || (lines -> 0 ->> 'line_id') from valtrim.change_order_unscheduled where change_order_id = %s$q$, co_id)) from ap_ctx;
select pg_temp.check_that('only the line still without an event stays listed',
  (select outcome from ap_out where name = 'left') = 'ok:1:' || (select line_b from ap_ctx),
  (select outcome from ap_out where name = 'left'));

insert into ap_out select 'last', pg_temp.run_as(admin_id, format(
  $q$select array_length(valtrim.create_change_order_events(%s, %L::jsonb), 1)$q$,
  co_id,
  jsonb_build_array(jsonb_build_object('scheduled_date', (current_date + 14)::text, 'line_ids', jsonb_build_array(line_b)))
)) from ap_ctx;
select pg_temp.check_that('with every line in an event the Change Order leaves the list',
  (select outcome from ap_out where name = 'last') = 'ok:1'
  and not exists (select 1 from valtrim.change_order_unscheduled where change_order_id = (select co_id from ap_ctx)),
  (select outcome from ap_out where name = 'last'));

-- The record of the approval email.
select pg_temp.check_that('a signed-in user cannot write the record of an approval email',
  pg_temp.run_as((select admin_id from ap_ctx), format(
    $q$insert into valtrim.change_order_approval_emails (change_order_id, line_count, recipients, subject, sent_from)
       values (%s, 3, array['a@example.com'], 'S', 'x@example.com') returning id$q$, (select co_id from ap_ctx))) like 'err:42501:%');

insert into valtrim.change_order_approval_emails (change_order_id, line_count, recipients, subject, sent_from, provider_message_id, sent_by)
select co_id, 3, array['a@example.com', 'b@example.com'], 'Approved', 'sender@example.com', 'microsoft:val-114', admin_id from ap_ctx;

select pg_temp.check_that('every active user reads when the approval was announced',
  pg_temp.run_as((select other_id from ap_ctx), format(
    $q$select count(*) from valtrim.change_order_approval_emails where change_order_id = %s$q$, (select co_id from ap_ctx))) = 'ok:1');

do $$
declare v_state text := '';
begin
  begin
    insert into valtrim.change_order_approval_emails (change_order_id, line_count, recipients, subject, sent_from, provider_message_id)
    select co_id, 3, array['a@example.com'], 'Approved', 'sender@example.com', 'microsoft:val-114' from ap_ctx;
  exception when unique_violation then
    v_state := 'refused';
  end;
  perform pg_temp.check_that('the same request cannot be recorded twice', v_state = 'refused', v_state);
end;
$$;

select pg_temp.check_that('only signed-in users call the new function, and anonymous users read nothing',
  has_function_privilege('authenticated', 'valtrim.create_change_order_events(bigint, jsonb)', 'execute')
  and not has_function_privilege('anon', 'valtrim.create_change_order_events(bigint, jsonb)', 'execute')
  and not has_function_privilege('anon', 'private.create_change_order_events(bigint, jsonb)', 'execute')
  and not has_table_privilege('anon', 'valtrim.change_order_unscheduled', 'select')
  and not has_table_privilege('anon', 'valtrim.change_order_approval_emails', 'select')
  and not has_table_privilege('authenticated', 'valtrim.change_order_approval_emails', 'insert'));

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from ap_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from ap_ctx));

select step, name, ok, detail from ap_results order by step;

rollback;
