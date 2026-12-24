-- Linked remote, synthetic fixtures, rollback.
-- Finding 21 (23 Dec 2026): correcting where a request is forgets its Google travel times, which
-- were measured from the old place, and keeps the minutes a person typed.
begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

create temporary table moved_fixture as select
  gen_random_uuid() as admin_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude between -90 and 90 and job.community_longitude between -180 and 180
   order by job.id limit 1) as job_id,
  null::bigint as moved, null::bigint as near, null::bigint as other;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Moved Travel Test"}'::jsonb from moved_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from moved_fixture);

create function pg_temp.new_request(p_lot text) returns bigint language sql as $fn$
  select (valtrim.create_customer_service_request_intake(gen_random_uuid(), jsonb_build_object(
    'property', jsonb_build_object('jobId', job_id, 'lotNumber', p_lot, 'address', p_lot || ' Moved Travel St'),
    'request', jsonb_build_object('reportedOn', (now() at time zone 'America/Los_Angeles')::date,
      'serviceKind', 'ADJUSTMENT', 'workCategory', 'DOORS', 'serviceTask', 'GENERAL_FIX',
      'estimatedDurationMinutes', 30, 'crewSize', 1),
    'contacts', jsonb_build_array(jsonb_build_object('role', 'PRIMARY', 'name', 'Primary Test', 'email', 'primary@example.com')),
    'items', jsonb_build_array(jsonb_build_object('itemNumber', 1, 'description', 'Item', 'materialRequired', false, 'chargeable', false)),
    'source', jsonb_build_object('sourceType', 'PDF', 'emailText', 'Original email', 'extractedText', 'Original OCR',
      'extractionPayload', '{"schemaVersion":"1.0"}'::jsonb, 'reviewNotes', jsonb_build_array())
  )) ->> 'requestId')::bigint from moved_fixture;
$fn$;
select set_config('request.jwt.claim.sub', admin_id::text, true) from moved_fixture;
update moved_fixture set moved = pg_temp.new_request('MOVED-1');
update moved_fixture set near = pg_temp.new_request('MOVED-2');
update moved_fixture set other = pg_temp.new_request('MOVED-3');
select set_config('request.jwt.claim.sub', '', true);

create function pg_temp.save_legs() returns void language sql as $fn$
  delete from valtrim.service_travel_estimates estimate using moved_fixture f
  where estimate.from_request_id in (f.moved, f.near, f.other) or estimate.to_request_id in (f.moved, f.near, f.other);
  insert into valtrim.service_travel_estimates(from_request_id, to_request_id, minutes, source, google_minutes,
    google_checked_at, distance_miles, route_polyline)
  select moved, near, 12, 'ROUTES_API'::valtrim.service_travel_source, null::smallint, null::timestamptz, 6.5, 'old-route' from moved_fixture
  union all select near, moved, 25, 'MANUAL', 13, now(), 6.4, 'old-route' from moved_fixture
  union all select near, other, 9, 'ROUTES_API', null, null, 4.1, 'kept-route' from moved_fixture;
$fn$;
create function pg_temp.legs() returns text language sql as $fn$
  select coalesce(string_agg(format('%s>%s:%s %s %s %s',
      case estimate.from_request_id when f.moved then 'moved' when f.near then 'near' else 'other' end,
      case estimate.to_request_id when f.moved then 'moved' when f.near then 'near' else 'other' end,
      estimate.source, estimate.minutes, coalesce(estimate.google_minutes::text, '-'), coalesce(estimate.route_polyline, '-')),
    ', ' order by estimate.from_request_id, estimate.to_request_id), '')
  from valtrim.service_travel_estimates estimate, moved_fixture f
  where estimate.from_request_id in (f.moved, f.near, f.other);
$fn$;

select isnt((select property_id from valtrim.service_requests where id = moved),
  (select property_id from valtrim.service_requests where id = near), 'Each test request has its own property') from moved_fixture;

-- An address correction in the same place keeps the times.
select pg_temp.save_legs();
update valtrim.service_properties set address = '9 Corrected Address'
where id = (select property_id from valtrim.service_requests, moved_fixture where id = moved);
select is(pg_temp.legs(),
  'moved>near:ROUTES_API 12 - old-route, near>moved:MANUAL 25 13 old-route, near>other:ROUTES_API 9 - kept-route',
  'Correcting only the address keeps the travel times');

-- The place moves: its Google legs go, the typed minutes stay without the old Google value.
update valtrim.service_properties set latitude = latitude + 0.05
where id = (select property_id from valtrim.service_requests, moved_fixture where id = moved);
select is(pg_temp.legs(), 'near>moved:MANUAL 25 - -, near>other:ROUTES_API 9 - kept-route',
  'A corrected location forgets its Google travel, both ways, and keeps the typed minutes and the other requests');

-- Edit request can point to another property instead.
select pg_temp.save_legs();
update valtrim.service_requests set property_id =
  (select property_id from valtrim.service_requests, moved_fixture where id = other)
where id = (select moved from moved_fixture);
select is(pg_temp.legs(), 'near>moved:MANUAL 25 - -, near>other:ROUTES_API 9 - kept-route',
  'A request that changes to a property in another place forgets its Google travel');

select ok(not has_function_privilege('authenticated', 'private.forget_moved_customer_service_travel()', 'execute')
  and not has_function_privilege('anon', 'private.forget_moved_customer_service_travel()', 'execute'),
  'Only the tables run it');

select * from finish();
rollback;
