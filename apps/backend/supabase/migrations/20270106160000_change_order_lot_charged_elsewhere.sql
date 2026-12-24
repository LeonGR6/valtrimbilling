-- Extra / Change Orders: a Lot is not charged twice for the same work, by a "Specific plan types" rule and by
-- a builder's PO.
--
-- A builder like Melia sends one Change Order per Phase ("Plan 1 laundry door, Phase 2 forward": 4 Lots now,
-- the next Phase later on its own PO). If the app also has an approved "Specific plan types" Extra / CO for
-- that Plan, each later Lot of the Plan would be charged twice: once by the rule, when a Package bills it,
-- and once by the Extra / CO made from the builder's next PO.
--
--   change_order_lot_charged_by   the Extra / CO (not cancelled) of the Lot's Job that already has a line on
--                                 that Lot for the same amount (one cent either way), leaving out the rule
--                                 itself and the Extras / COs the rule made. A line without a Lot named
--                                 "Lot 45" counts for Lot 45 (a PO that came before the Sequence Sheet had it).
--   package_change_order_preview  says it for each Lot it lists (charged_change_order_id, _number,
--                                 charged_po_co_number): Create Package leaves those Lots unticked.
--   sync_package_change_orders    a Package made without a choice of Lots does not charge them; one made with
--                                 a choice charges exactly what the person ticked, as before. A charge that
--                                 was already made stays.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- Which Extra / CO already charges a Lot for an amount --------------------------------------------------

create function private.change_order_lot_charged_by(
  p_lot_id bigint,
  p_amount numeric,
  p_source_change_order_id bigint default null
)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select change_order.id
  from valtrim.lots lot
  join valtrim.change_order_lines line
    on line.job_id = lot.job_id
   and (
     line.lot_id = lot.id
     or (
       line.lot_id is null
       and regexp_replace(lower(btrim(coalesce(line.location, ''))), '^lot\s*#?\s*0*', '')
           = regexp_replace(lower(btrim(lot.lot_number)), '^0+(?=[0-9])', '')
       and lower(btrim(coalesce(line.location, ''))) ~ '^lot\s*#?\s*[0-9]'
     )
   )
  join valtrim.change_orders change_order
    on change_order.id = line.change_order_id
   and change_order.status <> 'CANCELLED'
   and (
     p_source_change_order_id is null
     or (
       change_order.id <> p_source_change_order_id
       and change_order.source_change_order_id is distinct from p_source_change_order_id
     )
   )
  where lot.id = p_lot_id
    and p_amount is not null
    and abs(line.amount - p_amount) <= 0.01
  order by change_order.id
  limit 1;
$$;

revoke execute on function private.change_order_lot_charged_by(bigint, numeric, bigint) from public, anon, authenticated;
grant execute on function private.change_order_lot_charged_by(bigint, numeric, bigint) to service_role;

comment on function private.change_order_lot_charged_by(bigint, numeric, bigint) is
  'The Extra / CO (not cancelled) of the Lot''s Job that already charges that Lot for the same amount (one cent either way), leaving out the given rule and the Extras / COs it made; null when none.';

-- What Create Package lists, with who already charges each Lot -------------------------------------------

drop function valtrim.package_change_order_preview(bigint, bigint[]);
drop function private.package_change_order_preview(bigint, bigint[]);

