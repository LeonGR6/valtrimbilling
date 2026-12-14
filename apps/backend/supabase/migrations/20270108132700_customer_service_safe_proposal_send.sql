-- Plan v2 step 1.4 (finding A4), 1 Dec 2026: a proposal records its invitation in the same
-- step that holds its days.
--
-- Until now send_customer_service_proposal held the days and the Edge Function emailed the
-- invitation afterwards. If the function stopped in between, the days stayed held without
-- an invitation, and sending again answered "already waiting".
--
-- Now the invitation is one more row of service_reminder_deliveries (plan v2 step 1.3),
-- kind PROPOSAL_INVITATION, created CLAIMED in the same transaction as the proposal. The
-- greeting and message the coordinator wrote stay on the proposal, so a retry sends the
-- same email. The Edge Function sends it and records SENT, RETRY (a passing Microsoft
-- error) or FAILED:
-- - A function that stops leaves its claim; customer-service-proposal-reminders sends the
--   invitation after the claim expires. A passing error is tried again 15 minutes later,
--   up to 3 attempts, within the email hours.
-- - FAILED closes the proposal and releases its days, as a refused invitation already did
--   at once: no day stays held for a customer who was never told. It cannot be resent.
-- - The 24-hour reminder and the coordinator's notices wait until the invitation is sent.
-- A proposal sent before this has no invitation row and counts as sent.
begin;

alter table valtrim.service_reminder_deliveries
  drop constraint service_reminder_deliveries_kind_check,
  add constraint service_reminder_deliveries_kind_check check (
    kind in ('PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED', 'VISIT_REMINDER', 'PROPOSAL_INVITATION')
  );
comment on table valtrim.service_reminder_deliveries is
  'One row per Customer Service email sent with a claim, attempts and result: the automatic reminders and coordinator notices (plan v2 step 1.3) and the proposal invitations (step 1.4). Written by the Edge Functions through RPCs; read by whoever has Customer Service access.';

alter table valtrim.service_proposals
  add column invitation jsonb,
  add constraint service_proposals_invitation_check check (
    invitation is null or (
      jsonb_typeof(invitation) = 'object'
      and jsonb_typeof(invitation -> 'greeting') = 'string'
      and jsonb_typeof(invitation -> 'message') = 'string'
    )
  );
comment on column valtrim.service_proposals.invitation is
  'The greeting and message the coordinator wrote for the invitation, so a retry sends the same email (plan v2 step 1.4). Null for proposals sent before it.';

-- The send now takes the invitation and claims it in the same transaction.
drop function valtrim.send_customer_service_proposal(uuid, bigint, timestamptz, bigint[], bigint[], text, jsonb, jsonb);

