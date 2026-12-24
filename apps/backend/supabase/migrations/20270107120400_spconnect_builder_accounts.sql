-- Hyphen SPConnect: which Valtrim Builder each message belongs to.
--
-- Every Hyphen message names the builder account it comes from
-- (header.accountNumber, plus header.builder.id and header.builder.address.name).
-- Those three are kept as generated columns, read from the stored payload, so
-- the receiver function needs no change and old rows are filled too.
--
-- The account is tied to a Valtrim Builder through
-- valtrim.spconnect_builder_accounts, seeded with the active accounts Hyphen
-- sent on 2026-12-14. One Builder may have several Hyphen accounts (Toll
-- Brothers has two). An account Hyphen sends that is not in the table, or has
-- no Builder yet, shows on the Hyphen Orders page as "No Valtrim Builder" and an
-- Admin assigns it there.
--
-- A Change Order may leave the account out: it is then taken from the first
-- Order of the same order id. Rerunnable.

begin;

alter table valtrim.spconnect_messages
  add column if not exists hyphen_account_number text
  generated always as (nullif(btrim(payload #>> '{header,accountNumber}'), '')) stored,
  add column if not exists hyphen_builder_id text
  generated always as (nullif(btrim(payload #>> '{header,builder,id}'), '')) stored,
  add column if not exists hyphen_builder_name text
  generated always as (nullif(btrim(payload #>> '{header,builder,address,name}'), '')) stored;

create index if not exists spconnect_messages_account_idx
  on valtrim.spconnect_messages (environment, hyphen_account_number)
  where hyphen_account_number is not null;

comment on column valtrim.spconnect_messages.hyphen_account_number is
  'header.accountNumber of the payload: the Hyphen builder account (see valtrim.spconnect_builder_accounts).';
comment on column valtrim.spconnect_messages.hyphen_builder_id is
  'header.builder.id of the payload: Hyphen''s GUID for the builder.';
comment on column valtrim.spconnect_messages.hyphen_builder_name is
  'header.builder.address.name of the payload: the builder account name in Hyphen.';

create table if not exists valtrim.spconnect_builder_accounts (
  account_number text primary key
    check (char_length(btrim(account_number)) between 1 and 100),
  hyphen_account_id integer,
  hyphen_account_name text check (hyphen_account_name is null or char_length(hyphen_account_name) <= 200),
  builder_id bigint references valtrim.builders (id) on delete set null,
  updated_by uuid references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists spconnect_builder_accounts_builder_idx
  on valtrim.spconnect_builder_accounts (builder_id);

comment on table valtrim.spconnect_builder_accounts is
  'Hyphen SupplyPro builder accounts (by account number) and the Valtrim Builder each one belongs to. builder_id null = not assigned yet.';

-- Closed like spconnect_messages: Admins use the functions below.
alter table valtrim.spconnect_builder_accounts enable row level security;
revoke all on table valtrim.spconnect_builder_accounts from public, anon, authenticated;

-- The active accounts from Hyphen's list (2026-12-14). The Builder is matched
-- by name, never by id, so a database without that Builder just leaves it
-- unassigned. Rows already there keep the Builder an Admin chose.
insert into valtrim.spconnect_builder_accounts (account_number, hyphen_account_id, hyphen_account_name, builder_id)
select s.account_number, s.hyphen_account_id, s.hyphen_account_name,
  (select b.id from valtrim.builders b where upper(btrim(b.name)) = s.builder_name order by b.id limit 1)
from (values
  ('222H-196254407', 224700, 'Brookfield Residential Properties - SoCal Division', 'BROOKFIELD RESIDENTIAL SO CAL'),
  ('01-VALT01', 199161, 'Pacific Communities Bldrs - Southern California Di', null),
  ('21900-00227', 250442, 'RC Homes - RC Homes Division', 'RC HOMES'),
  ('CAL-1265712', 281580, 'Toll Brothers Inc. E1 - Los Angeles', 'TOLL BROTHERS'),
  ('CAS-1128153', 245928, 'Toll Brothers Inc. E1 - So Cal', 'TOLL BROTHERS'),
  ('7IE-335778', 177837, 'Tri Pointe Homes (PD) - Tri Pointe Homes Inland Em', 'TRI POINTE HOMES'),
  ('SC-779665820', 251672, 'Trumark Homes - Southern California Division', 'TRUMARK HOMES INC'),
  ('64-0110', 243252, 'Beazer Homes - 64 Orange Division', null)
) as s (account_number, hyphen_account_id, hyphen_account_name, builder_name)
on conflict (account_number) do update
set hyphen_account_id = excluded.hyphen_account_id,
    hyphen_account_name = excluded.hyphen_account_name,
    builder_id = coalesce(valtrim.spconnect_builder_accounts.builder_id, excluded.builder_id);

-- The list now carries the account and its Valtrim Builder, so the return type
-- changes: drop and create again.
drop function if exists valtrim.spconnect_inbox(text, integer);

create function valtrim.spconnect_inbox(p_environment text default 'PROD', p_limit integer default 500)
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
  account_number text,
  builder_id bigint,
  valtrim_builder_name text,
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
      m.environment, m.order_id, m.payload -> 'header' as header,
      m.hyphen_account_number, m.hyphen_builder_name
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
    coalesce(m.hyphen_builder_name, o.hyphen_builder_name),
    a.account_number,
    account.builder_id,
    builder.name::text,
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
  cross join lateral (
    select coalesce(m.hyphen_account_number, o.hyphen_account_number) as account_number
  ) as a
  left join valtrim.spconnect_builder_accounts account on account.account_number = a.account_number
  left join valtrim.builders builder on builder.id = account.builder_id
  left join valtrim.app_users reviewer on reviewer.id = m.reviewed_by
  where p_environment is null or m.environment = p_environment
  order by m.received_at desc, m.id desc
  limit greatest(1, least(coalesce(p_limit, 500), 2000));
end;
$$;

revoke all on function valtrim.spconnect_inbox(text, integer) from public, anon;
grant execute on function valtrim.spconnect_inbox(text, integer) to authenticated;

-- Ties a Hyphen account to a Valtrim Builder (null takes it off). An account
-- not in the list yet is added, with the name Hyphen sent in its last message.
create or replace function valtrim.spconnect_builder_account_set(p_account_number text, p_builder_id bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_account text := nullif(btrim(coalesce(p_account_number, '')), '');
  v_name text;
begin
  if not private.can_read_spconnect() then
    raise exception 'Only Admins can assign Hyphen accounts.' using errcode = '42501';
  end if;
  if v_account is null or char_length(v_account) > 100 then
    raise exception 'A Hyphen account number is required.' using errcode = '22023';
  end if;
  if p_builder_id is not null and not exists (select 1 from valtrim.builders b where b.id = p_builder_id) then
    raise exception 'That Builder does not exist.' using errcode = 'P0002';
  end if;

  select left(m.hyphen_builder_name, 200)
  into v_name
  from valtrim.spconnect_messages m
  where m.hyphen_account_number = v_account and m.hyphen_builder_name is not null
  order by m.id desc
  limit 1;

  insert into valtrim.spconnect_builder_accounts (account_number, hyphen_account_name, builder_id, updated_by, updated_at)
  values (v_account, v_name, p_builder_id, (select auth.uid()), now())
  on conflict (account_number) do update
  set builder_id = excluded.builder_id,
      hyphen_account_name = coalesce(valtrim.spconnect_builder_accounts.hyphen_account_name, excluded.hyphen_account_name),
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at;
end;
$$;

revoke all on function valtrim.spconnect_builder_account_set(text, bigint) from public, anon;
grant execute on function valtrim.spconnect_builder_account_set(text, bigint) to authenticated;

commit;
