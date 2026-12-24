begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- M3 (7 Dec 2026): holidays through 2032 and a time zone fixed to California.

select is((select count(*) from valtrim.service_holidays where holiday_date between '2029-01-01' and '2032-12-31'), 25::bigint,
  'Six holidays a year from 2029 to 2032, plus New Year''s Day 2033 observed on Friday 31 Dec 2032');
select is((select name::text from valtrim.service_holidays where holiday_date = '2032-12-31'), 'New Year''s Day',
  'A Saturday New Year''s Day is observed on the Friday before');
select is((select name::text from valtrim.service_holidays where holiday_date = '2032-07-05'), 'Independence Day',
  'A Sunday holiday is observed on the Monday after');
select ok(not exists (select 1 from valtrim.service_holidays
  where holiday_date in ('2029-11-23', '2030-11-29', '2031-11-28', '2032-11-26')),
  'The day after Thanksgiving is still a work day');
select is((select max(holiday_date) from valtrim.service_holidays), '2032-12-31'::date,
  'The holiday list now reaches the end of 2032');
select is(valtrim.calculate_business_due_date('2029-11-19', 5), '2029-11-27'::date,
  'Reported Monday Nov 19 2029: Thanksgiving does not count, so it is due Tuesday Nov 27');

select is((select business_days_to_complete from valtrim.service_scheduling_settings where id = 1), 5::smallint,
  'The deadline stays at 5 business days');
select throws_ok(
  $$update valtrim.service_scheduling_settings set time_zone = 'America/Denver' where id = 1$$,
  '23514', null, 'The time zone cannot be anything but California');

create temporary table time_zone_fixture as select gen_random_uuid() as admin_id;
insert into auth.users(id, email, raw_user_meta_data)
select admin_id, admin_id::text || '@example.com', '{"name":"Time Zone Admin Test"}'::jsonb from time_zone_fixture;
update valtrim.app_users set role = 'ADMIN', is_active = true where id = (select admin_id from time_zone_fixture);
grant select on time_zone_fixture to authenticated;

set local role authenticated;
select set_config('request.jwt.claim.sub', (select admin_id::text from time_zone_fixture), true);
select throws_ok(
  $$update valtrim.service_scheduling_settings set time_zone = 'America/Los_Angeles' where id = 1$$,
  '42501', null, 'Not even an ADMIN edits the time zone from the app');
select lives_ok(
  $$update valtrim.service_scheduling_settings set reminder_after_hours = reminder_after_hours where id = 1$$,
  'An ADMIN can still edit the reminder delay');
reset role;

select * from finish();
rollback;
