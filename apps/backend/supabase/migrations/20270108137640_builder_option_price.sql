-- The page Options asks which price stays when the builder pays another one. "The builder's" does here what a person does by
-- hand in Plan Pricing, with the very same functions: it becomes the price of the Option in its Plan, and the approved Lot
-- moves to it, so a Draft Package that bills it is calculated again, and one already invoiced keeps its amount and leaves
-- the difference pending to collect. The other Lots keep their price until somebody moves them, as always.
--
-- Scheduling approves Options, and does not edit prices by hand: valtrim.set_option_price and
-- valtrim.apply_phase_price_changes still ask for Admin or Project Management. What they do moves to private functions.

begin;

set local lock_timeout = '5s';

-- The price of an Option from today. Who may call it is asked by the functions that use it.
create function private.write_option_price(p_option_id bigint, p_price numeric, p_not_applicable boolean default false)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_current_id bigint;
  v_effective_from date;
  v_not_applicable boolean := coalesce(p_not_applicable, false);
  v_price numeric(14,2);
begin
  if v_not_applicable then
    v_price := 0;
  else
    if p_price is null
       or p_price < -999999999999.99
       or p_price > 999999999999.99
       or p_price <> round(p_price, 2) then
      raise exception 'Enter a valid Option price with up to two decimal places'
        using errcode = '23514';
    end if;
    v_price := p_price::numeric(14,2);
  end if;

  perform 1
  from valtrim.plan_options option
  join valtrim.plans plan on plan.id = option.plan_id
  join valtrim.jobs job on job.id = plan.job_id
  where option.id = p_option_id
    and option.is_active
    and plan.is_active
    and job.is_active
  for update of option;

  if not found then
    raise exception 'Select an active Option from an active Plan and Job'
      using errcode = '23503';
  end if;

  select price.id, price.effective_from
  into v_current_id, v_effective_from
  from valtrim.option_prices price
  where price.option_id = p_option_id
    and price.effective_to is null
  for update;

  if v_current_id is null then
    insert into valtrim.option_prices (
      option_id,
      price,
      is_not_applicable,
      effective_from,
      created_by
    )
    values (
      p_option_id,
      v_price,
      v_not_applicable,
      current_date,
      v_actor_id
    )
    returning id into v_current_id;
  elsif v_effective_from = current_date and exists (
    select 1 from valtrim.lot_options where option_price_id = v_current_id
    union all
    select 1 from valtrim.package_options where option_price_id = v_current_id
  ) then
    update valtrim.option_prices
    set effective_to = effective_from
    where id = v_current_id;

    insert into valtrim.option_prices (
      option_id,
      price,
      is_not_applicable,
      effective_from,
      created_by
    )
    values (
      p_option_id,
      v_price,
      v_not_applicable,
      current_date,
      v_actor_id
    )
    returning id into v_current_id;
  elsif v_effective_from = current_date then
    update valtrim.option_prices
    set price = v_price,
        is_not_applicable = v_not_applicable,
        created_by = v_actor_id,
        created_at = now()
    where id = v_current_id;
  elsif v_effective_from < current_date then
    update valtrim.option_prices
    set effective_to = current_date - 1
    where id = v_current_id;

    insert into valtrim.option_prices (
      option_id,
      price,
      is_not_applicable,
      effective_from,
      created_by
    )
    values (
      p_option_id,
      v_price,
      v_not_applicable,
      current_date,
      v_actor_id
    )
    returning id into v_current_id;
  else
    raise exception 'A future Option price must be resolved before setting today''s price'
      using errcode = '23514';
  end if;

  return v_current_id;
end;
$$;

create or replace function valtrim.set_option_price(p_option_id bigint, p_price numeric, p_not_applicable boolean default false)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to change Option prices'
      using errcode = '42501';
  end if;
  return private.write_option_price(p_option_id, p_price, p_not_applicable);
end;
$$;

