-- Extra / Change Orders: a line without a Lot keeps the event it goes with (EXT, DM or HW) without a Phase.
--
-- Until now a line without a Lot ("Lot 99" while the Sequence Sheet does not have it, the Sales Office) charged
-- with EXT, DM or HW had to name the Phase / Building of the Job whose event it went with, and took that date.
-- From now on the line only keeps the event chosen:
--
--   change_order_lines.billing_event       EXT, DM or HW, as before.
--   change_order_lines.billing_event_date  empty on such a line: it is not on the Calendar yet. A Lot line keeps
--                                          its date exactly when it has an event, as before.
--   change_order_lines.billing_phase_id    no longer needed. A line that still names one (an older screen) is
--                                          saved as before, with the date of that Phase's event.
--
-- When the Sequence Sheet later gets that Lot and a Package bills it, Create Package says that the Lot already
-- has an approved Extra / CO, for how much and with which event:
--
--   package_lot_change_orders(job, lots)  the lines without a Lot of the approved Extras / COs of the Job that
--                                         name one of the Lots ("Lot 99", "lot #099": the same rule that keeps
--                                         a Lot from being charged twice, change_order_lot_charged_by). Reads only.
--
-- A line with an event and no Phase does not need an event of its own (it goes with the Lot's event once the Lot
-- is on the Calendar), as a Lot line charged with an event.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- The line ----------------------------------------------------------------------------------------------------

alter table valtrim.change_order_lines
  drop constraint change_order_lines_billing_event_pair,
  add constraint change_order_lines_billing_event_pair
    check (
      (billing_event_date is null or billing_event is not null)
      and (lot_id is null or (billing_event is null) = (billing_event_date is null))
    );

comment on column valtrim.change_order_lines.billing_event is
  'The Calendar event (EXT, DM, HW) the work of the line goes with. A Lot line is charged with that event of its Lot. A line without a Lot keeps it to say which event of the Lot it names it goes with once that Lot is on the Sequence Sheet (or, on older lines, the event of billing_phase_id). Empty: the line needs an event of its own.';

comment on column valtrim.change_order_lines.billing_event_date is
  'The date of billing_event when it was saved: always on a Lot line with an event; on a line without a Lot only when it names a Phase (billing_phase_id).';

comment on column valtrim.change_order_lines.billing_phase_id is
  'Older lines only: on a line without a Lot charged with an EXT, DM or HW event, the Phase / Building of the Job whose event it was. New lines without a Lot keep only billing_event. Empty on a Lot line, and once that Phase was deleted.';

-- Saving the lines: the Phase of the event is no longer needed ---------------------------------------------------
--
-- Two places of private.replace_change_order_lines change, in place (the rest of the function stays as it is):
--   1. a line without a Lot with EXT, DM or HW may leave out billing_phase_id;
--   2. the "event too close / passed" refusal for lines without a Lot only looks at the ones that name a Phase.

do $migration$
declare
  v_function constant regprocedure := 'private.replace_change_order_lines(bigint, bigint, jsonb, jsonb)'::regprocedure;
  v_before text;
  v_after text;
  v_step text;
