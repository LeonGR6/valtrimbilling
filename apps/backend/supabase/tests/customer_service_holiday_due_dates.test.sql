begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Plan v2 step 1.8 (2 Dec 2026): editing service_holidays recalculates the open requests'
-- due dates; completed and closed requests keep theirs.

create temporary table due_fixture as
select request.id, request.reported_on, request.due_on
from valtrim.service_requests request
where request.closed_at is null and request.workflow_stage <> 'COMPLETED' and request.reported_on is not null
order by request.id
limit 1;

-- A business day inside its five that is not a holiday yet.
create temporary table day_fixture as
select candidate::date as day
from due_fixture fixture
cross join generate_series(fixture.reported_on + 1, fixture.due_on, interval '1 day') candidate
where extract(isodow from candidate) between 1 and 5
  and not exists (select 1 from valtrim.service_holidays holiday where holiday.holiday_date = candidate::date)
order by candidate
limit 1;

create temporary table settled_fixture as
select request.id, request.due_on
from valtrim.service_requests request
where (request.closed_at is not null or request.workflow_stage = 'COMPLETED') and request.due_on is not null
order by request.id
limit 1;

select ok((select count(*) from due_fixture) = 1, 'Fixture: an open request with a reported date');
select ok((select count(*) from day_fixture) = 1, 'Fixture: a business day inside its due period');

select has_trigger('valtrim', 'service_holidays', 'service_holidays_recalculate_due_dates',
  'Editing the holidays recalculates the due dates');

-- A settled request whose due date would move, to prove it stays: give it a stale one.
update valtrim.service_requests set due_on = due_on + 30 where id = (select id from settled_fixture);

insert into valtrim.service_holidays (holiday_date, name) select day, 'Pgtap closed day' from day_fixture;
select ok((select due_on from valtrim.service_requests where id = (select id from due_fixture))
  > (select due_on from due_fixture), 'A new holiday inside the period moves the open due date later');
select is((select due_on from valtrim.service_requests where id = (select id from due_fixture)),
  valtrim.calculate_business_due_date((select reported_on from due_fixture), coalesce(
    (select business_days_to_complete from valtrim.service_scheduling_settings where id = 1), 5)),
  'It is the date the business day rule gives');

select is((select due_on from valtrim.service_requests where id = (select id from settled_fixture)),
  (select due_on + 30 from settled_fixture), 'A completed or closed request keeps its due date');

update valtrim.service_holidays set name = 'Pgtap renamed day' where holiday_date = (select day from day_fixture);
select ok((select due_on from valtrim.service_requests where id = (select id from due_fixture))
  > (select due_on from due_fixture), 'Renaming a holiday changes nothing');

delete from valtrim.service_holidays where holiday_date = (select day from day_fixture);
select is((select due_on from valtrim.service_requests where id = (select id from due_fixture)),
  (select due_on from due_fixture), 'Removing it gives the earlier due date back');

select * from finish();
rollback;
