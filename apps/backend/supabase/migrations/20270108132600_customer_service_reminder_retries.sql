-- Plan v2 step 1.3 (finding A3), decided 30 Nov 2026: reminders with a claim, retries and
-- Resend. Covers the four emails customer-service-proposal-reminders and
-- customer-service-visit-reminders send on their own: the proposal reminder (24 h), the
-- visit reminder (business day before), and the coordinator's Builder-call (48 h) and
-- days-passed notices.
--
-- Until now each one was marked as sent BEFORE it was sent, with a single attempt: a run
-- cut in the middle of a batch left the rest marked and never sent, without a trace (the
-- visit reminder failed silently), and a passing Microsoft error was never retried.
--
-- Now each reminder has a row here and goes CLAIMED -> SENT or RETRY or FAILED:
-- - CLAIMED: a run took it for a few minutes (claimed_until). If the run stops, the claim
--   expires and the next run takes it again.
-- - RETRY: a passing error (Microsoft busy, sign-in failed); tried again from
--   next_attempt_at, within the email hours.
-- - SENT or FAILED: done. Only then is the reminder's own column set (reminder_sent_at,
--   builder_call_notified_at, days_passed_notified_at, visit_reminder_sent_at), so it
--   stops being due. FAILED shows in Customer Service with a Resend button.
-- The number of attempts, the claim length and when to retry are decided by the Edge
-- Functions and passed in; the database only keeps the record and the claims.
begin;

create table valtrim.service_reminder_deliveries (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED', 'VISIT_REMINDER')),
  -- The proposal (proposal reminder and coordinator notices) or the appointment (visit reminder).
  target_id bigint not null,
  request_id bigint not null references valtrim.service_requests(id) on delete cascade,
  status text not null check (status in ('CLAIMED', 'RETRY', 'SENT', 'FAILED')),
  attempts integer not null default 0 check (attempts >= 0),
  claimed_until timestamptz,
  next_attempt_at timestamptz,
  last_error varchar(500),
  sent_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint service_reminder_deliveries_target_key unique (kind, target_id),
  constraint service_reminder_deliveries_claim_check check (status <> 'CLAIMED' or claimed_until is not null),
  constraint service_reminder_deliveries_retry_check check (status <> 'RETRY' or next_attempt_at is not null),
  constraint service_reminder_deliveries_sent_check check (status <> 'SENT' or sent_at is not null),
  constraint service_reminder_deliveries_failed_check check (status <> 'FAILED' or (failed_at is not null and last_error is not null))
);
comment on table valtrim.service_reminder_deliveries is
  'One row per automatic Customer Service reminder or coordinator notice: its claim, attempts and result (plan v2 step 1.3). Written by the Edge Functions through RPCs; read by whoever works Customer Service.';
create index service_reminder_deliveries_failed_idx on valtrim.service_reminder_deliveries (failed_at) where status = 'FAILED';
create index service_reminder_deliveries_request_idx on valtrim.service_reminder_deliveries (request_id);

create trigger service_reminder_deliveries_set_updated_at
before update on valtrim.service_reminder_deliveries
for each row execute function valtrim.set_updated_at();

alter table valtrim.service_reminder_deliveries enable row level security;
revoke all on valtrim.service_reminder_deliveries from public, anon, authenticated, service_role;
grant select on valtrim.service_reminder_deliveries to authenticated, service_role;
create policy service_reminder_deliveries_select
on valtrim.service_reminder_deliveries for select to authenticated
using ((select private.has_customer_service_access()));

