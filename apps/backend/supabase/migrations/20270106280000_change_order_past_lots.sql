-- Extra / Change Orders: an Other line (a line without a Lot) can be marked as a Past Lot.
--
-- A builder's PO sometimes charges Lots the company built long ago: they are not on the Sequence Sheet and no Package
-- will ever bill them again, so the work is billed by invoicing the Extra / CO. Such a line is marked as a Past Lot:
--
--   change_order_lines.past_lot           only on a line without a Lot; it goes with no Calendar event (the work is
--                                         done), so it never waits for one (change_order_unscheduled) and is never
--                                         linked to a Lot of the Sequence Sheet (private.link_change_order_named_lots).
--   private.replace_change_order_lines    the form saves it (Draft / Pending), as `past_lot: true` on the line.
--   set_change_order_past_lots            marks or unmarks lines of a Draft, Pending or Approved Extra / CO that is not
--                                         invoiced yet, without opening it: Admin, Project Management, Scheduling and
--                                         Extra / Change Orders, as the PO / CO #. Marking one drops its EXT / DM / HW.
--   change_order_past_lot_suggestions     the approved Extras / COs not invoiced yet with Past Lot lines: Draw & Invoice
--                                         suggests invoicing them ("Extra / Change Orders (Past Lots)").
--
-- Nothing about money changes: the invoice of an Extra / CO still takes all its lines.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- The line ----------------------------------------------------------------------------------------------------

alter table valtrim.change_order_lines
  add column past_lot boolean not null default false;

alter table valtrim.change_order_lines
  add constraint change_order_lines_past_lot
    check (not past_lot or (lot_id is null and billing_event is null));

grant select (past_lot) on valtrim.change_order_lines to authenticated;

comment on column valtrim.change_order_lines.past_lot is
  'Only on a line without a Lot: a Lot built in the past that no Package will bill, so the line is billed by invoicing the Extra / CO (Draw & Invoice suggests it). It goes with no Calendar event and is never linked to a Lot of the Sequence Sheet.';

-- Saving the lines: `past_lot` --------------------------------------------------------------------------------------
--
-- Three places of private.replace_change_order_lines change, in place (the rest of the function stays as it is):
--   1. past_lot is checked: a boolean, only on a line without a Lot, and with no Calendar event;
--   2. a Lot line is saved with past_lot false;
--   3. a line without a Lot is saved with it.

do $migration$
declare
  v_function constant regprocedure := 'private.replace_change_order_lines(bigint, bigint, jsonb, jsonb)'::regprocedure;
  v_after text;
  v_step text;
begin
  v_after := pg_get_functiondef(v_function);

  -- 1. The check, before the Lots are counted.
  v_step := replace(
    v_after,
    $old$  select count(*), count(distinct (item->>'lot_id')::bigint)
  into v_lots, v_unique_lots$old$,
    $new$  -- A Past Lot: only a line without a Lot, and with no Calendar event (the work is done).
  if exists (
    select 1
    from jsonb_array_elements(p_lines) item
    where coalesce(jsonb_typeof(item->'past_lot'), 'null') not in ('null', 'boolean')
      or (
        jsonb_typeof(item->'past_lot') = 'boolean'
        and (item->>'past_lot')::boolean
        and (
          jsonb_typeof(item->'lot_id') = 'number'
          or coalesce(jsonb_typeof(item->'billing_event'), 'null') <> 'null'
        )
      )
  ) then
    raise exception 'Only a line without a Lot and with no Calendar event can be a Past Lot'
      using errcode = '23514';
  end if;

  select count(*), count(distinct (item->>'lot_id')::bigint)
  into v_lots, v_unique_lots$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the count of the Lots was not found';
  end if;
  v_after := v_step;

  -- 2. The columns: past_lot is the last one.
  v_step := replace(
    v_after,
    $old$    scope_of_work, amount, po_number, billing_event, billing_event_date, billing_phase_id, plan_id
  )$old$,
    $new$    scope_of_work, amount, po_number, billing_event, billing_event_date, billing_phase_id, plan_id, past_lot
  )$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the columns of the insert were not found';
  end if;
  v_after := v_step;

  -- A Lot line: never a Past Lot.
  v_step := replace(
    v_after,
    $old$    null::bigint,
    null::bigint
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
  join valtrim.lots lot$old$,
    $new$    null::bigint,
    null::bigint,
    false
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
  join valtrim.lots lot$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the values of a Lot line were not found';
  end if;
  v_after := v_step;

  -- 3. A line without a Lot: what it says.
  v_step := replace(
    v_after,
    $old$    place_plan.id
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)$old$,
    $new$    place_plan.id,
    coalesce(jsonb_typeof(requested.item->'past_lot') = 'boolean' and (requested.item->>'past_lot')::boolean, false)
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the values of a line without a Lot were not found';
  end if;

  execute v_step;
end;
$migration$;

-- The guard of the lines lets the Past Lot mark through, and only it ------------------------------------------------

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
    $new$  -- A line marked or unmarked as a Past Lot (private.set_change_order_past_lots): marking it also drops its event;
  -- nothing else of the line changes.
  if tg_op = 'UPDATE'
     and coalesce(current_setting('valtrim.change_order_past_lot', true), '') = 'on'
     and (to_jsonb(new) - array['past_lot', 'billing_event', 'billing_event_date', 'billing_phase_id'])
       = (to_jsonb(old) - array['past_lot', 'billing_event', 'billing_event_date', 'billing_phase_id'])
     and (
       (new.billing_event is not distinct from old.billing_event
        and new.billing_event_date is not distinct from old.billing_event_date
        and new.billing_phase_id is not distinct from old.billing_phase_id)
       or (new.past_lot and new.billing_event is null and new.billing_event_date is null and new.billing_phase_id is null)
     ) then
    return new;
  end if;

  select change_order.status, change_order.source_change_order_id is not null
  into v_status, v_from_package$new$
  );
  if v_after = v_before then
    raise exception 'private.guard_change_order_line_change: the place to let the Past Lot mark through was not found';
  end if;
  execute v_after;
