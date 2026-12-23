// Customer Service proposals for ADMIN/CUSTOMER_SERVICE staff (block B, steps B4 path b and B6).
//
// send     validates one or two days with the shared capacity rules, holds them through
//          send_customer_service_proposal and emails the invitation from the coordinator's
//          own mailbox. The same step claims the invitation (plan v2 step 1.4, 1 Dec 2026):
//          if this function stops before sending, the scheduled reminders send it later
//          instead of leaving the days held without one. A passing Microsoft error is tried
//          again 15 minutes later; if Microsoft refuses the email the system closes the
//          proposal at once, so nothing stays held for a customer who was never told. If
//          the outcome is unknown (a timeout), the days stay held and the coordinator checks
//          Sent Items.
//          A request still waiting on a proposal whose offered days all started gets the
//          new one: the system closes the old one first (decided 23 Nov 2026).
// accept   records that the customer accepted one option: it becomes the appointment and
//          the customer can get the same confirmation email as path a, with its retries
//          and Resend (M1, 7 Dec 2026).
// decline  records a rejection (the request needs contact) or a counter-proposal of one to
//          three dates (back to Ready to propose). Both release the held days.
// Cancelling a proposal (test mode only) has no capacity rule: the browser calls that RPC.
import { handlePreflight, json } from "../_shared/cors.ts";
import {
  AppointmentInputError,
  databaseErrorMessage,
  statusForDatabaseError,
} from "../_shared/customerServiceAppointments.ts";
import {
  type Actor,
  type AdminClient,
  applyCustomerEmail,
  authorizeCoordinator,
  closePassedProposal,
  withoutOwnHolds,
  customerEmailDeliveryFromEnv,
  deliverCustomerEmail,
  loadTechnicianDay,
  onlyChangedTravel,
  REQUEST_COLUMNS,
  RequestError,
} from "../_shared/customerServiceCoordinator.ts";
import {
  parseProposalAnswerInput,
  parseSendProposalInput,
  prepareInvitation,
  validateProposalOptions,
} from "../_shared/customerServiceProposals.ts";
import { proposalLinksFromEnv } from "../_shared/customerServiceProposalLink.ts";
import {
  finishReminder,
  invitationOutcome,
  REMINDER_RETRY_MINUTES,
  type ReminderSettlement,
  reminderSettlement,
  saveWithEmail,
  sendActionEmail,
} from "../_shared/customerServiceReminderRetries.ts";
import { sendVisitEmail } from "../_shared/customerServiceReminderSenders.ts";
import { loadCustomerServiceCalendarRules } from "../_shared/customerServiceHolidays.ts";
import { serviceClient } from "../_shared/supabase.ts";

const parse = <T>(read: () => T): T => {
  try {
    return read();
  } catch (error) {
    if (error instanceof AppointmentInputError) throw new RequestError(error.message, 400);
    throw error;
  }
};

function databaseFailure(error: { code?: string; message: string }): never {
  const status = statusForDatabaseError(error.code);
  if (status === 500) throw error;
  throw new RequestError(databaseErrorMessage(error), status);
}

