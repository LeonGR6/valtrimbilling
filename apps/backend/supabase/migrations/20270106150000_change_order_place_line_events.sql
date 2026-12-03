-- Extra / Change Orders: a line without a Lot can go with a Calendar event too.
--
-- Until now only a Lot line could be charged with an EXT, DM or HW event, or be scheduled in an event of its
-- own. A line without a Lot (the Sales Office, a restroom, or "Lot 45" while the Sequence Sheet does not
-- have it yet) had neither: it was left out of the Calendar. From now on it has the same choice:
--
--   change_order_lines.billing_phase_id   the Phase / Building of the Job whose event a line WITHOUT a Lot is
--                                         charged with. A Lot line never has one: its Lot says where it is.
--                                         With `billing_event` (EXT, DM, HW) and `billing_event_date`, as on
--                                         a Lot line. The date is the earliest date that event has among the
--                                         Lots of that Phase (utility rows are not Lots and do not count).
--   Same rule as a Lot                    a NEW tie needs the event to be AVAILABLE (more than 5 business
--                                         days away). A tie already saved on the Change Order (same Phase and
--                                         event) is kept, with its date refreshed from the Calendar.
--   No event                              empty `billing_event`, as before: it needs an event of its own.
--   An event of its own                   change_order_event_lots.lot_id can be empty: an event of an approved
--                                         Change Order can hold lines without a Lot next to Lots.
--
-- Deleting a Phase is not stopped by a line charged with its event: the line keeps the event and the date it
-- had, and only forgets the Phase (the Phases of this application are deactivated, not deleted, so this is
-- for a delete done by hand).

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- The line -------------------------------------------------------------------------------------------------

alter table valtrim.change_order_lines
  drop constraint change_order_lines_billing_event_on_lot,
  add column billing_phase_id bigint
    constraint change_order_lines_billing_phase_id_fkey
      references valtrim.phases(id) on delete set null;

alter table valtrim.change_order_lines
  add constraint change_order_lines_billing_phase_on_place
    check (billing_phase_id is null or (lot_id is null and billing_event is not null));

create index change_order_lines_billing_phase_idx
  on valtrim.change_order_lines (billing_phase_id)
  where billing_phase_id is not null;

comment on column valtrim.change_order_lines.billing_phase_id is
  'On a line without a Lot charged with an EXT, DM or HW event: the Phase / Building of the Job whose event it is. Empty on a Lot line, on a line with no event, and once that Phase was deleted.';

-- The lines of an approved or cancelled Change Order cannot change. A Phase deleted by hand is the one
-- exception: the line it was charged with only forgets that Phase (the foreign key does it).
create or replace function private.guard_change_order_line_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status valtrim.change_order_status;
  v_from_package boolean;
begin
  -- The delete of a whole Change Order takes its lines with it.
  if tg_op = 'DELETE' and private.change_order_being_deleted(old.change_order_id) then
    return old;
  end if;

  -- Only the Phase of the event is forgotten: nothing else of the line changes.
  if tg_op = 'UPDATE'
     and old.billing_phase_id is not null
     and new.billing_phase_id is null
     and (to_jsonb(new) - 'billing_phase_id') = (to_jsonb(old) - 'billing_phase_id') then
    return new;
  end if;

  select change_order.status, change_order.source_change_order_id is not null
  into v_status, v_from_package
  from valtrim.change_orders change_order
  where change_order.id = case when tg_op = 'DELETE' then old.change_order_id else new.change_order_id end;

  if v_status in ('DRAFT', 'PENDING') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  -- A Change Order made from a Package follows its Package.
  if v_status = 'APPROVED' and v_from_package and private.change_order_package_sync_on() then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  raise exception 'The lines of an approved or cancelled Change Order cannot change'
    using errcode = '23514';
end;
$$;

-- The Calendar -----------------------------------------------------------------------------------------

-- The date of each EXT / DM / HW event of the given Phases: one row per Phase and event, the earliest date
-- the Calendar gives any of its Lots (utility rows are not Lots). A Phase with no such event has no row.
create function private.phase_event_dates(p_phase_ids bigint[])
returns table (phase_id bigint, event_type text, scheduled_date date)
language sql
stable
security invoker
set search_path = ''
as $$
  select lot.phase_id, event.event_type, min(event.scheduled_date)
  from valtrim.lots lot
  join private.lot_event_dates(
    array(
      select any_lot.id
      from valtrim.lots any_lot
      where any_lot.phase_id = any (p_phase_ids)
        and not any_lot.is_utility_building
    )
  ) event on event.lot_id = lot.id
  where lot.phase_id = any (p_phase_ids)
  group by lot.phase_id, event.event_type;