end;
$migration$;

-- A Past Lot is never linked to a Lot of the Sequence Sheet --------------------------------------------------------

do $migration$
declare
  v_function constant regprocedure := 'private.link_change_order_named_lots(bigint[])'::regprocedure;
  v_before text;
  v_after text;
begin
  v_before := pg_get_functiondef(v_function);
  v_after := replace(
    v_before,
    $old$     and line.lot_id is null
     and private.change_order_named_lot_key(line.location) = lot_now.lot_key$old$,
    $new$     and line.lot_id is null
     and not line.past_lot
     and private.change_order_named_lot_key(line.location) = lot_now.lot_key$new$
  );
  if v_after = v_before then
    raise exception 'private.link_change_order_named_lots: the lines without a Lot were not found';
  end if;
  execute v_after;
end;
$migration$;

-- Marking lines without opening the Extra / CO ------------------------------------------------------------------------

create function private.set_change_order_past_lots(
  p_change_order_id bigint,
  p_line_ids bigint[],
  p_past_lot boolean
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_status valtrim.change_order_status;
  v_wanted integer;
  v_found integer;
  v_count integer;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS')) then
    raise exception 'You do not have permission to mark the Past Lots of a Change Order'
      using errcode = '42501';
  end if;
  if p_past_lot is null then
    raise exception 'Say whether the lines are Past Lots' using errcode = '23514';
  end if;

  select change_order.status
  into v_status
  from valtrim.change_orders change_order
  where change_order.id = p_change_order_id
  for update;
  if not found then
    raise exception 'The Change Order no longer exists' using errcode = 'P0002';
  end if;
  if v_status = 'CANCELLED' then
    raise exception 'The lines of a cancelled Change Order cannot change' using errcode = '23514';
  end if;
  if exists (
    select 1 from valtrim.draw_packages package
    where package.change_order_id = p_change_order_id and package.status <> 'VOIDED'
  ) then
    raise exception 'The Change Order is already invoiced: its Past Lots cannot change' using errcode = '23514';
  end if;

  select count(distinct wanted.id) into v_wanted
  from unnest(coalesce(p_line_ids, '{}'::bigint[])) as wanted(id)
  where wanted.id is not null;
  if v_wanted = 0 then
    raise exception 'Choose at least one line' using errcode = '23514';
  end if;

  select count(*) into v_found
  from valtrim.change_order_lines line
  where line.change_order_id = p_change_order_id
    and line.id = any (p_line_ids)
    and line.lot_id is null;
  if v_found <> v_wanted then
    raise exception 'Only the lines without a Lot of this Change Order can be Past Lots' using errcode = '23514';
  end if;

  perform set_config('valtrim.change_order_past_lot', 'on', true);

  update valtrim.change_order_lines line
  set past_lot = p_past_lot,
      billing_event = case when p_past_lot then null else line.billing_event end,
      billing_event_date = case when p_past_lot then null else line.billing_event_date end,
      billing_phase_id = case when p_past_lot then null else line.billing_phase_id end
  where line.change_order_id = p_change_order_id
    and line.id = any (p_line_ids)
    and line.past_lot is distinct from p_past_lot;
  get diagnostics v_count = row_count;

  perform set_config('valtrim.change_order_past_lot', 'off', true);

  update valtrim.change_orders
  set updated_by = v_actor_id
  where id = p_change_order_id and v_count > 0;

  return v_count;
end;
$$;

create function valtrim.set_change_order_past_lots(
  p_change_order_id bigint,
  p_line_ids bigint[],
  p_past_lot boolean
)
returns integer
language sql
security invoker
set search_path = ''
as $$
  select private.set_change_order_past_lots(p_change_order_id, p_line_ids, p_past_lot);
$$;

revoke execute on function
  private.set_change_order_past_lots(bigint, bigint[], boolean),
  valtrim.set_change_order_past_lots(bigint, bigint[], boolean)
from public, anon, authenticated;

grant execute on function
  private.set_change_order_past_lots(bigint, bigint[], boolean),
  valtrim.set_change_order_past_lots(bigint, bigint[], boolean)
to authenticated, service_role;

comment on function valtrim.set_change_order_past_lots(bigint, bigint[], boolean) is
  'Marks (true) or unmarks (false) lines without a Lot of a Draft, Pending or Approved Change Order that is not invoiced as Past Lots; marking drops their EXT / DM / HW. Returns how many lines changed. ADMIN, PROJECT_MANAGEMENT, SCHEDULING and CHANGE_ORDERS.';

-- A Past Lot never waits for an event -----------------------------------------------------------------------------------

create or replace view valtrim.change_order_unscheduled
with (security_invoker = true)
as
select
  change_order.id as change_order_id,
  change_order.change_order_number,
  change_order.po_co_number,
  change_order.approved_at,
  change_order.job_id,
  job.code as job_code,
  job.community,
  change_order.builder_id,
  builder.name as builder_name,
  waiting.line_count,
  waiting.lines
from valtrim.change_orders change_order
join valtrim.jobs job on job.id = change_order.job_id
join valtrim.builders builder on builder.id = change_order.builder_id
join lateral (
  select
    count(*) as line_count,
    jsonb_agg(
      jsonb_build_object(
        'line_id', line.id,
        'lot_id', line.lot_id,
        'phase_code', line.phase_code,
        'building', line.building,
        'lot_number', line.lot_number,
        'plan_code', line.plan_code,
        'location', line.location,
        'scope_of_work', line.scope_of_work
      )
      order by line.line_number
    ) as lines
  from valtrim.change_order_lines line
  where line.change_order_id = change_order.id
    and line.billing_event is null
    and not line.past_lot
    and not exists (
      select 1 from valtrim.change_order_event_lots event_lot where event_lot.line_id = line.id
    )
) waiting on waiting.line_count > 0
where change_order.status = 'APPROVED';

-- What Draw & Invoice suggests ------------------------------------------------------------------------------------------

create view valtrim.change_order_past_lot_suggestions
with (security_invoker = true)
as
select
  overview.id as change_order_id,
  overview.change_order_number,
  overview.po_co_number,
  change_order.approved_at,
  overview.job_id,
  overview.job_code,
  overview.community,
  overview.builder_id,
  overview.builder_name,
  overview.line_count,
  overview.total_amount,
  past.past_lot_count,
  past.past_lot_amount,
  past.lines
from valtrim.change_order_overview overview
join valtrim.change_orders change_order on change_order.id = overview.id
join lateral (
  select
    count(*) as past_lot_count,
    sum(line.amount) as past_lot_amount,
    jsonb_agg(
      jsonb_build_object(
        'line_id', line.id,
        'line_number', line.line_number,
        'location', line.location,
        'phase_code', line.phase_code,
        'building', line.building,
        'plan_code', line.plan_code,
        'scope_of_work', line.scope_of_work,
        'amount', line.amount
      )
      order by line.line_number
    ) as lines
  from valtrim.change_order_lines line
  where line.change_order_id = overview.id
    and line.past_lot
) past on past.past_lot_count > 0
where overview.status = 'APPROVED'
  and overview.invoice_package_id is null;

revoke all on valtrim.change_order_past_lot_suggestions from public, anon, authenticated;
grant select on valtrim.change_order_past_lot_suggestions to authenticated, service_role;

comment on view valtrim.change_order_past_lot_suggestions is
  'Approved Change Orders not invoiced yet with lines marked as Past Lots (Lots no Package will bill), with those lines: Draw & Invoice suggests invoicing them.';

notify pgrst, 'reload schema';

commit;
