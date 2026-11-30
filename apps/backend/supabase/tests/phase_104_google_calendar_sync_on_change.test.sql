-- Needs a database with Production activities, an active SCHEDULING user and a
-- Google Calendar connection (a copy of production). Everything is rolled back
-- and pg_net only sends what is committed, so no call ever leaves.
begin;

create extension if not exists pgtap with schema extensions;

select plan(29);

-- ---------------------------------------------------------------- Permissions

select ok(
  not has_table_privilege('anon', 'private.google_calendar_sync_requests', 'select')
  and not has_table_privilege('authenticated', 'private.google_calendar_sync_requests', 'select')
  and not has_table_privilege('authenticated', 'private.google_calendar_sync_requests', 'insert'),
  'Browser clients cannot reach the pending requests'
);
select ok(
  not has_function_privilege('anon', 'valtrim.pending_google_calendar_sync_requests()', 'execute')
  and not has_function_privilege('authenticated', 'valtrim.pending_google_calendar_sync_requests()', 'execute')
  and not has_function_privilege('anon', 'valtrim.settle_google_calendar_sync_requests(bigint[],text)', 'execute')
  and not has_function_privilege('authenticated', 'valtrim.settle_google_calendar_sync_requests(bigint[],text)', 'execute')
  and not has_function_privilege('authenticated', 'private.dispatch_google_calendar_sync()', 'execute'),
  'Browser clients cannot read, settle or send the pending requests'
);
select ok(
  has_function_privilege('service_role', 'valtrim.pending_google_calendar_sync_requests()', 'execute')
  and has_function_privilege('service_role', 'valtrim.settle_google_calendar_sync_requests(bigint[],text)', 'execute'),
  'The Edge Function can read and settle them'
);
select is(
  (select schedule || ' ' || command from cron.job where jobname = 'google-calendar-sync-pending'),
  '*/5 * * * * select private.dispatch_google_calendar_sync()',
  'A job looks for pending requests every 5 minutes, with no secret in its command'
);

-- --------------------------------------------------------------------- Set up

update valtrim.google_calendar_connections set status = 'CONNECTED';
delete from vault.secrets
where name in ('google_calendar_sync_function_url', 'google_calendar_sync_cron_secret');
select vault.create_secret('http://127.0.0.1:9/google-sync-test', 'google_calendar_sync_function_url') is not null as url_set;
select vault.create_secret('test-value', 'google_calendar_sync_cron_secret') is not null as secret_set;

-- Every step below stands for a transaction of its own.
create function pg_temp.next_transaction() returns void language sql as $$
  select set_config('valtrim.google_calendar_sync_requested', '', true);
  delete from private.google_calendar_sync_requests;
  delete from net.http_request_queue where url = 'http://127.0.0.1:9/google-sync-test';
$$;
create function pg_temp.calls() returns integer language sql as $$
  select count(*)::integer from net.http_request_queue
  where url = 'http://127.0.0.1:9/google-sync-test';
$$;
-- "requests/calls"
create function pg_temp.sent() returns text language sql as $$
  select (select count(*) from private.google_calendar_sync_requests) || '/' || pg_temp.calls();
$$;

create temp table picked as
select activity.id as activity_id, activity.phase_id, activity.job_id, null::bigint as new_id
from valtrim.production_activities activity
join valtrim.jobs job on job.id = activity.job_id and job.is_active
join valtrim.phases phase on phase.id = activity.phase_id and phase.is_active
join valtrim.people supervisor on supervisor.id = job.supervisor_id and supervisor.is_active
join valtrim.builder_contacts superintendent
  on superintendent.id = job.superintendent_id
 and superintendent.builder_id = job.builder_id
 and superintendent.is_active
where activity.status = 'ACTIVE'
order by activity.id
limit 1;

