-- Block 5 of the correction plan (decided 23 Dec 2026).
--
-- 1. D6: an invitation that goes out on a retry counted its 24-hour reminder and its 48-hour
--    Builder call from when the proposal was prepared. E.g. prepared Monday 5:50 PM and sent
--    Tuesday 8:00 AM: the customer got the reminder 10 hours later. sent_at now moves to when the
--    invitation goes out.
-- 2. D7: the customer picks another day and the coordinator sends another proposal instead, which
--    Microsoft 365 refuses. The customer never got it and still waits for the day they picked, so
--    that answer is open again and its day is held again, if nobody took it meanwhile.
--    invitation_failed_at marks the proposal that never went out.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table valtrim.service_proposals add column invitation_failed_at timestamptz,
  add constraint service_proposals_invitation_failed_check
    check (invitation_failed_at is null or status = 'CANCELLED');
comment on column valtrim.service_proposals.invitation_failed_at is
  'When the invitation of this proposal failed for good, so the customer never received it (D7, 23 Dec 2026). It does not replace the answer the customer gave to an earlier proposal.';

-- Unchanged from 20270108132700 except for the invitation.
CREATE OR REPLACE FUNCTION private.close_customer_service_reminder_target(p_kind text, p_target_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        update valtrim.service_proposals set invitation_failed_at = pg_catalog.now() where id = p_target_id;
      end if;
    else
      -- It went out later than it was prepared: the 24 and 48 hours count from now (D6). The
      -- first attempt goes out within seconds, so it keeps its time.
      perform pg_catalog.set_config('valtrim.system_actor', 'on', true);
      update valtrim.service_proposals proposal
      set sent_at = pg_catalog.now(), updated_by = null
      where proposal.id = p_target_id and proposal.status = 'SENT'
        and proposal.sent_at < pg_catalog.now() - interval '1 minute'
        and proposal.reminder_sent_at is null and proposal.builder_contacted_at is null
        and exists (
          select 1 from valtrim.service_reminder_deliveries delivery
          where delivery.kind = p_kind and delivery.target_id = p_target_id and delivery.status = 'SENT'
        );
      perform pg_catalog.set_config('valtrim.system_actor', '', true);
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
$function$;

-- Unchanged from 20270108135300 except for the proposals that never went out.
create or replace view valtrim.service_proposal_holds
with (security_invoker = true) as
select
  option.id as option_id,
  option.option_number,
  proposal.id as proposal_id,
  proposal.request_id,
  request.folio,
  proposal.sent_at,
  option.technician_ids,
  option.window_starts_at,
  option.window_ends_at,
  option.starts_at,
  option.ends_at,
  option.pickup_minutes,
  proposal.status = 'COUNTER_PROPOSED' as picked_by_customer
from valtrim.service_proposal_options option
join valtrim.service_proposals proposal on proposal.id = option.proposal_id
join valtrim.service_requests request on request.id = proposal.request_id
where proposal.status = 'SENT'
   or (proposal.status = 'COUNTER_PROPOSED' and option.option_number = 3
     and request.workflow_stage = 'READY_TO_PROPOSE' and request.closed_at is null
     and proposal.answer_handled_at is null
     and not exists (
       select 1 from valtrim.service_proposals newer
       where newer.request_id = proposal.request_id and newer.id > proposal.id and newer.invitation_failed_at is null
     )
     -- While the refused proposal waited, this day was free: it is held again only if none of
     -- its technicians has a visit, an offered day or another customer's picked day at that time.
     and (
       not exists (
         select 1 from valtrim.service_proposals failed
         where failed.request_id = proposal.request_id and failed.id > proposal.id
       )
       or not exists (
         select 1 from valtrim.service_appointments visit
         where visit.is_current and visit.request_id <> proposal.request_id
           and visit.technician_ids && option.technician_ids
           and visit.starts_at < option.ends_at and visit.ends_at > option.starts_at
         union all
         select 1
         from valtrim.service_proposal_options taken
         join valtrim.service_proposals other on other.id = taken.proposal_id
         join valtrim.service_requests other_request on other_request.id = other.request_id
         where other.request_id <> proposal.request_id
           and taken.technician_ids && option.technician_ids
           and taken.starts_at < option.ends_at and taken.ends_at > option.starts_at
           and (other.status = 'SENT'
             or (other.status = 'COUNTER_PROPOSED' and taken.option_number = 3
               and other_request.workflow_stage = 'READY_TO_PROPOSE' and other_request.closed_at is null
               and other.answer_handled_at is null
               and not exists (
                 select 1 from valtrim.service_proposals after_other
                 where after_other.request_id = other.request_id and after_other.id > other.id
                   -- Two customers whose next proposals both failed: the first answer keeps the time.
                   and (after_other.invitation_failed_at is null or other.id > proposal.id)
               )))
       )
     ));
comment on view valtrim.service_proposal_holds is
  'Days that occupy their technicians like appointments: the options of SENT proposals until the customer answers, and the other day a customer picked (picked_by_customer) until the coordinator approves or replaces it. A visit registered after the answer handles it (H-03). A newer proposal that never went out does not replace it (D7).';

notify pgrst, 'reload schema';
commit;