async function send(actor: Actor, body: unknown) {
  let input = parse(() => parseSendProposalInput(body));
  if (!actor.email.trim()) {
    throw new RequestError("Your user has no email, so a proposal cannot be sent from your mailbox.", 422);
  }
  const admin = serviceClient();
  // Holidays are not business days: no day of a proposal can fall on one.
  await loadCustomerServiceCalendarRules(admin);
  const technicianIds = [...new Set(input.options.flatMap((option) => option.technicianIds))];
  const [requestResult, techniciansResult, ...days] = await Promise.all([
    admin.from("service_requests").select(REQUEST_COLUMNS).eq("id", input.requestId).maybeSingle(),
    admin.from("service_technician_roster").select("id, name, is_active").in("id", technicianIds),
    ...input.options.map((option) => loadTechnicianDay(admin, option.technicianIds, option.date)),
  ]);
  if (requestResult.error) throw requestResult.error;
  if (techniciansResult.error) throw techniciansResult.error;
  // A customer email corrected in the dialog is saved first; what follows checks the
  // request as it is after that.
  // deno-lint-ignore no-explicit-any
  const corrected = await applyCustomerEmail(admin, actor, requestResult.data as any, input);
  input = { ...input, expectedRequestUpdatedAt: corrected.expectedRequestUpdatedAt };
  const request = corrected.request;

  // Checked before holding anything: an invitation needs somewhere to go. Read once: after the
  // days are held, a failed read must not leave the coordinator thinking nothing was saved.
  const delivery = await customerEmailDeliveryFromEnv(admin);
  const invitation = request && prepareInvitation({
    input: input.invitation,
    request,
    options: input.options.map((option) => ({ date: option.date, windowStart: option.windowStart })),
    delivery,
  });
  if (invitation && !invitation.send) throw new RequestError(invitation.message, 422);

  const validation = validateProposalOptions({
    input,
    request,
    technicians: techniciansResult.data ?? [],
    days,
  });
  if (!validation.rpcArgs || !invitation?.send) {
    throw new RequestError("The proposal cannot be sent.", 422, validation.errors);
  }

  const replacedAt = await closePassedProposal(admin, request, input.expectedRequestUpdatedAt);
  const { data, error } = await admin.rpc("send_customer_service_proposal", {
    p_actor_id: actor.id,
    p_sender_mailbox: actor.email,
    ...validation.rpcArgs,
    ...(replacedAt
      ? {
        p_expected_request_updated_at: replacedAt,
        p_expected_option_ids: withoutOwnHolds(
          validation.rpcArgs.p_expected_option_ids,
          days.flatMap((day) => day.holds),
          input.requestId,
        ),
      }
      : {}),
    p_travel: await onlyChangedTravel(admin, validation.rpcArgs.p_travel),
    // Kept with the proposal and claimed in the same step (plan v2 step 1.4).
    p_invitation: input.invitation,
  });
  if (error) databaseFailure(error);

  // The other days the customer can pick when none of the offered ones works (step B5).
  // Finding H-22a (14 Dec 2026): tried twice, and a failure is told to the coordinator, since
  // the customer page then offers only the call.
  let alternativesMissing = false;
  if (input.alternatives.length) {
    const store = () => admin.from("service_proposals").update({ alternatives: input.alternatives }).eq("id", data.proposalId);
    let stored = await store();
    if (stored.error) stored = await store();
    if (stored.error) {
      alternativesMissing = true;
      console.error("The other days of a proposal were not stored.", stored.error.message);
    }
  }
  const sent = alternativesMissing ? { ...data, alternativesMissing } : data;
  // The final invitation carries the customer page's buttons when the links are set up.
  const links = await proposalLinksFromEnv(data.publicId, input.options.map((_option, index) => index + 1));
  const final = links
    ? prepareInvitation({
      input: input.invitation,
      request,
      options: input.options.map((option) => ({ date: option.date, windowStart: option.windowStart })),
      delivery,
      links,
    })
    : invitation;
  const { send: _send, ...email } = final.send ? final : invitation;
  const delivered = await deliverCustomerEmail({
    admin,
    actor,
    requestId: input.requestId,
    type: "APPOINTMENT_PROPOSAL",
    email,
    metadata: {
      proposalId: data.proposalId,
      options: input.options.map((option) => ({ date: option.date, windowStart: option.windowStart })),
    },
    mark: { kind: "PROPOSAL_INVITATION", targetId: data.proposalId },
  });
  // How the claimed invitation ended (plan v2 step 1.4). If this record fails, the claim
  // expires and the scheduled reminders take it again.
  const settlement: ReminderSettlement = reminderSettlement({ result: invitationOutcome(delivered), attempt: 1, now: new Date() });
  let recorded = true;
  try {
    await finishReminder(admin, "PROPOSAL_INVITATION", data.proposalId, settlement);
  } catch (error) {
    recorded = false;
    console.error("The invitation result was not recorded.", error instanceof Error ? error.message : error);
  }
  if (delivered.sent) {
    return json({ ok: true, ...sent, invitation: { status: "SENT", to: invitation.to, testMode: invitation.testMode } });
  }
  if (!delivered.certain) {
    return json({
      ok: true,
      ...sent,
      invitation: {
        status: "UNCERTAIN",
        message: `Microsoft 365 did not answer, so the invitation may not have been sent. The days stay held: check ` +
          `Sent Items in ${actor.email}. If it is not there, call the customer and record their answer.`,
      },
    });
  }

  if (settlement.outcome === "RETRY") {
    return json({
      ok: true,
      ...sent,
      invitation: {
        status: "RETRY",
        message: `The invitation did not go out yet: ${delivered.message} It is tried again on its own in about ` +
          `${REMINDER_RETRY_MINUTES} minutes (8:00 AM–6:00 PM), and the days stay held.`,
      },
    });
  }

  // Microsoft refused it: recording the failure closed the proposal and released the days.
  // If it could not be recorded, the proposal is closed here as before.
  if (recorded) {
    throw new RequestError(
      `The invitation was not sent, so the proposal was cancelled and its days released. ${delivered.message}`,
      502,
    );
  }
  const { error: closeError } = await admin.rpc("close_customer_service_proposal", {
    p_proposal_id: data.proposalId,
    p_reason: "The invitation email could not be sent.",
  });
  if (closeError) {
    console.error("A proposal whose invitation failed was not closed.", closeError.message);
    throw new RequestError(
      `The invitation was not sent, and the proposal is still holding its days: call the customer and record their answer. ${delivered.message}`,
      502,
    );
  }
  // Without the mark, the day the customer had picked before is not held again (D7).
  const { error: markError } = await admin.from("service_proposals")
    .update({ invitation_failed_at: new Date().toISOString() }).eq("id", data.proposalId);
  if (markError) console.error("A proposal that was not sent was not marked.", markError.message);
  throw new RequestError(
    `The invitation was not sent, so the proposal was cancelled and its days released. ${delivered.message}`,
    502,
  );
}