$$;

revoke execute on function private.phase_event_dates(bigint[]) from public, anon, authenticated;
grant execute on function private.phase_event_dates(bigint[]) to authenticated, service_role;

-- Saving the lines ---------------------------------------------------------------------------------------

-- Replaces every line of the CO with `p_lines`, an array of
--   { lot_id, scope_of_work, amount, po_number?, billing_event? }                       a Lot line, or
--   { location, scope_of_work, amount, po_number?, billing_event?, billing_phase_id? }  a location line,
-- in the order they should be shown. Each item has a lot_id or a location, never both.
-- `billing_event` ('EXT', 'DM' or 'HW') ties the line to that Calendar event: of its Lot, or, on a location
-- line, of the Phase / Building `billing_phase_id` (a Phase of the Job; needed with the event, and only
-- then). A tie is refused when the event is gone, too close or not scheduled, unless that very tie was
-- already saved on the CO.
-- `p_previous_ties` are the ties saved before:
--   { "<lot id>": { "event": "DM", "date": "2026-09-22" },                 a Lot line
--     "phase:<phase id>:<event>": { "event": "DM", "date": "2026-09-22" } }   a location line
-- Editing deletes the old lines before this runs, so the editor reads them first and passes them in.
create or replace function private.replace_change_order_lines(
  p_change_order_id bigint,
  p_job_id bigint,
  p_lines jsonb,
  p_previous_ties jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_lots integer;
  v_unique_lots integer;
  v_found integer;
  v_tied_lots bigint[];
  v_tied_phases bigint[];
  v_refused integer;
  v_refused_text text;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'The lines must be a JSON array' using errcode = '23514';
  end if;
  v_count := jsonb_array_length(p_lines);
  if v_count not between 1 and 5000 then
    raise exception 'Add between 1 and 5000 lines' using errcode = '23514';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lines) item
    where jsonb_typeof(item) <> 'object'
       or (
         (
           (
             jsonb_typeof(item->'lot_id') = 'number'
             and item->>'lot_id' ~ '^[1-9][0-9]*$'
             and coalesce(jsonb_typeof(item->'location'), 'null') = 'null'
           )
           or (
             jsonb_typeof(item->'location') = 'string'
             and char_length(btrim(item->>'location')) between 1 and 100
             and coalesce(jsonb_typeof(item->'lot_id'), 'null') = 'null'
           )
         ) is not true
       )
       or jsonb_typeof(item->'scope_of_work') is distinct from 'string'
       or char_length(btrim(item->>'scope_of_work')) not between 1 and 1000
       or jsonb_typeof(item->'amount') is distinct from 'number'
       or item->>'amount' !~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$'
       or (
         case
           when item->>'amount' ~ '^-?[0-9]{1,12}(\.[0-9]{1,2})?$'
             then (item->>'amount')::numeric = 0
           else true
         end
       )
       or (
         item ? 'po_number'
         and (
           jsonb_typeof(item->'po_number') not in ('string', 'null')
           or char_length(btrim(coalesce(item->>'po_number', ''))) > 60
         )
       )
  ) then
    raise exception
      'Every line needs a Lot or a location, a Scope of Work up to 1000 characters and an Amount other than zero with at most 2 decimals'
      using errcode = '23514';
  end if;

  -- The Calendar event a line is charged with: EXT, DM or HW.
  if exists (
    select 1
    from jsonb_array_elements(p_lines) item
    where coalesce(jsonb_typeof(item->'billing_event'), 'null') <> 'null'
      and (
        jsonb_typeof(item->'billing_event') <> 'string'
        or item->>'billing_event' not in ('EXT', 'DM', 'HW')
      )
  ) then
    raise exception 'A line can be charged with EXT, DM or HW, or with no event'
      using errcode = '23514';
  end if;

  -- The Phase / Building of the event: a line without a Lot names it exactly when it is charged with an
  -- event; a Lot line never does (its Lot says where it is).
  if exists (
    select 1
    from jsonb_array_elements(p_lines) item
    where (
        coalesce(jsonb_typeof(item->'billing_phase_id'), 'null') <> 'null'
        and (
          jsonb_typeof(item->'billing_phase_id') <> 'number'
          or item->>'billing_phase_id' !~ '^[1-9][0-9]*$'
          or jsonb_typeof(item->'lot_id') = 'number'
          or coalesce(jsonb_typeof(item->'billing_event'), 'null') <> 'string'
        )
      )
      or (
        coalesce(jsonb_typeof(item->'lot_id'), 'null') <> 'number'
        and coalesce(jsonb_typeof(item->'billing_event'), 'null') = 'string'
        and coalesce(jsonb_typeof(item->'billing_phase_id'), 'null') = 'null'
      )
  ) then
    raise exception
      'A line without a Lot charged with EXT, DM or HW needs the Phase / Building whose event it goes with, and only such a line names one'
      using errcode = '23514';
  end if;

  select count(*), count(distinct (item->>'lot_id')::bigint)
  into v_lots, v_unique_lots
  from jsonb_array_elements(p_lines) item
  where jsonb_typeof(item->'lot_id') = 'number';
  if v_unique_lots <> v_lots then
    raise exception 'A Lot can be in a Change Order only once' using errcode = '23505';
  end if;

  select count(*)
  into v_found
  from jsonb_array_elements(p_lines) item
  join valtrim.lots lot on lot.id = (item->>'lot_id')::bigint
  join valtrim.phases phase on phase.id = lot.phase_id
  where jsonb_typeof(item->'lot_id') = 'number'
    and lot.job_id = p_job_id
    and phase.job_id = p_job_id
    and phase.is_active;
  if v_found <> v_lots then
    raise exception 'Every Lot must belong to an active Phase of the Job'
      using errcode = '23503';
  end if;

  select coalesce(array_agg((item->>'lot_id')::bigint), '{}'::bigint[])
  into v_tied_lots
  from jsonb_array_elements(p_lines) item
  where jsonb_typeof(item->'billing_event') = 'string'
    and jsonb_typeof(item->'lot_id') = 'number';

  select coalesce(array_agg(distinct (item->>'billing_phase_id')::bigint), '{}'::bigint[])
  into v_tied_phases
  from jsonb_array_elements(p_lines) item
  where jsonb_typeof(item->'billing_phase_id') = 'number';

  if exists (
    select 1
    from unnest(v_tied_phases) as wanted(phase_id)
    where not exists (
      select 1 from valtrim.phases phase
      where phase.id = wanted.phase_id and phase.job_id = p_job_id
    )
  ) then
    raise exception 'The Phase / Building a line is charged with must belong to the Job'
      using errcode = '23503';
  end if;

  -- A new tie needs an event that is far enough away.
  select count(*), string_agg(refused.reason, ', ' order by refused.ord) filter (where refused.place <= 8)
  into v_refused, v_refused_text
  from (
    select
      requested.ord,
      row_number() over (order by requested.ord) as place,
      format(
        'Lot %s (%s)',
        lot.lot_number,
        case
          when event.scheduled_date is null
            then requested.item->>'billing_event' || ' is not on the Calendar'
          when private.change_order_event_status(event.scheduled_date) = 'PASSED'
            then requested.item->>'billing_event' || ' has already passed'
          else requested.item->>'billing_event' || ' is too close'
        end
      ) as reason
    from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
    join valtrim.lots lot on lot.id = (requested.item->>'lot_id')::bigint
    left join private.lot_event_dates(v_tied_lots) event
      on event.lot_id = lot.id
     and event.event_type = requested.item->>'billing_event'
    where jsonb_typeof(requested.item->'billing_event') = 'string'
      and (p_previous_ties -> lot.id::text ->> 'event') is distinct from requested.item->>'billing_event'
      and (
        event.scheduled_date is null
        or private.change_order_event_status(event.scheduled_date) <> 'AVAILABLE'
      )
  ) refused;
  if v_refused > 0 then
    raise exception
      'These lots cannot be charged with the Calendar event chosen: %. Leave them for an Extra / Change Order event of their own',
      v_refused_text || case when v_refused > 8 then format(' and %s more', v_refused - 8) else '' end
      using errcode = '23514';
  end if;

  -- The same for the lines without a Lot, by the event of their Phase / Building.
  select count(*), string_agg(refused.reason, ', ' order by refused.ord) filter (where refused.place <= 8)
  into v_refused, v_refused_text
  from (
    select
      requested.ord,
      row_number() over (order by requested.ord) as place,
      format(
        '%s (%s)',
        btrim(requested.item->>'location'),
        case
          when event.scheduled_date is null
            then requested.item->>'billing_event' || ' of that Phase is not on the Calendar'
          when private.change_order_event_status(event.scheduled_date) = 'PASSED'
            then requested.item->>'billing_event' || ' of that Phase has already passed'
          else requested.item->>'billing_event' || ' of that Phase is too close'
        end
      ) as reason
    from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
    left join private.phase_event_dates(v_tied_phases) event
      on event.phase_id = (requested.item->>'billing_phase_id')::bigint
     and event.event_type = requested.item->>'billing_event'
    where jsonb_typeof(requested.item->'lot_id') is distinct from 'number'
      and jsonb_typeof(requested.item->'billing_event') = 'string'
      and not (
        p_previous_ties ? format('phase:%s:%s', requested.item->>'billing_phase_id', requested.item->>'billing_event')
      )
      and (
        event.scheduled_date is null
        or private.change_order_event_status(event.scheduled_date) <> 'AVAILABLE'
      )
  ) refused;
  if v_refused > 0 then
    raise exception
      'These lines without a Lot cannot be charged with the Calendar event chosen: %. Leave them for an Extra / Change Order event of their own',
      v_refused_text || case when v_refused > 8 then format(' and %s more', v_refused - 8) else '' end
      using errcode = '23514';
  end if;

  delete from valtrim.change_order_lines
  where change_order_id = p_change_order_id;

  insert into valtrim.change_order_lines (
    change_order_id, lot_id, job_id, phase_id, line_number,
    phase_code, building, lot_number, plan_code, plan_name, location,
    scope_of_work, amount, po_number, billing_event, billing_event_date, billing_phase_id
  )
  select
    p_change_order_id,
    lot.id,
    lot.job_id,
    lot.phase_id,
    requested.ord::integer,
    phase.code,
    phase.building,
    lot.lot_number,
    plan.code,
    plan.name,
    null::varchar,
    btrim(requested.item->>'scope_of_work'),
    (requested.item->>'amount')::numeric(14,2),
    nullif(btrim(coalesce(requested.item->>'po_number', '')), ''),
    case when jsonb_typeof(requested.item->'billing_event') = 'string'
      then requested.item->>'billing_event'
    end,
    case when jsonb_typeof(requested.item->'billing_event') = 'string'
      then coalesce(event.scheduled_date, (p_previous_ties -> lot.id::text ->> 'date')::date)
    end,
    null::bigint
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
  join valtrim.lots lot on lot.id = (requested.item->>'lot_id')::bigint
  join valtrim.phases phase on phase.id = lot.phase_id
  join valtrim.plans plan on plan.id = lot.plan_id
  left join private.lot_event_dates(v_tied_lots) event
    on event.lot_id = lot.id
   and event.event_type = requested.item->>'billing_event'
  where jsonb_typeof(requested.item->'lot_id') = 'number'
  union all
  select
    p_change_order_id,
    null::bigint,
    p_job_id,
    null::bigint,
    requested.ord::integer,
    null::varchar,
    null::varchar,
    null::varchar,
    null::varchar,
    null::varchar,
    btrim(requested.item->>'location'),
    btrim(requested.item->>'scope_of_work'),
    (requested.item->>'amount')::numeric(14,2),
    nullif(btrim(coalesce(requested.item->>'po_number', '')), ''),
    case when jsonb_typeof(requested.item->'billing_event') = 'string'
      then requested.item->>'billing_event'
    end,
    case when jsonb_typeof(requested.item->'billing_event') = 'string'
      then coalesce(
        event.scheduled_date,
        (
          p_previous_ties
            -> format('phase:%s:%s', requested.item->>'billing_phase_id', requested.item->>'billing_event')
            ->> 'date'
        )::date
      )
    end,
    case when jsonb_typeof(requested.item->'billing_event') = 'string'
      then (requested.item->>'billing_phase_id')::bigint
    end
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
  left join private.phase_event_dates(v_tied_phases) event
    on event.phase_id = (requested.item->>'billing_phase_id')::bigint
   and event.event_type = requested.item->>'billing_event'
  where jsonb_typeof(requested.item->'lot_id') is distinct from 'number';
