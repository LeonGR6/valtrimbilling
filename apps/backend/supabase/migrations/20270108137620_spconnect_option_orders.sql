-- The page Options is for Scheduling too. Of Hyphen it gets only the orders of a Lot, which it already reads for the
-- Sequence Sheets (valtrim.spconnect_sheet_orders): here also the cancelled ones and what each message changed. The
-- orders without a Lot, the rest of Hyphen Orders and its other functions stay with the Admins.

begin;

set local lock_timeout = '5s';

-- Whether the order is for a Lot, known in Valtrim or only by the name the builder gives it.
create function private.spconnect_names_lot(p_environment text, p_order_id bigint)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from valtrim.spconnect_orders o
    where o.environment = p_environment and o.order_id = p_order_id and (o.lot_id is not null or nullif(btrim(o.lot), '') is not null)
  )
$$;

-- What valtrim.spconnect_activity answered until now, without asking who calls: each function below does.
create function private.spconnect_activity_of(p_environment text, p_only_lots boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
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
      where m.environment = p_environment and (not p_only_lots or private.spconnect_names_lot(m.environment, m.order_id))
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
  return private.spconnect_activity_of(p_environment, false);
end;
$$;

-- { orders, messages, billed }, for the page Options. The orders have the columns of valtrim.spconnect_order_list.
create function valtrim.spconnect_option_orders(p_environment text default 'PROD')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_option_reviewer();
  return private.spconnect_activity_of(p_environment, true) || jsonb_build_object('orders', (
    select coalesce(jsonb_agg(jsonb_build_object(
      'order_id', o.order_id, 'environment', o.environment, 'status', o.status, 'has_original', o.has_original,
      'po_number', o.po_number, 'order_type', o.order_type, 'account_number', o.account_number, 'hyphen_builder_name', o.hyphen_builder_name,
      'builder_id', account.builder_id, 'valtrim_builder_name', builder.name, 'subdivision', o.subdivision, 'lot', o.lot, 'plan', o.plan,
      'task_name', o.task_name, 'start_date', o.start_date, 'end_date', o.end_date, 'issue_date', o.issue_date,
      'order_total', o.order_total, 'line_count', o.line_count, 'completed_at', o.completed_at, 'cancelled_at', o.cancelled_at,
      'last_message_at', o.last_message_at, 'link_status', o.link_status, 'job_id', o.job_id, 'job_code', job.code,
      'job_community', job.community, 'lot_id', o.lot_id, 'lot_number', lot.lot_number, 'address', o.address
    ) order by o.last_message_at desc nulls last, o.order_id desc), '[]'::jsonb)
    from valtrim.spconnect_orders o
    left join valtrim.spconnect_builder_accounts account on account.account_number = o.account_number
    left join valtrim.builders builder on builder.id = account.builder_id
    left join valtrim.jobs job on job.id = o.job_id
    left join valtrim.lots lot on lot.id = o.lot_id
    where o.environment = p_environment and private.spconnect_names_lot(o.environment, o.order_id)
  ));
end;
$$;

-- Like valtrim.spconnect_messages_approve, for the orders of a Lot. All of them or none.
create function valtrim.spconnect_option_orders_approve(p_ids bigint[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform private.require_option_reviewer();
  if coalesce(cardinality(p_ids), 0) not between 1 and 2000 then
    raise exception 'Choose between 1 and 2000 messages.' using errcode = '23514';
  end if;
  if exists (
    select 1 from valtrim.spconnect_messages m where m.id = any (p_ids) and not private.spconnect_names_lot(m.environment, m.order_id)
  ) then
    raise exception 'Only the orders of a Lot are approved here.' using errcode = '42501';
  end if;

  -- One already approved keeps who did it first.
  update valtrim.spconnect_messages m
  set reviewed_at = now(), reviewed_by = (select auth.uid())
  where m.id = any (p_ids) and m.reviewed_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.spconnect_names_lot(text, bigint), private.spconnect_activity_of(text, boolean) from public, anon, authenticated;
revoke all on function valtrim.spconnect_option_orders(text), valtrim.spconnect_option_orders_approve(bigint[]) from public, anon;
grant execute on function valtrim.spconnect_option_orders(text), valtrim.spconnect_option_orders_approve(bigint[]) to authenticated;

notify pgrst, 'reload schema';

commit;