async function accept(admin: AdminClient, actor: Actor, input: Extract<ReturnType<typeof parseProposalAnswerInput>, { action: "accept" }>) {
  // The visit and its confirmation are saved in one step (finding 15).
  const { data, error, emailStarted } = await saveWithEmail(admin, "accept_customer_service_proposal", {
    p_actor_id: actor.id,
    p_proposal_id: input.proposalId,
    p_option_id: input.optionId,
  }, input.confirmationEmail && {
    kind: "CUSTOMER_CONFIRMATION",
    payload: { mailbox: actor.email, ...input.confirmationEmail },
  });
  if (error) databaseFailure(error);
  // A repeated click returns the first result without a second email.
  if (!input.confirmationEmail || data.alreadyRecorded) return json({ ok: true, ...data, confirmation: null });

  const confirmation = await sendActionEmail({
    admin,
    kind: "CUSTOMER_CONFIRMATION",
    targetId: data.appointmentId,
    started: emailStarted,
    send: async (mark) => await sendVisitEmail(admin, "CUSTOMER_CONFIRMATION", data.appointmentId, {
      delivery: await customerEmailDeliveryFromEnv(admin), actorId: actor.id, mark,
    }),
  });
  return json({ ok: true, ...data, confirmation });
}

async function decline(admin: AdminClient, actor: Actor, input: Extract<ReturnType<typeof parseProposalAnswerInput>, { action: "decline" }>) {
  const { data, error } = await admin.rpc("decline_customer_service_proposal", {
    p_actor_id: actor.id,
    p_proposal_id: input.proposalId,
    p_counter_dates: input.counterDates,
    p_counter_day_part: input.dayPart,
    p_note: input.note,
  });
  if (error) databaseFailure(error);
  return json({ ok: true, ...data });
}

Deno.serve(async (req) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  try {
    const actor = await authorizeCoordinator(req, "You do not have permission to manage Customer Service proposals.");
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (body?.action === "send") return await send(actor, body);
    const answer = parse(() => parseProposalAnswerInput(body));
    const admin = serviceClient();
    return answer.action === "accept" ? await accept(admin, actor, answer) : await decline(admin, actor, answer);
  } catch (error) {
    if (error instanceof RequestError) {
      return json({ error: error.message, errors: error.details ?? [] }, error.status);
    }
    console.error("Customer Service proposal request failed.", error);
    return json({ error: "The proposal could not be saved. Try again." }, 500);
  }
});
