-- A line without a Lot keeps EXT / DM / HW without a Phase, and Create Package reads the approved Extras / COs that
-- name its Lots. Run it after migration 20270106220000; every row of the last result must have ok = true.
-- Everything happens in a transaction that is rolled back, and the CO number sequence is put back (a sequence is not
-- rolled back). It needs an active Admin and an active Job with a Lot in an active Phase.

begin;

create temporary table po_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table po_out (name text primary key, outcome text) on commit drop;
create temporary table po_ctx (admin_id uuid, job_id bigint, other_job_id bigint, lot_id bigint, lot_number text,
  draft_id bigint, co_seq_last bigint, co_seq_called boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into po_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

-- p_sql as the signed-in p_user: 'ok:<result>' or 'err:<sqlstate>:<message>'.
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

-- p_sql as the database owner: 'ok:<result>' or 'err:<sqlstate>:<message>'.
create function pg_temp.attempt(p_sql text)
returns text language plpgsql as $$
declare v_result text;
begin
  execute p_sql into v_result;
  return 'ok:' || coalesce(v_result, '');
exception when others then
  return 'err:' || sqlstate || ':' || sqlerrm;
end;
$$;

create function pg_temp.create_co(p_label text, p_lines jsonb)
returns text language sql as $$
  select pg_temp.run_as(admin_id, format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 117',
       p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    job_id, p_lines, jsonb_build_object('mode', 'lots')))
  from po_ctx;
$$;

-- The rows Create Package would read for the Lot, as "CO|amount|event" joined with ";".
create function pg_temp.notices(p_job bigint, p_lots bigint[])
returns text language sql as $$
  select pg_temp.run_as(admin_id, format(
    $q$select coalesce(string_agg(format('%%s|%%s|%%s', change_order_id, amount, coalesce(billing_event, 'OWN')), ';' order by change_order_id, line_number), '')
       from valtrim.package_lot_change_orders(%s, %L::bigint[])$q$,
    p_job, p_lots))
  from po_ctx;
$$;

insert into po_ctx (admin_id, job_id, other_job_id, lot_id, lot_number, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  lot.job_id,
  (select job.id from valtrim.jobs job where job.id <> lot.job_id and job.is_active order by job.id limit 1),
  lot.id,
  lot.lot_number,
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from (
  select a.job_id, a.id, a.lot_number
  from valtrim.lots a
  join valtrim.phases phase on phase.id = a.phase_id and phase.is_active
  join valtrim.jobs job on job.id = a.job_id and job.is_active
  where not a.is_utility_building and a.plan_id is not null and btrim(a.lot_number) ~ '^[0-9]'
  order by a.id limit 1
) lot;

select pg_temp.check_that('the validation has an Admin, a Job with a Lot and another Job',
  (select admin_id is not null and lot_id is not null and other_job_id is not null from po_ctx));

-- 1. The rule of the table: a Lot line keeps its date with its event; a line without a Lot may have none.
select pg_temp.check_that('the rule lets a line without a Lot keep its event without a date, never a Lot line',
  exists (
    select 1 from pg_constraint
    where conname = 'change_order_lines_billing_event_pair'
      and pg_get_constraintdef(oid) like '%lot_id IS NULL%'));

-- 2. Saving: EXT / DM / HW on lines without a Lot, no Phase.
insert into po_out select 'draft', pg_temp.create_co('draft', jsonb_build_array(
  jsonb_build_object('location', 'Lot ' || lot_number, 'scope_of_work', 'Door A', 'amount', 125.50, 'billing_event', 'EXT'),
  jsonb_build_object('location', 'LOT #0' || lot_number, 'scope_of_work', 'Door B', 'amount', 10, 'billing_event', 'HW'),
  jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'Locks', 'amount', 20, 'billing_event', 'DM'),
  jsonb_build_object('location', 'Restroom', 'scope_of_work', 'Locks', 'amount', 30)))
from po_ctx;
update po_ctx set draft_id = nullif(regexp_replace((select outcome from po_out where name = 'draft'), '^ok:', ''), '')::bigint;

select pg_temp.check_that('lines without a Lot are saved with EXT, DM or HW and no Phase, without a date',
  (select draft_id is not null from po_ctx)
  and (
    select string_agg(format('%s:%s:%s:%s', line.location, coalesce(line.billing_event, '-'),
      coalesce(line.billing_event_date::text, '-'), coalesce(line.billing_phase_id::text, '-')), ', ' order by line.line_number)
    from valtrim.change_order_lines line where line.change_order_id = (select draft_id from po_ctx)
  ) = (select format('Lot %s:EXT:-:-, LOT #0%s:HW:-:-, Sales Office:DM:-:-, Restroom:-:-:-', lot_number, lot_number) from po_ctx),
  (select outcome from po_out where name = 'draft'));

