-- Extras / Change Orders from the Hyphen orders, for the roles that write Extras / COs.
--
-- 1. spconnect_extra_orders: the orders with an amount, and the Extras / COs that already carry their PO number. The
--    page decides which ones are extra work (apps/frontend/.../change-orders/utils/hyphenExtras.js).
-- 2. spconnect_create_change_orders: creates the ones a person confirmed, all or none, Pending. Job, Lot, amount, PO
--    number and dates are read here, never from the browser; only the Scope of Work comes from it.
-- 3. spconnect_extra_order_dismiss: "this is not an Extra / CO", so it is not offered again. It can be undone.
-- The Hyphen tables stay closed, and nothing about the homeowner is returned.

begin;

create table if not exists valtrim.spconnect_extra_dismissals (
  environment text not null,
  order_id bigint not null,
  dismissed_by uuid references valtrim.app_users (id) on delete set null,
  dismissed_at timestamptz not null default now(),
  primary key (environment, order_id)
);

comment on table valtrim.spconnect_extra_dismissals is
  'Hyphen orders a person said are not an Extra / Change Order. Read and written only through functions.';

alter table valtrim.spconnect_extra_dismissals enable row level security;
revoke all on valtrim.spconnect_extra_dismissals from public, anon, authenticated;

create or replace function private.can_use_spconnect_extras()
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS');
$$;

revoke all on function private.can_use_spconnect_extras() from public, anon;
grant execute on function private.can_use_spconnect_extras() to authenticated;

-- "1234_000001" and "1234-000001" are the same PO.
create or replace function private.spconnect_po_key(p_value text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(upper(regexp_replace(coalesce(p_value, ''), '[^A-Za-z0-9]', '', 'g')), '');
$$;

revoke all on function private.spconnect_po_key(text) from public, anon, authenticated;

-- Every Extra / CO of the builder with this PO number, on the CO or on one of its lines. Cancelled ones count: a
-- person already decided about that PO.
create or replace function private.spconnect_change_orders_of_po(p_builder_id bigint, p_po_number text)
returns setof valtrim.change_orders
language sql
stable
set search_path = ''
as $$
  select change_order.*
  from valtrim.change_orders change_order
  where change_order.builder_id = p_builder_id
    and private.spconnect_po_key(p_po_number) is not null
    and (
      private.spconnect_po_key(change_order.po_co_number) = private.spconnect_po_key(p_po_number)
      or exists (
        select 1 from valtrim.change_order_lines line
        where line.change_order_id = change_order.id
          and private.spconnect_po_key(line.po_number) = private.spconnect_po_key(p_po_number)
      )
    );
$$;

revoke all on function private.spconnect_change_orders_of_po(bigint, text) from public, anon, authenticated;

create or replace function valtrim.spconnect_extra_orders(p_environment text default 'PROD')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_use_spconnect_extras() then
    raise exception 'You do not have permission to read the Hyphen orders of the Extras / Change Orders.' using errcode = '42501';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'order_id', o.order_id,
      'po_number', o.po_number,
      'order_type', o.order_type,
      'status', o.status,
      'has_original', o.has_original,
      'task_name', o.task_name,
      'issue_date', o.issue_date::date,
      'completed_at', o.completed_at::date,
      'order_total', o.order_total,
      'notes', o.notes,
      'subdivision', o.subdivision,
      'lot', o.lot,
      'lot_id', o.lot_id,
      'job_id', o.job_id,
      'job_code', job.code,
      'community', job.community,
      'dismissed', dismissal.order_id is not null,
      'lines', coalesce((
        select jsonb_agg(jsonb_build_object('description', l.description, 'total', l.total) order by l.sort_order, l.line_num)
        from valtrim.spconnect_order_lines l
        where l.environment = o.environment and l.order_id = o.order_id
      ), '[]'::jsonb),
      'change_orders', found.change_orders,
      -- Another open Extra / CO of the same Lot and amount without a PO number: probably this one, made by hand.
      'without_po', (
        select jsonb_build_object('id', same.id, 'number', same.change_order_number)
        from valtrim.change_order_lines line
        join valtrim.change_orders same on same.id = line.change_order_id
        where o.lot_id is not null and line.lot_id = o.lot_id and line.amount = o.order_total
          and line.po_number is null and same.po_co_number is null and same.status <> 'CANCELLED'
          and (select count(*) from valtrim.change_order_lines every where every.change_order_id = same.id) = 1
        order by same.id
        limit 1
      )
    ) order by o.issue_date, o.order_id), '[]'::jsonb)
    from valtrim.spconnect_orders o
    join valtrim.spconnect_builder_accounts account on account.account_number = o.account_number
    left join valtrim.jobs job on job.id = o.job_id
    left join valtrim.spconnect_extra_dismissals dismissal
      on dismissal.environment = o.environment and dismissal.order_id = o.order_id
    cross join lateral (
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', change_order.id,
        'number', change_order.change_order_number,
        'status', change_order.status,
        'job_code', co_job.code,
        'community', co_job.community,
        'amount', (select sum(line.amount) from valtrim.change_order_lines line where line.change_order_id = change_order.id),
        'lots', (select string_agg(line.lot_number, ', ' order by line.line_number) from valtrim.change_order_lines line where line.change_order_id = change_order.id)
      ) order by change_order.id), '[]'::jsonb) as change_orders
      from private.spconnect_change_orders_of_po(account.builder_id, o.po_number) change_order
      join valtrim.jobs co_job on co_job.id = change_order.job_id
    ) found
    where o.environment = p_environment
      and ((o.has_original and coalesce(o.order_total, 0) <> 0) or jsonb_array_length(found.change_orders) > 0)
  );
