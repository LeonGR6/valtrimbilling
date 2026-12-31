-- Extra / Change Orders: a line without a Lot named "Lot 45" becomes the line of Lot 45 by itself, once the Sequence
-- Sheet has that Lot.
--
-- A builder's PO often lists Lots the Sequence Sheet does not have yet; each one is saved as a line without a Lot
-- named "Lot 45". From now on, as soon as the Sequence Sheet of the Job has Lot 45 (a Lot added, renumbered, moved,
-- or its Phase made active), every live Extra / CO of the Job with such a line is linked to it, Draft, Pending or
-- Approved alike:
--
--   - the same line (same id, number, Scope of Work and Amount) takes the Lot, and the Phase, Building and Plan of
--     the Sequence Sheet; the Phase / Plan the PO printed are let go;
--   - its EXT / DM / HW stays when the Lot has that event on the Calendar (with its date); otherwise the line needs an
--     event of its own ("Own CO event");
--   - change_order_lines.linked_from_location keeps what it said ("Lot 45") and linked_at when it was linked;
--   - the Lot of its CO events (change_order_event_lots.lot_id) is filled in.
--
-- A line is left as it is when:
--   - the Job has more than one Lot with that number (in different Phases): which one it is cannot be told;
--   - the Lot has no Plan, or is a Utility row;
--   - its Extra / CO already has a line of that Lot (or another "Lot 45" line was linked first);
--   - its Extra / CO is cancelled;
--   - a Draft or Pending "Specific Plan Types" Extra / CO does not cover the Plan of the Lot (the form would drop it).
--
-- Nothing about money changes: the amount, the total, a QuickBooks invoice already sent and the Plan rules stay as
-- they are. Create Package keeps telling that the Lot has an approved Extra / CO (package_lot_change_orders also reads
-- the linked lines). Linking never stops a change to the Sequence Sheet: if it fails, the change is saved and the line
-- stays as it was.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- The line --------------------------------------------------------------------------------------------------------

alter table valtrim.change_order_lines
  add column linked_from_location varchar(100),
  add column linked_at timestamptz;

alter table valtrim.change_order_lines
  add constraint change_order_lines_linked_lot
    check (
      (linked_from_location is null) = (linked_at is null)
      and (linked_from_location is null or lot_id is not null)
    );

comment on column valtrim.change_order_lines.linked_from_location is
  'A Lot line that was a line without a Lot ("Lot 45") until the Sequence Sheet had that Lot: what it said. Empty on every other line.';
comment on column valtrim.change_order_lines.linked_at is
  'When the line without a Lot was linked to its Lot of the Sequence Sheet (see linked_from_location).';

-- The guard of the lines lets the link through, and only it --------------------------------------------------------

do $migration$
declare
  v_function constant regprocedure := 'private.guard_change_order_line_change()'::regprocedure;
  v_before text;
  v_after text;
begin
  v_before := pg_get_functiondef(v_function);
  v_after := replace(
    v_before,
    $old$  select change_order.status, change_order.source_change_order_id is not null
  into v_status, v_from_package$old$,
    $new$  -- A line without a Lot named "Lot 45" linked to Lot 45 once the Sequence Sheet has it
  -- (private.link_change_order_named_lots): its Extra / CO, number, Scope of Work and Amount stay.
  if tg_op = 'UPDATE'
     and coalesce(current_setting('valtrim.change_order_lot_link', true), '') = 'on'
     and old.lot_id is null
     and new.lot_id is not null
     and new.linked_from_location is not null
     and new.change_order_id = old.change_order_id
     and new.line_number = old.line_number
     and new.amount = old.amount
     and new.scope_of_work = old.scope_of_work then
    return new;
  end if;

  select change_order.status, change_order.source_change_order_id is not null
  into v_status, v_from_package$new$
  );
  if v_after = v_before then
    raise exception 'private.guard_change_order_line_change: the place to let the link through was not found';
  end if;
  execute v_after;
end;
$migration$;

