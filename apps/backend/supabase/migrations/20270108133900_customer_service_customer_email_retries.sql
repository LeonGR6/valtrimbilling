-- Findings M1 and M2 (decided 7 Dec 2026): the emails sent when someone acts get retries and
-- Resend, and the coordinator is told when the day a customer picked is still not approved.
--
-- M1. Until now these emails were sent once, when the coordinator or the customer acted:
-- - to the customer: the confirmation of a visit (registered by phone, accepted on the
--   proposal page or recorded by the coordinator), and the visit moved and visit cancelled
--   emails;
-- - to the coordinator: the customer picked another day, or asked for a call.
-- A passing Microsoft error lost them, and the ones the coordinator sent never showed in the
-- system status. Now each one is one more row of service_reminder_deliveries, created CLAIMED
-- by valtrim.start_customer_service_email when it is first sent, with what the database does
-- not keep (the mailbox, the text the coordinator wrote, the previous day of a moved visit,
-- when to call) in payload, so a retry sends the same email. A passing error is tried again
-- every 15 minutes, up to 3 attempts, at any hour (customer-service-proposal-reminders); one
-- that fails for good shows in the system status with Resend.
--
-- M2. The coordinator who sent the proposal gets a notice the business day before the day the
-- customer picked, from 8:00 AM, if it is still not approved (PICKED_DAY_SOON), and another
-- when its arrival window starts without approval (PICKED_DAY_STARTED). Each is claimed only
-- while the day is still held for the customer (service_proposal_holds).
--
-- SKIPPED: an email that no longer applies when its turn comes (the visit was moved, the day
-- was approved, emails are off) is closed without sending and without showing as failed.
begin;

alter table valtrim.service_reminder_deliveries
  drop constraint service_reminder_deliveries_kind_check,
  add constraint service_reminder_deliveries_kind_check check (
    kind in (
      'PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED', 'VISIT_REMINDER', 'PROPOSAL_INVITATION',
      'CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED', 'CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER',
      'PICKED_DAY_SOON', 'PICKED_DAY_STARTED'
    )
  ),
  drop constraint service_reminder_deliveries_status_check,
  add constraint service_reminder_deliveries_status_check check (status in ('CLAIMED', 'RETRY', 'SENT', 'FAILED', 'SKIPPED')),
  add constraint service_reminder_deliveries_skipped_check check (status <> 'SKIPPED' or last_error is not null),
  add column payload jsonb,
  add constraint service_reminder_deliveries_payload_check check (payload is null or jsonb_typeof(payload) = 'object');
comment on table valtrim.service_reminder_deliveries is
  'One row per Customer Service email sent with a claim, attempts and result: the automatic reminders and coordinator notices (plan v2 step 1.3), the proposal invitations (step 1.4), and the emails sent when someone acts and the picked-day notices (M1 and M2, 7 Dec 2026). Written by the Edge Functions through RPCs; read by whoever has Customer Service access.';
comment on column valtrim.service_reminder_deliveries.target_id is
  'The proposal (proposal reminder, invitation and coordinator notices) or the appointment (visit reminder, confirmation, visit moved: the new visit, visit cancelled: the cancelled one).';
comment on column valtrim.service_reminder_deliveries.payload is
  'What a retry needs that the database does not keep: the sender mailbox, the greeting and message the coordinator wrote, the previous day of a moved visit, when to call the customer (M1, 7 Dec 2026). Null for the other emails.';