create function valtrim.send_customer_service_proposal(
  p_actor_id uuid,
  p_request_id bigint,
  p_expected_request_updated_at timestamptz,
  p_expected_appointment_ids bigint[],
  p_expected_option_ids bigint[],
  p_sender_mailbox text,
  p_options jsonb,
  p_travel jsonb,
  p_invitation jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_request valtrim.service_requests%rowtype;
  v_time_zone text;
  v_lock record;
  v_current_ids bigint[];
  v_proposal valtrim.service_proposals%rowtype;
  v_leg jsonb;
begin
  if not exists (
    select 1 from valtrim.app_users app_user
    where app_user.id = p_actor_id and app_user.is_active
      and private.user_has_customer_service_access(app_user.id)
  ) then
    raise exception 'You do not have permission to send Customer Service proposals'
      using errcode = '42501';
  end if;
  if p_options is null or jsonb_typeof(p_options) is distinct from 'array'
     or p_travel is null or jsonb_typeof(p_travel) is distinct from 'array' then
    raise exception 'Proposal options and travel information are required' using errcode = '22023';
  end if;
  if jsonb_array_length(p_options) not between 1 and 2 or exists (
    select 1 from jsonb_array_elements(p_options) option(value)
    where jsonb_typeof(option.value) is distinct from 'object'
       or jsonb_typeof(option.value -> 'technicianIds') is distinct from 'array'
       or option.value -> 'technicianIds' = '[]'::jsonb
       or option.value ->> 'windowStartsAt' is null
  ) then
    raise exception 'A proposal offers one or two options, each with technicians and a window'
      using errcode = '22023';
  end if;
  if nullif(btrim(p_sender_mailbox), '') is null then
    raise exception 'The sender mailbox is required' using errcode = '22023';
  end if;
  if p_invitation is not null and (
    jsonb_typeof(p_invitation) is distinct from 'object'
    or jsonb_typeof(p_invitation -> 'greeting') is distinct from 'string'
    or jsonb_typeof(p_invitation -> 'message') is distinct from 'string'
  ) then
    raise exception 'The invitation needs a greeting and a message' using errcode = '22023';
  end if;

  select settings.time_zone into strict v_time_zone
  from valtrim.service_scheduling_settings settings where settings.id = 1;

  -- Same locks as appointment registration, in one global (technician, day)
  -- order, so sends and registrations on those days run one at a time.
  begin
    for v_lock in
      select distinct technician_id, (slot.window_starts_at at time zone v_time_zone)::date as day
      from private.service_proposal_option_slots(p_options) slot
      cross join unnest(slot.technician_ids) technician_id
      order by 1, 2
    loop
      perform pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(format('service-appointments:%s:%s', v_lock.technician_id, v_lock.day), 0)
      );
    end loop;
  exception
    when data_exception then
      raise exception 'Proposal technicians or times have an invalid value' using errcode = '22023';
  end;

  select * into v_request from valtrim.service_requests where id = p_request_id for update;
  if not found then
    raise exception 'The Customer Service request was not found' using errcode = 'P0002';
  end if;
  if p_expected_request_updated_at is null
     or v_request.updated_at is distinct from p_expected_request_updated_at then
    raise exception 'This request changed after you opened it. Reload requests and review the plan again.'
      using errcode = '40001';
  end if;
  if v_request.workflow_stage not in ('READY_TO_PROPOSE', 'AWAITING_CUSTOMER', 'NEEDS_CONTACT')
     or v_request.closed_at is not null then
    raise exception 'Only an open request waiting for a proposal can be sent one'
      using errcode = '55000';
  end if;
  if exists (
    select 1 from valtrim.service_proposals proposal
    where proposal.request_id = p_request_id and proposal.status = 'SENT'
  ) then
    raise exception 'This request already has a proposal waiting for the customer. Cancel it before sending another.'
      using errcode = '55000';
  end if;

  if exists (
    select 1 from private.service_proposal_option_slots(p_options) slot
    where cardinality(slot.technician_ids) <> (
        select count(distinct technician_id) from unnest(slot.technician_ids) technician_id
      )
      or exists (
        select 1 from unnest(slot.technician_ids) technician_id
        where not exists (
          select 1 from valtrim.people person
          join valtrim.person_roles person_role
            on person_role.person_id = person.id and person_role.role = 'SERVICE_TECHNICIAN'
          where person.id = technician_id and person.is_active
        )
      )
  ) then
    raise exception 'Technicians must be distinct, active and have the SERVICE_TECHNICIAN role'
      using errcode = '23514';
  end if;

  -- The days the Edge Function validated must be unchanged: the same current
  -- appointments and the same held options for these technicians.
  select coalesce(array_agg(distinct appointment.id order by appointment.id), '{}'::bigint[])
  into v_current_ids
  from private.service_proposal_option_slots(p_options) slot
  join valtrim.service_appointments appointment
    on appointment.is_current
   and appointment.technician_ids && slot.technician_ids
   and (appointment.window_starts_at at time zone v_time_zone)::date
     = (slot.window_starts_at at time zone v_time_zone)::date;
  if v_current_ids is distinct from (
    select coalesce(array_agg(distinct expected.id order by expected.id), '{}'::bigint[])
    from unnest(coalesce(p_expected_appointment_ids, '{}'::bigint[])) expected(id)
  ) then
    raise exception 'The schedule changed. Review the plan again.' using errcode = '40001';
  end if;

  select coalesce(array_agg(distinct held.id order by held.id), '{}'::bigint[])
  into v_current_ids
  from private.service_proposal_option_slots(p_options) slot
  join valtrim.service_proposal_options held
    on held.technician_ids && slot.technician_ids
   and (held.window_starts_at at time zone v_time_zone)::date
     = (slot.window_starts_at at time zone v_time_zone)::date
  join valtrim.service_proposals proposal
    on proposal.id = held.proposal_id and proposal.status = 'SENT';
  if v_current_ids is distinct from (
    select coalesce(array_agg(distinct expected.id order by expected.id), '{}'::bigint[])
    from unnest(coalesce(p_expected_option_ids, '{}'::bigint[])) expected(id)
  ) then
    raise exception 'The schedule changed. Review the plan again.' using errcode = '40001';
  end if;

  insert into valtrim.service_proposals (request_id, sender_mailbox, invitation, created_by, updated_by)
  values (p_request_id, lower(btrim(p_sender_mailbox)), p_invitation, p_actor_id, p_actor_id)
  returning * into v_proposal;

  begin
    insert into valtrim.service_proposal_options (
      proposal_id, option_number, technician_ids, window_starts_at, window_ends_at,
      starts_at, ends_at, pickup_minutes
    )
    select v_proposal.id, slot.option_number, slot.technician_ids, slot.window_starts_at,
      slot.window_ends_at, slot.starts_at, slot.ends_at, slot.pickup_minutes
    from private.service_proposal_option_slots(p_options) slot;
  exception
    when data_exception then
      raise exception 'Proposal technicians or times have an invalid value' using errcode = '22023';
  end;

  for v_leg in select value from jsonb_array_elements(p_travel) loop
    insert into valtrim.service_travel_estimates (
      from_request_id, to_request_id, minutes, source, created_by, updated_by
    ) values (
      (v_leg ->> 'fromRequestId')::bigint, (v_leg ->> 'toRequestId')::bigint,
      (v_leg ->> 'minutes')::smallint, 'MANUAL', p_actor_id, p_actor_id
    )
    on conflict (from_request_id, to_request_id) do update
      set minutes = excluded.minutes, source = excluded.source, updated_by = excluded.updated_by;
  end loop;

  -- The invitation still to send, claimed for the Edge Function that is sending it (plan
  -- v2 step 1.4). The claim lasts as long as a reminder's (REMINDER_CLAIM_MINUTES): if the
  -- function stops, customer-service-proposal-reminders takes it after that.
  if p_invitation is not null then
    insert into valtrim.service_reminder_deliveries (kind, target_id, request_id, status, attempts, claimed_until)
    values ('PROPOSAL_INVITATION', v_proposal.id, p_request_id, 'CLAIMED', 1,
      pg_catalog.now() + pg_catalog.make_interval(mins => 10));
  end if;

  update valtrim.service_requests
  set workflow_stage = 'AWAITING_CUSTOMER', updated_by = p_actor_id
  where id = p_request_id and workflow_stage <> 'AWAITING_CUSTOMER';

  return jsonb_build_object(
    'proposalId', v_proposal.id,
    'publicId', v_proposal.public_id,
    'requestId', p_request_id,
    'optionIds', (
      select jsonb_agg(option.id order by option.option_number)
      from valtrim.service_proposal_options option where option.proposal_id = v_proposal.id
    ),
    'invitationClaimed', p_invitation is not null
  );