end;
$$;

revoke all on function valtrim.spconnect_extra_orders(text) from public, anon;
grant execute on function valtrim.spconnect_extra_orders(text) to authenticated;

-- p_orders: [{ order_id, scope, change_order_id }]. With change_order_id, the PO number is written on that Extra / CO
-- instead of creating one. Returns [{ order_id, change_order_id, number, linked }].
create or replace function valtrim.spconnect_create_change_orders(p_orders jsonb, p_environment text default 'PROD')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item record;
  v_order valtrim.spconnect_orders%rowtype;
  v_builder_id bigint;
  v_builder_name text;
  v_number text;
  v_change_order_id bigint;
  v_result jsonb := '[]'::jsonb;
begin
  if not private.can_use_spconnect_extras() then
    raise exception 'You do not have permission to create a Change Order' using errcode = '42501';
  end if;
  if p_orders is null or jsonb_typeof(p_orders) <> 'array' or jsonb_array_length(p_orders) not between 1 and 200 then
    raise exception 'Choose between 1 and 200 Hyphen orders' using errcode = '23514';
  end if;

  -- Locked first, always in the same order: two people confirming at once cannot create the same one twice.
  perform 1
  from valtrim.spconnect_orders o
  where o.environment = p_environment
    and o.order_id in (select (item.value ->> 'order_id')::bigint from jsonb_array_elements(p_orders) item(value))
  order by o.order_id
  for update;

  for v_item in
    select distinct on ((item.value ->> 'order_id')::bigint)
      (item.value ->> 'order_id')::bigint as order_id,
      nullif(btrim(item.value ->> 'scope'), '') as scope,
      (item.value ->> 'change_order_id')::bigint as change_order_id
    from jsonb_array_elements(p_orders) item(value)
    order by (item.value ->> 'order_id')::bigint
  loop
    select * into v_order
    from valtrim.spconnect_orders o
    where o.environment = p_environment and o.order_id = v_item.order_id;
    if not found then
      raise exception 'A Hyphen order no longer exists' using errcode = 'P0002';
    end if;
    if v_order.status = 'CANCELLED' then
      raise exception 'Hyphen cancelled PO %', v_order.po_number using errcode = '23514';
    end if;
    if v_order.job_id is null or not v_order.has_original or coalesce(v_order.order_total, 0) = 0
       or private.spconnect_po_key(v_order.po_number) is null then
      raise exception 'PO % is not ready: it needs a Job, a PO number and an amount', coalesce(v_order.po_number, '?') using errcode = '23514';
    end if;

    select job.builder_id, builder.name into v_builder_id, v_builder_name
    from valtrim.jobs job
    join valtrim.builders builder on builder.id = job.builder_id
    where job.id = v_order.job_id;

    select existing.change_order_number into v_number
    from private.spconnect_change_orders_of_po(v_builder_id, v_order.po_number) existing
    order by existing.id
    limit 1;
    if v_number is not null then
      raise exception 'PO % already has %', v_order.po_number, v_number using errcode = '23505';
    end if;

    if v_item.change_order_id is not null then
      if not exists (
        select 1 from valtrim.change_orders target
        where target.id = v_item.change_order_id and target.job_id = v_order.job_id
          and target.po_co_number is null and target.status <> 'CANCELLED'
      ) then
        raise exception 'The Extra / Change Order for PO % changed. Refresh and check it again', v_order.po_number using errcode = '23514';
      end if;
      v_change_order_id := v_item.change_order_id;
      perform valtrim.set_change_order_po_co_number(v_change_order_id, v_order.po_number);
    else
      if v_item.scope is null then
        raise exception 'PO % needs its Scope of Work', v_order.po_number using errcode = '23514';
      end if;
      v_change_order_id := valtrim.create_change_order(
        p_job_id => v_order.job_id,
        p_title => null,
        p_requested_by => left(v_builder_name, 100),
        p_lines => jsonb_build_array(
          jsonb_build_object('scope_of_work', left(v_item.scope, 1000), 'amount', v_order.order_total)
          || case
               when v_order.lot_id is not null then jsonb_build_object('lot_id', v_order.lot_id)
               -- The Lot is not in the Sequence Sheet yet: "Lot 45" is tied to it by itself once it is.
               else jsonb_build_object('location', left('Lot ' || coalesce(private.spconnect_lot_key(v_order.lot), '?'), 100))
             end
        ),
        p_request_date => v_order.issue_date::date,
        p_coverage => jsonb_build_object(
          'mode', 'lots',
          'lotIds', case when v_order.lot_id is null then '[]'::jsonb else jsonb_build_array(v_order.lot_id::text) end,
          'planIds', '[]'::jsonb, 'recordIds', '[]'::jsonb, 'excludedLotIds', '[]'::jsonb
        ),
        p_status => 'PENDING',
        p_po_co_number => v_order.po_number
      );
    end if;

    select change_order.change_order_number into v_number
    from valtrim.change_orders change_order where change_order.id = v_change_order_id;
    v_result := v_result || jsonb_build_object(
      'order_id', v_order.order_id, 'change_order_id', v_change_order_id, 'number', v_number,
      'linked', v_item.change_order_id is not null
    );
  end loop;
  return v_result;
