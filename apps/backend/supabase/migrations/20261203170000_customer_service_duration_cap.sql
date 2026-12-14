-- Customer Service: cap a request's estimated duration at 110 minutes.
--
-- A visit must fit the customer's two-hour arrival window: the work plus the 10 minutes
-- of pickup cannot exceed 120. Until now the catalog suggested 120 minutes for the three
-- replacement tasks and the column accepted up to 720, so those visits passed review and
-- were then impossible to schedule -- the planner rejected every start time with "Work
-- and pickup must finish before the customer window closes".
--
-- Durations are approximations, so the rule is now the cap itself (110 + 10 = 120) rather
-- than a looser column with an unreachable scheduling rule behind it. The catalog, the
-- forms and this column all read the same limit (maxServiceDurationMinutes).
--
-- The constraint is added NOT VALID: Postgres still enforces it on every insert and
-- update, but it does not rewrite rows that predate the cap. Clamping them here would
-- fire service_requests_supersede_proposals and silently supersede live proposals, so
-- the block below only validates the constraint when no such row exists, and otherwise
-- reports how many need a decision.

alter table valtrim.service_requests
  drop constraint if exists service_requests_estimated_duration_minutes_check;

alter table valtrim.service_requests
  add constraint service_requests_estimated_duration_minutes_check
    check (estimated_duration_minutes between 15 and 110) not valid;

do $$
declare
  v_over bigint;
begin
  select count(*) into v_over
  from valtrim.service_requests
  where estimated_duration_minutes > 110;

  if v_over = 0 then
    alter table valtrim.service_requests
      validate constraint service_requests_estimated_duration_minutes_check;
    raise notice 'Estimated duration capped at 110 minutes; the constraint is validated.';
  else
    raise notice 'Estimated duration capped at 110 minutes for new and updated rows. % existing request(s) are longer and were left untouched; shorten them, then run: alter table valtrim.service_requests validate constraint service_requests_estimated_duration_minutes_check;', v_over;
  end if;
end;
$$;