-- Linking ------------------------------------------------------------------------------------------------------------

-- A Lot number as compared: lower case, no leading zeros ("045" is "45").
create function private.change_order_lot_key(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select regexp_replace(lower(btrim(coalesce(p_value, ''))), '^0+(?=[0-9])', '');
$$;

-- The Lot a line without a Lot names ("Lot 45", "lot #045" -> "45"), or null for a place such as the Sales Office.
create function private.change_order_named_lot_key(p_location text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when lower(btrim(coalesce(p_location, ''))) ~ '^lot\s*#?\s*[0-9]'
      then private.change_order_lot_key(regexp_replace(lower(btrim(p_location)), '^lot\s*#?\s*', ''))
  end;
$$;

/*
 * Links the lines without a Lot that name one of p_lot_ids ("Lot 45") to that Lot, as the header of this file says.
 * Returns how many lines were linked. It runs as the owner: it is called by the triggers of the Sequence Sheet.
 */
create function private.link_change_order_named_lots(p_lot_ids bigint[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
begin
  if coalesce(cardinality(p_lot_ids), 0) = 0 then
    return 0;
  end if;

  perform set_config('valtrim.change_order_lot_link', 'on', true);

  with lot_now as (
    select lot.id, lot.job_id, lot.phase_id, lot.lot_number, lot.plan_id, phase.code, phase.building,
      plan.code as plan_code, plan.name as plan_name, private.change_order_lot_key(lot.lot_number) as lot_key
    from valtrim.lots lot
    join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
    join valtrim.plans plan on plan.id = lot.plan_id
    where lot.id = any (p_lot_ids)
      and not lot.is_utility_building
      -- Only one Lot of the Job has that number: otherwise which one it is cannot be told.
      and (
        select count(*)
        from valtrim.lots other
        join valtrim.phases other_phase on other_phase.id = other.phase_id and other_phase.is_active
        where other.job_id = lot.job_id
          and not other.is_utility_building
          and private.change_order_lot_key(other.lot_number) = private.change_order_lot_key(lot.lot_number)
      ) = 1
  ),
  candidates as (
    select
      line.id as line_id,
      line.billing_event,
      line.location,
      lot_now.*,
      row_number() over (partition by line.change_order_id, lot_now.id order by line.line_number) as nth
    from lot_now
    join valtrim.change_order_lines line
      on line.job_id = lot_now.job_id
     and line.lot_id is null
     and private.change_order_named_lot_key(line.location) = lot_now.lot_key
    join valtrim.change_orders change_order
      on change_order.id = line.change_order_id
     and change_order.status <> 'CANCELLED'
    where not exists (
        select 1 from valtrim.change_order_lines own
        where own.change_order_id = line.change_order_id and own.lot_id = lot_now.id
      )
      and (
        change_order.status not in ('DRAFT', 'PENDING')
        or coalesce(change_order.coverage->>'mode', 'lots') <> 'plans'
        or coalesce(change_order.coverage->'planIds', '[]'::jsonb) ? lot_now.plan_id::text
      )
  ),
  chosen as (
    select candidate.*, event.scheduled_date
    from candidates candidate
    left join private.lot_event_dates(array(select distinct candidates.id from candidates)) event
      on event.lot_id = candidate.id
     and event.event_type = candidate.billing_event
    where candidate.nth = 1
  ),
  linked as (
    update valtrim.change_order_lines line
    set lot_id = chosen.id,
        phase_id = chosen.phase_id,
        phase_code = chosen.code,
        building = chosen.building,
        lot_number = chosen.lot_number,
        plan_code = chosen.plan_code,
        plan_name = chosen.plan_name,
        plan_id = null,
        location = null,
        billing_event = case when chosen.scheduled_date is not null then chosen.billing_event end,
        billing_event_date = case when chosen.billing_event is not null then chosen.scheduled_date end,
        billing_phase_id = null,
        linked_from_location = chosen.location,
        linked_at = now()
    from chosen
    where line.id = chosen.line_id
    returning line.id, line.lot_id
  ),
  events as (
    update valtrim.change_order_event_lots event_lot
    set lot_id = linked.lot_id
    from linked
    where event_lot.line_id = linked.id
      and event_lot.lot_id is null
    returning event_lot.line_id
  )
  select count(*) into v_count from linked;

  perform set_config('valtrim.change_order_lot_link', 'off', true);
  return v_count;
end;
$$;

revoke execute on function
  private.change_order_lot_key(text),
  private.change_order_named_lot_key(text),
  private.link_change_order_named_lots(bigint[])
from public, anon, authenticated;

-- The Sequence Sheet links them as it changes --------------------------------------------------------------------------

-- Linking never stops a change to the Sequence Sheet: if it fails, it only warns.
create function private.link_change_order_lots_after_lot_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.link_change_order_named_lots(array(select changed.id from changed_lots changed));
  exception when others then
    raise warning 'Extra / CO lines naming these Lots were not linked: %', sqlerrm;
  end;
  return null;
end;
$$;

create function private.link_change_order_lots_after_phase_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.link_change_order_named_lots(array(
      select lot.id
      from changed_phases changed
      join valtrim.lots lot on lot.phase_id = changed.id
      where changed.is_active
    ));
  exception when others then
    raise warning 'Extra / CO lines naming the Lots of these Phases were not linked: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke execute on function
  private.link_change_order_lots_after_lot_change(),
  private.link_change_order_lots_after_phase_change()
from public, anon, authenticated;

create trigger lots_link_change_order_lines_after_insert
  after insert on valtrim.lots
  referencing new table as changed_lots
  for each statement execute function private.link_change_order_lots_after_lot_change();

create trigger lots_link_change_order_lines_after_update
  after update on valtrim.lots
  referencing new table as changed_lots
  for each statement execute function private.link_change_order_lots_after_lot_change();

create trigger phases_link_change_order_lines_after_update
  after update on valtrim.phases
  referencing new table as changed_phases
  for each statement execute function private.link_change_order_lots_after_phase_change();

-- Create Package keeps telling about the linked lines ------------------------------------------------------------------

do $migration$
declare
  v_function constant regprocedure := 'private.package_lot_change_orders(bigint, bigint[])'::regprocedure;
  v_before text;
  v_after text;
begin
  v_before := pg_get_functiondef(v_function);
  v_after := replace(
    v_before,
    $old$    line.location,
    line.scope_of_work,$old$,
    $new$    coalesce(line.location, line.linked_from_location)::varchar,
    line.scope_of_work,$new$
  );
  v_after := replace(
    v_after,
    $old$   and line.lot_id is null
   and lower(btrim(coalesce(line.location, ''))) ~ '^lot\s*#?\s*[0-9]'
   and regexp_replace(lower(btrim(coalesce(line.location, ''))), '^lot\s*#?\s*0*', '')
       = regexp_replace(lower(btrim(lot.lot_number)), '^0+(?=[0-9])', '')$old$,
    $new$   and (
     (
       line.lot_id is null
       and lower(btrim(coalesce(line.location, ''))) ~ '^lot\s*#?\s*[0-9]'
       and regexp_replace(lower(btrim(coalesce(line.location, ''))), '^lot\s*#?\s*0*', '')
           = regexp_replace(lower(btrim(lot.lot_number)), '^0+(?=[0-9])', '')
     )
     -- The same line once it was linked to the Lot.
     or (line.lot_id = lot.id and line.linked_from_location is not null)
   )$new$
  );
  if v_after = v_before or position('linked_from_location is not null' in v_after) = 0
     or position('coalesce(line.location, line.linked_from_location)' in v_after) = 0 then
    raise exception 'private.package_lot_change_orders: the places to read the linked lines were not found';
  end if;
  execute v_after;
end;
$migration$;

-- The Lots the Sequence Sheet already has -------------------------------------------------------------------------------

select private.link_change_order_named_lots(array(select lot.id from valtrim.lots lot where not lot.is_utility_building));

commit;