-- What the app sends when it saves that activity, with or without its ids.
create function pg_temp.stages(p_activity_id bigint, p_with_ids boolean, p_days integer)
returns jsonb language sql as $$
  select jsonb_agg(stage_json)
  from (
    select jsonb_build_object(
      'type', stage.stage_type,
      'orderMaterial', stage.order_material,
      'schedules', jsonb_agg(jsonb_build_object(
        'id', case when p_with_ids then schedule.id::text else '' end,
        'variant', schedule.variant,
        'date', (schedule.scheduled_date + p_days)::text,
        'dateOwner', schedule.date_owner,
        'note', coalesce(schedule.note, ''),
        'confirmed', schedule.is_confirmed,
        'lotIds', (
          select jsonb_agg(schedule_lot.lot_id::text)
          from valtrim.production_schedule_lots schedule_lot
          where schedule_lot.schedule_id = schedule.id
        )
      ) order by schedule.id)
    ) as stage_json
    from valtrim.production_stages stage
    join valtrim.production_schedules schedule
      on schedule.stage_id = stage.id and schedule.is_active
    where stage.activity_id = p_activity_id and stage.is_enabled
    group by stage.id
  ) stages;
$$;

create temp table payload as
select
  pg_temp.stages(picked.activity_id, false, 0) as new_stages,
  (select array_agg(lot.lot_id) from valtrim.production_activity_lots lot
   where lot.activity_id = picked.activity_id) as lot_ids
from picked;
alter table payload add column edited_stages jsonb;

grant select, update on picked to authenticated;
grant select on payload to authenticated;

select set_config('request.jwt.claims', jsonb_build_object(
  'sub', (select id from valtrim.app_users where role = 'SCHEDULING' and is_active order by id limit 1),
  'role', 'authenticated'
)::text, true) is not null as signed_in;

-- --------------------------------------- What the app does, as a Scheduling user

select pg_temp.next_transaction();
set local role authenticated;
select valtrim.cancel_production_activity(activity_id) is not null as cancelled from picked;
reset role;
select is(pg_temp.sent(), '1/1', 'Deleting an activity sends one call');

select pg_temp.next_transaction();
set local role authenticated;
update picked set new_id = valtrim.save_production_activity(
  null, phase_id, (select lot_ids from payload), (select new_stages from payload), null
);
reset role;
select is(pg_temp.sent(), '1/1', 'Creating an activity with all its events and Lots sends one call');

update payload set edited_stages = pg_temp.stages((select new_id from picked), true, 7);
select pg_temp.next_transaction();
set local role authenticated;
select valtrim.save_production_activity(
  new_id, phase_id, (select lot_ids from payload), (select edited_stages from payload), 'New note'
) is not null as edited from picked;
reset role;
select is(pg_temp.sent(), '1/1', 'Moving the dates of an activity sends one call');

-- ------------------------------------------------------------------ Each table

select pg_temp.next_transaction();
update valtrim.production_schedules set is_confirmed = not is_confirmed
where id = (select min(id) from valtrim.production_schedules
            where activity_id = (select new_id from picked) and is_active);
select is(pg_temp.sent(), '1/1', 'Confirming one event sends one call');

select pg_temp.next_transaction();
update valtrim.production_stages set order_material = not order_material
where activity_id = (select new_id from picked) and stage_type = 'EXT';
select is(pg_temp.sent(), '1/1', 'Changing Order material (the color) sends one call');

select pg_temp.next_transaction();
update valtrim.production_activities set superintendent_name = 'Somebody else'
where id = (select new_id from picked);
select is(pg_temp.sent(), '1/1', 'Changing the Superintendent of an activity sends one call');

select pg_temp.next_transaction();
delete from valtrim.production_activities where id = (select new_id from picked);
select is(pg_temp.sent(), '1/1', 'Removing an activity from the database sends one call');

select pg_temp.next_transaction();
update valtrim.jobs set community = 'Another community' where id = (select job_id from picked);
select is(pg_temp.sent(), '1/1', 'Changing the Community of a Job sends one call');

select pg_temp.next_transaction();
update valtrim.phases set building = building, notes = 'Something else', updated_at = now()
where id = (select phase_id from picked);
update valtrim.jobs set notes = 'Something else', updated_at = now()
where id = (select job_id from picked);
update valtrim.production_schedules set updated_at = now() where is_active;
select is(pg_temp.sent(), '0/0', 'Saving something Google does not show sends nothing');

-- ------------------------------------------------- Saving always comes first