end;
$$;

revoke execute on function
  private.replace_change_order_lines(bigint, bigint, jsonb, jsonb)
from public, anon, authenticated;

-- Editing a Draft or Pending CO: the same as before, but the ties already saved are read for the lines
-- without a Lot too (by Phase and event), before the old lines are deleted.
create or replace function private.update_change_order(
  p_change_order_id bigint,
  p_job_id bigint,
  p_title text,
  p_requested_by text,
  p_lines jsonb,
  p_internal_number text default null,
  p_request_date date default null,
  p_needed_by_date date default null,
  p_coverage jsonb default null,
  p_po_co_number text default null,
  p_plan_rules jsonb default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_status valtrim.change_order_status;
  v_builder_id bigint;
  v_po_co_number text;
  v_previous_ties jsonb;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING')) then
    raise exception 'You do not have permission to edit a Change Order'
      using errcode = '42501';
  end if;

  select change_order.status
  into v_status
  from valtrim.change_orders change_order
  where change_order.id = p_change_order_id
  for update;
  if not found then
    raise exception 'The Change Order no longer exists' using errcode = 'P0002';
  end if;
  if v_status not in ('DRAFT', 'PENDING') then
    raise exception 'An approved or cancelled Change Order cannot be edited'
      using errcode = '23514';
  end if;

  v_builder_id := private.check_change_order_header(
    p_job_id, p_title, p_internal_number, p_requested_by,
    p_request_date, p_needed_by_date, p_coverage
  );
  v_po_co_number := private.clean_po_co_number(p_po_co_number);

  -- A Lot line is known by its Lot; a line without a Lot by the Phase and the event it is charged with.
  select coalesce(jsonb_object_agg(tie.key, tie.value), '{}'::jsonb)
  into v_previous_ties
  from (
    select
      line.lot_id::text as key,
      jsonb_build_object('event', line.billing_event, 'date', line.billing_event_date) as value
    from valtrim.change_order_lines line
    where line.change_order_id = p_change_order_id
      and line.billing_event is not null
      and line.lot_id is not null
    union all
    select
      format('phase:%s:%s', line.billing_phase_id, line.billing_event),
      jsonb_build_object('event', line.billing_event, 'date', min(line.billing_event_date))
    from valtrim.change_order_lines line
    where line.change_order_id = p_change_order_id
      and line.billing_event is not null
      and line.lot_id is null
      and line.billing_phase_id is not null
    group by line.billing_phase_id, line.billing_event
  ) tie;

  -- The lines and the rules go first: they point at the Job of the header.
  delete from valtrim.change_order_lines
  where change_order_id = p_change_order_id;
  delete from valtrim.change_order_plan_rules
  where change_order_id = p_change_order_id;

  update valtrim.change_orders
  set internal_number = nullif(btrim(coalesce(p_internal_number, '')), ''),
      po_co_number = v_po_co_number,
      title = nullif(btrim(coalesce(p_title, '')), ''),
      builder_id = v_builder_id,
      job_id = p_job_id,
      requested_by = btrim(p_requested_by),
      request_date = p_request_date,
      needed_by_date = p_needed_by_date,
      coverage = coalesce(p_coverage, '{}'::jsonb),
      updated_by = v_actor_id
  where id = p_change_order_id;

  perform private.replace_change_order_lines(p_change_order_id, p_job_id, p_lines, v_previous_ties);
  perform private.replace_change_order_plan_rules(p_change_order_id, p_job_id, p_coverage, p_plan_rules);
end;
$$;

-- The events of their own ------------------------------------------------------------------------------

alter table valtrim.change_order_event_lots
  alter column lot_id drop not null;

comment on table valtrim.change_order_events is
  'Events of their own for the lines (Lots, or lines without a Lot) of an approved Change Order that are not charged with an EXT, DM or HW event: a date and a note. They show on the Production Calendar.';
comment on table valtrim.change_order_event_lots is
  'The lines of each Change Order event: Lots, and lines without a Lot (empty lot_id). A line is in one event at most.';

-- Creates an event of its own for some lines (`p_line_ids`) of an APPROVED Change Order: Lots, or lines
-- without a Lot. Each line must not be charged with an EXT, DM or HW event and not be in another event. The
-- date cannot be before today. Returns the new event's id.
create or replace function private.create_change_order_event(
  p_change_order_id bigint,
  p_scheduled_date date,
  p_line_ids bigint[],
  p_note text default null
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_job_id bigint;
  v_status valtrim.change_order_status;
  v_note text;
  v_lines bigint[];
  v_found integer;
  v_event_id bigint;
begin
  perform private.require_change_order_event_writer();
  v_note := private.checked_change_order_event_note(p_scheduled_date, p_note);

  select change_order.job_id, change_order.status
  into v_job_id, v_status
  from valtrim.change_orders change_order
  where change_order.id = p_change_order_id
  for update;

  if v_job_id is null then
    raise exception 'The Change Order was not found' using errcode = 'P0002';
  end if;
  if v_status <> 'APPROVED' then
    raise exception 'Only an approved Change Order can be scheduled' using errcode = '23514';
  end if;
  if p_scheduled_date < current_date then
    raise exception 'The date of the event cannot be before today' using errcode = '23514';
  end if;

  select array_agg(distinct line_id)
  into v_lines
  from unnest(coalesce(p_line_ids, '{}'::bigint[])) line_id
  where line_id is not null;

  if coalesce(cardinality(v_lines), 0) = 0 then
    raise exception 'Choose at least one line for the event' using errcode = '23514';
  end if;
  if cardinality(v_lines) > 5000 then
    raise exception 'An event can have up to 5000 lines' using errcode = '23514';
  end if;

  select count(*)
  into v_found
  from valtrim.change_order_lines line
  where line.id = any(v_lines)
    and line.change_order_id = p_change_order_id;
  if v_found <> cardinality(v_lines) then
    raise exception 'Every line of the event must be a line of this Change Order' using errcode = '23514';
  end if;

  if exists (
    select 1 from valtrim.change_order_lines line
    where line.id = any(v_lines) and line.billing_event is not null
  ) then
    raise exception 'A line charged with an EXT, DM or HW event does not need an event of its own'
      using errcode = '23514';
  end if;

  if exists (
    select 1 from valtrim.change_order_event_lots event_lot
    where event_lot.line_id = any(v_lines)
  ) then
    raise exception 'A line already has an event. Change that event instead' using errcode = '23505';
  end if;

  insert into valtrim.change_order_events (
    change_order_id, job_id, scheduled_date, note, created_by, updated_by
  )
  values (p_change_order_id, v_job_id, p_scheduled_date, v_note, v_actor, v_actor)
  returning id into v_event_id;

  insert into valtrim.change_order_event_lots (event_id, change_order_id, line_id, lot_id)
  select v_event_id, p_change_order_id, line.id, line.lot_id
  from valtrim.change_order_lines line
  where line.id = any(v_lines);

  return v_event_id;
end;
$$;

comment on function valtrim.create_change_order_event(bigint, date, bigint[], text) is
  'Schedules an event of its own for lines (Lots, or lines without a Lot) of an approved Change Order that are not charged with an EXT, DM or HW event. ADMIN, PROJECT_MANAGEMENT and SCHEDULING.';
comment on function valtrim.delete_change_order_event(bigint) is
  'Removes a Change Order event; its lines need an event again. ADMIN, PROJECT_MANAGEMENT and SCHEDULING.';

-- One row per event, with what the Calendar shows. Each item of `lots` is a line of the event: a Lot, or a
-- line without a Lot, which has its `location` and no Lot, Phase or Plan.
create or replace view valtrim.change_order_event_overview
with (security_invoker = true)
as
select event.id,
    event.change_order_id,
    change_order.change_order_number,
    change_order.po_co_number,
    change_order.status as change_order_status,
    event.job_id,
    job.code as job_code,
    job.community,
    change_order.builder_id,
    builder.name as builder_name,
    event.scheduled_date,
    event.note,
    event.created_at,
    event.updated_at,
    coalesce(lots.lot_count, 0::bigint) as lot_count,
    coalesce(lots.lots, '[]'::jsonb) as lots,
    event.is_confirmed
   from valtrim.change_order_events event
     join valtrim.change_orders change_order on change_order.id = event.change_order_id
     join valtrim.jobs job on job.id = event.job_id
     join valtrim.builders builder on builder.id = change_order.builder_id
     left join lateral ( select count(*) as lot_count,
            jsonb_agg(jsonb_build_object('line_id', line.id, 'lot_id', line.lot_id, 'phase_id', line.phase_id, 'phase_code', line.phase_code, 'building', line.building, 'lot_number', line.lot_number, 'plan_code', line.plan_code, 'scope_of_work', line.scope_of_work, 'location', line.location) order by line.line_number) as lots
           from valtrim.change_order_event_lots event_lot
             join valtrim.change_order_lines line on line.id = event_lot.line_id
          where event_lot.event_id = event.id) lots on true;

notify pgrst, 'reload schema';

commit;
