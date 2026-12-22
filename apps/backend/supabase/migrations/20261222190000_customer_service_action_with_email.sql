-- Finding 15 (block 2 of the correction plan, 22 Dec 2026): what someone does and the email it
-- sends are saved in one step.
--
-- The Edge Functions registered, moved or cancelled a visit (or recorded the customer's
-- answer) with one RPC and claimed its email with another (start_customer_service_email). A
-- function that stopped in between left the visit saved and no trace of its email: nobody
-- sent it and nothing showed it was missing. Now both happen in this one transaction, so the
-- run every 15 minutes sends an email whose function stopped.
--
-- No business rule lives here: each action keeps its own function, unchanged, and this only
-- calls it with its named arguments and claims the email.
begin;

create function valtrim.save_customer_service_action_with_email(
  p_action text,
  p_args jsonb,
  p_email_kind text,
  p_email_payload jsonb,
  p_lease_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_args record;
  v_result jsonb;
  v_started boolean := false;
begin
  -- Every argument of the six actions, converted as PostgREST does; the rest stay null.
  select * into v_args
  from jsonb_to_record(p_args) as args(
    p_actor_id uuid,
    p_request_id bigint,
    p_appointment_id bigint,
    p_proposal_id bigint,
    p_option_id bigint,
    p_expected_updated_at timestamptz,
    p_expected_request_updated_at timestamptz,
    p_expected_appointment_updated_at timestamptz,
    p_expected_appointment_ids bigint[],
    p_expected_option_ids bigint[],
    p_appointment jsonb,
    p_travel jsonb,
    p_option jsonb,
    p_reason valtrim.service_change_reason,
    p_note text,
    p_close_request boolean,
    p_duplicate_of_request_id bigint,
    p_counter_dates date[],
    p_counter_day_part text
  );

  case p_action
    when 'register_customer_service_appointment' then
      v_result := valtrim.register_customer_service_appointment(
        p_actor_id => v_args.p_actor_id,
        p_request_id => v_args.p_request_id,
        p_expected_request_updated_at => v_args.p_expected_request_updated_at,
        p_expected_appointment_ids => v_args.p_expected_appointment_ids,
        p_appointment => v_args.p_appointment,
        p_travel => v_args.p_travel,
        p_expected_option_ids => coalesce(v_args.p_expected_option_ids, '{}'::bigint[]));
    when 'reschedule_customer_service_appointment' then
      v_result := valtrim.reschedule_customer_service_appointment(
        p_actor_id => v_args.p_actor_id,
        p_appointment_id => v_args.p_appointment_id,
        p_expected_appointment_updated_at => v_args.p_expected_appointment_updated_at,
        p_expected_request_updated_at => v_args.p_expected_request_updated_at,
        p_expected_appointment_ids => v_args.p_expected_appointment_ids,
        p_expected_option_ids => v_args.p_expected_option_ids,
        p_appointment => v_args.p_appointment,
        p_travel => v_args.p_travel,
        p_reason => v_args.p_reason,
        p_note => v_args.p_note);
    when 'cancel_customer_service_visit' then
      v_result := valtrim.cancel_customer_service_visit(
        p_actor_id => v_args.p_actor_id,
        p_appointment_id => v_args.p_appointment_id,
        p_expected_updated_at => v_args.p_expected_updated_at,
        p_reason => v_args.p_reason,
        p_note => v_args.p_note,
        p_close_request => coalesce(v_args.p_close_request, false),
        p_duplicate_of_request_id => v_args.p_duplicate_of_request_id);
    when 'accept_customer_service_proposal' then
      v_result := valtrim.accept_customer_service_proposal(
        p_actor_id => v_args.p_actor_id,
        p_proposal_id => v_args.p_proposal_id,
        p_option_id => v_args.p_option_id);
    when 'choose_customer_service_proposal_day' then
      v_result := valtrim.choose_customer_service_proposal_day(
        p_proposal_id => v_args.p_proposal_id,
        p_option => v_args.p_option,
        p_counter_day_part => v_args.p_counter_day_part,
        p_note => v_args.p_note,
        p_expected_appointment_ids => v_args.p_expected_appointment_ids,
        p_expected_option_ids => v_args.p_expected_option_ids);
    when 'decline_customer_service_proposal' then
      v_result := valtrim.decline_customer_service_proposal(
        p_actor_id => v_args.p_actor_id,
        p_proposal_id => v_args.p_proposal_id,
        p_counter_dates => v_args.p_counter_dates,
        p_counter_day_part => v_args.p_counter_day_part,
        p_note => v_args.p_note);
    else
      raise exception 'Unknown Customer Service action' using errcode = '22023';
  end case;

  -- A repeated click returns the first result and sends nothing again.
  if not coalesce((v_result ->> 'alreadyRecorded')::boolean, false) then
    v_started := valtrim.start_customer_service_email(
      p_kind => p_email_kind,
      p_target_id => case
        when p_email_kind in ('CUSTOMER_PICKED_DAY', 'CALL_CUSTOMER') then (v_result ->> 'proposalId')::bigint
        else (v_result ->> 'appointmentId')::bigint
      end,
      p_request_id => (v_result ->> 'requestId')::bigint,
      p_payload => p_email_payload,
      p_lease_minutes => p_lease_minutes);
  end if;
  return v_result || jsonb_build_object('emailStarted', v_started);
end;
$$;

revoke all on function valtrim.save_customer_service_action_with_email(text, jsonb, text, jsonb, integer)
  from public, anon, authenticated;
grant execute on function valtrim.save_customer_service_action_with_email(text, jsonb, text, jsonb, integer)
  to service_role;

comment on function valtrim.save_customer_service_action_with_email(text, jsonb, text, jsonb, integer) is
  'Runs one Customer Service action (register, move or cancel a visit, or the customer''s answer) and claims its email in the same transaction, so an email whose function stops is sent by the run every 15 minutes. Adds emailStarted to the action''s result.';

notify pgrst, 'reload schema';

commit;
