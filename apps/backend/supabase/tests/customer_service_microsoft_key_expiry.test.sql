begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Plan v2 step 1.7 (3 Dec 2026): the Microsoft 365 key's expiry date, read by the system
-- status and entered by hand.
select has_column('valtrim', 'service_scheduling_settings', 'microsoft_key_expires_on',
  'The settings keep the Microsoft 365 key expiry date');
select col_type_is('valtrim', 'service_scheduling_settings', 'microsoft_key_expires_on', 'date', 'It is a date');
select ok(has_column_privilege('authenticated', 'valtrim.service_scheduling_settings', 'microsoft_key_expires_on', 'SELECT'),
  'Coordinators can read it');
select ok(not has_column_privilege('authenticated', 'valtrim.service_scheduling_settings', 'microsoft_key_expires_on', 'UPDATE'),
  'The browser cannot change it');

select * from finish();
rollback;
