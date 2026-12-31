-- The Lot address is one line: "32311 STARFISH LANE, BONSALL, CA 92003". The user asked for one field,
-- by hand and in the database, instead of street / city / state / ZIP apart (20270107121000).
--
-- What changes:
--   lots.address                    one line, up to 300 characters; replaces address_street / _city /
--                                   _state / _postal_code (copied into it, then dropped)
--   spconnect_orders.address        the same for the address Hyphen sent
--   private.lot_address_line        joins Hyphen's parts: street, city, state ZIP
--   private.spconnect_link_order    writes the one line
--   valtrim.set_lot_address         now (p_lot_id, p_address); the five-argument version is dropped
--   valtrim.spconnect_order_list / spconnect_order   return the one line

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- --- One line ------------------------------------------------------------------------------------------

create or replace function private.lot_address_line(p_street text, p_city text, p_state text, p_postal_code text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(left(concat_ws(', ',
    nullif(btrim(p_street), ''),
    nullif(btrim(p_city), ''),
    nullif(btrim(concat_ws(' ', nullif(btrim(p_state), ''), nullif(btrim(p_postal_code), ''))), '')
  ), 300), '');
$$;

revoke all on function private.lot_address_line(text, text, text, text) from public, anon, authenticated;

alter table valtrim.lots add column address text;

update valtrim.lots
set address = private.lot_address_line(address_street, address_city, address_state, address_postal_code)
where address_source is not null;

alter table valtrim.lots
  drop constraint lots_address_source_matches_check,
  drop constraint lots_address_values_check,
  drop column address_street,
  drop column address_city,
  drop column address_state,
  drop column address_postal_code,
  add constraint lots_address_check
    check (address is null or (address = btrim(address) and address <> '' and char_length(address) <= 300)),
  add constraint lots_address_source_matches_check
    check ((address_source is null) = (address is null));

comment on column valtrim.lots.address is 'Street address of the house in one line. Filled by hand (MANUAL) or from a Hyphen order (HYPHEN).';

alter table valtrim.spconnect_orders add column address text;

update valtrim.spconnect_orders
set address = private.lot_address_line(address_street, address_city, address_state, address_postal_code);

-- The list returns the new column, so it goes before the old ones.
drop function valtrim.spconnect_order_list(text, integer);

alter table valtrim.spconnect_orders
  drop column address_street,
  drop column address_city,
  drop column address_state,
  drop column address_postal_code;

-- --- Link -----------------------------------------------------------------------------------------------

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
  if v_lot_id is not null and v_address is not null then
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

-- --- By hand: one line ----------------------------------------------------------------------------------

drop function valtrim.set_lot_address(bigint, text, text, text, text);

-- Admin and Scheduling (the Sequence Sheet roles). Empty = no address, and the next Hyphen order of
-- that Lot may fill it again.
create function valtrim.set_lot_address(p_lot_id bigint, p_address text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_address text := nullif(btrim(regexp_replace(coalesce(p_address, ''), '\s+', ' ', 'g')), '');
  v_result jsonb;
  r record;
begin
  if (select auth.uid()) is null or not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to change Lot addresses.' using errcode = '42501';
  end if;
  if not exists (select 1 from valtrim.lots lot where lot.id = p_lot_id) then
    raise exception 'That Lot does not exist.' using errcode = 'P0002';
  end if;
  if char_length(coalesce(v_address, '')) > 300 then
    raise exception 'The address is too long (300 characters at most).' using errcode = '23514';
  end if;

  update valtrim.lots lot
  set address = v_address,
      address_source = case when v_address is not null then 'MANUAL' end,
      address_hyphen_order_id = null,
      address_updated_at = case when v_address is not null then now() end
  where lot.id = p_lot_id;

  -- The Hyphen orders of this Lot: refill an emptied address, and refresh the "another address" review.
  for r in
    select o.environment, o.order_id
    from valtrim.spconnect_orders o
    where o.lot_id = p_lot_id
    order by o.last_message_at nulls first, o.order_id
  loop
    perform private.spconnect_link_order(r.environment, r.order_id);
  end loop;

  select jsonb_build_object(
    'id', lot.id,
    'address', lot.address,
    'address_source', lot.address_source,
    'address_updated_at', lot.address_updated_at
  ) into v_result
  from valtrim.lots lot where lot.id = p_lot_id;
  return v_result;
end;
$$;

revoke all on function valtrim.set_lot_address(bigint, text) from public, anon;
grant execute on function valtrim.set_lot_address(bigint, text) to authenticated;

-- --- The order list and the order -----------------------------------------------------------------------

create function valtrim.spconnect_order_list(p_environment text default 'PROD', p_limit integer default 1000)
returns table (
  order_id bigint,
  environment text,
  status text,
  has_original boolean,
  po_number text,
  order_type text,
  account_number text,
  hyphen_builder_name text,
  builder_id bigint,
  valtrim_builder_name text,
  subdivision text,
  lot text,
  plan text,
  task_name text,
  start_date date,
  end_date date,
  issue_date timestamp,
  order_total numeric,
  line_count integer,
  completed_at timestamp,
  cancelled_at timestamptz,
  needs_review boolean,
  review_reasons text[],
  message_count integer,
  pending_messages integer,
  first_message_at timestamptz,
  last_message_at timestamptz,
  link_status text,
  job_id bigint,
  job_code text,
  job_community text,
  lot_id bigint,
  lot_number text,
  address text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if not private.can_read_spconnect() then
    raise exception 'Only Admins can open Hyphen Orders.' using errcode = '42501';
  end if;

  return query
  select o.order_id, o.environment, o.status, o.has_original, o.po_number, o.order_type, o.account_number,
    o.hyphen_builder_name, account.builder_id, builder.name::text,
    o.subdivision, o.lot, o.plan, o.task_name, o.start_date, o.end_date, o.issue_date,
    o.order_total, o.line_count, o.completed_at, o.cancelled_at, o.needs_review, o.review_reasons,
    o.message_count,
    (select count(*)::integer from valtrim.spconnect_messages m
      where m.environment = o.environment and m.order_id = o.order_id and m.reviewed_at is null),
    o.first_message_at, o.last_message_at,
    o.link_status, o.job_id, job.code::text, job.community, o.lot_id, lot.lot_number::text,
    o.address
  from valtrim.spconnect_orders o
  left join valtrim.spconnect_builder_accounts account on account.account_number = o.account_number
  left join valtrim.builders builder on builder.id = account.builder_id
  left join valtrim.jobs job on job.id = o.job_id
  left join valtrim.lots lot on lot.id = o.lot_id
  where p_environment is null or o.environment = p_environment
  order by o.last_message_at desc nulls last, o.order_id desc
  limit greatest(1, least(coalesce(p_limit, 1000), 5000));
end;
$$;

revoke all on function valtrim.spconnect_order_list(text, integer) from public, anon;
grant execute on function valtrim.spconnect_order_list(text, integer) to authenticated;

create or replace function valtrim.spconnect_order(p_environment text, p_order_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not private.can_read_spconnect() then
    raise exception 'Only Admins can open Hyphen Orders.' using errcode = '42501';
  end if;

  select to_jsonb(o) - 'rebuilt_at'
    || jsonb_build_object(
      'builder_id', account.builder_id,
      'valtrim_builder_name', builder.name,
      'job_code', job.code,
      'job_community', job.community,
      'job_builder_id', job.builder_id,
      'subdivision_job_chosen', subdivision_job.updated_by is not null,
      'lot_number', lot.lot_number,
      'lot_phase_id', lot.phase_id,
      'lot_address', lot.address,
      'lot_address_source', lot.address_source,
      'lines', coalesce((
        select jsonb_agg(to_jsonb(l) - 'environment' - 'order_id' order by l.sort_order, l.line_num)
        from valtrim.spconnect_order_lines l
        where l.environment = o.environment and l.order_id = o.order_id
      ), '[]'::jsonb),
      'messages', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', m.id,
          'kind', m.kind,
          'purpose', m.purpose,
          'change_type', m.payload #>> '{header,changeType}',
          'change_order_sequence', m.change_order_sequence,
          'buyer_status', m.payload #>> '{header,buyerStatus}',
          'received_at', m.received_at,
          'reviewed_at', m.reviewed_at,
          'process_error', m.process_error
        ) order by m.id)
        from valtrim.spconnect_messages m
        where m.environment = o.environment and m.order_id = o.order_id
      ), '[]'::jsonb)
    )
  into v_result
  from valtrim.spconnect_orders o
  left join valtrim.spconnect_builder_accounts account on account.account_number = o.account_number
  left join valtrim.builders builder on builder.id = account.builder_id
  left join valtrim.jobs job on job.id = o.job_id
  left join valtrim.lots lot on lot.id = o.lot_id
  left join valtrim.spconnect_subdivision_jobs subdivision_job
    on subdivision_job.account_number = o.account_number and subdivision_job.subdivision = o.subdivision
  where o.environment = p_environment and o.order_id = p_order_id;

  if v_result is null then
    raise exception 'That Hyphen order does not exist.' using errcode = 'P0002';
  end if;
  return v_result;
end;
$$;

revoke all on function valtrim.spconnect_order(text, bigint) from public, anon;
grant execute on function valtrim.spconnect_order(text, bigint) to authenticated;

notify pgrst, 'reload schema';

commit;
