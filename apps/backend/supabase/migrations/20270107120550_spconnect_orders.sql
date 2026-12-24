-- Hyphen SPConnect: one row per Hyphen order, rebuilt from its messages.
--
-- Hyphen never says "this group of orders is finished": every Lot / task is its
-- own order, and each message (Order, Change Order, Cancellation, Goods
-- Receipt) may come at any time and in any order. So the state of an order is
-- recomputed from ALL its stored messages every time one of them arrives:
--
-- - Header (PO, community, Lot, Plan, task) from the original Order; a Change
--   Order fills in what is missing while the Order has not arrived.
-- - Lines joined by builderLineItemNum across the Order and every Change Order
--   (a Change Order resends all lines; a quantity change is a -1 line plus a new
--   one). The order total is the sum of every line. A line that comes back with
--   another quantity, total or description is flagged for review.
-- - itemOptions: the latest non-empty value; never erased by a null.
-- - Dates: only a Reschedule Change Order moves them (latest
--   changeOrderIssueDate, then sequence).
-- - A Cancellation (an Order with purpose "Cancellation") is final.
-- - COMPLETE when a Goods Receipt says deliveryComplete "true" or buyerStatus
--   "Complete" (Hyphen sends them in pairs; both count as one receipt).
-- - A Goods Receipt alone (order issued before the integration) gives an order
--   with no original: only its PO and account are known.
--
-- The rebuild runs in an AFTER INSERT trigger. It never makes the insert fail:
-- an error is written to spconnect_messages.process_error and the message is
-- kept, so Hyphen still gets its acknowledgement.
--
-- Tables closed like spconnect_messages; Admins read them through the
-- functions at the end. The Builder is resolved at read time through
-- spconnect_builder_accounts, so assigning an account applies at once.
-- Rerunnable.

begin;

create table if not exists valtrim.spconnect_orders (
  environment text not null,
  order_id bigint not null,
  status text not null check (status in ('OPEN', 'COMPLETE', 'CANCELLED')),
  has_original boolean not null default false,
  po_number text,
  order_type text,
  account_number text,
  hyphen_builder_name text,
  subdivision text,
  lot text,
  plan text,
  elevation text,
  swing text,
  job_num text,
  phase text,
  task_name text,
  task_num text,
  start_date date,
  end_date date,
  issue_date timestamp,
  order_total numeric(14, 2),
  line_count integer not null default 0,
  notes text[] not null default '{}',
  completed_at timestamp,
  cancelled_at timestamptz,
  needs_review boolean not null default false,
  review_reasons text[] not null default '{}',
  message_count integer not null default 0,
  first_message_at timestamptz,
  last_message_at timestamptz,
  last_message_id bigint,
  rebuilt_at timestamptz not null default now(),
  primary key (environment, order_id)
);

comment on table valtrim.spconnect_orders is
  'One row per Hyphen order, recomputed from all its spconnect_messages each time one arrives. issue_date and completed_at are Hyphen Central time (no zone).';

create index if not exists spconnect_orders_account_idx on valtrim.spconnect_orders (environment, account_number);
create index if not exists spconnect_orders_lot_idx on valtrim.spconnect_orders (environment, subdivision, lot);

create table if not exists valtrim.spconnect_order_lines (
  environment text not null,
  order_id bigint not null,
  line_num text not null,
  sort_order integer not null default 0,
  sku text,
  description text,
  quantity numeric,
  unit text,
  unit_price numeric,
  total numeric(14, 2),
  item_options jsonb,
  received numeric,
  changed boolean not null default false,
  first_message_id bigint,
  primary key (environment, order_id, line_num),
  foreign key (environment, order_id) references valtrim.spconnect_orders (environment, order_id) on delete cascade
);

comment on table valtrim.spconnect_order_lines is
  'Lines of a Hyphen order (spconnect_orders), joined by builderLineItemNum across the Order and its Change Orders. received = highest quantity received in its Goods Receipts.';

alter table valtrim.spconnect_orders enable row level security;
alter table valtrim.spconnect_order_lines enable row level security;
revoke all on table valtrim.spconnect_orders from public, anon, authenticated;
revoke all on table valtrim.spconnect_order_lines from public, anon, authenticated;

