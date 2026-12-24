-- Finding H-04 (14 Dec 2026): the answer a coordinator records was dropped without a word
-- when the proposal already had an answer of the same kind.
--
-- The customer picks another day on the proposal page; a coordinator whose screen was not
-- refreshed yet records "other dates" with different dates and note. The function saw the
-- same status and returned alreadyRecorded without saving anything, and the screen said the
-- request was back in Ready to propose with the customer's dates: the coordinator's dates and
-- note were lost.
--
-- Now only the same answer again (same channel, dates, part of the day and note) is a
-- repeated click. Another answer from a coordinator is refused with 55000, which the screen
-- shows. The customer page keeps the first answer, as before. Otherwise unchanged from
-- 20261119120500.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function valtrim.decline_customer_service_proposal(
  p_actor_id uuid,
  p_proposal_id bigint,
  p_counter_dates date[],
  p_counter_day_part text,
  p_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_via valtrim.service_response_channel :=
    case when p_actor_id is null then 'CUSTOMER_LINK' else 'COORDINATOR' end;
  v_status valtrim.service_proposal_status :=
    case when p_counter_dates is null then 'REJECTED' else 'COUNTER_PROPOSED' end;
  v_note text := nullif(btrim(p_note), '');
  v_day_part valtrim.service_day_part;
  v_dates date[];
  v_today date;
  v_proposal valtrim.service_proposals%rowtype;
begin
  if p_actor_id is not null and not exists (
    select 1 from valtrim.app_users app_user
    where app_user.id = p_actor_id and app_user.is_active
      and private.user_has_customer_service_access(app_user.id)
  ) then
    raise exception 'You do not have permission to record Customer Service proposal answers'
      using errcode = '42501';
  end if;
  if char_length(v_note) > 1000 then
    raise exception 'Keep the note to 1,000 characters or fewer' using errcode = '22023';
  end if;

  if v_status = 'COUNTER_PROPOSED' then
    select (now() at time zone settings.time_zone)::date into strict v_today
    from valtrim.service_scheduling_settings settings where settings.id = 1;
    select array_agg(distinct counter_date order by counter_date) into v_dates
    from unnest(p_counter_dates) counter_date;
    if v_dates is null or array_position(v_dates, null) is not null
       or cardinality(v_dates) <> cardinality(p_counter_dates)
       or cardinality(v_dates) > 3 or v_dates[1] < v_today then
      raise exception 'Choose one to three different dates from today on' using errcode = '22023';
    end if;
    begin
      v_day_part := nullif(btrim(p_counter_day_part), '')::valtrim.service_day_part;
    exception
      when invalid_text_representation then
        raise exception 'Choose morning, midday or afternoon' using errcode = '22023';
    end;
  elsif nullif(btrim(p_counter_day_part), '') is not null then
    raise exception 'A part of the day goes with counter-proposed dates' using errcode = '22023';
  end if;

  select * into v_proposal from valtrim.service_proposals where id = p_proposal_id for update;
  if not found then
    raise exception 'The proposal was not found' using errcode = 'P0002';
  end if;
  if v_proposal.status = v_status then
    -- Finding H-04 (14 Dec 2026): only the same answer again is a repeated click. The
    -- customer page keeps the first answer, as before. A coordinator whose answer differs from
    -- the one stored (the customer's, or another coordinator's) is told, and nothing is saved.
    if v_via = 'CUSTOMER_LINK'
       or (v_proposal.response_via = v_via
         and v_proposal.counter_dates is not distinct from v_dates
         and v_proposal.counter_day_part is not distinct from v_day_part
         and v_proposal.customer_note is not distinct from v_note) then
      return jsonb_build_object('proposalId', p_proposal_id, 'requestId', v_proposal.request_id,
        'status', v_status, 'alreadyRecorded', true);
    end if;
    raise exception 'This proposal was already answered. Reload to see that answer; yours was not saved.'
      using errcode = '55000';
  end if;
  if v_proposal.status <> 'SENT' then
    raise exception 'This proposal was already answered or cancelled' using errcode = '55000';
  end if;

  if v_via = 'CUSTOMER_LINK' then
    perform pg_catalog.set_config('valtrim.system_actor', 'on', true);
  end if;

  update valtrim.service_proposals
  set status = v_status, responded_at = pg_catalog.now(), response_via = v_via,
      counter_dates = v_dates, counter_day_part = v_day_part, customer_note = v_note,
      updated_by = p_actor_id
  where id = p_proposal_id;

  update valtrim.service_requests
  set workflow_stage = case when v_status = 'REJECTED' then 'NEEDS_CONTACT' else 'READY_TO_PROPOSE' end::valtrim.service_request_workflow_stage,
      updated_by = p_actor_id
  where id = v_proposal.request_id and workflow_stage = 'AWAITING_CUSTOMER';

  perform pg_catalog.set_config('valtrim.system_actor', '', true);
  return jsonb_build_object('proposalId', p_proposal_id, 'requestId', v_proposal.request_id,
    'status', v_status, 'alreadyRecorded', false);
end;
$function$;

notify pgrst, 'reload schema';

commit;
