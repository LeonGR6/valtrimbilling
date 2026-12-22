-- Findings 10 and 29 (block 2 of the correction plan, 22 Dec 2026; decision D1, option B).
--
-- 29. A technician with upcoming visits cannot be deactivated: their visits would keep their
-- name, remind the customer and complete on their own with nobody going. The message says what
-- stops it; the screen lists the visits. It is the other half of validate_service_appointment,
-- which only lets active technicians have a visit. Days offered to a customer do not stop it:
-- a proposal that was sent is not cancelled.
--
-- 10. A customer who accepts one of those days reads that it is no longer available, and the
-- coordinator who sent the proposal gets an email (OFFERED_DAY_UNAVAILABLE), claimed and tried
-- again like the other notices of the customer's answer.
begin;

create function private.keep_technician_with_visits_active()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_visits integer;
begin
  select count(*) into v_visits
  from valtrim.service_appointments appointment
  where appointment.is_current
    and appointment.technician_ids @> array[new.id]
    and appointment.state not in ('COMPLETED', 'CANCELLED')
    and appointment.window_ends_at > pg_catalog.now();
  if v_visits > 0 then
    raise exception '% has % upcoming %. Move % to another technician before deactivating.',
      new.name, v_visits, case v_visits when 1 then 'visit' else 'visits' end,
      case v_visits when 1 then 'it' else 'them' end
      using errcode = '55000';
  end if;
  return new;
end;
$$;
revoke all on function private.keep_technician_with_visits_active() from public, anon, authenticated;
comment on function private.keep_technician_with_visits_active() is
  'Integrity only (D1, 22 Dec 2026): nobody with upcoming Customer Service visits is deactivated.';

create trigger people_keep_technician_with_visits_active
before update of is_active on valtrim.people
for each row when (old.is_active and not new.is_active)
execute function private.keep_technician_with_visits_active();

alter table valtrim.service_reminder_deliveries
  drop constraint service_reminder_deliveries_kind_check,
  add constraint service_reminder_deliveries_kind_check check (
    kind in (
      'PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED', 'VISIT_REMINDER', 'PROPOSAL_INVITATION',
      'CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED', 'CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER',
      'OFFERED_DAY_UNAVAILABLE', 'PICKED_DAY_SOON', 'PICKED_DAY_STARTED'
    )
  );

-- Same functions as before, with the new notice among the emails sent when someone acts.
create or replace function valtrim.start_customer_service_email(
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
  if p_kind not in ('CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED', 'CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER', 'OFFERED_DAY_UNAVAILABLE') then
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

CREATE OR REPLACE FUNCTION valtrim.claim_customer_service_reminders(p_kind text, p_target_ids bigint[], p_max_attempts integer, p_lease_minutes integer)
 RETURNS TABLE(target_id bigint, attempt integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_column
declare
  v_due record;
begin
  if p_kind not in (
    'PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED', 'VISIT_REMINDER', 'PROPOSAL_INVITATION',
    'CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED', 'CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER', 'OFFERED_DAY_UNAVAILABLE',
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
      where p_kind in ('CUSTOMER_CONFIRMATION', 'VISIT_MOVED', 'VISIT_CANCELLED', 'CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER', 'OFFERED_DAY_UNAVAILABLE')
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
$function$;

commit;
