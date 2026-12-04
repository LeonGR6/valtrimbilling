-- Extra / Change Orders: a line without a Lot keeps what the builder's PO says of the Lot it names.
--
-- A PO often lists Lots the Sequence Sheet does not have yet. Each becomes a line without a Lot ("Lot 45"), and
-- until now that line lost everything else the PO printed for it. From now on it keeps:
--
--   change_order_lines.phase_code   the Phase as the PO prints it ("11" for "Phase 11"); the builder's Phases
--                                   may be numbered unlike the Sequence Sheet's.
--   change_order_lines.building     the Building, when the PO prints one.
--   change_order_lines.plan_id      new: the Plan of the Job it is ("3B-R" on the PO is Plan 3B, Reverse), with
--   change_order_lines.plan_code    its code and name as they were when it was saved; when the Job has no Plan
--   change_order_lines.plan_name    like it, only the code as printed (plan_code, no plan_id).
--
-- A Lot line is unchanged: its Lot says its Phase, Building and Plan, and it never has plan_id.
--
-- "Specific Plan Types" with lines without a Lot: an Extra / CO whose Plan rule reaches a Lot that one of its own
-- lines without a Lot already names ("Lot 45", saved before the Sequence Sheet had it) no longer charges that Lot a
-- second time when a Package bills it (private.plan_change_order_candidates).

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- The line ----------------------------------------------------------------------------------------------------

alter table valtrim.change_order_lines
  add column plan_id bigint;

-- A Plan deleted later only lets go of the tie: the code and name stay on the line.
alter table valtrim.change_order_lines
  add constraint change_order_lines_plan_id_job_id_fkey
    foreign key (plan_id, job_id) references valtrim.plans (id, job_id) on delete set null (plan_id);

create index change_order_lines_plan_id_idx
  on valtrim.change_order_lines (plan_id)
  where plan_id is not null;

alter table valtrim.change_order_lines
  drop constraint change_order_lines_lot_or_location,
  add constraint change_order_lines_lot_or_location
    check (
      (
        lot_id is not null
        and phase_id is not null
        and phase_code is not null
        and lot_number is not null
        and plan_code is not null
        and plan_name is not null
        and location is null
        and plan_id is null
      )
      or (
        location is not null
        and lot_id is null
        and phase_id is null
        and lot_number is null
        and (plan_id is null or plan_code is not null)
      )
    );

comment on column valtrim.change_order_lines.plan_id is
  'Only on a line without a Lot: the Plan of the Job the builder''s PO gives the Lot the line names (a "-R" / Reverse Plan is its Plan). Empty on a Lot line (its Lot has the Plan) and once that Plan was deleted.';

comment on column valtrim.change_order_lines.phase_code is
  'A Lot line: the Phase of its Lot when it was saved. A line without a Lot: the Phase the builder''s PO prints for the Lot it names, if any (the builder may number Phases unlike the Sequence Sheet).';

comment on column valtrim.change_order_lines.building is
  'A Lot line: the Building of its Lot when it was saved. A line without a Lot: the Building the builder''s PO prints for the Lot it names, if any.';

comment on column valtrim.change_order_lines.plan_code is
  'A Lot line: the Plan of its Lot when it was saved. A line without a Lot: the code of plan_id, or the Plan as the PO printed it when the Job has none like it.';

-- Saving the lines: what a line without a Lot may say --------------------------------------------------------------
--
-- Three places of private.replace_change_order_lines change, in place (the rest of the function stays as it is):
--   1. phase_code, building, plan_code and plan_id are checked: only a line without a Lot has them, and plan_id is a
--      Plan of the Job;
--   2. a Lot line is saved with no plan_id;
--   3. a line without a Lot is saved with them.

do $migration$
declare
  v_function constant regprocedure := 'private.replace_change_order_lines(bigint, bigint, jsonb, jsonb)'::regprocedure;
  v_after text;
  v_step text;