-- A number Hyphen sent as number or text; null when it is not one.
create or replace function private.spconnect_number(p_value jsonb)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_value) = 'number' then (p_value #>> '{}')::numeric
    when jsonb_typeof(p_value) = 'string' and btrim(p_value #>> '{}') ~ '^-?[0-9]+(\.[0-9]+)?$'
      then btrim(p_value #>> '{}')::numeric
  end;
$$;

-- The date part of a Hyphen timestamp ("2026-12-14T00:00:00").
create or replace function private.spconnect_date(p_value text)
returns date
language sql
immutable
set search_path = ''
as $$
  select case when p_value ~ '^\d{4}-\d{2}-\d{2}' then left(p_value, 10)::date end;
$$;

create or replace function private.spconnect_timestamp(p_value text)
returns timestamp
language sql
immutable
set search_path = ''
as $$
  select case when p_value ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}' then left(p_value, 19)::timestamp end;
$$;

revoke all on function private.spconnect_number(jsonb) from public, anon, authenticated;
revoke all on function private.spconnect_date(text) from public, anon, authenticated;
revoke all on function private.spconnect_timestamp(text) from public, anon, authenticated;

create or replace function private.spconnect_rebuild_order(p_environment text, p_order_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_original jsonb;
  v_first_header jsonb;
  v_reschedule jsonb;
  v_cancel record;
  v_complete record;
  v_has_messages boolean;
  v_reasons text[] := '{}';
  v_last_change_id bigint;
begin
  select exists (
    select 1 from valtrim.spconnect_messages m
    where m.environment = p_environment and m.order_id = p_order_id
      and m.kind in ('ORDER', 'CHANGE_ORDER', 'GOODS_RECEIPT')
  ) into v_has_messages;

  if not v_has_messages then
    delete from valtrim.spconnect_orders o where o.environment = p_environment and o.order_id = p_order_id;
    return;
  end if;

  -- The original Order: the first Order that is not a Cancellation.
  select m.payload -> 'header' into v_original
  from valtrim.spconnect_messages m
  where m.environment = p_environment and m.order_id = p_order_id and m.kind = 'ORDER'
    and coalesce(lower(m.purpose), '') <> 'cancellation'
    and jsonb_typeof(m.payload -> 'header') = 'object'
  order by m.id
  limit 1;

  -- What a Change Order (or Cancellation) knows while the Order is missing.
  select m.payload -> 'header' into v_first_header
  from valtrim.spconnect_messages m
  where m.environment = p_environment and m.order_id = p_order_id and m.kind in ('ORDER', 'CHANGE_ORDER')
    and jsonb_typeof(m.payload -> 'header') = 'object'
  order by m.id
  limit 1;

  select m.payload -> 'header' into v_reschedule
  from valtrim.spconnect_messages m
  where m.environment = p_environment and m.order_id = p_order_id and m.kind = 'CHANGE_ORDER'
    and m.payload #>> '{header,changeType}' = 'Reschedule'
  order by m.payload #>> '{header,changeOrderIssueDate}' desc nulls last,
    case when m.change_order_sequence ~ '^\d+$' then m.change_order_sequence::integer end desc nulls last,
    m.id desc
  limit 1;

  select m.id, m.received_at into v_cancel
  from valtrim.spconnect_messages m
  where m.environment = p_environment and m.order_id = p_order_id and m.kind = 'ORDER'
    and lower(coalesce(m.purpose, '')) = 'cancellation'
  order by m.id
  limit 1;

  select m.id, m.payload #>> '{header,receivedDate}' as received_date into v_complete
  from valtrim.spconnect_messages m
  where m.environment = p_environment and m.order_id = p_order_id and m.kind = 'GOODS_RECEIPT'
    and (lower(coalesce(m.payload #>> '{header,deliveryComplete}', '')) = 'true'
      or lower(coalesce(m.payload #>> '{header,buyerStatus}', '')) = 'complete')
  order by m.id
  limit 1;

  -- Lines of the Order and every Change Order, one per builderLineItemNum.
  create temporary table if not exists pg_temp.spconnect_rebuild_lines (
    line_num text, sort_order integer, sku text, description text, quantity numeric, unit text,
    unit_price numeric, total numeric, item_options jsonb, changed boolean, first_message_id bigint
  ) on commit drop;
  truncate pg_temp.spconnect_rebuild_lines;

  insert into pg_temp.spconnect_rebuild_lines
  with raw as (
    select m.id as message_id, e.ordinality,
      coalesce(case when jsonb_typeof(e.value -> 'originalItemDetailWithChanges') = 'object'
        then e.value -> 'originalItemDetailWithChanges' end, e.value) as item
    from valtrim.spconnect_messages m
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(m.payload -> 'items') = 'array' then m.payload -> 'items' else '[]'::jsonb end
    ) with ordinality as e (value, ordinality)
    where m.environment = p_environment and m.order_id = p_order_id and m.kind in ('ORDER', 'CHANGE_ORDER')
      and jsonb_typeof(e.value) = 'object'
  ),
  shaped as (
    select r.message_id, r.ordinality, r.item,
      nullif(btrim(coalesce(r.item ->> 'builderLineItemNum', r.item ->> 'builderLineItemNumber')), '') as line_num,
      private.spconnect_number(r.item #> '{builderTotalQuantity,quantityOrdered}') as quantity,
      private.spconnect_number(r.item -> 'total') as total,
      nullif(btrim(r.item ->> 'itemDescription'), '') as description
    from raw r
  ),
  firsts as (
    select distinct on (s.line_num) s.*
    from shaped s
    where s.line_num is not null
    order by s.line_num, s.message_id, s.ordinality
  )
  select f.line_num,
    (row_number() over (order by f.message_id, f.ordinality))::integer,
    nullif(btrim(coalesce(f.item ->> 'builderSupplierSKU', f.item ->> 'supplierSKU')), ''),
    f.description,
    f.quantity,
    coalesce(nullif(btrim(f.item #>> '{builderTotalQuantity,unitOfMeasurement}'), ''), 'EA'),
    case when coalesce(f.quantity, 0) <> 0 and f.total is not null then round(f.total / f.quantity, 4)
      else nullif(private.spconnect_number(f.item -> 'requestedUnitPrice'), 0) end,
    f.total,
    (select s.item -> 'itemOptions' from shaped s
      where s.line_num = f.line_num
        and case when jsonb_typeof(s.item -> 'itemOptions') = 'array'
          then jsonb_array_length(s.item -> 'itemOptions') > 0 else false end
      order by s.message_id desc, s.ordinality desc limit 1),
    (select count(distinct (s.quantity, s.total, s.description)) > 1 from shaped s where s.line_num = f.line_num),
    f.message_id
  from firsts f;

  -- Review reasons.
  if exists (select 1 from pg_temp.spconnect_rebuild_lines l where l.changed) then
    v_reasons := array_append(v_reasons, 'A line came back with another quantity, total or description.'::text);
  end if;
  if v_original is null and v_first_header is not null then
    v_reasons := array_append(v_reasons, 'Change Order or Cancellation without the original Order.'::text);
  end if;
  if v_complete.id is not null then
    select max(m.id) into v_last_change_id
    from valtrim.spconnect_messages m
    where m.environment = p_environment and m.order_id = p_order_id
      and (m.kind = 'CHANGE_ORDER' or (m.kind = 'ORDER' and lower(coalesce(m.purpose, '')) = 'cancellation'))
      and m.id > v_complete.id;
    if v_last_change_id is not null then
      v_reasons := array_append(v_reasons, 'Changed after it was received complete.'::text);
    end if;
  end if;
  if exists (
    select 1
    from valtrim.spconnect_messages m
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(m.payload -> 'items') = 'array' then m.payload -> 'items' else '[]'::jsonb end
    ) as e (value)
    where m.environment = p_environment and m.order_id = p_order_id and m.kind = 'GOODS_RECEIPT'
      and (coalesce(private.spconnect_number(e.value #> '{quantities,damaged}'), 0) <> 0
        or coalesce(private.spconnect_number(e.value #> '{quantities,returned}'), 0) <> 0
        or coalesce(private.spconnect_number(e.value #> '{quantities,unusable}'), 0) <> 0
        or coalesce(private.spconnect_number(e.value #> '{quantities,cancelled}'), 0) <> 0
        or coalesce(private.spconnect_number(e.value #> '{quantities,received}'), 0) < 0)
  ) then
    v_reasons := array_append(v_reasons, 'A Goods Receipt reports damaged, returned, unusable, cancelled or negative quantities.'::text);
  end if;
  if v_original is not null and exists (
    select 1
    from valtrim.spconnect_messages m
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(m.payload -> 'items') = 'array' then m.payload -> 'items' else '[]'::jsonb end
    ) as e (value)
    where m.environment = p_environment and m.order_id = p_order_id and m.kind = 'GOODS_RECEIPT'
      and not exists (
        select 1 from pg_temp.spconnect_rebuild_lines l
        where l.line_num = nullif(btrim(coalesce(e.value ->> 'builderLineItemNumber', e.value ->> 'builderLineItemNum')), '')
      )
  ) then
    v_reasons := array_append(v_reasons, 'A Goods Receipt names a line that is not in the Order.'::text);
  end if;

  insert into valtrim.spconnect_orders as o (
    environment, order_id, status, has_original, po_number, order_type, account_number, hyphen_builder_name,
    subdivision, lot, plan, elevation, swing, job_num, phase, task_name, task_num,
    start_date, end_date, issue_date, order_total, line_count, notes, completed_at, cancelled_at,
    needs_review, review_reasons, message_count, first_message_at, last_message_at, last_message_id, rebuilt_at
  )
  select
    p_environment,
    p_order_id,
    case when v_cancel.id is not null then 'CANCELLED' when v_complete.id is not null then 'COMPLETE' else 'OPEN' end,
    v_original is not null,
    coalesce(
      nullif(btrim(v_original ->> 'builderOrderNumber'), ''),
      nullif(btrim(v_first_header ->> 'builderOrderNumber'), ''),
      (select nullif(btrim(coalesce(m.builder_order_number, m.payload #>> '{header,buyerOrderNumber}')), '')
        from valtrim.spconnect_messages m
        where m.environment = p_environment and m.order_id = p_order_id
          and coalesce(m.builder_order_number, m.payload #>> '{header,buyerOrderNumber}') is not null
        order by m.id limit 1)
    ),
    nullif(btrim(coalesce(v_original ->> 'orderType', v_first_header ->> 'orderType')), ''),
    (select m.hyphen_account_number from valtrim.spconnect_messages m
      where m.environment = p_environment and m.order_id = p_order_id and m.hyphen_account_number is not null
      order by m.id limit 1),
    (select m.hyphen_builder_name from valtrim.spconnect_messages m
      where m.environment = p_environment and m.order_id = p_order_id and m.hyphen_builder_name is not null
      order by m.id limit 1),
    nullif(btrim(coalesce(v_original #>> '{job,subdivision}', v_first_header #>> '{job,subdivision}')), ''),
    nullif(btrim(coalesce(v_original #>> '{job,lot}', v_first_header #>> '{job,lot}')), ''),
    nullif(btrim(coalesce(v_original #>> '{job,plan}', v_first_header #>> '{job,plan}')), ''),
    nullif(btrim(coalesce(v_original #>> '{job,elevation}', v_first_header #>> '{job,elevation}')), ''),
    nullif(btrim(coalesce(v_original #>> '{job,swing}', v_first_header #>> '{job,swing}')), ''),
    nullif(btrim(coalesce(v_original #>> '{job,jobNum}', v_first_header #>> '{job,jobNum}')), ''),
    nullif(btrim(coalesce(v_original #>> '{job,phase}', v_first_header #>> '{job,phase}')), ''),
    nullif(btrim(coalesce(v_original #>> '{task,name}', v_first_header #>> '{task,name}')), ''),
    nullif(btrim(coalesce(v_original #>> '{task,taskNum}', v_first_header #>> '{task,taskNum}')), ''),
    private.spconnect_date(coalesce(v_reschedule ->> 'startDate', v_original ->> 'startDate', v_first_header ->> 'startDate')),
    private.spconnect_date(coalesce(v_reschedule ->> 'endDate', v_original ->> 'endDate', v_first_header ->> 'endDate')),
    private.spconnect_timestamp(coalesce(v_original ->> 'issueDate', v_first_header ->> 'orderIssueDate', v_first_header ->> 'issueDate')),
    (select sum(l.total) from pg_temp.spconnect_rebuild_lines l),
    (select count(*) from pg_temp.spconnect_rebuild_lines l)::integer,
    coalesce((
      select array_agg(n.note order by n.first_id)
      from (
        select btrim(x.note) as note, min(m.id) as first_id
        from valtrim.spconnect_messages m
        cross join lateral (values
          (m.payload #>> '{header,orderHeaderNote}'),
          (m.payload #>> '{header,changeOrderNote}'),
          (m.payload #>> '{header,note}')
        ) as x (note)
        where m.environment = p_environment and m.order_id = p_order_id
          and nullif(btrim(x.note), '') is not null
        group by btrim(x.note)
      ) n
    ), '{}'),
    private.spconnect_timestamp(v_complete.received_date),
    v_cancel.received_at,
    cardinality(v_reasons) > 0,
    v_reasons,
    stats.message_count,
    stats.first_at,
    stats.last_at,
    stats.last_id,
    now()
  from (
    select count(*)::integer as message_count, min(m.received_at) as first_at, max(m.received_at) as last_at, max(m.id) as last_id
    from valtrim.spconnect_messages m
    where m.environment = p_environment and m.order_id = p_order_id
      and m.kind in ('ORDER', 'CHANGE_ORDER', 'GOODS_RECEIPT')
  ) as stats
  on conflict (environment, order_id) do update
  set status = excluded.status,
      has_original = excluded.has_original,
      po_number = excluded.po_number,
      order_type = excluded.order_type,
      account_number = excluded.account_number,
      hyphen_builder_name = excluded.hyphen_builder_name,
      subdivision = excluded.subdivision,
      lot = excluded.lot,
      plan = excluded.plan,
      elevation = excluded.elevation,
      swing = excluded.swing,
      job_num = excluded.job_num,
      phase = excluded.phase,
      task_name = excluded.task_name,
      task_num = excluded.task_num,
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      issue_date = excluded.issue_date,
      order_total = excluded.order_total,
      line_count = excluded.line_count,
      notes = excluded.notes,
      completed_at = excluded.completed_at,
      cancelled_at = excluded.cancelled_at,
      needs_review = excluded.needs_review,
      review_reasons = excluded.review_reasons,
      message_count = excluded.message_count,
      first_message_at = excluded.first_message_at,
      last_message_at = excluded.last_message_at,
      last_message_id = excluded.last_message_id,
      rebuilt_at = excluded.rebuilt_at;

  delete from valtrim.spconnect_order_lines l
  where l.environment = p_environment and l.order_id = p_order_id;

  insert into valtrim.spconnect_order_lines (
    environment, order_id, line_num, sort_order, sku, description, quantity, unit, unit_price, total,
    item_options, received, changed, first_message_id
  )
  select p_environment, p_order_id, l.line_num, l.sort_order, l.sku, l.description, l.quantity, l.unit,
    l.unit_price, l.total, l.item_options,
    (select max(private.spconnect_number(e.value #> '{quantities,received}'))
      from valtrim.spconnect_messages m
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(m.payload -> 'items') = 'array' then m.payload -> 'items' else '[]'::jsonb end
      ) as e (value)
      where m.environment = p_environment and m.order_id = p_order_id and m.kind = 'GOODS_RECEIPT'
        and nullif(btrim(coalesce(e.value ->> 'builderLineItemNumber', e.value ->> 'builderLineItemNum')), '') = l.line_num),
    l.changed, l.first_message_id
  from pg_temp.spconnect_rebuild_lines l;

  truncate pg_temp.spconnect_rebuild_lines;
end;
$$;

revoke all on function private.spconnect_rebuild_order(text, bigint) from public, anon, authenticated;

-- Runs the rebuild for every new message. Never fails the insert.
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
  end;
  return null;
end;
$$;

revoke all on function private.spconnect_messages_after_insert() from public, anon, authenticated;

drop trigger if exists spconnect_messages_rebuild_order on valtrim.spconnect_messages;
create trigger spconnect_messages_rebuild_order
  after insert on valtrim.spconnect_messages
  for each row
  when (new.order_id is not null and new.kind in ('ORDER', 'CHANGE_ORDER', 'GOODS_RECEIPT'))
  execute function private.spconnect_messages_after_insert();

-- Admins: the orders, newest message first, with their Valtrim Builder.
create or replace function valtrim.spconnect_order_list(p_environment text default 'PROD', p_limit integer default 1000)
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
  last_message_at timestamptz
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
    o.first_message_at, o.last_message_at
  from valtrim.spconnect_orders o
  left join valtrim.spconnect_builder_accounts account on account.account_number = o.account_number
  left join valtrim.builders builder on builder.id = account.builder_id
  where p_environment is null or o.environment = p_environment
  order by o.last_message_at desc nulls last, o.order_id desc
  limit greatest(1, least(coalesce(p_limit, 1000), 5000));
end;
$$;

revoke all on function valtrim.spconnect_order_list(text, integer) from public, anon;
grant execute on function valtrim.spconnect_order_list(text, integer) to authenticated;

-- Admins: one order with its lines and its messages.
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
  where o.environment = p_environment and o.order_id = p_order_id;

  if v_result is null then
    raise exception 'That Hyphen order does not exist.' using errcode = 'P0002';
  end if;
  return v_result;
end;
$$;

revoke all on function valtrim.spconnect_order(text, bigint) from public, anon;
grant execute on function valtrim.spconnect_order(text, bigint) to authenticated;

-- Build every order already received.
do $$
declare
  r record;
begin
  for r in
    select distinct m.environment, m.order_id
    from valtrim.spconnect_messages m
    where m.order_id is not null and m.kind in ('ORDER', 'CHANGE_ORDER', 'GOODS_RECEIPT')
  loop
    perform private.spconnect_rebuild_order(r.environment, r.order_id);
  end loop;
end;
$$;

update valtrim.spconnect_messages
set processed_at = coalesce(processed_at, now())
where order_id is not null and kind in ('ORDER', 'CHANGE_ORDER', 'GOODS_RECEIPT') and process_error is null;

commit;