-- Moves Lots and Options to the price of today. Who may call it is asked by the functions that use it.
create function private.move_to_todays_prices(
  p_job_id bigint, p_lot_ids bigint[], p_options jsonb, p_reason text, p_remove_documents boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_lot_ids bigint[];
  v_options jsonb := coalesce(p_options, '[]'::jsonb);
  v_recalculation_id bigint;
  v_lot_count integer := 0;
  v_option_count integer := 0;
  v_moved_lot_ids bigint[] := '{}'::bigint[];
  v_moved_option_lot_ids bigint[] := '{}'::bigint[];
  v_moved_option_ids bigint[] := '{}'::bigint[];
  v_package_ids bigint[];
  v_draft_ids bigint[];
  v_issued_ids bigint[];
  v_package_id bigint;
  v_package jsonb;
  v_packages jsonb := '[]'::jsonb;
  v_differences jsonb := '[]'::jsonb;
  v_paths jsonb := '[]'::jsonb;
  v_row record;
begin
  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'Enter the reason for this price change (3 to 500 characters)'
      using errcode = '23514';
  end if;
  if jsonb_typeof(v_options) <> 'array'
     or exists (
       select 1
       from jsonb_array_elements(v_options) item
       where jsonb_typeof(item) <> 'object'
          or jsonb_typeof(item -> 'lot_id') is distinct from 'number'
          or jsonb_typeof(item -> 'option_id') is distinct from 'number'
     ) then
    raise exception 'Every Option selection needs a Lot and an Option'
      using errcode = '23514';
  end if;

  v_lot_ids := array(
    select distinct selected.lot_id
    from unnest(coalesce(p_lot_ids, '{}'::bigint[])) as selected(lot_id)
    where selected.lot_id is not null
  );
  v_options := coalesce((
    select jsonb_agg(distinct jsonb_build_object(
      'lot_id', (item ->> 'lot_id')::bigint,
      'option_id', (item ->> 'option_id')::bigint
    ))
    from jsonb_array_elements(v_options) item
  ), '[]'::jsonb);

  if cardinality(v_lot_ids) + jsonb_array_length(v_options) = 0 then
    raise exception 'Select at least one Phase price to update'
      using errcode = '23514';
  end if;
  if cardinality(v_lot_ids) + jsonb_array_length(v_options) > 5000 then
    raise exception 'Select 5000 prices or fewer at a time'
      using errcode = '23514';
  end if;

  -- Package creation and corrections lock the Job first; so does this.
  perform 1 from valtrim.jobs job where job.id = p_job_id and job.is_active for update;
  if not found then
    raise exception 'Select an active Job' using errcode = '23503';
  end if;

  insert into valtrim.phase_price_recalculations (job_id, reason, created_by)
  values (p_job_id, v_reason, v_actor_id)
  returning id into v_recalculation_id;

  for v_row in
    select
      lot.id as lot_id,
      phase.id as phase_id,
      phase.code as phase_code,
      phase.building,
      lot.lot_number,
      lot.plan_id,
      plan.code as plan_code,
      lot.plan_price_id as previous_id,
      open_price.id as new_id,
      pinned.base_price as previous_base,
      pinned.hardware_price as previous_hardware,
      open_price.base_price as new_base,
      open_price.hardware_price as new_hardware
    from unnest(v_lot_ids) as requested(lot_id)
    join valtrim.lots lot on lot.id = requested.lot_id
    join valtrim.phases phase
      on phase.id = lot.phase_id and phase.job_id = p_job_id and phase.is_active
    join valtrim.plans plan on plan.id = lot.plan_id
    join valtrim.plan_prices open_price
      on open_price.plan_id = lot.plan_id and open_price.effective_to is null
    left join valtrim.plan_prices pinned on pinned.id = lot.plan_price_id
    where (pinned.base_price, pinned.hardware_price)
        is distinct from (open_price.base_price, open_price.hardware_price)
    order by lot.id
    for update of lot
  loop
    update valtrim.lots
    set plan_price_id = v_row.new_id
    where id = v_row.lot_id;

    insert into valtrim.phase_price_recalculation_lines (
      recalculation_id, lot_id, phase_id, phase_code, building, lot_number,
      plan_id, plan_code, previous_plan_price_id, new_plan_price_id,
      previous_amount, new_amount, previous_hardware_amount, new_hardware_amount
    ) values (
      v_recalculation_id, v_row.lot_id, v_row.phase_id, v_row.phase_code,
      v_row.building, v_row.lot_number, v_row.plan_id, v_row.plan_code,
      v_row.previous_id, v_row.new_id,
      v_row.previous_base, v_row.new_base,
      v_row.previous_hardware, v_row.new_hardware
    );
    v_moved_lot_ids := v_moved_lot_ids || v_row.lot_id;
    v_lot_count := v_lot_count + 1;
  end loop;

  for v_row in
    select
      selected.lot_id,
      selected.option_id,
      selected.option_price_id as previous_id,
      open_price.id as new_id,
      phase.id as phase_id,
      phase.code as phase_code,
      phase.building,
      lot.lot_number,
      lot.plan_id,
      plan.code as plan_code,
      option.code as option_code,
      pinned.price as previous_price,
      open_price.price as new_price
    from jsonb_to_recordset(v_options) as requested(lot_id bigint, option_id bigint)
    join valtrim.lot_options selected
      on selected.lot_id = requested.lot_id and selected.option_id = requested.option_id
    join valtrim.lots lot on lot.id = selected.lot_id
    join valtrim.phases phase
      on phase.id = lot.phase_id and phase.job_id = p_job_id and phase.is_active
    join valtrim.plans plan on plan.id = lot.plan_id
    join valtrim.plan_options option on option.id = selected.option_id
    join valtrim.option_prices open_price
      on open_price.option_id = selected.option_id and open_price.effective_to is null
    left join valtrim.option_prices pinned on pinned.id = selected.option_price_id
    where (pinned.price, pinned.is_not_applicable)
        is distinct from (open_price.price, open_price.is_not_applicable)
    order by selected.lot_id, selected.option_id
    for update of selected
  loop
    update valtrim.lot_options
    set option_price_id = v_row.new_id
    where lot_id = v_row.lot_id and option_id = v_row.option_id;

    insert into valtrim.phase_price_recalculation_lines (
      recalculation_id, lot_id, phase_id, phase_code, building, lot_number,
      plan_id, plan_code, option_id, option_code,
      previous_option_price_id, new_option_price_id, previous_amount, new_amount
    ) values (
      v_recalculation_id, v_row.lot_id, v_row.phase_id, v_row.phase_code,
      v_row.building, v_row.lot_number, v_row.plan_id, v_row.plan_code,
      v_row.option_id, v_row.option_code,
      v_row.previous_id, v_row.new_id, v_row.previous_price, v_row.new_price
    );
    v_moved_option_lot_ids := v_moved_option_lot_ids || v_row.lot_id;
    v_moved_option_ids := v_moved_option_ids || v_row.option_id;
    v_option_count := v_option_count + 1;
  end loop;

  -- Anything asked for that could not move means the list on screen is out of date
  -- (a price changed meanwhile): change nothing.
  if v_lot_count <> cardinality(v_lot_ids)
     or v_option_count <> jsonb_array_length(v_options) then
    raise exception 'Prices or Packages changed since this list was loaded. Reload it and try again'
      using errcode = '40001';
  end if;

  v_package_ids := array(
    select distinct affected.package_id
    from (
      select line.package_id
      from valtrim.package_draws line
      where line.lot_id = any (v_moved_lot_ids)
      union
      select line.package_id
      from valtrim.package_hardware_lines line
      where line.lot_id = any (v_moved_lot_ids)
      union
      select line.package_id
      from valtrim.package_utility_lines line
      where line.lot_id = any (v_moved_lot_ids)
      union
      select billed.package_id
      from valtrim.package_options billed
      join unnest(v_moved_option_lot_ids, v_moved_option_ids)
        as moved(lot_id, option_id)
        on moved.lot_id = billed.lot_id and moved.option_id = billed.option_id
    ) affected
    order by affected.package_id
  );
  v_draft_ids := array(
    select affected.package_id
    from unnest(v_package_ids) as affected(package_id)
    where private.draw_package_can_be_recalculated(affected.package_id)
    order by affected.package_id
  );
  v_issued_ids := array(
    select affected.package_id
    from unnest(v_package_ids) as affected(package_id)
    where not private.draw_package_can_be_recalculated(affected.package_id)
    order by affected.package_id
  );

  -- Draft Packages are calculated again with the new prices.
  foreach v_package_id in array v_draft_ids
  loop
    v_package := private.recalculate_draft_package(
      v_package_id, v_reason, coalesce(p_remove_documents, false)
    );

    insert into valtrim.phase_price_recalculation_packages (
      recalculation_id, package_id, package_number,
      gross_before, gross_after, net_before, net_after, documents_removed
    ) values (
      v_recalculation_id, v_package_id, v_package ->> 'package_number',
      (v_package ->> 'gross_before')::numeric, (v_package ->> 'gross_after')::numeric,
      (v_package ->> 'net_before')::numeric, (v_package ->> 'net_after')::numeric,
      (v_package ->> 'documents_removed')::integer
    );

    v_packages := v_packages || jsonb_build_array(
      v_package - 'removed_storage_paths'
    );
    v_paths := v_paths || (v_package -> 'removed_storage_paths');
  end loop;

  -- A Draft Package now bills the new price: nothing is owed on it any more.
  delete from valtrim.package_price_differences
  where package_id = any (v_draft_ids) and status = 'PENDING';

  -- Packages that cannot change keep their amount; the difference is recorded.
  v_differences := private.record_package_price_differences(
    v_recalculation_id, v_issued_ids
  );

  update valtrim.phase_price_recalculations
  set lot_count = v_lot_count,
      option_count = v_option_count
  where id = v_recalculation_id;

  return jsonb_build_object(
    'recalculation_id', v_recalculation_id,
    'lots', v_lot_count,
    'options', v_option_count,
    'packages', v_packages,
    'differences', v_differences,
    'removed_storage_paths', v_paths
  );
end;
$$;

create or replace function valtrim.apply_phase_price_changes(
  p_job_id bigint, p_lot_ids bigint[], p_options jsonb, p_reason text, p_remove_documents boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'You do not have permission to update Phase prices'
      using errcode = '42501';
  end if;
  return private.move_to_todays_prices(p_job_id, p_lot_ids, p_options, p_reason, p_remove_documents);
end;
$$;

-- p_items: [{ lot_id, option_id, price, from }] of one Job. `from` is the price the person saw; without it, any. All or none.
-- Answers { packages, differences, kept }: the Drafts calculated again, what is pending to collect, and the Lots that keep
-- their price because a Draft of theirs has a generated Release or Payment Schedule, which a person has to agree to remove.
create function valtrim.use_builder_option_price(p_items jsonb, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job_id bigint;
  v_jobs integer;
  v_item record;
  v_row record;
  v_move jsonb := '[]';
  v_kept jsonb := '[]';
  v_result jsonb := '{}';
begin
  perform private.require_option_reviewer();
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Choose at least one Option.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Choose between 1 and 500 Options.' using errcode = '23514';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 3 and 500 then
    raise exception 'Enter the reason for this price change (3 to 500 characters).' using errcode = '23514';
  end if;

  select count(distinct lot.job_id), min(lot.job_id) into v_jobs, v_job_id
  from jsonb_to_recordset(p_items) as item(lot_id bigint) join valtrim.lots lot on lot.id = item.lot_id;
  if v_jobs <> 1 then
    raise exception 'Change the prices of one Job at a time.' using errcode = '22023';
  end if;
  -- Package creation and corrections lock the Job first; so does this.
  perform 1 from valtrim.jobs job where job.id = v_job_id and job.is_active for update;
  if not found then
    raise exception 'Select an active Job.' using errcode = '23503';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_items) as item(option_id bigint, price numeric) group by item.option_id having count(distinct item.price) > 1
  ) then
    raise exception 'The same Option of a Plan comes with two prices. Approve one Lot first.' using errcode = '23514';
  end if;

  for v_item in select * from jsonb_to_recordset(p_items) as item(lot_id bigint, option_id bigint, price numeric, "from" numeric)
  loop
    select pinned.price as pinned_price, open_price.id as open_id, open_price.price as open_price,
      open_price.is_not_applicable as open_na, lot.lot_number, option.code as option_code
    into v_row
    from valtrim.lot_options selected
    join valtrim.lots lot on lot.id = selected.lot_id
    join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
    join valtrim.plan_options option on option.id = selected.option_id
    left join valtrim.option_prices pinned on pinned.id = selected.option_price_id
    left join valtrim.option_prices open_price on open_price.option_id = selected.option_id and open_price.effective_to is null
    where selected.lot_id = v_item.lot_id and selected.option_id = v_item.option_id;
    if not found then
      raise exception 'The Lot does not have this Option any more. Refresh the page.' using errcode = '40001';
    end if;
    if v_item."from" is not null and coalesce(v_row.pinned_price, v_row.open_price) is distinct from v_item."from" then
      raise exception 'The price of % on Lot % changed meanwhile. Refresh the page.', v_row.option_code, v_row.lot_number using errcode = '40001';
    end if;
    if v_row.open_id is null or v_row.open_na or v_row.open_price is distinct from v_item.price then
      perform private.write_option_price(v_item.option_id, v_item.price, false);
    end if;

    if exists (
      select 1 from jsonb_array_elements(private.lot_option_billing_packages(v_item.lot_id, v_item.option_id)) package
      where (package ->> 'recalculable')::boolean and (package ->> 'has_documents')::boolean
    ) then
      v_kept := v_kept || jsonb_build_object('lot_id', v_item.lot_id, 'option_id', v_item.option_id);
    elsif v_row.pinned_price is distinct from v_item.price then
      v_move := v_move || jsonb_build_object('lot_id', v_item.lot_id, 'option_id', v_item.option_id);
    end if;
  end loop;

  if v_move <> '[]' then
    v_result := private.move_to_todays_prices(v_job_id, '{}', v_move, p_reason, false);
  end if;
  return jsonb_build_object(
    'packages', coalesce(v_result -> 'packages', '[]'), 'differences', coalesce(v_result -> 'differences', '[]'), 'kept', v_kept
  );
end;
$$;

revoke all on function private.write_option_price(bigint, numeric, boolean),
  private.move_to_todays_prices(bigint, bigint[], jsonb, text, boolean) from public, anon, authenticated;
revoke all on function valtrim.use_builder_option_price(jsonb, text) from public, anon;
grant execute on function valtrim.use_builder_option_price(jsonb, text) to authenticated;

notify pgrst, 'reload schema';

commit;