-- 3. A Phase still only goes with an event on a line without a Lot.
insert into po_out select 'phase without event', pg_temp.create_co('phase without event', jsonb_build_array(
  jsonb_build_object('location', 'Sales Office', 'scope_of_work', 'x', 'amount', 20,
    'billing_phase_id', (select lot.phase_id from valtrim.lots lot where lot.id = po_ctx.lot_id))))
from po_ctx;
select pg_temp.check_that('a line that names a Phase without an event is refused',
  (select outcome from po_out where name = 'phase without event') like 'err:23514:Only a line without a Lot charged with EXT, DM or HW can name%',
  (select outcome from po_out where name = 'phase without event'));

-- 4. A Lot line with an event still needs its date.
insert into po_out select 'lot line', pg_temp.create_co('lot line', jsonb_build_array(
  jsonb_build_object('lot_id', lot_id, 'scope_of_work', 'Door C', 'amount', 15)))
from po_ctx;
insert into po_out select 'lot line without date', pg_temp.attempt(format(
  $q$update valtrim.change_order_lines set billing_event = 'EXT', billing_event_date = null
     where change_order_id = %s and lot_id is not null returning 'changed'$q$,
  nullif(regexp_replace((select outcome from po_out where name = 'lot line'), '^ok:', ''), '')::bigint));
select pg_temp.check_that('a Lot line with an event and no date breaks the rule of the table',
  (select outcome from po_out where name = 'lot line') ~ '^ok:[0-9]+$'
  and (select outcome from po_out where name = 'lot line without date') like 'err:23514:%change_order_lines_billing_event_pair%',
  (select outcome from po_out where name = 'lot line without date'));

-- 5. Create Package reads only approved Extras / COs.
select pg_temp.check_that('a Draft names its Lot but Create Package does not read it',
  pg_temp.notices(job_id, array[lot_id]) = 'ok:',
  pg_temp.notices(job_id, array[lot_id]))
from po_ctx;

insert into po_out select 'approve', pg_temp.run_as(admin_id, format(
  $q$select valtrim.set_change_order_status(%s, 'APPROVED')$q$, draft_id))
from po_ctx;

select pg_temp.check_that('once approved, Create Package reads both lines that name the Lot, with amount and event',
  (select outcome from po_out where name = 'approve') = 'ok:'
  and pg_temp.notices(job_id, array[lot_id]) = format('ok:%s|125.50|EXT;%s|10.00|HW', draft_id, draft_id),
  pg_temp.notices(job_id, array[lot_id]) || ' / approve=' || (select outcome from po_out where name = 'approve'))
from po_ctx;

select pg_temp.check_that('the lines only count for that Lot of that Job',
  pg_temp.notices(other_job_id, array[lot_id]) = 'ok:'
  and pg_temp.notices(job_id, array[]::bigint[]) = 'ok:'
  and pg_temp.notices(job_id, (select array_agg(other.id) from valtrim.lots other
                               where other.job_id = po_ctx.job_id and other.id <> po_ctx.lot_id
                                 and regexp_replace(lower(btrim(other.lot_number)), '^0+(?=[0-9])', '')
                                     <> regexp_replace(lower(btrim(po_ctx.lot_number)), '^0+(?=[0-9])', ''))) = 'ok:')
from po_ctx;

-- 6. Who may read it.
select pg_temp.check_that('someone who is not an active user of the app cannot read it',
  pg_temp.run_as('00000000-0000-0000-0000-000000000000'::uuid,
    format('select count(*)::text from valtrim.package_lot_change_orders(%s, array[%s]::bigint[])', job_id, lot_id))
    like 'err:42501:%')
from po_ctx;

select pg_temp.check_that('anon cannot call it, the signed-in users can',
  not has_function_privilege('anon', 'valtrim.package_lot_change_orders(bigint, bigint[])', 'execute')
  and has_function_privilege('authenticated', 'valtrim.package_lot_change_orders(bigint, bigint[])', 'execute')
  and not has_function_privilege('anon', 'private.package_lot_change_orders(bigint, bigint[])', 'execute'));

-- 7. The function that saves the lines changed in the two places only.
select pg_temp.check_that('saving the lines no longer asks a line without a Lot for its Phase',
  pg_get_functiondef('private.replace_change_order_lines(bigint, bigint, jsonb, jsonb)'::regprocedure)
    not like '%needs the Phase / Building whose event it goes with%'
  and pg_get_functiondef('private.replace_change_order_lines(bigint, bigint, jsonb, jsonb)'::regprocedure)
    like '%and jsonb_typeof(requested.item->''billing_phase_id'') = ''number''%');

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from po_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from po_ctx));

select step, name, ok, detail from po_results order by step;

rollback;
