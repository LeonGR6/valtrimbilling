-- The street address of each Lot (one house), filled by hand or from the Hyphen orders.
--
-- Hyphen sends the address of the house in every Order (header.job.street / city / stateCode /
-- postalCode, the same as shippingInformation.address). A Valtrim Job is a whole community with many
-- Lots, so the address belongs to the Lot, not to the Job.
--
-- What changes:
--   lots.address_street / _city / _state / _postal_code   optional; null until someone or Hyphen fills it
--   lots.address_source                                    MANUAL or HYPHEN. Hyphen never overwrites MANUAL
--   lots.address_hyphen_order_id / address_updated_at      which Hyphen order wrote it, and when
--   valtrim.spconnect_subdivision_jobs                     Hyphen subdivision ("2039DP - Driftwood at Ocean
--                                                          Breeze") -> Valtrim Job (DRIFTWOOD). Guessed by the
--                                                          community name; an Admin can change it
--   spconnect_orders.job_id / lot_id / link_status /
--     address_*                                            the Job and Lot each order belongs to, and the
--                                                          address Hyphen sent
--   private.spconnect_link_order                           links an order and fills the Lot address. Runs after
--                                                          every order rebuild
--   valtrim.set_lot_address                                Admin / Scheduling write the address by hand
--   valtrim.spconnect_subdivision_job_set                  Admin changes the Job of a subdivision
--   valtrim.spconnect_orders_relink                        Admin links every order again (after new Lots)
--   valtrim.spconnect_order_list / spconnect_order         return the Job, the Lot and the address

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- --- Lot columns ---------------------------------------------------------------------------------------

alter table valtrim.lots
  add column address_street text,
  add column address_city text,
  add column address_state text,
  add column address_postal_code text,
  add column address_source text,
  add column address_hyphen_order_id bigint,
  add column address_updated_at timestamptz,
  add constraint lots_address_source_check
    check (address_source is null or address_source in ('MANUAL', 'HYPHEN')),
  add constraint lots_address_values_check
    check (
      (address_street is null or (address_street = btrim(address_street) and address_street <> '' and char_length(address_street) <= 200))
      and (address_city is null or (address_city = btrim(address_city) and address_city <> '' and char_length(address_city) <= 100))
      and (address_state is null or (address_state = btrim(address_state) and address_state <> '' and char_length(address_state) <= 40))
      and (address_postal_code is null or (address_postal_code = btrim(address_postal_code) and address_postal_code <> '' and char_length(address_postal_code) <= 20))
    ),
  add constraint lots_address_source_matches_check
    check ((address_source is null) = (coalesce(address_street, address_city, address_state, address_postal_code) is null));

comment on column valtrim.lots.address_street is 'Street address of the house. Filled by hand (MANUAL) or from a Hyphen order (HYPHEN).';
comment on column valtrim.lots.address_source is 'MANUAL or HYPHEN. Hyphen never overwrites a MANUAL address.';

-- --- Hyphen subdivision -> Valtrim Job -----------------------------------------------------------------

create table valtrim.spconnect_subdivision_jobs (
  account_number text not null,
  subdivision text not null,
  job_id bigint references valtrim.jobs (id) on delete set null,
  -- null = guessed by the community name; set = an Admin chose it, never guessed again.
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (account_number, subdivision)
);

alter table valtrim.spconnect_subdivision_jobs enable row level security;
revoke all on table valtrim.spconnect_subdivision_jobs from public, anon, authenticated;

-- --- Order columns -------------------------------------------------------------------------------------

alter table valtrim.spconnect_orders
  add column job_id bigint references valtrim.jobs (id) on delete set null,
  add column lot_id bigint references valtrim.lots (id) on delete set null,
  add column link_status text,
  add column address_street text,
  add column address_city text,
  add column address_state text,
  add column address_postal_code text,
  add constraint spconnect_orders_link_status_check
    check (link_status is null or link_status in ('LINKED', 'NO_DATA', 'NO_JOB', 'NO_LOT', 'SEVERAL_LOTS'));

-- --- Helpers -------------------------------------------------------------------------------------------

-- ' DRIFTWOOD AT OCEAN BREEZE ': upper case words between spaces, to look for a whole word.
create or replace function private.spconnect_words(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select ' ' || btrim(regexp_replace(upper(coalesce(p_value, '')), '[^A-Z0-9]+', ' ', 'g')) || ' ';
$$;

-- '0078' -> '78', '12.1' stays, 'A' stays.
create or replace function private.spconnect_lot_key(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(regexp_replace(upper(btrim(coalesce(p_value, ''))), '^0+(?=[0-9])', ''), '');
$$;

-- The only active Job of the account's Builder whose community is a whole word of the subdivision.
create or replace function private.spconnect_guess_job(p_account_number text, p_subdivision text)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select case when count(*) = 1 then min(job.id) end
  from valtrim.spconnect_builder_accounts account
  join valtrim.jobs job on job.builder_id = account.builder_id and job.is_active
  where account.account_number = p_account_number
    and btrim(job.community) <> ''
    and position(private.spconnect_words(job.community) in private.spconnect_words(p_subdivision)) > 0;
$$;

revoke all on function private.spconnect_words(text) from public, anon, authenticated;
revoke all on function private.spconnect_lot_key(text) from public, anon, authenticated;
revoke all on function private.spconnect_guess_job(text, text) from public, anon, authenticated;

-- --- Link one order to its Job and Lot, and fill the Lot address --------------------------------------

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
  if v_lot_id is not null and v_street is not null then
    select * into v_lot from valtrim.lots lot where lot.id = v_lot_id for update;

    if v_lot.address_source is null or v_lot.address_source = 'HYPHEN' then
      update valtrim.lots lot
      set address_street = v_street,
          address_city = v_city,
          address_state = v_state,
          address_postal_code = v_postal,
          address_source = 'HYPHEN',
          address_hyphen_order_id = p_order_id,
          address_updated_at = now()
      where lot.id = v_lot_id
        and (lot.address_street, lot.address_city, lot.address_state, lot.address_postal_code, lot.address_source)
          is distinct from (v_street, v_city, v_state, v_postal, 'HYPHEN');
    else
      v_differs := private.spconnect_words(v_lot.address_street) <> private.spconnect_words(v_street);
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
      address_street = v_street,
      address_city = v_city,
      address_state = v_state,
      address_postal_code = v_postal,
      review_reasons = v_reasons,
      needs_review = cardinality(v_reasons) > 0
  where o.environment = p_environment and o.order_id = p_order_id;
end;
$$;

revoke all on function private.spconnect_link_order(text, bigint) from public, anon, authenticated;

-- Every new message: rebuild the order, then link it. Never fails the insert.
create or replace function private.spconnect_messages_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.spconnect_rebuild_order(new.environment, new.order_id);
    update valtrim.spconnect_messages set processed_at = now(), process_error = null where id = new.id;
  exception when others then
    update valtrim.spconnect_messages
    set process_error = left('Order rebuild failed: ' || sqlerrm, 500)
    where id = new.id;
    return null;
  end;

  begin
    perform private.spconnect_link_order(new.environment, new.order_id);
  exception when others then
    update valtrim.spconnect_messages
    set process_error = left('Lot link failed: ' || sqlerrm, 500)
    where id = new.id;
  end;
  return null;
end;
$$;

revoke all on function private.spconnect_messages_after_insert() from public, anon, authenticated;

-- --- Admin / Scheduling RPCs ---------------------------------------------------------------------------

-- Admin and Scheduling (the Sequence Sheet roles) write a Lot address by hand. All empty = no address,
-- and the next Hyphen order of that Lot may fill it again.
create or replace function valtrim.set_lot_address(
  p_lot_id bigint,
  p_street text,
  p_city text,
  p_state text,
  p_postal_code text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_street text := nullif(btrim(regexp_replace(coalesce(p_street, ''), '\s+', ' ', 'g')), '');
  v_city text := nullif(btrim(regexp_replace(coalesce(p_city, ''), '\s+', ' ', 'g')), '');
  v_state text := nullif(upper(btrim(coalesce(p_state, ''))), '');
  v_postal text := nullif(btrim(coalesce(p_postal_code, '')), '');
  v_has_address boolean;
  v_result jsonb;
  r record;
begin
  if (select auth.uid()) is null or not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'You do not have permission to change Lot addresses.' using errcode = '42501';
  end if;
  if not exists (select 1 from valtrim.lots lot where lot.id = p_lot_id) then
    raise exception 'That Lot does not exist.' using errcode = 'P0002';
  end if;

  v_has_address := coalesce(v_street, v_city, v_state, v_postal) is not null;
  if v_has_address and v_street is null then
    raise exception 'Enter the street address.' using errcode = '23514';
  end if;
  if char_length(coalesce(v_street, '')) > 200 or char_length(coalesce(v_city, '')) > 100
     or char_length(coalesce(v_state, '')) > 40 or char_length(coalesce(v_postal, '')) > 20 then
    raise exception 'The address is too long.' using errcode = '23514';
  end if;

  update valtrim.lots lot
  set address_street = v_street,
      address_city = v_city,
      address_state = v_state,
      address_postal_code = v_postal,
      address_source = case when v_has_address then 'MANUAL' end,
      address_hyphen_order_id = null,
      address_updated_at = case when v_has_address then now() end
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
    'address_street', lot.address_street,
    'address_city', lot.address_city,
    'address_state', lot.address_state,
    'address_postal_code', lot.address_postal_code,
    'address_source', lot.address_source,
    'address_updated_at', lot.address_updated_at
  ) into v_result
  from valtrim.lots lot where lot.id = p_lot_id;
  return v_result;
end;
$$;

revoke all on function valtrim.set_lot_address(bigint, text, text, text, text) from public, anon;
grant execute on function valtrim.set_lot_address(bigint, text, text, text, text) to authenticated;

-- Admin: the Valtrim Job of a Hyphen subdivision (null = none). Links that subdivision's orders again.
create or replace function valtrim.spconnect_subdivision_job_set(
  p_account_number text,
  p_subdivision text,
  p_job_id bigint
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_builder_id bigint;
  v_count integer := 0;
  r record;
begin
  if not private.can_read_spconnect() then
    raise exception 'Only Admins can change Hyphen Orders.' using errcode = '42501';
  end if;
  if nullif(btrim(p_account_number), '') is null or nullif(btrim(p_subdivision), '') is null then
    raise exception 'The order has no account or subdivision.' using errcode = '22023';
  end if;

  if p_job_id is not null then
    if not exists (select 1 from valtrim.jobs job where job.id = p_job_id) then
      raise exception 'That Job does not exist.' using errcode = 'P0002';
    end if;
    select account.builder_id into v_builder_id
    from valtrim.spconnect_builder_accounts account
    where account.account_number = p_account_number;
    if v_builder_id is not null
       and not exists (select 1 from valtrim.jobs job where job.id = p_job_id and job.builder_id = v_builder_id) then
      raise exception 'That Job belongs to another Builder.' using errcode = '23514';
    end if;
  end if;

  insert into valtrim.spconnect_subdivision_jobs (account_number, subdivision, job_id, updated_by, updated_at)
  values (p_account_number, p_subdivision, p_job_id, (select auth.uid()), now())
  on conflict (account_number, subdivision) do update
    set job_id = excluded.job_id, updated_by = excluded.updated_by, updated_at = excluded.updated_at;

  for r in
    select o.environment, o.order_id
    from valtrim.spconnect_orders o
    where o.account_number = p_account_number and o.subdivision = p_subdivision
    order by o.last_message_at nulls first, o.order_id
  loop
    perform private.spconnect_link_order(r.environment, r.order_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function valtrim.spconnect_subdivision_job_set(text, text, bigint) from public, anon;
grant execute on function valtrim.spconnect_subdivision_job_set(text, text, bigint) to authenticated;

-- Admin: link every order again, oldest first so the newest address wins (after new Lots or Jobs).
create or replace function valtrim.spconnect_orders_relink(p_environment text default 'PROD')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  r record;
begin
  if not private.can_read_spconnect() then
    raise exception 'Only Admins can change Hyphen Orders.' using errcode = '42501';
  end if;

  for r in
    select o.environment, o.order_id
    from valtrim.spconnect_orders o
    where p_environment is null or o.environment = p_environment
    order by o.last_message_at nulls first, o.order_id
  loop
    perform private.spconnect_link_order(r.environment, r.order_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function valtrim.spconnect_orders_relink(text) from public, anon;
grant execute on function valtrim.spconnect_orders_relink(text) to authenticated;

-- --- The order list and the order, with the Job and the Lot --------------------------------------------

drop function valtrim.spconnect_order_list(text, integer);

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
  address_street text,
  address_city text,
  address_state text,
  address_postal_code text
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
    o.address_street, o.address_city, o.address_state, o.address_postal_code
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
      'lot_address_street', lot.address_street,
      'lot_address_city', lot.address_city,
      'lot_address_state', lot.address_state,
      'lot_address_postal_code', lot.address_postal_code,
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

-- --- Link every order already received (oldest first, so the newest address wins) ---------------------

do $$
declare
  r record;
begin
  for r in
    select o.environment, o.order_id
    from valtrim.spconnect_orders o
    order by o.last_message_at nulls first, o.order_id
  loop
    perform private.spconnect_link_order(r.environment, r.order_id);
  end loop;
end;
$$;

notify pgrst, 'reload schema';

commit;