-- The first attempt of an email sent when someone acts, claimed for the Edge Function that
-- sends it. False when it was already started (a repeated click): nothing is sent twice.
create function valtrim.start_customer_service_email(
  p_kind text,
  p_target_id bigint,
  p_request_id bigint,
  p_payload jsonb,
  p_lease_minutes integer
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_kind not in ('CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED', 'CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER') then
    raise exception 'Only an email sent when someone acts starts here' using errcode = '22023';
  end if;
  if p_target_id is null or p_request_id is null or coalesce(p_lease_minutes, 0) < 1 then
    raise exception 'The email, its request and a positive claim length are required' using errcode = '22023';
  end if;
  insert into valtrim.service_reminder_deliveries (kind, target_id, request_id, status, attempts, claimed_until, payload)
  values (p_kind, p_target_id, p_request_id, 'CLAIMED', 1,
    pg_catalog.now() + pg_catalog.make_interval(mins => p_lease_minutes), p_payload)
  on conflict (kind, target_id) do nothing;
  return found;
end;
$$;
revoke all on function valtrim.start_customer_service_email(text, bigint, bigint, jsonb, integer)
  from public, anon, authenticated;
grant execute on function valtrim.start_customer_service_email(text, bigint, bigint, jsonb, integer) to service_role;
comment on function valtrim.start_customer_service_email(text, bigint, bigint, jsonb, integer) is
  'Service role only. Claims the first attempt of an email sent when someone acts (M1, 7 Dec 2026) and keeps its payload for the retries; false when it was already started.';

-- The claim of 1.3 and 1.4, with the new emails:
-- - an email sent when someone acts is taken again only while its row waits for a retry or
--   was left by a run that stopped; the Edge Function checks it still applies;
-- - a picked-day notice only while the day the customer picked is still held.
create or replace function valtrim.claim_customer_service_reminders(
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
  if p_kind not in (
    'PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED', 'VISIT_REMINDER', 'PROPOSAL_INVITATION',
    'CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED', 'CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER',
    'PICKED_DAY_SOON', 'PICKED_DAY_STARTED'
  ) then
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
      where p_kind in ('PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED')
        and proposal.id = any(p_target_ids)
        and proposal.status = 'SENT'
        and case p_kind
          when 'PROPOSAL_REMINDER' then proposal.reminder_sent_at
          when 'BUILDER_CALL' then proposal.builder_call_notified_at
          else proposal.days_passed_notified_at
        end is null
        and not exists (
          select 1 from valtrim.service_reminder_deliveries invitation
          where invitation.kind = 'PROPOSAL_INVITATION'
            and invitation.target_id = proposal.id
            and invitation.status <> 'SENT'
        )
      union all
      select proposal.id, proposal.request_id
      from valtrim.service_proposals proposal
      where p_kind = 'PROPOSAL_INVITATION'
        and proposal.id = any(p_target_ids)
        and proposal.status = 'SENT'
        and exists (
          select 1 from valtrim.service_reminder_deliveries invitation
          where invitation.kind = 'PROPOSAL_INVITATION'
            and invitation.target_id = proposal.id
            and invitation.status in ('CLAIMED', 'RETRY')
        )
      union all
      select appointment.id, appointment.request_id
      from valtrim.service_appointments appointment
      where p_kind = 'VISIT_REMINDER'
        and appointment.id = any(p_target_ids)
        and appointment.is_current
        and appointment.state = 'SCHEDULED'
        and appointment.visit_reminder_sent_at is null
      union all
      select delivery.target_id, delivery.request_id
      from valtrim.service_reminder_deliveries delivery
      where p_kind in ('CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED', 'CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER')
        and delivery.kind = p_kind
        and delivery.target_id = any(p_target_ids)
        and delivery.status in ('CLAIMED', 'RETRY')
      union all
      select hold.proposal_id, hold.request_id
      from valtrim.service_proposal_holds hold
      where p_kind in ('PICKED_DAY_SOON', 'PICKED_DAY_STARTED')
        and hold.proposal_id = any(p_target_ids)
        and hold.picked_by_customer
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

-- How one claimed (or waiting) email ended. SENT, FAILED and SKIPPED close it; SKIPPED keeps
-- why in last_error and never shows as failed.
create or replace function valtrim.finish_customer_service_reminder(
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
  if p_outcome not in ('SENT', 'RETRY', 'FAILED', 'SKIPPED') then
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
  if p_outcome in ('SENT', 'FAILED', 'SKIPPED') then
    perform private.close_customer_service_reminder_target(p_kind, p_target_id);
  end if;
  return true;
end;
$$;

notify pgrst, 'reload schema';

commit;