create function private.package_change_order_preview(p_job_id bigint, p_lot_ids bigint[])
returns table (
  source_change_order_id bigint,
  source_change_order_number varchar,
  source_internal_number varchar,
  source_po_co_number varchar,
  lot_id bigint,
  phase_id bigint,
  phase_code varchar,
  building varchar,
  lot_number varchar,
  plan_id bigint,
  plan_code varchar,
  plan_name varchar,
  scope_of_work varchar,
  amount numeric,
  charged_change_order_id bigint,
  charged_change_order_number varchar,
  charged_po_co_number varchar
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
    parent.id,
    parent.change_order_number,
    parent.internal_number,
    parent.po_co_number,
    lot.id,
    phase.id,
    phase.code,
    phase.building,
    lot.lot_number,
    plan.id,
    plan.code,
    plan.name,
    candidate.scope_of_work,
    candidate.amount,
    charged.id,
    charged.change_order_number,
    charged.po_co_number
  from private.plan_change_order_candidates(p_job_id, coalesce(p_lot_ids, '{}'::bigint[]), null) candidate
  join valtrim.change_orders parent on parent.id = candidate.source_change_order_id
  join valtrim.lots lot on lot.id = candidate.lot_id
  join valtrim.phases phase on phase.id = lot.phase_id
  join valtrim.plans plan on plan.id = candidate.plan_id
  left join valtrim.change_orders charged
    on charged.id = private.change_order_lot_charged_by(candidate.lot_id, candidate.amount, candidate.source_change_order_id)
  order by parent.change_order_number, phase.code, phase.building nulls first, lot.display_order, lot.lot_number;
end;
$$;

create function valtrim.package_change_order_preview(p_job_id bigint, p_lot_ids bigint[])
returns table (
  source_change_order_id bigint,
  source_change_order_number varchar,
  source_internal_number varchar,
  source_po_co_number varchar,
  lot_id bigint,
  phase_id bigint,
  phase_code varchar,
  building varchar,
  lot_number varchar,
  plan_id bigint,
  plan_code varchar,
  plan_name varchar,
  scope_of_work varchar,
  amount numeric,
  charged_change_order_id bigint,
  charged_change_order_number varchar,
  charged_po_co_number varchar
)
language sql
stable
set search_path = ''
as $$
  select * from private.package_change_order_preview(p_job_id, p_lot_ids);
$$;

revoke execute on function
  private.package_change_order_preview(bigint, bigint[]),
  valtrim.package_change_order_preview(bigint, bigint[])
from public, anon, authenticated;

grant execute on function
  private.package_change_order_preview(bigint, bigint[]),
  valtrim.package_change_order_preview(bigint, bigint[])
to authenticated, service_role;

comment on function valtrim.package_change_order_preview(bigint, bigint[]) is
  'The Lots of a Package about to be created that an approved Specific plan types Change Order would charge, with the Scope and Amount of their Plan and, when another Extra / CO already charges the Lot for that amount, which one. Reads only.';

-- The sync: without a choice of Lots, a Lot already charged elsewhere is not charged again ----------------

CREATE OR REPLACE FUNCTION private.sync_package_change_orders(p_package_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $$
declare
  v_actor_id uuid := (select auth.uid());
  v_package_number varchar;
  v_job_id bigint;
  v_package_date date;
  v_live boolean;
  v_lots bigint[] := '{}'::bigint[];
  v_voided_package_id bigint;
  v_source_id bigint;
  v_child_id bigint;
  v_number text;
  v_last_line integer;
  v_released_lots bigint[] := '{}'::bigint[];
  v_other_package_id bigint;
  v_choice_lots bigint[];
begin
  select
    package.package_number,
    package.job_id,
    package.package_date,
    package.status <> 'VOIDED' and package.package_type in ('DRAW', 'OPTIONS')
  into v_package_number, v_job_id, v_package_date, v_live
  from valtrim.draw_packages package
  where package.id = p_package_id;
  if not found then
    return;
  end if;

  if v_live then
    select coalesce(array_agg(distinct billed.lot_id), '{}'::bigint[])
    into v_lots
    from (
      select draw.lot_id from valtrim.package_draws draw where draw.package_id = p_package_id
      union
      select billed_option.lot_id from valtrim.package_options billed_option
      where billed_option.package_id = p_package_id
    ) billed
    join valtrim.lots lot on lot.id = billed.lot_id and not lot.is_utility_building;

    -- A Package made with a choice of Lots charges exactly those, billed by it or not.
    perform private.take_package_change_order_staging(p_package_id);
    select choice.lot_ids
    into v_choice_lots
    from valtrim.package_change_order_choices choice
    where choice.package_id = p_package_id;

    if v_choice_lots is not null then
      select coalesce(array_agg(distinct lot.id), '{}'::bigint[])
      into v_lots
      from valtrim.lots lot
      where lot.id = any(v_choice_lots)
        and lot.job_id = v_job_id
        and not lot.is_utility_building;
    end if;
  end if;

  perform set_config('valtrim.change_order_package_sync', 'on', true);

  -- 1. A voided Package that still holds one of these Lots gives it back first.
  if cardinality(v_lots) > 0 then
    for v_voided_package_id in
      select distinct charge.package_id
      from valtrim.change_order_plan_charges charge
      join valtrim.draw_packages package on package.id = charge.package_id
      where charge.lot_id = any(v_lots)
        and charge.released_at is null
        and charge.package_id <> p_package_id
        and package.status = 'VOIDED'
    loop
      perform private.sync_package_change_orders(v_voided_package_id);
      perform set_config('valtrim.change_order_package_sync', 'on', true);
    end loop;
  end if;

  -- 2. The Lots this Package no longer bills (or all of them, when it was voided) are given back.
  --    A Change Order of this Package that loses all its Lots is cancelled and keeps its lines, so it still
  --    shows what it charged; one that keeps some Lots loses the lines of the others. A Change Order that
  --    someone cancelled by hand is left as it is, and so is one that was invoiced: what it charged stands.
  update valtrim.change_orders change_order
  set status = 'CANCELLED',
      cancelled_at = now(),
      cancelled_by = v_actor_id,
      cancel_reason = case
        when v_live then format('Package %s no longer bills its Lots', v_package_number)
        else format('Package %s was voided', v_package_number)
      end,
      updated_by = v_actor_id
  where change_order.source_package_id = p_package_id
    and change_order.status = 'APPROVED'
    and private.change_order_invoice_package(change_order.id) is null
    and exists (
      select 1
      from valtrim.change_order_plan_charges charge
      where charge.change_order_id = change_order.id
        and charge.released_at is null
        and not (charge.lot_id = any(v_lots))
    )
    and not exists (
      select 1
      from valtrim.change_order_plan_charges charge
      where charge.change_order_id = change_order.id
        and charge.released_at is null
        and charge.lot_id = any(v_lots)
    );

  delete from valtrim.change_order_lines line
  using valtrim.change_order_plan_charges charge, valtrim.change_orders change_order
  where charge.package_id = p_package_id
    and charge.released_at is null
    and not (charge.lot_id = any(v_lots))
    and line.change_order_id = charge.change_order_id
    and line.lot_id = charge.lot_id
    and change_order.id = charge.change_order_id
    and change_order.status = 'APPROVED'
    and private.change_order_invoice_package(change_order.id) is null;

  with released as (
    update valtrim.change_order_plan_charges charge
    set released_at = now(),
        release_reason = case
          when v_live then format('The Lot left Package %s', v_package_number)
          else format('Package %s was voided', v_package_number)
        end
    where charge.package_id = p_package_id
      and charge.released_at is null
      and not (charge.lot_id = any(v_lots))
      and private.change_order_invoice_package(charge.change_order_id) is null
    returning charge.lot_id
  )
  select coalesce(array_agg(distinct released.lot_id), '{}'::bigint[])
  into v_released_lots
  from released;

  -- A Lot given back is charged by the first other Package that still bills it, if there is one; if not,
  -- the next Package that bills it charges it.
  if cardinality(v_released_lots) > 0 then
    for v_other_package_id in
      select package.id
      from valtrim.draw_packages package
      where package.id <> p_package_id
        and package.job_id = v_job_id
        and package.status <> 'VOIDED'
        and package.package_type in ('DRAW', 'OPTIONS')
        and (
          exists (
            select 1 from valtrim.package_draws draw
            where draw.package_id = package.id and draw.lot_id = any(v_released_lots)
          )
          or exists (
            select 1 from valtrim.package_options billed_option
            where billed_option.package_id = package.id and billed_option.lot_id = any(v_released_lots)
          )
        )
      order by package.id
    loop
      perform private.sync_package_change_orders(v_other_package_id);
      perform set_config('valtrim.change_order_package_sync', 'on', true);
    end loop;
  end if;

  -- 3. The Lots it bills that a rule has not charged yet, one Change Order for each rule.
  if v_live and cardinality(v_lots) > 0 then
    for v_source_id in
      select distinct candidate.source_change_order_id
      from private.plan_change_order_candidates(v_job_id, v_lots, p_package_id) candidate
      where (v_choice_lots is not null
             or private.change_order_lot_charged_by(candidate.lot_id, candidate.amount, candidate.source_change_order_id) is null)
        and not exists (
        select 1
        from valtrim.change_order_plan_charges charge
        where charge.source_change_order_id = candidate.source_change_order_id
          and charge.lot_id = candidate.lot_id
          and charge.package_id = p_package_id
          and charge.released_at is null
      )
      order by candidate.source_change_order_id
    loop
      v_child_id := null;
      select change_order.id
      into v_child_id
      from valtrim.change_orders change_order
      where change_order.source_change_order_id = v_source_id
        and change_order.source_package_id = p_package_id
        and change_order.status <> 'CANCELLED'
        -- One already invoiced is closed: new Lots go on another Change Order of the same Package.
        and private.change_order_invoice_package(change_order.id) is null
      order by change_order.id desc
      limit 1;

      if v_child_id is null then
        v_number := private.next_change_order_number();

        insert into valtrim.change_orders (
          change_order_number, internal_number, builder_id, job_id, requested_by, request_date,
          status, coverage, approved_at, approved_by, created_by, updated_by,
          source_change_order_id, source_package_id
        )
        select
          v_number,
          v_number,
          parent.builder_id,
          parent.job_id,
          parent.requested_by,
          coalesce(v_package_date, current_date),
          'APPROVED',
          '{}'::jsonb,
          now(),
          parent.approved_by,
          v_actor_id,
          v_actor_id,
          parent.id,
          p_package_id
        from valtrim.change_orders parent
        where parent.id = v_source_id
        returning id into v_child_id;
      end if;

      select coalesce(max(line.line_number), 0)
      into v_last_line
      from valtrim.change_order_lines line
      where line.change_order_id = v_child_id;

      -- The lines first, then the charges: the charges are what tells a Lot is taken.
      insert into valtrim.change_order_lines (
        change_order_id, lot_id, job_id, phase_id, line_number,
        phase_code, building, lot_number, plan_code, plan_name, location,
        scope_of_work, amount, po_number, billing_event, billing_event_date
      )
      select
        v_child_id,
        lot.id,
        lot.job_id,
        lot.phase_id,
        (v_last_line + row_number() over (
          order by phase.code, phase.building nulls first, lot.display_order, lot.lot_number
        ))::integer,
        phase.code,
        phase.building,
        lot.lot_number,
        plan.code,
        plan.name,
        null,
        candidate.scope_of_work,
        candidate.amount,
        null,
        null,
        null
      from private.plan_change_order_candidates(v_job_id, v_lots, p_package_id) candidate
      join valtrim.lots lot on lot.id = candidate.lot_id
      join valtrim.phases phase on phase.id = lot.phase_id
      join valtrim.plans plan on plan.id = candidate.plan_id
      where candidate.source_change_order_id = v_source_id
        and (v_choice_lots is not null
             or private.change_order_lot_charged_by(candidate.lot_id, candidate.amount, candidate.source_change_order_id) is null)
        and not exists (
          select 1
          from valtrim.change_order_plan_charges charge
          where charge.source_change_order_id = v_source_id
            and charge.lot_id = candidate.lot_id
            and charge.package_id = p_package_id
            and charge.released_at is null
        );

      insert into valtrim.change_order_plan_charges (
        source_change_order_id, change_order_id, package_id, lot_id, plan_id
      )
      select v_source_id, v_child_id, p_package_id, candidate.lot_id, candidate.plan_id
      from private.plan_change_order_candidates(v_job_id, v_lots, p_package_id) candidate
      where candidate.source_change_order_id = v_source_id
        and (v_choice_lots is not null
             or private.change_order_lot_charged_by(candidate.lot_id, candidate.amount, candidate.source_change_order_id) is null)
        and not exists (
          select 1
          from valtrim.change_order_plan_charges charge
          where charge.source_change_order_id = v_source_id
            and charge.lot_id = candidate.lot_id
            and charge.package_id = p_package_id
            and charge.released_at is null
        );
      -- Lots charged on the date of an event of their own get that event.
      perform private.schedule_package_change_order_events(v_child_id, p_package_id);
    end loop;
  end if;

  perform set_config('valtrim.change_order_package_sync', 'off', true);
end;
$$;

comment on function private.sync_package_change_orders(bigint) is
  'Makes, extends, trims or cancels the Change Orders made from one Package so they charge exactly the Lots it bills (or the ones chosen) that a rule has not charged elsewhere. Without a choice of Lots, a Lot another Extra / CO already charges for the same amount is left out. Run by deferred triggers when the Package changes.';

notify pgrst, 'reload schema';

commit;