begin
  v_after := pg_get_functiondef(v_function);

  -- 1. The checks, before the Lots are counted.
  v_step := replace(
    v_after,
    $old$  select count(*), count(distinct (item->>'lot_id')::bigint)
  into v_lots, v_unique_lots$old$,
    $new$  -- What a line without a Lot may also say of the Lot it names, as the builder's PO prints it (the Lot is not on
  -- the Sequence Sheet yet): its Phase, its Building and its Plan, a Plan of the Job (plan_id) or, when the Job has
  -- none like it, the Plan as printed (plan_code). A Lot line never says them: its Lot does.
  if exists (
    select 1
    from jsonb_array_elements(p_lines) item
    where (
        jsonb_typeof(item->'lot_id') = 'number'
        and (
          coalesce(jsonb_typeof(item->'phase_code'), 'null') <> 'null'
          or coalesce(jsonb_typeof(item->'building'), 'null') <> 'null'
          or coalesce(jsonb_typeof(item->'plan_code'), 'null') <> 'null'
          or coalesce(jsonb_typeof(item->'plan_id'), 'null') <> 'null'
        )
      )
      or coalesce(jsonb_typeof(item->'phase_code'), 'null') not in ('null', 'string')
      or char_length(btrim(coalesce(item->>'phase_code', ''))) > 40
      or coalesce(jsonb_typeof(item->'building'), 'null') not in ('null', 'string')
      or char_length(btrim(coalesce(item->>'building', ''))) > 80
      or coalesce(jsonb_typeof(item->'plan_code'), 'null') not in ('null', 'string')
      or char_length(btrim(coalesce(item->>'plan_code', ''))) > 40
      or (
        coalesce(jsonb_typeof(item->'plan_id'), 'null') <> 'null'
        and (jsonb_typeof(item->'plan_id') <> 'number' or item->>'plan_id' !~ '^[1-9][0-9]*$')
      )
  ) then
    raise exception
      'Only a line without a Lot can name a Phase (up to 40 characters), a Building (up to 80) or a Plan'
      using errcode = '23514';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_lines) item
    where jsonb_typeof(item->'plan_id') = 'number'
      and not exists (
        select 1 from valtrim.plans plan
        where plan.id = (item->>'plan_id')::bigint and plan.job_id = p_job_id
      )
  ) then
    raise exception 'The Plan of a line without a Lot must be a Plan of the Job'
      using errcode = '23503';
  end if;

  select count(*), count(distinct (item->>'lot_id')::bigint)
  into v_lots, v_unique_lots$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the count of the Lots was not found';
  end if;
  v_after := v_step;

  -- 2. The columns: plan_id is the last one.
  v_step := replace(
    v_after,
    $old$    scope_of_work, amount, po_number, billing_event, billing_event_date, billing_phase_id
  )$old$,
    $new$    scope_of_work, amount, po_number, billing_event, billing_event_date, billing_phase_id, plan_id
  )$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the list of columns was not found';
  end if;
  v_after := v_step;

  -- A Lot line: no plan_id.
  v_step := replace(
    v_after,
    $old$    null::bigint
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
  join valtrim.lots lot on lot.id = (requested.item->>'lot_id')::bigint$old$,
    $new$    null::bigint,
    null::bigint
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
  join valtrim.lots lot on lot.id = (requested.item->>'lot_id')::bigint$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the Lot lines were not found';
  end if;
  v_after := v_step;

  -- 3. A line without a Lot: its Phase, Building and Plan.
  v_step := replace(
    v_after,
    $old$    null::bigint,
    requested.ord::integer,
    null::varchar,
    null::varchar,
    null::varchar,
    null::varchar,
    null::varchar,
    btrim(requested.item->>'location'),$old$,
    $new$    null::bigint,
    requested.ord::integer,
    nullif(btrim(coalesce(requested.item->>'phase_code', '')), '')::varchar,
    nullif(btrim(coalesce(requested.item->>'building', '')), '')::varchar,
    null::varchar,
    coalesce(place_plan.code, nullif(btrim(coalesce(requested.item->>'plan_code', '')), ''))::varchar,
    place_plan.name::varchar,
    btrim(requested.item->>'location'),$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the start of the lines without a Lot was not found';
  end if;
  v_after := v_step;

  v_step := replace(
    v_after,
    $old$      then (requested.item->>'billing_phase_id')::bigint
    end
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
  left join private.phase_event_dates(v_tied_phases) event
    on event.phase_id = (requested.item->>'billing_phase_id')::bigint
   and event.event_type = requested.item->>'billing_event'
  where jsonb_typeof(requested.item->'lot_id') is distinct from 'number';$old$,
    $new$      then (requested.item->>'billing_phase_id')::bigint
    end,
    place_plan.id
  from jsonb_array_elements(p_lines) with ordinality as requested(item, ord)
  left join private.phase_event_dates(v_tied_phases) event
    on event.phase_id = (requested.item->>'billing_phase_id')::bigint
   and event.event_type = requested.item->>'billing_event'
  left join valtrim.plans place_plan
    on place_plan.id = case
         when jsonb_typeof(requested.item->'plan_id') = 'number' then (requested.item->>'plan_id')::bigint
       end
   and place_plan.job_id = p_job_id
  where jsonb_typeof(requested.item->'lot_id') is distinct from 'number';$new$
  );
  if v_step = v_after then
    raise exception 'private.replace_change_order_lines: the end of the lines without a Lot was not found';
  end if;
  v_after := v_step;

  execute v_after;
end;
$migration$;

-- "Specific Plan Types": a Lot its own line without a Lot already names is not charged again ------------------------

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
