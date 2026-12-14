-- Extra / Change Orders: what follows an approval.
--
-- Once an Extra / Change Order is approved, the people who do the work are told (an email with its Lots and
-- Scope of Work, no amounts, to the Job Coordinator and Scheduling) and the lines that are not charged with an
-- EXT, DM or HW event get their own event on the Calendar: one for the whole Change Order, or one for each line.
--
--   change_order_approval_emails   the record of each approval email sent (who, when, to whom). Written only
--                                  by the change-order-approved-email Edge Function. Its provider id is also
--                                  what keeps a repeated request from sending the email twice.
--   create_change_order_events     several events of their own in one go, each with its date, its lines and
--                                  its note: all of them are created, or none.
--   change_order_unscheduled       the approved Change Orders that still have lines waiting for an event of
--                                  their own, with those lines: what the Calendar lists as "Unscheduled COs".

begin;

set local lock_timeout = '5s';

-- The approval emails -------------------------------------------------------------------------------------

create table valtrim.change_order_approval_emails (
  id uuid primary key default gen_random_uuid(),
  -- A Change Order that is deleted takes its record with it.
  change_order_id bigint not null
    references valtrim.change_orders(id) on delete cascade,
  line_count integer not null check (line_count >= 1),
  recipients text[] not null check (cardinality(recipients) between 1 and 10),
  subject text not null check (char_length(subject) between 1 and 200),
  -- The mailbox it left from.
  sent_from text not null check (btrim(sent_from) <> ''),
  -- Our own reference of the request: the same request is never sent twice.
  provider_message_id text unique,
  sent_by uuid references valtrim.app_users(id) on delete set null,
  sent_at timestamptz not null default now()
);

create index change_order_approval_emails_change_order_idx
  on valtrim.change_order_approval_emails (change_order_id, sent_at desc);

alter table valtrim.change_order_approval_emails enable row level security;

revoke all on valtrim.change_order_approval_emails from public, anon, authenticated;
grant select on valtrim.change_order_approval_emails to authenticated;
grant select, insert, update, delete on valtrim.change_order_approval_emails to service_role;

create policy change_order_approval_emails_select
on valtrim.change_order_approval_emails for select to authenticated
using ((select private.is_active_user()));

comment on table valtrim.change_order_approval_emails is
  'Record of the emails that told the Job Coordinator and Scheduling that an Extra / Change Order was approved, with its Lots and Scope of Work. Written only by the change-order-approved-email Edge Function.';

-- Several events of their own at once --------------------------------------------------------------------

-- `p_events` is a JSON array of { scheduled_date: 'YYYY-MM-DD', line_ids: [1, 2], note?: '...' }: one event
-- each. Every rule of a single event applies (an approved Change Order, lines of it that are not charged
-- with EXT, DM or HW and are in no event, a date that is not in the past). If one cannot be created, none is.
-- Returns the ids of the events, in the order given.
create function private.create_change_order_events(p_change_order_id bigint, p_events jsonb)
returns bigint[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_ids bigint[] := '{}'::bigint[];
  v_lines bigint[];
begin
  perform private.require_change_order_event_writer();

  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    raise exception 'The events must be a JSON array' using errcode = '23514';
  end if;
  if jsonb_array_length(p_events) not between 1 and 500 then
    raise exception 'Create between 1 and 500 events at a time' using errcode = '23514';
  end if;

  for v_item in select value from jsonb_array_elements(p_events) loop
    if jsonb_typeof(v_item) <> 'object'
       or jsonb_typeof(v_item->'scheduled_date') is distinct from 'string'
       or v_item->>'scheduled_date' !~ '^\d{4}-\d{2}-\d{2}$'
       or jsonb_typeof(v_item->'line_ids') is distinct from 'array'
       or exists (
         select 1 from jsonb_array_elements(v_item->'line_ids') line_id
         where jsonb_typeof(line_id) <> 'number' or line_id::text !~ '^[1-9][0-9]*$'
       )
       or coalesce(jsonb_typeof(v_item->'note'), 'null') not in ('string', 'null') then
      raise exception 'Every event needs its date (YYYY-MM-DD) and its lines' using errcode = '23514';
    end if;

    select coalesce(array_agg(line_id::text::bigint), '{}'::bigint[])
    into v_lines
    from jsonb_array_elements(v_item->'line_ids') line_id;

    v_ids := v_ids || private.create_change_order_event(
      p_change_order_id,
      (v_item->>'scheduled_date')::date,
      v_lines,
      v_item->>'note'
    );
  end loop;

  return v_ids;
end;
$$;

create function valtrim.create_change_order_events(p_change_order_id bigint, p_events jsonb)
returns bigint[]
language sql
security invoker
set search_path = ''
as $$
  select private.create_change_order_events(p_change_order_id, p_events);
$$;

revoke execute on function
  private.create_change_order_events(bigint, jsonb),
  valtrim.create_change_order_events(bigint, jsonb)
from public, anon, authenticated;

grant execute on function
  private.create_change_order_events(bigint, jsonb),
  valtrim.create_change_order_events(bigint, jsonb)
to authenticated, service_role;

comment on function valtrim.create_change_order_events(bigint, jsonb) is
  'Schedules several events of their own for lines of an approved Change Order in one go (all or none): [{ scheduled_date, line_ids, note? }]. ADMIN, PROJECT_MANAGEMENT and SCHEDULING.';

-- The approved Change Orders still waiting for an event ---------------------------------------------------

-- One row per approved Change Order with at least one line that is not charged with an EXT, DM or HW event
-- and is in no event of its own yet, with those lines (a Lot, or a line without a Lot by its `location`).
create view valtrim.change_order_unscheduled
with (security_invoker = true)
as
select
  change_order.id as change_order_id,
  change_order.change_order_number,
  change_order.po_co_number,
  change_order.approved_at,
  change_order.job_id,
  job.code as job_code,
  job.community,
  change_order.builder_id,
  builder.name as builder_name,
  waiting.line_count,
  waiting.lines
from valtrim.change_orders change_order
join valtrim.jobs job on job.id = change_order.job_id
join valtrim.builders builder on builder.id = change_order.builder_id
join lateral (
  select
    count(*) as line_count,
    jsonb_agg(
      jsonb_build_object(
        'line_id', line.id,
        'lot_id', line.lot_id,
        'phase_code', line.phase_code,
        'building', line.building,
        'lot_number', line.lot_number,
        'plan_code', line.plan_code,
        'location', line.location,
        'scope_of_work', line.scope_of_work
      )
      order by line.line_number
    ) as lines
  from valtrim.change_order_lines line
  where line.change_order_id = change_order.id
    and line.billing_event is null
    and not exists (
      select 1 from valtrim.change_order_event_lots event_lot where event_lot.line_id = line.id
    )
) waiting on waiting.line_count > 0
where change_order.status = 'APPROVED';

revoke all on valtrim.change_order_unscheduled from public, anon, authenticated;
grant select on valtrim.change_order_unscheduled to authenticated, service_role;

comment on view valtrim.change_order_unscheduled is
  'Approved Change Orders with lines that still wait for an event of their own on the Calendar (not charged with EXT, DM or HW and in no event), with those lines.';

notify pgrst, 'reload schema';

commit;