end;
$$;

revoke all on function valtrim.spconnect_create_change_orders(jsonb, text) from public, anon;
grant execute on function valtrim.spconnect_create_change_orders(jsonb, text) to authenticated;

create or replace function valtrim.spconnect_extra_order_dismiss(
  p_order_id bigint,
  p_dismissed boolean,
  p_environment text default 'PROD'
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.can_use_spconnect_extras() then
    raise exception 'You do not have permission to change the Hyphen orders of the Extras / Change Orders.' using errcode = '42501';
  end if;
  if not exists (
    select 1 from valtrim.spconnect_orders o where o.environment = p_environment and o.order_id = p_order_id
  ) then
    raise exception 'That Hyphen order no longer exists' using errcode = 'P0002';
  end if;

  if p_dismissed then
    insert into valtrim.spconnect_extra_dismissals (environment, order_id, dismissed_by)
    values (p_environment, p_order_id, (select auth.uid()))
    on conflict (environment, order_id) do nothing;
  else
    delete from valtrim.spconnect_extra_dismissals dismissal
    where dismissal.environment = p_environment and dismissal.order_id = p_order_id;
  end if;
end;
$$;

revoke all on function valtrim.spconnect_extra_order_dismiss(bigint, boolean, text) from public, anon;
grant execute on function valtrim.spconnect_extra_order_dismiss(bigint, boolean, text) to authenticated;

notify pgrst, 'reload schema';

commit;