begin
  v_before := pg_get_functiondef(v_function);
  v_after := v_before;

  -- 1. The Phase / Building is optional.
  v_step := replace(
    v_after,
    $old$  -- The Phase / Building of the event: a line without a Lot names it exactly when it is charged with an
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
  end if;$old$,
    $new$  -- The Phase / Building of the event: only a line without a Lot charged with an event may name one (a Lot
  -- line never does: its Lot says where it is). Without one, the line only keeps its event: it is not on the
  -- Calendar, and Create Package says so when a Package bills the Lot the line names ("Lot 99").
  if exists (
    select 1
    from jsonb_array_elements(p_lines) item
    where coalesce(jsonb_typeof(item->'billing_phase_id'), 'null') <> 'null'
      and (
        jsonb_typeof(item->'billing_phase_id') <> 'number'
        or item->>'billing_phase_id' !~ '^[1-9][0-9]*$'
        or jsonb_typeof(item->'lot_id') = 'number'
        or coalesce(jsonb_typeof(item->'billing_event'), 'null') <> 'string'
      )
  ) then
    raise exception
      'Only a line without a Lot charged with EXT, DM or HW can name the Phase / Building whose event it goes with'
      using errcode = '23514';
  end if;$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the Phase / Building rule was not found';
  end if;
  v_after := v_step;

  -- 2. Only a line that names a Phase is checked against the date of that Phase's event.
  v_step := replace(
    v_after,
    $old$  -- The same for the lines without a Lot, by the event of their Phase / Building.$old$,
    $new$  -- The same for the lines without a Lot that name a Phase / Building, by the event of that Phase.$new$
  );
  v_step := replace(
    v_step,
    $old$    where jsonb_typeof(requested.item->'lot_id') is distinct from 'number'
      and jsonb_typeof(requested.item->'billing_event') = 'string'
      and not ($old$,
    $new$    where jsonb_typeof(requested.item->'lot_id') is distinct from 'number'
      and jsonb_typeof(requested.item->'billing_event') = 'string'
      and jsonb_typeof(requested.item->'billing_phase_id') = 'number'
      and not ($new$
  );
  if v_step = v_after or position($x$and jsonb_typeof(requested.item->'billing_phase_id') = 'number'$x$ in v_step) = 0 then
    raise exception 'private.replace_change_order_lines: the refusal of lines without a Lot was not found';
  end if;
  v_after := v_step;

  execute v_after;
end;
$migration$;

-- The approved Extras / COs that already name a Lot a Package bills ----------------------------------------------

create function private.package_lot_change_orders(p_job_id bigint, p_lot_ids bigint[])
returns table (
  lot_id bigint,
  lot_number varchar,
  change_order_id bigint,
  change_order_number varchar,
  po_co_number varchar,
  line_number integer,
  location varchar,
  scope_of_work varchar,
  amount numeric,
  billing_event text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.is_active_user()) then
    raise exception 'You do not have permission to read Change Orders' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_lot_ids), 0) > 5000 then
    raise exception 'A Package can have up to 5000 Lots' using errcode = '23514';
  end if;

  return query
  select
    lot.id,
    lot.lot_number,
    change_order.id,
    change_order.change_order_number,
    change_order.po_co_number,
    line.line_number,
    line.location,
    line.scope_of_work,
    line.amount,
    line.billing_event
  from valtrim.lots lot
  join valtrim.change_order_lines line
    on line.job_id = lot.job_id
   and line.lot_id is null
   and lower(btrim(coalesce(line.location, ''))) ~ '^lot\s*#?\s*[0-9]'
   and regexp_replace(lower(btrim(coalesce(line.location, ''))), '^lot\s*#?\s*0*', '')
       = regexp_replace(lower(btrim(lot.lot_number)), '^0+(?=[0-9])', '')
  join valtrim.change_orders change_order
    on change_order.id = line.change_order_id
   and change_order.status = 'APPROVED'
  where lot.job_id = p_job_id
    and lot.id = any (coalesce(p_lot_ids, '{}'::bigint[]))
  order by lot.lot_number, change_order.id, line.line_number;
end;
$$;

create function valtrim.package_lot_change_orders(p_job_id bigint, p_lot_ids bigint[])
returns table (
  lot_id bigint,
  lot_number varchar,
  change_order_id bigint,
  change_order_number varchar,
  po_co_number varchar,
  line_number integer,
  location varchar,
  scope_of_work varchar,
  amount numeric,
  billing_event text
)
language sql
stable
set search_path = ''
as $$
  select * from private.package_lot_change_orders(p_job_id, p_lot_ids);
$$;

revoke execute on function
  private.package_lot_change_orders(bigint, bigint[]),
  valtrim.package_lot_change_orders(bigint, bigint[])
from public, anon, authenticated;

grant execute on function
  private.package_lot_change_orders(bigint, bigint[]),
  valtrim.package_lot_change_orders(bigint, bigint[])
to authenticated, service_role;

comment on function valtrim.package_lot_change_orders(bigint, bigint[]) is
  'The lines without a Lot of the approved Extras / COs of the Job that name one of the given Lots ("Lot 99"), saved before the Sequence Sheet had that Lot: the Lot, the Extra / CO, the amount and the event the line goes with (EXT, DM, HW; empty = an event of its own). Create Package shows them. Reads only.';

commit;