end;
$function$;

revoke all on function valtrim.send_customer_service_proposal(uuid, bigint, timestamptz, bigint[], bigint[], text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function valtrim.send_customer_service_proposal(uuid, bigint, timestamptz, bigint[], bigint[], text, jsonb, jsonb, jsonb)
  to service_role;
comment on function valtrim.send_customer_service_proposal(uuid, bigint, timestamptz, bigint[], bigint[], text, jsonb, jsonb, jsonb) is
  'Service role only. Stores a proposal validated by an Edge Function, holds its options, saves manual travel, moves the request to AWAITING_CUSTOMER and, with p_invitation, keeps its text and claims its invitation for sending (plan v2 step 1.4). Rejects a stale request or technician day with 40001.';

-- What closes each tracked email once it is done (sent, or failed for good). A failed
-- invitation closes its proposal and releases the days; the proposal's lock decides
-- against an answer that arrives at the same moment.
create or replace function private.close_customer_service_reminder_target(p_kind text, p_target_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
begin
  if p_kind = 'PROPOSAL_INVITATION' then
    if exists (
      select 1 from valtrim.service_reminder_deliveries delivery
      where delivery.kind = p_kind and delivery.target_id = p_target_id and delivery.status = 'FAILED'
    ) then
      select proposal.status::text into v_status
      from valtrim.service_proposals proposal where proposal.id = p_target_id for update;
      if v_status = 'SENT' then
        perform valtrim.close_customer_service_proposal(p_target_id, 'The invitation email could not be sent.');
      end if;
    end if;
    return;
  end if;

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

-- The claim of 1.3, with invitations: an invitation is taken again only when its row exists
-- (the send created it) and is waiting for a retry or was left by a run that stopped. The
-- reminder and notices of a proposal wait while its invitation is not sent.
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
  if p_kind not in ('PROPOSAL_REMINDER', 'BUILDER_CALL', 'DAYS_PASSED', 'VISIT_REMINDER', 'PROPOSAL_INVITATION') then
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

-- Resend takes a failed reminder again; a failed invitation already closed its proposal,
-- so it is never resent (a new proposal is sent instead).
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
      claimed_until = pg_catalog.now() + pg_catalog.make_interval(mins => p_lease_minutes)
  where delivery.id = p_delivery_id
    and delivery.status = 'FAILED'
    and delivery.kind <> 'PROPOSAL_INVITATION'
  returning delivery.kind, delivery.target_id, delivery.request_id;
end;
$$;

notify pgrst, 'reload schema';

commit;
