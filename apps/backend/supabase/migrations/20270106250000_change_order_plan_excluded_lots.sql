-- Extra / Change Orders, "Specific Plan Types": Lots of the Plans chosen can be left out.
--
-- An Extra / CO filled from a builder's PO and turned into Specific Plan Types charges, at first, only the Lots of
-- the PO; the other Lots of those Plans already on the Sequence Sheet are left out unless the person chooses to charge
-- them too. The form keeps them in change_orders.coverage.excludedLotIds (Lot ids, as text). From now on the rule of
-- the Plan does not charge them when a Package bills them either (private.plan_change_order_candidates). Lots of
-- those Plans added to the Sequence Sheet later are not in that list: they are charged, as before.

begin;

set local lock_timeout = '5s';

create or replace function private.plan_change_order_candidates(
  p_job_id bigint,
  p_lot_ids bigint[],
  p_package_id bigint default null
)
returns table (source_change_order_id bigint, lot_id bigint, plan_id bigint, scope_of_work varchar, amount numeric)
language sql
stable
security definer
set search_path = ''
as $$
  select parent.id, lot.id, lot.plan_id, rule.scope_of_work, rule.amount
  from valtrim.change_order_plan_rules rule
  join valtrim.change_orders parent
    on parent.id = rule.change_order_id
   and parent.job_id = p_job_id
   and parent.status = 'APPROVED'
   and parent.source_change_order_id is null
  join valtrim.lots lot
    on lot.plan_id = rule.plan_id
   and lot.job_id = p_job_id
   and lot.id = any(p_lot_ids)
   and not lot.is_utility_building
  where not exists (
      select 1
      from valtrim.change_order_lines own
      where own.change_order_id = parent.id
        and own.lot_id = lot.id
    )
    -- The Extra / CO already charges that Lot on a line of its own saved before the Sequence Sheet had it
    -- ("Lot 45", "lot #045"), whatever its amount: the same Lot is not charged twice by one Extra / CO.
    and not exists (
      select 1
      from valtrim.change_order_lines own
      where own.change_order_id = parent.id
        and own.lot_id is null
        and lower(btrim(coalesce(own.location, ''))) ~ '^lot\s*#?\s*[0-9]'
        and regexp_replace(lower(btrim(coalesce(own.location, ''))), '^lot\s*#?\s*0*', '')
            = regexp_replace(lower(btrim(lot.lot_number)), '^0+(?=[0-9])', '')
    )
    -- A Lot of those Plans the Extra / CO leaves out (it was on the Sequence Sheet, not on the builder's PO, and the
    -- person chose not to charge it) is never charged by it.
    and not (coalesce(parent.coverage->'excludedLotIds', '[]'::jsonb) ? lot.id::text)
    and not exists (
      select 1
      from valtrim.change_order_plan_charges charge
      where charge.source_change_order_id = parent.id
        and charge.lot_id = lot.id
        and charge.released_at is null
        and charge.package_id is distinct from p_package_id
    );
$$;

commit;
