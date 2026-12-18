-- Extra / Change Orders: a Past Lot is only marked while the Extra / CO is created.
--
-- 20270106280000 also let a created Extra / CO (Draft, Pending or Approved) have its lines marked or unmarked as Past Lots
-- from its page. The office wants it marked only in the form of a new Extra / CO, so that way out goes:
--
--   set_change_order_past_lots    dropped (valtrim and private);
--   the guard of the lines        no longer lets the Past Lot mark through: the lines of an approved or cancelled
--                                 Extra / CO are frozen again, as before 20270106280000.
--
-- A Past Lot saved by the form stays as it is, and so does the rest of 20270106280000 (the column, the suggestions view,
-- and a Past Lot never waiting for an event nor being linked to a Lot).

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

drop function valtrim.set_change_order_past_lots(bigint, bigint[], boolean);
drop function private.set_change_order_past_lots(bigint, bigint[], boolean);

do $migration$
declare
  v_function constant regprocedure := 'private.guard_change_order_line_change()'::regprocedure;
  v_before text;
  v_after text;
begin
  v_before := pg_get_functiondef(v_function);
  v_after := replace(
    v_before,
    $old$  -- A line marked or unmarked as a Past Lot (private.set_change_order_past_lots): marking it also drops its event;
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

$old$,
    ''
  );
  if v_after = v_before then
    raise exception 'private.guard_change_order_line_change: the Past Lot mark was not found';
  end if;
  execute v_after;
end;
$migration$;

notify pgrst, 'reload schema';

commit;
