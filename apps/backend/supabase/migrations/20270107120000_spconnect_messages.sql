-- Hyphen SPConnect: the raw messages (Orders and Change Orders) Hyphen posts to
-- the spconnect-orders Edge Function.
--
-- Each message is stored exactly as it arrived, before anything is read from it,
-- so the acknowledgement Hyphen receives only means "we have it". Matching the
-- order with Builders, Jobs and Lots is a later step that reads this table.
--
-- A retry from Hyphen sends the same bytes again: the SHA-256 of the body, per
-- environment, is unique, so the retry is answered as a duplicate and nothing is
-- stored twice. A cancellation or a resend with changes has a different body and
-- is stored as a new message, even with the same Order id.
--
-- The migration stands on its own (it creates the valtrim schema when missing)
-- so it also runs on a separate, empty test project.
--
-- Nobody reads the table through the API yet: RLS is on with no policy, and only
-- the function below (called with the service role) writes to it.

begin;

create schema if not exists valtrim;
grant usage on schema valtrim to service_role;

create table valtrim.spconnect_messages (
  id bigint generated always as identity primary key,
  environment text not null check (environment in ('UAT', 'PROD')),
  kind text not null check (kind in ('ORDER', 'CHANGE_ORDER')),
  order_id bigint not null,
  builder_order_number text,
  purpose text,
  change_order_number text,
  change_order_sequence text,
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  process_error text,
  unique (environment, body_sha256)
);

create index spconnect_messages_order_idx
  on valtrim.spconnect_messages (environment, order_id, received_at);

alter table valtrim.spconnect_messages enable row level security;

revoke all on table valtrim.spconnect_messages from public, anon, authenticated;
grant select, insert, update on table valtrim.spconnect_messages to service_role;

comment on table valtrim.spconnect_messages is
  'Raw Hyphen SPConnect messages (Orders and Change Orders), one row per distinct body per environment. Written by the spconnect-orders Edge Function.';

-- Stores one message and says whether it was already there. Lives in public so
-- the Edge Function reaches it without the valtrim schema being exposed by the
-- API (a fresh test project only exposes public).
create or replace function public.spconnect_record_message(
  p_environment text,
  p_kind text,
  p_order_id bigint,
  p_builder_order_number text,
  p_purpose text,
  p_change_order_number text,
  p_change_order_sequence text,
  p_body_sha256 text,
  p_payload jsonb
)
returns table (message_id bigint, duplicate boolean, received_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
  v_received timestamptz;
begin
  insert into valtrim.spconnect_messages (
    environment, kind, order_id, builder_order_number, purpose,
    change_order_number, change_order_sequence, body_sha256, payload
  )
  values (
    p_environment, p_kind, p_order_id, p_builder_order_number, p_purpose,
    p_change_order_number, p_change_order_sequence, p_body_sha256, p_payload
  )
  on conflict (environment, body_sha256) do nothing
  returning id, spconnect_messages.received_at into v_id, v_received;

  if v_id is not null then
    return query select v_id, false, v_received;
    return;
  end if;

  return query
    select message.id, true, message.received_at
    from valtrim.spconnect_messages message
    where message.environment = p_environment
      and message.body_sha256 = p_body_sha256;
end;
$$;

revoke execute on function public.spconnect_record_message(
  text, text, bigint, text, text, text, text, text, jsonb
) from public, anon, authenticated;
grant execute on function public.spconnect_record_message(
  text, text, bigint, text, text, text, text, text, jsonb
) to service_role;

commit;
