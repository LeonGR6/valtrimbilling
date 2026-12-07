begin;

create extension if not exists pgtap with schema extensions;

select plan(25);

select hasnt_table(
  'valtrim',
  'service_technician_profiles',
  'The per-technician workday was retired with its table in 20261130150000 (D7)'
);

select has_view(
  'valtrim',
  'service_technician_roster',
  'The technician roster exposes contact data and the active flag'
);

select hasnt_column(
  'valtrim',
  'service_scheduling_settings',
  'travel_buffer_minutes',
  'The fixed travel buffer was retired in 20261105120500 (per-leg travel estimates)'
);

select has_column(
  'valtrim',
  'service_scheduling_settings',
  'default_duration_minutes',
  'Scheduling settings store the default job duration'
);

select has_column(
  'valtrim',
  'service_scheduling_settings',
  'requires_dispatcher_approval',
  'Scheduling settings require human approval'
);

select has_function(
  'valtrim',
  'create_service_technician',
  array['text', 'text', 'text'],
  'Technician creation accepts contact data'
);

select has_function(
  'valtrim',
  'update_service_technician',
  array['bigint', 'text', 'text', 'text', 'boolean'],
  'Technician updates are atomic'
);

select has_function(
  'private',
  'create_service_technician_internal',
  array['text', 'text', 'text'],
  'The privileged technician creation implementation stays private'
);

select has_function(
  'private',
  'update_service_technician_internal',
  array['bigint', 'text', 'text', 'text', 'boolean'],
  'The privileged technician update implementation stays private'
);

select hasnt_column(
  'valtrim', 'service_technician_roster', 'workday_starts_at',
  'The roster no longer exposes a workday per technician (D7)'
);

select ok(
  has_table_privilege(
    'authenticated',
    'valtrim.service_technician_roster',
    'select'
  ),
  'Authenticated schedulers can read the technician roster'
);

select ok(
  not has_table_privilege(
    'anon',
    'valtrim.service_technician_roster',
    'select'
  ),
  'Anonymous users cannot read the technician roster'
);

select ok(
  has_function_privilege(
    'authenticated',
    'valtrim.create_service_technician(text,text,text)',
    'execute'
  ),
  'Authenticated users can call technician creation subject to its role check'
);

select ok(
  not has_function_privilege(
    'anon',
    'valtrim.create_service_technician(text,text,text)',
    'execute'
  ),
  'Anonymous users cannot create technicians'
);

select is(
  (select business_days_to_complete from valtrim.service_scheduling_settings where id = 1),
  5::smallint,
  'The Customer Service deadline remains five business days'
);

select ok(
  not has_column_privilege(
    'authenticated',
    'valtrim.service_scheduling_settings',
    'business_days_to_complete',
    'update'
  ),
  'Browser clients cannot change the fixed five-day deadline'
);

select has_table(
  'valtrim',
  'service_travel_estimates',
  'Travel minutes are stored per pair of visits'
);

select is(
  (select default_duration_minutes from valtrim.service_scheduling_settings where id = 1),
  60::smallint,
  'The initial default job duration is sixty minutes'
);

select ok(
  (select convalidated and pg_get_constraintdef(oid) like '%>= 15%<= 120%'
   from pg_constraint
   where conname = 'service_scheduling_settings_default_duration_minutes_check'
     and conrelid = 'valtrim.service_scheduling_settings'::regclass),
  'The default duration stays between 15 and 120 minutes, the length of an arrival window'
);

select is(
  (select requires_dispatcher_approval from valtrim.service_scheduling_settings where id = 1),
  true,
  'Dispatcher approval is enabled by default'
);

select ok(
  exists (
    select 1
    from pg_indexes index_record
    where index_record.schemaname = 'valtrim'
      and index_record.indexname = 'service_appointments_technicians_idx'
  ),
  'The appointment index supports technician schedule lookups'
);

select throws_ok(
  $$
    select valtrim.create_service_technician(
      'Unauthorized Technician',
      null,
      null
    )
  $$,
  '42501',
  'You do not have permission to manage Customer Service requests',
  'Technician creation rejects callers without a scheduling role'
);

select hasnt_column(
  'valtrim', 'service_technician_profiles', 'start_latitude',
  'Technician start coordinates were retired in 20261105220000'
);

select hasnt_column(
  'valtrim', 'service_technician_roster', 'start_longitude',
  'The roster no longer exposes start coordinates'
);

select is(
  (select count(*)::int from valtrim.people where id in (4, 5) and name in ('tecnico 1', 'tecnico 2')),
  0,
  'The test technicians were deleted in 20261105220000'
);

select * from finish();

rollback;
