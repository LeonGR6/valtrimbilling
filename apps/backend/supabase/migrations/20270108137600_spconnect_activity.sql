-- Hyphen activity: everything the builders sent, in one place and next to its Lot.
--
-- 1. An order that was sent before the connection only leaves its Goods Receipt, which names no community and no Lot.
--    It does say where the house is, so it is tied to the Lot that has that address. Nothing is written on the Lot.
-- 2. spconnect_sheet_relink also looks again for those: a Lot gets its address later.
-- 3. spconnect_activity: what each message said, line by line, in the order it came. The page puts it together: Options
--    added, cancelled or changed, new dates, receipts. No homeowner. Admins only, like the rest of Hyphen Orders.
-- 4. spconnect_messages_approve: marks many messages at once as approved. What each one changes (a Lot, an Extra / CO, a
--    date) is saved before, with its own function.

begin;

create or replace function private.spconnect_link_order(p_environment text, p_order_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_address_differs constant text := 'The Lot has another address in Valtrim';
  v_order valtrim.spconnect_orders%rowtype;
  v_job jsonb;
  v_street text;
  v_city text;
  v_state text;
  v_postal text;
  v_address text;
  v_map valtrim.spconnect_subdivision_jobs%rowtype;
  v_job_id bigint;
  v_lot_ids bigint[];
  v_lot_id bigint;
  v_status text;
  v_lot valtrim.lots%rowtype;
  v_differs boolean := false;
  v_from_receipt boolean := false;
  v_reasons text[];
begin
  select * into v_order
  from valtrim.spconnect_orders o
  where o.environment = p_environment and o.order_id = p_order_id;
  if not found then
    return;
  end if;

  -- The address of the house, from the latest Order or Change Order that has one.
  select m.payload #> '{header,job}' into v_job
  from valtrim.spconnect_messages m
  where m.environment = p_environment and m.order_id = p_order_id
    and m.kind in ('ORDER', 'CHANGE_ORDER')
    and nullif(btrim(m.payload #>> '{header,job,street}'), '') is not null
  order by m.id desc
  limit 1;

  -- An order that never came leaves only its Goods Receipt, which says where the house is and nothing else.
  if v_job is null and not v_order.has_original then
    select m.payload #> '{header,shippingInformation,address}' into v_job
    from valtrim.spconnect_messages m
    where m.environment = p_environment and m.order_id = p_order_id and m.kind = 'GOODS_RECEIPT'
      and nullif(btrim(m.payload #>> '{header,shippingInformation,address,street}'), '') is not null
    order by m.id desc
    limit 1;
    v_from_receipt := v_job is not null;
  end if;

  v_street := left(nullif(btrim(regexp_replace(coalesce(v_job ->> 'street', ''), '\s+', ' ', 'g')), ''), 200);
  v_city := left(nullif(btrim(regexp_replace(coalesce(v_job ->> 'city', ''), '\s+', ' ', 'g')), ''), 100);
  v_state := upper(btrim(coalesce(v_job ->> 'stateCode', '')));
  v_state := case
    when v_state ~ '^US[A-Z]{2}$' then substr(v_state, 3)
    when v_state ~ '^[A-Z]{2}$' then v_state
    else null
  end;
  -- '**N/A**' and other placeholders are not a postal code.
  v_postal := btrim(coalesce(v_job ->> 'postalCode', ''));
  v_postal := case when v_postal ~ '^[0-9][0-9 -]{2,18}[0-9]$' then v_postal else null end;
  v_address := private.lot_address_line(v_street, v_city, v_state, v_postal);

  -- Job: by the subdivision of the order's account.
  if v_order.account_number is null or nullif(btrim(v_order.subdivision), '') is null then
    v_status := 'NO_DATA';
    if v_from_receipt and v_street is not null then
      -- The house by its address: street and city, and only when one Lot alone has it.
      select array_agg(lot.id order by lot.id) into v_lot_ids
      from valtrim.lots lot
      join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
      join valtrim.jobs job on job.id = lot.job_id and job.is_active
      where lot.address is not null
        and (private.spconnect_words(lot.address) = private.spconnect_words(v_street)
          or (v_city is not null and starts_with(private.spconnect_words(lot.address), private.spconnect_words(v_street || ' ' || v_city))));
      if cardinality(v_lot_ids) = 1 then
        v_status := 'LINKED';
        v_lot_id := v_lot_ids[1];
        select lot.job_id into v_job_id from valtrim.lots lot where lot.id = v_lot_id;
      end if;
    end if;
  else
    select * into v_map
    from valtrim.spconnect_subdivision_jobs s
    where s.account_number = v_order.account_number and s.subdivision = v_order.subdivision;

    if not found then
      insert into valtrim.spconnect_subdivision_jobs (account_number, subdivision, job_id)
      values (v_order.account_number, v_order.subdivision,
        private.spconnect_guess_job(v_order.account_number, v_order.subdivision))
      on conflict (account_number, subdivision) do nothing;
      select * into v_map
      from valtrim.spconnect_subdivision_jobs s
      where s.account_number = v_order.account_number and s.subdivision = v_order.subdivision;
    elsif v_map.job_id is null and v_map.updated_by is null then
      -- Guessed before the Job existed (or before the account had a Builder): guess again.
      update valtrim.spconnect_subdivision_jobs s
      set job_id = private.spconnect_guess_job(v_order.account_number, v_order.subdivision),
          updated_at = now()
      where s.account_number = v_order.account_number and s.subdivision = v_order.subdivision
      returning * into v_map;
    end if;

    v_job_id := v_map.job_id;

    if v_job_id is null then
      v_status := 'NO_JOB';
    elsif private.spconnect_lot_key(v_order.lot) is null then
      v_status := 'NO_LOT';
    else
      select array_agg(lot.id order by lot.id) into v_lot_ids
      from valtrim.lots lot
      join valtrim.phases phase on phase.id = lot.phase_id and phase.is_active
      where lot.job_id = v_job_id
        and not coalesce(lot.is_utility_building, false)
        and private.spconnect_lot_key(lot.lot_number) = private.spconnect_lot_key(v_order.lot);

      if coalesce(cardinality(v_lot_ids), 0) = 1 then
        v_status := 'LINKED';
        v_lot_id := v_lot_ids[1];
      elsif coalesce(cardinality(v_lot_ids), 0) = 0 then
        v_status := 'NO_LOT';
      else
        v_status := 'SEVERAL_LOTS';
      end if;
    end if;
  end if;

  -- Fill the Lot address. A MANUAL address stays; when Hyphen sends another one, the order is reviewed.
  -- The address of a receipt only finds the Lot: it never writes one.
  if v_lot_id is not null and v_address is not null and not v_from_receipt then
    select * into v_lot from valtrim.lots lot where lot.id = v_lot_id for update;

    if v_lot.address_source is null or v_lot.address_source = 'HYPHEN' then
      update valtrim.lots lot
      set address = v_address,
          address_source = 'HYPHEN',
          address_hyphen_order_id = p_order_id,
          address_updated_at = now()
      where lot.id = v_lot_id
        and (lot.address, lot.address_source) is distinct from (v_address, 'HYPHEN');
    else
      v_differs := private.spconnect_words(v_lot.address) <> private.spconnect_words(v_address);
    end if;
  end if;

  v_reasons := array_remove(coalesce(v_order.review_reasons, '{}'::text[]), c_address_differs);
  if v_differs then
    v_reasons := array_append(v_reasons, c_address_differs);
  end if;

  update valtrim.spconnect_orders o
  set job_id = v_job_id,
      lot_id = v_lot_id,
      link_status = v_status,
      address = v_address,
      review_reasons = v_reasons,
      needs_review = cardinality(v_reasons) > 0
  where o.environment = p_environment and o.order_id = p_order_id;
end;
$$;

revoke all on function private.spconnect_link_order(text, bigint) from public, anon, authenticated;

create or replace function valtrim.spconnect_sheet_relink(p_job_id bigint default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  r record;
begin
  if not private.can_use_spconnect_sheets() then
    raise exception 'Only Admins and Scheduling can tie Hyphen orders to the Sequence Sheets.' using errcode = '42501';
  end if;

  for r in
    select o.environment, o.order_id
    from valtrim.spconnect_orders o
    where (p_job_id is not null and o.job_id = p_job_id)
       or (p_job_id is null and o.lot_id is null and o.status <> 'CANCELLED')
    order by o.last_message_at nulls first, o.order_id
  loop
    perform private.spconnect_link_order(r.environment, r.order_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function valtrim.spconnect_sheet_relink(bigint) from public, anon;
grant execute on function valtrim.spconnect_sheet_relink(bigint) to authenticated;

create or replace function valtrim.spconnect_activity(p_environment text default 'PROD')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_read_spconnect() then
    raise exception 'Only Admins can open Hyphen Orders.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'messages', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', m.id,
        'order_id', m.order_id,
        'kind', m.kind,
        'cancellation', lower(coalesce(m.purpose, '')) = 'cancellation',
        'change_type', m.payload #>> '{header,changeType}',
        'received_at', m.received_at,
        'approved_at', m.reviewed_at,
        'approved_by', approver.name,
        'start_date', private.spconnect_date(m.payload #>> '{header,startDate}'),
        'end_date', private.spconnect_date(m.payload #>> '{header,endDate}'),
        'lines', (
          select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
            'line_num', nullif(btrim(coalesce(line.item ->> 'builderLineItemNum', line.item ->> 'builderLineItemNumber')), ''),
            'description', nullif(btrim(line.item ->> 'itemDescription'), ''),
            'quantity', private.spconnect_number(line.item #> '{builderTotalQuantity,quantityOrdered}'),
            'total', private.spconnect_number(line.item -> 'total'),
            'item_options', case when jsonb_typeof(line.item -> 'itemOptions') = 'array' then line.item -> 'itemOptions' end,
            'quantities', case when jsonb_typeof(line.item -> 'quantities') = 'object' then line.item -> 'quantities' end
          )) order by line.position), '[]'::jsonb)
          from (
            select e.ordinality as position,
              case when jsonb_typeof(e.value -> 'originalItemDetailWithChanges') = 'object'
                then e.value -> 'originalItemDetailWithChanges' else e.value end as item
            from jsonb_array_elements(
              case when jsonb_typeof(m.payload -> 'items') = 'array' then m.payload -> 'items' else '[]'::jsonb end
            ) with ordinality as e (value, ordinality)
            where jsonb_typeof(e.value) = 'object'
          ) line
        )
      ) order by m.id), '[]'::jsonb)
      from valtrim.spconnect_messages m
      left join valtrim.app_users approver on approver.id = m.reviewed_by
      where m.environment = p_environment
    ),
    -- The Options already on a Package that was not cancelled, of the Lots Hyphen writes about.
    'billed', (
      select coalesce(jsonb_agg(distinct jsonb_build_object(
        'lot_id', billed.lot_id, 'code', upper(billed.option_code),
        'package_id', package.id, 'number', package.package_number, 'phase_id', billed.phase_id
      )), '[]'::jsonb)
      from valtrim.package_options billed
      join valtrim.draw_packages package on package.id = billed.package_id and package.voided_at is null
      where billed.lot_id in (select o.lot_id from valtrim.spconnect_orders o where o.environment = p_environment)
    )
  );
end;
$$;

revoke all on function valtrim.spconnect_activity(text) from public, anon;
grant execute on function valtrim.spconnect_activity(text) to authenticated;

create or replace function valtrim.spconnect_messages_approve(p_ids bigint[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if not private.can_read_spconnect() then
    raise exception 'Only Admins can approve Hyphen Orders.' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_ids), 0) not between 1 and 2000 then
    raise exception 'Choose between 1 and 2000 messages.' using errcode = '23514';
  end if;

  -- One already approved keeps who did it first.
  update valtrim.spconnect_messages m
  set reviewed_at = now(), reviewed_by = (select auth.uid())
  where m.id = any (p_ids) and m.reviewed_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function valtrim.spconnect_messages_approve(bigint[]) from public, anon;
grant execute on function valtrim.spconnect_messages_approve(bigint[]) to authenticated;

notify pgrst, 'reload schema';

commit;
