-- Finding 2 (decided 8 Dec 2026, option A): a claimed email is never sent twice because a run
-- stopped while it was sending it.
--
-- Until now a claim left by a run that stopped was simply taken again. When the run had stopped
-- after Microsoft 365 took the email but before its result was recorded (the function ran out
-- of time, for example), the customer or the coordinator got it twice.
--
-- Now each attempt is marked as being sent (sending_started_at, with the mailbox it is sent
-- from) right before Microsoft 365 is called, and every email record (service_communications)
-- carries which claimed email it belongs to (metadata.delivery: kind and targetId). A claim
-- left by a run that stopped:
-- - without the mark is taken again, as before: nothing was sent;
-- - with the mark is never taken again on its own. If its record says it was sent, it is
--   closed as sent. If not, it fails for good with Resend in the system status and asks to
--   check the Sent folder of its mailbox first. A proposal's invitation counts as sent instead,
--   as an unknown result always did (plan v2 step 1.4): the 24-hour reminder carries its buttons.
begin;

alter table valtrim.service_reminder_deliveries
  add column sending_started_at timestamptz,
  add column sending_mailbox varchar(320);
comment on column valtrim.service_reminder_deliveries.sending_started_at is
  'When the current attempt was handed to Microsoft 365 (finding 2, 8 Dec 2026): set right before the email is sent and cleared when the attempt is recorded or the email is taken again. A claim left with it set may have gone out, so it is never sent again on its own.';
comment on column valtrim.service_reminder_deliveries.sending_mailbox is
  'The mailbox the current attempt is sent from, for the message when its result is unknown (finding 2, 8 Dec 2026).';

-- Marks a claimed email as being sent, right before Microsoft 365 is called. False when its
-- claim ended (another run may have it): the email is not sent then.
create function valtrim.mark_customer_service_email_sending(p_kind text, p_target_id bigint, p_mailbox text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update valtrim.service_reminder_deliveries delivery
  set sending_started_at = pg_catalog.now(),
      sending_mailbox = left(nullif(btrim(p_mailbox), ''), 320)
  where delivery.kind = p_kind
    and delivery.target_id = p_target_id
    and delivery.status = 'CLAIMED'
    and delivery.claimed_until > pg_catalog.now();
  return found;
end;
$$;
revoke all on function valtrim.mark_customer_service_email_sending(text, bigint, text) from public, anon, authenticated;
grant execute on function valtrim.mark_customer_service_email_sending(text, bigint, text) to service_role;
comment on function valtrim.mark_customer_service_email_sending(text, bigint, text) is
  'Service role only. Marks a claimed Customer Service email as being sent, right before Microsoft 365 is called (finding 2, 8 Dec 2026); false when its claim ended.';

-- Closes a claim left by a run that stopped while sending it (finding 2): sent when its record
-- says so (a proposal's invitation always), otherwise failed for good, asking to check the Sent
-- folder before resending. False when the claim was not left that way.
create function private.settle_stopped_customer_service_email(p_kind text, p_target_id bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_delivery valtrim.service_reminder_deliveries%rowtype;
  v_sent_at timestamptz;
begin
  select * into v_delivery
  from valtrim.service_reminder_deliveries delivery
  where delivery.kind = p_kind
    and delivery.target_id = p_target_id
    and delivery.status = 'CLAIMED'
    and delivery.claimed_until <= pg_catalog.now()
    and delivery.sending_started_at is not null
  for update;
  if not found then
    return false;
  end if;

  select min(communication.occurred_at) into v_sent_at
  from valtrim.service_communications communication
  where communication.request_id = v_delivery.request_id
    and communication.status = 'SENT'
    and communication.metadata -> 'delivery' @> pg_catalog.jsonb_build_object('kind', p_kind, 'targetId', p_target_id);

  if v_sent_at is not null or p_kind = 'PROPOSAL_INVITATION' then
    update valtrim.service_reminder_deliveries delivery
    set status = 'SENT', sent_at = coalesce(v_sent_at, v_delivery.sending_started_at),
        claimed_until = null, next_attempt_at = null, last_error = null,
        sending_started_at = null, sending_mailbox = null
    where delivery.id = v_delivery.id;
  else
    update valtrim.service_reminder_deliveries delivery
    set status = 'FAILED', failed_at = pg_catalog.now(),
        claimed_until = null, next_attempt_at = null,
        last_error = left('It is not known whether this email went out: the sending stopped before its result was recorded. '
          || 'Check the Sent folder of ' || coalesce(v_delivery.sending_mailbox, 'the mailbox it is sent from')
          || ' before resending it.', 500),
        sending_started_at = null, sending_mailbox = null
    where delivery.id = v_delivery.id;
  end if;
  perform private.close_customer_service_reminder_target(p_kind, p_target_id);
  return true;
end;
$$;
revoke all on function private.settle_stopped_customer_service_email(text, bigint) from public, anon, authenticated;

-- The claim of M1 and M2 (migration 20270108133900), with the claims left while sending
-- settled instead of taken again, and the mark cleared when an email is taken again.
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
    if private.settle_stopped_customer_service_email(p_kind, v_due.id) then
      continue;
    end if;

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
        next_attempt_at = null,
        sending_started_at = null,
        sending_mailbox = null
    where (delivery.status = 'RETRY' and delivery.next_attempt_at <= pg_catalog.now())
       or (delivery.status = 'CLAIMED' and delivery.claimed_until <= pg_catalog.now())
    returning delivery.target_id, delivery.attempts into target_id, attempt;
    if found then
      return next;
    end if;
  end loop;
end;
$$;

-- How one claimed (or waiting) email ended (migration 20270108133900), clearing the mark.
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
      end,
      sending_started_at = null,
      sending_mailbox = null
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

-- Resend (migration 20270108132700), clearing the mark of the attempt that failed.
create or replace function valtrim.claim_customer_service_reminder_resend(p_delivery_id bigint, p_lease_minutes integer)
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
      claimed_until = pg_catalog.now() + pg_catalog.make_interval(mins => p_lease_minutes),
      sending_started_at = null,
      sending_mailbox = null
  where delivery.id = p_delivery_id
    and delivery.status = 'FAILED'
    and delivery.kind <> 'PROPOSAL_INVITATION'
  returning delivery.kind, delivery.target_id, delivery.request_id;
end;
$$;

notify pgrst, 'reload schema';

commit;