-- The reminder's own column marks it as done (sent, or failed for good), as the system.
create function private.close_customer_service_reminder_target(p_kind text, p_target_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.set_config('valtrim.system_actor', 'on', true);
  if p_kind = 'VISIT_REMINDER' then
    update valtrim.service_appointments appointment
    set visit_reminder_sent_at = coalesce(appointment.visit_reminder_sent_at, pg_catalog.now())
    where appointment.id = p_target_id;
  elsif p_kind = 'PROPOSAL_REMINDER' then
    update valtrim.service_proposals proposal
    set reminder_sent_at = coalesce(proposal.reminder_sent_at, pg_catalog.now())
    where proposal.id = p_target_id;
  elsif p_kind = 'BUILDER_CALL' then
    update valtrim.service_proposals proposal
    set builder_call_notified_at = coalesce(proposal.builder_call_notified_at, pg_catalog.now())
    where proposal.id = p_target_id;
  elsif p_kind = 'DAYS_PASSED' then
    update valtrim.service_proposals proposal
    set days_passed_notified_at = coalesce(proposal.days_passed_notified_at, pg_catalog.now())
    where proposal.id = p_target_id;
  end if;
  perform pg_catalog.set_config('valtrim.system_actor', '', true);
end;
$$;
revoke all on function private.close_customer_service_reminder_target(text, bigint)
  from public, anon, authenticated, service_role;

-- Takes the listed reminders that are still due and free: never claimed, waiting for a
-- retry whose time came, or claimed by a run that stopped. Returns each one with its
-- attempt number. A run that stopped after the last attempt counts that attempt as failed.
create function valtrim.claim_customer_service_reminders(
  p_kind text,
  p_target_ids bigint[],
  p_max_attempts integer,
  p_lease_minutes integer
)
returns table (target_id bigint, attempt integer)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_due record;
begin
  if p_kind not in ('PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED', 'VISIT_REMINDER') then
    raise exception 'Unknown reminder' using errcode = '22023';
  end if;
  if coalesce(p_max_attempts, 0) < 1 or coalesce(p_lease_minutes, 0) < 1 then
    raise exception 'Attempts and claim length must be positive' using errcode = '22023';
  end if;
  if p_target_ids is null or cardinality(p_target_ids) = 0 then
    return;
  end if;

  for v_due in
    select due.id, due.request_id
    from (
      select proposal.id, proposal.request_id
      from valtrim.service_proposals proposal
      where p_kind <> 'VISIT_REMINDER'
        and proposal.id = any(p_target_ids)
        and proposal.status = 'SENT'
        and case p_kind
          when 'PROPOSAL_REMINDER' then proposal.reminder_sent_at
          when 'BUILDER_CALL' then proposal.builder_call_notified_at
          else proposal.days_passed_notified_at
        end is null
      union all
      select appointment.id, appointment.request_id
      from valtrim.service_appointments appointment
      where p_kind = 'VISIT_REMINDER'
        and appointment.id = any(p_target_ids)
        and appointment.is_current
        and appointment.state = 'SCHEDULED'
        and appointment.visit_reminder_sent_at is null
    ) due
    order by due.id
  loop
    update valtrim.service_reminder_deliveries delivery
    set status = 'FAILED', claimed_until = null, failed_at = pg_catalog.now(),
        last_error = 'The automatic run stopped before this email was sent.'
    where delivery.kind = p_kind
      and delivery.target_id = v_due.id
      and delivery.status = 'CLAIMED'
      and delivery.claimed_until <= pg_catalog.now()
      and delivery.attempts >= p_max_attempts;
    if found then
      perform private.close_customer_service_reminder_target(p_kind, v_due.id);
      continue;
    end if;

    insert into valtrim.service_reminder_deliveries as delivery
      (kind, target_id, request_id, status, attempts, claimed_until)
    values (p_kind, v_due.id, v_due.request_id, 'CLAIMED', 1,
      pg_catalog.now() + pg_catalog.make_interval(mins => p_lease_minutes))
    on conflict (kind, target_id) do update
    set status = 'CLAIMED',
        attempts = delivery.attempts + 1,
        claimed_until = excluded.claimed_until,
        next_attempt_at = null
    where (delivery.status = 'RETRY' and delivery.next_attempt_at <= pg_catalog.now())
       or (delivery.status = 'CLAIMED' and delivery.claimed_until <= pg_catalog.now())
    returning delivery.target_id, delivery.attempts into target_id, attempt;
    if found then
      return next;
    end if;
  end loop;
end;
$$;
revoke all on function valtrim.claim_customer_service_reminders(text, bigint[], integer, integer)
  from public, anon, authenticated;
grant execute on function valtrim.claim_customer_service_reminders(text, bigint[], integer, integer) to service_role;

-- Records how one claimed (or waiting) reminder ended. SENT and FAILED close it.
create function valtrim.finish_customer_service_reminder(
  p_kind text,
  p_target_id bigint,
  p_outcome text,
  p_error text default null,
  p_retry_at timestamptz default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_outcome not in ('SENT', 'RETRY', 'FAILED') then
    raise exception 'Unknown reminder outcome' using errcode = '22023';
  end if;
  if p_outcome = 'RETRY' and p_retry_at is null then
    raise exception 'A retry needs its time' using errcode = '22023';
  end if;

  update valtrim.service_reminder_deliveries delivery
  set status = p_outcome,
      claimed_until = null,
      next_attempt_at = case when p_outcome = 'RETRY' then p_retry_at end,
      sent_at = case when p_outcome = 'SENT' then pg_catalog.now() else delivery.sent_at end,
      failed_at = case when p_outcome = 'FAILED' then pg_catalog.now() else delivery.failed_at end,
      last_error = case
        when p_outcome = 'SENT' then null
        else left(coalesce(nullif(btrim(p_error), ''), 'The email was not sent.'), 500)
      end
  where delivery.kind = p_kind
    and delivery.target_id = p_target_id
    and delivery.status in ('CLAIMED', 'RETRY');
  if not found then
    return false;
  end if;
  if p_outcome in ('SENT', 'FAILED') then
    perform private.close_customer_service_reminder_target(p_kind, p_target_id);
  end if;
  return true;
end;
$$;
revoke all on function valtrim.finish_customer_service_reminder(text, bigint, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function valtrim.finish_customer_service_reminder(text, bigint, text, text, timestamptz) to service_role;

-- Resend from Customer Service: takes a failed reminder again for one manual attempt. The
-- Edge Function checks the coordinator's role and that the reminder still applies first.
create function valtrim.claim_customer_service_reminder_resend(p_delivery_id bigint, p_lease_minutes integer)
returns table (kind text, target_id bigint, request_id bigint)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  if coalesce(p_lease_minutes, 0) < 1 then
    raise exception 'The claim length must be positive' using errcode = '22023';
  end if;
  return query
  update valtrim.service_reminder_deliveries delivery
  set status = 'CLAIMED',
      attempts = delivery.attempts + 1,
      claimed_until = pg_catalog.now() + pg_catalog.make_interval(mins => p_lease_minutes)
  where delivery.id = p_delivery_id
    and delivery.status = 'FAILED'
  returning delivery.kind, delivery.target_id, delivery.request_id;
end;
$$;
revoke all on function valtrim.claim_customer_service_reminder_resend(bigint, integer) from public, anon, authenticated;
grant execute on function valtrim.claim_customer_service_reminder_resend(bigint, integer) to service_role;

-- The claim-before-send RPCs this replaces.
drop function valtrim.mark_customer_service_proposal_reminders(bigint[]);
drop function valtrim.mark_customer_service_proposal_notices(text, bigint[]);
drop function valtrim.mark_customer_service_visit_reminders(bigint[]);

notify pgrst, 'reload schema';

commit;
