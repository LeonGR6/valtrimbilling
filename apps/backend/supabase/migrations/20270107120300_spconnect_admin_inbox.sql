-- Hyphen SPConnect: the Admin inbox ("Hyphen Orders" page).
--
-- Admins see the messages Hyphen sends (Orders, Change Orders, cancellations,
-- Goods Receipts) and mark each one reviewed with a note (for instance the
-- correlationId Hyphen gave back to our Order Response).
--
-- The table itself stays closed: RLS on, no policy, no grant to authenticated.
-- Admins read it only through the functions below, which check the role and
-- drop the homeowner's name, phone, fax and email from every payload. That also
-- keeps those details away from the Billing Assistant, which reads whatever
-- table the signed-in Admin can read.

begin;

alter table valtrim.spconnect_messages
  add column if not exists reviewed_at timestamptz,
  add column if not exists reviewed_by uuid references valtrim.app_users (id) on delete set null,
  add column if not exists review_note text;

alter table valtrim.spconnect_messages
  drop constraint if exists spconnect_messages_review_note_length;
alter table valtrim.spconnect_messages
  add constraint spconnect_messages_review_note_length
  check (review_note is null or char_length(review_note) <= 2000);

comment on column valtrim.spconnect_messages.reviewed_at is
  'When an Admin marked the message reviewed on the Hyphen Orders page; null while it is pending.';
comment on column valtrim.spconnect_messages.review_note is
  'Free note of the Admin who reviewed it (for instance the correlationId of the Order Response sent).';

-- Who may open the inbox. Admins only for now; the page checks the same.
create or replace function private.can_read_spconnect()
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.has_app_role('ADMIN');
$$;

revoke all on function private.can_read_spconnect() from public, anon;
grant execute on function private.can_read_spconnect() to authenticated;