select pg_temp.next_transaction();
savepoint undone;
update valtrim.jobs set community = 'Undone' where id = (select job_id from picked);
rollback to savepoint undone;
select is(pg_temp.sent(), '0/0', 'A change that is undone sends nothing');
update valtrim.jobs set community = 'Kept' where id = (select job_id from picked);
select is(pg_temp.sent(), '1/1', 'and the next one in the same transaction is still sent');

select pg_temp.next_transaction();
update valtrim.google_calendar_connections set status = 'ERROR';
update valtrim.jobs set community = 'While disconnected' where id = (select job_id from picked);
select is(pg_temp.sent(), '1/0', 'With the calendar in error the change waits, with no call');
update valtrim.google_calendar_connections set status = 'CONNECTED';
select private.dispatch_google_calendar_sync() is not null as called;
select is(pg_temp.calls(), 1, 'and it is sent once the calendar is connected again');

select pg_temp.next_transaction();
savepoint broken;
create or replace function private.dispatch_google_calendar_sync()
returns bigint language plpgsql as $$ begin raise exception 'pg_net is down'; end; $$;
select lives_ok(
  $$update valtrim.jobs set community = 'Saved anyway' where id = (select job_id from picked)$$,
  'A problem calling the function does not stop the change'
);
select is(pg_temp.sent(), '1/0', 'and the change stays pending');
rollback to savepoint broken;

select pg_temp.next_transaction();
savepoint no_secret;
delete from vault.secrets where name = 'google_calendar_sync_cron_secret';
update valtrim.jobs set community = 'No secret' where id = (select job_id from picked);
select is(pg_temp.sent(), '1/0', 'Without its Vault secret nothing is called');
rollback to savepoint no_secret;

-- -------------------------------------------------------------------- Settling

select pg_temp.next_transaction();
insert into private.google_calendar_sync_requests default values;
create temp table being_sent as select valtrim.pending_google_calendar_sync_requests() as ids;
insert into private.google_calendar_sync_requests default values;
select valtrim.settle_google_calendar_sync_requests(ids, 'DONE') from being_sent;
select is(pg_temp.sent(), '1/1', 'A change made during a sync is kept and sent when it ends');

select pg_temp.next_transaction();
insert into private.google_calendar_sync_requests default values;
select valtrim.settle_google_calendar_sync_requests(
  valtrim.pending_google_calendar_sync_requests(), 'DONE');
select is(pg_temp.sent(), '0/0', 'When everything is in Google nothing is pending or called');
select is(private.dispatch_google_calendar_sync(), null::bigint, 'The 5-minute job then calls nobody');

insert into private.google_calendar_sync_requests default values;
select valtrim.settle_google_calendar_sync_requests(
  valtrim.pending_google_calendar_sync_requests(), 'PROGRESS');
select is(pg_temp.sent(), '1/1', 'A big sync with more to send goes on at once');

select pg_temp.next_transaction();
insert into private.google_calendar_sync_requests (attempts) values (11);
select valtrim.settle_google_calendar_sync_requests(
  valtrim.pending_google_calendar_sync_requests(), 'PROGRESS');
select is(pg_temp.sent(), '1/0', 'but not more than 12 rounds in a row');

select pg_temp.next_transaction();
insert into private.google_calendar_sync_requests default values;
select valtrim.settle_google_calendar_sync_requests(
  valtrim.pending_google_calendar_sync_requests(), 'RETRY');
select is(pg_temp.sent(), '1/0', 'A failure waits before it is tried again');
select ok(
  (select next_attempt_at between clock_timestamp() + interval '50 seconds'
                              and clock_timestamp() + interval '1 minute'
   from private.google_calendar_sync_requests),
  'The first wait is one minute'
);
update private.google_calendar_sync_requests set attempts = 500;
select valtrim.settle_google_calendar_sync_requests(
  valtrim.pending_google_calendar_sync_requests(), 'RETRY');
select ok(
  (select next_attempt_at between clock_timestamp() + interval '59 minutes'
                              and clock_timestamp() + interval '1 hour'
   from private.google_calendar_sync_requests),
  'and no wait is longer than an hour'
);
select throws_ok(
  $$select valtrim.settle_google_calendar_sync_requests(array[1]::bigint[], 'OTHER')$$,
  '22023',
  'Invalid Google Calendar sync result',
  'An unknown result is rejected'
);

select * from finish();
rollback;