-- The payload without the homeowner: header.job.primary* and the contacts of
-- the shipping and billing addresses (Hyphen puts the homeowner there too).
-- Works on an Order, a Change Order (also inside originalItemDetailWithChanges
-- nothing personal is sent) and a Goods Receipt alike.
create or replace function private.spconnect_without_homeowner(p_payload jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_payload) <> 'object' or jsonb_typeof(p_payload -> 'header') <> 'object' then p_payload
    else jsonb_set(
      p_payload,
      '{header}',
      (p_payload -> 'header')
        - 'shippingInformation'
        - 'billingInformation'
        || case
             when jsonb_typeof(p_payload #> '{header,job}') = 'object' then jsonb_build_object(
               'job',
               (p_payload #> '{header,job}')
                 - 'primaryFirstName' - 'primaryLastName' - 'primaryPhoneNumber'
                 - 'primaryEmailAddress' - 'primaryFaxNumber'
             )
             else '{}'::jsonb
           end
        || case
             when jsonb_typeof(p_payload #> '{header,shippingInformation,address}') = 'object'
               then jsonb_build_object('shippingAddress', p_payload #> '{header,shippingInformation,address}')
             else '{}'::jsonb
           end
    )
  end;
$$;

revoke all on function private.spconnect_without_homeowner(jsonb) from public, anon, authenticated;

-- One row per message, newest first, with what the list shows. A Change Order
-- may leave out the builder and the task: they are taken from the first Order
-- of the same order id.
create or replace function valtrim.spconnect_inbox(p_environment text default 'PROD', p_limit integer default 500)
returns table (
  id bigint,
  environment text,
  kind text,
  order_id bigint,
  po_number text,
  purpose text,
  change_type text,
  change_order_sequence text,
  receipt_id text,
  builder_name text,
  subdivision text,
  lot text,
  plan text,
  task_name text,
  order_total numeric,
  line_count integer,
  start_date text,
  end_date text,
  issue_date text,
  received_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by_name text,
  review_note text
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
  with first_order as (
    select distinct on (m.environment, m.order_id)
      m.environment, m.order_id, m.payload -> 'header' as header
    from valtrim.spconnect_messages m
    where m.kind = 'ORDER' and m.order_id is not null
    order by m.environment, m.order_id, m.id
  )
  select
    m.id,
    m.environment,
    m.kind,
    m.order_id,
    coalesce(m.builder_order_number, x.h ->> 'buyerOrderNumber', o.header ->> 'builderOrderNumber'),
    m.purpose,
    x.h ->> 'changeType',
    m.change_order_sequence,
    m.receipt_id,
    coalesce(x.h #>> '{builder,address,name}', o.header #>> '{builder,address,name}'),
    coalesce(x.h #>> '{job,subdivision}', o.header #>> '{job,subdivision}'),
    coalesce(x.h #>> '{job,lot}', o.header #>> '{job,lot}'),
    coalesce(x.h #>> '{job,plan}', o.header #>> '{job,plan}'),
    coalesce(x.h #>> '{task,name}', o.header #>> '{task,name}'),
    case when jsonb_typeof(m.payload #> '{summary,orderTotal}') = 'number'
      then (m.payload #>> '{summary,orderTotal}')::numeric end,
    case when jsonb_typeof(m.payload -> 'items') = 'array'
      then jsonb_array_length(m.payload -> 'items') end,
    x.h ->> 'startDate',
    x.h ->> 'endDate',
    coalesce(x.h ->> 'issueDate', x.h ->> 'changeOrderIssueDate', x.h ->> 'receivedDate'),
    m.received_at,
    m.reviewed_at,
    reviewer.name::text,
    m.review_note
  from valtrim.spconnect_messages m
  cross join lateral (
    select case when jsonb_typeof(m.payload -> 'header') = 'object' then m.payload -> 'header' end as h
  ) as x
  left join first_order o on o.environment = m.environment and o.order_id = m.order_id
  left join valtrim.app_users reviewer on reviewer.id = m.reviewed_by
  where p_environment is null or m.environment = p_environment
  order by m.received_at desc, m.id desc
  limit greatest(1, least(coalesce(p_limit, 500), 2000));
end;
$$;

revoke all on function valtrim.spconnect_inbox(text, integer) from public, anon;
grant execute on function valtrim.spconnect_inbox(text, integer) to authenticated;

-- One message with its payload (without the homeowner), plus what a response
-- needs from the order it belongs to: the builder id and account of the first
-- Order (a Change Order may not carry them).
create or replace function valtrim.spconnect_message(p_id bigint)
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

  select jsonb_build_object(
    'id', m.id,
    'environment', m.environment,
    'kind', m.kind,
    'orderId', m.order_id,
    'purpose', m.purpose,
    'changeOrderNumber', m.change_order_number,
    'changeOrderSequence', m.change_order_sequence,
    'receiptId', m.receipt_id,
    'receivedAt', m.received_at,
    'reviewedAt', m.reviewed_at,
    'reviewedByName', reviewer.name,
    'reviewNote', m.review_note,
    'payload', private.spconnect_without_homeowner(m.payload),
    'order', (
      select jsonb_build_object(
        'messageId', o.id,
        'builderId', o.payload #>> '{header,builder,id}',
        'accountNumber', o.payload #>> '{header,accountNumber}',
        'poNumber', o.payload #>> '{header,builderOrderNumber}'
      )
      from valtrim.spconnect_messages o
      where o.environment = m.environment and o.order_id = m.order_id and o.kind = 'ORDER'
      order by o.id
      limit 1
    )
  )
  into v_result
  from valtrim.spconnect_messages m
  left join valtrim.app_users reviewer on reviewer.id = m.reviewed_by
  where m.id = p_id;

  if v_result is null then
    raise exception 'That Hyphen message does not exist.' using errcode = 'P0002';
  end if;
  return v_result;
end;
$$;

revoke all on function valtrim.spconnect_message(bigint) from public, anon;
grant execute on function valtrim.spconnect_message(bigint) to authenticated;

-- Marks a message reviewed (with a note) or back to pending.
create or replace function valtrim.spconnect_message_review(p_id bigint, p_reviewed boolean, p_note text default null)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not private.can_read_spconnect() then
    raise exception 'Only Admins can review Hyphen Orders.' using errcode = '42501';
  end if;
  if char_length(coalesce(v_note, '')) > 2000 then
    raise exception 'The note is too long (2000 characters at most).' using errcode = '22001';
  end if;

  update valtrim.spconnect_messages
  set reviewed_at = case when p_reviewed then coalesce(reviewed_at, now()) end,
      reviewed_by = case when p_reviewed then coalesce(reviewed_by, (select auth.uid())) end,
      review_note = v_note
  where id = p_id;

  if not found then
    raise exception 'That Hyphen message does not exist.' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function valtrim.spconnect_message_review(bigint, boolean, text) from public, anon;
grant execute on function valtrim.spconnect_message_review(bigint, boolean, text) to authenticated;

commit;
