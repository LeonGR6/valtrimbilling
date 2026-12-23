// The customer's answer to a proposal from the link in the invitation (block B, step
// B5). No sign-in: the signed token in the link is the credential, and it only works
// while the proposal waits for the customer.
//
// view    what the page shows: the offered days, the other days and the request.
// accept  the customer accepts an offered day: it becomes the appointment (accepted by
//         CUSTOMER_LINK) and the customer gets the confirmation from the same mailbox.
// choose  none of the offered days works and the customer picks one of the other days:
//         a counter-proposal the coordinator approves (Ready to propose). The day is checked
//         again and held until the coordinator approves or replaces it (2 Dec 2026); the
//         page only shows the other days that still fit.
// none    nothing works: the coordinator calls (Needs contact).
// After choose or none the coordinator who sent the proposal gets an email, since they
// must act (decided 23 Nov 2026); after accept nothing, the visit is already registered.
// M1 (7 Dec 2026): the confirmation and those notices are claimed when sent, so a passing
// Microsoft error is tried again on its own and one that fails for good shows in the system
// status with Resend. They are claimed in the same step that saves the answer (finding 15).
// Opening the page never records anything: mail scanners open links on their own, so
// every answer is a separate POST the customer makes with a button.
import { handlePreflight, json } from "../_shared/cors.ts";
import {
  AppointmentInputError,
  type RequestRow,
  technicianInactive,
  type TechnicianRow,
  validateRegistration,
} from "../_shared/customerServiceAppointments.ts";
import {
  customerEmailDeliveryFromEnv,
  loadTechnicianDay,
  REQUEST_COLUMNS,
} from "../_shared/customerServiceCoordinator.ts";
import { loadCustomerServiceCalendarRules } from "../_shared/customerServiceHolidays.ts";
import {
  PROPOSAL_LINK_PREVIOUS_SECRET_ENV,
  PROPOSAL_LINK_SECRET_ENV,
  verifyProposalTokenWithPrevious,
} from "../_shared/customerServiceProposalLink.ts";
import {
  customerAnswerNote,
  type CustomerProposalRow,
  customerProposalView,
  dayPartForWindow,
  type ProposalAftermath,
  parseResponseInput,
} from "../_shared/customerServiceProposalResponse.ts";
import { REMINDER_CLAIM_MINUTES, saveWithEmail, sendActionEmail } from "../_shared/customerServiceReminderRetries.ts";
import { sendAnswerNotice, sendVisitEmail } from "../_shared/customerServiceReminderSenders.ts";
import { travelLegKey } from "../_shared/customerServiceScheduling.mjs";
import { serviceClient } from "../_shared/supabase.ts";

const PROPOSAL_COLUMNS = "id, status, sender_mailbox, accepted_option_id, alternatives, request_id, responded_at, cancelled_at, " +
  "service_proposal_options!service_proposal_options_proposal_id_fkey(id, option_number, window_starts_at), " +
  "service_requests(folio, homeowner_name, work_category, closed_at, service_properties(address, city, state, postal_code))";

class PageError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

type Admin = ReturnType<typeof serviceClient>;
type ProposalRecord = CustomerProposalRow & {
  request_id: number;
  responded_at: string | null;
  cancelled_at: string | null;
  service_requests: (NonNullable<CustomerProposalRow["service_requests"]> & { closed_at?: string | null }) | null;
};

// Finding H-06 (14 Dec 2026): what happened since the customer answered (or the proposal was
// cancelled), so an old link shows the visit as it is now.
// A newer proposal whose invitation never went out is not one: the customer's answer still
// waits for the coordinator (D7, 23 Dec 2026).
async function loadAftermath(admin: Admin, proposal: ProposalRecord): Promise<ProposalAftermath> {
  const since = proposal.responded_at ?? proposal.cancelled_at;
  const [newer, visits, held] = await Promise.all([
    admin.from("service_proposals").select("id").eq("request_id", proposal.request_id).gt("id", proposal.id)
      .is("invitation_failed_at", null).limit(1),
    since
      ? admin.from("service_appointments").select("window_starts_at, is_current")
        .eq("request_id", proposal.request_id).gte("created_at", since)
      : Promise.resolve({ data: [], error: null }),
    admin.from("service_proposal_holds").select("option_id").eq("proposal_id", proposal.id).eq("picked_by_customer", true)
      .limit(1),
  ]);
  for (const result of [newer, visits, held]) if (result.error) throw result.error;
  return {
    newerProposal: Boolean(newer.data?.length),
    visits: (visits.data ?? []) as ProposalAftermath["visits"],
    closed: Boolean(proposal.service_requests?.closed_at),
    pickedHeld: Boolean(held.data?.length),
  };
}

// The page of a proposal that no longer waits for the customer, as it is now (H-06).
async function answeredView(admin: Admin, proposal: ProposalRecord) {
  return customerProposalView(proposal, new Date(), undefined, await loadAftermath(admin, proposal));
}

async function loadProposal(admin: Admin, token: string): Promise<ProposalRecord> {
  const secret = Deno.env.get(PROPOSAL_LINK_SECRET_ENV)?.trim() ?? "";
  if (!secret) throw new PageError("This link is not available right now. Reply to the email instead.", 503);
  // A link signed with the previous secret still opens while the secret changes (step 1.10).
  const publicId = await verifyProposalTokenWithPrevious(
    token, secret, Deno.env.get(PROPOSAL_LINK_PREVIOUS_SECRET_ENV)?.trim() ?? "",
  );
  if (!publicId) throw new PageError("This link is not valid. Reply to the email instead.", 404);
  const { data, error } = await admin.from("service_proposals").select(PROPOSAL_COLUMNS).eq("public_id", publicId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new PageError("This link is not valid. Reply to the email instead.", 404);
  return data as unknown as ProposalRecord;
}

const DAY_TAKEN = "That day is no longer available. Pick another one, or tell us none works and we will call you.";

function databaseFailure(error: { code?: string; message: string }): never {
  if (error.code === "55000") {
    throw new PageError("This proposal was already answered, or that day has already started.", 409);
  }
  // The technicians' schedule changed between the check and the hold.
  if (error.code === "40001" || technicianInactive(error)) throw new PageError(DAY_TAKEN, 409);
  // The coordinator changed this proposal at the same moment (finding 1): nothing was saved.
  if (error.code === "40P01") {
    throw new PageError("Your answer could not be saved because this proposal was being updated at the same moment. Please try again.", 409);
  }
  throw error;
}

// Each other day checked against the technicians' schedule as it is now (2 Dec 2026), with
// the same capacity rules as a visit. They were free when the proposal was sent, but not
// held. Travel comes from the saved estimates; a leg not calculated yet does not refuse
// the day, since the coordinator calculates it when approving.
async function checkAlternatives(admin: Admin, proposal: ProposalRecord) {
  const alternatives = proposal.status === "SENT" ? proposal.alternatives ?? [] : [];
  if (!alternatives.length) return [];
  const ids = (alternative: (typeof alternatives)[number]) => (alternative.technicianIds ?? []).map(Number);
  // Holidays are not business days.
  await loadCustomerServiceCalendarRules(admin);
  const [request, roster, travel, ...days] = await Promise.all([
    admin.from("service_requests").select(REQUEST_COLUMNS).eq("id", proposal.request_id).maybeSingle(),
    admin.from("service_technician_roster").select("id, name, is_active")
      .in("id", [...new Set(alternatives.flatMap(ids))]),
    admin.from("service_travel_estimates").select("from_request_id, to_request_id, minutes")
      .or(`from_request_id.eq.${proposal.request_id},to_request_id.eq.${proposal.request_id}`),
    ...alternatives.map((alternative) => loadTechnicianDay(admin, ids(alternative), alternative.date)),
  ]);
  if (request.error) throw request.error;
  if (roster.error) throw roster.error;
  if (travel.error) throw travel.error;
  const travelMinutes = Object.fromEntries((travel.data ?? [])
    .map((row) => [travelLegKey(row.from_request_id, row.to_request_id), Number(row.minutes)]));
  return alternatives.map((alternative, index) =>
    validateRegistration({
      input: {
        requestId: proposal.request_id,
        expectedRequestUpdatedAt: "",
        technicianIds: ids(alternative),
        date: alternative.date,
        windowStart: alternative.windowStart,
        workStart: alternative.workStart ?? alternative.windowStart,
        travelMinutes,
      },
      request: request.data as unknown as RequestRow | null,
      technicians: (roster.data ?? []) as TechnicianRow[],
      dayAppointments: days[index].appointments,
      dayHolds: days[index].holds,
      holdOnly: true,
    })
  );
}

// The page as it is now: only the other days that still fit. If they cannot be checked,
// none is shown; the customer can still ask for a call.
async function pageView(admin: Admin, token: string) {
  const proposal = await loadProposal(admin, token);
  if (proposal.status !== "SENT") return answeredView(admin, proposal);
  const checks = await checkAlternatives(admin, proposal).catch((error) => {
    console.error("The other days of a proposal could not be checked.", error);
    return [];
  });
  const fitting = new Set(checks.flatMap((check, index) => check.rpcArgs ? [index] : []));
  return customerProposalView(proposal, new Date(), fitting);
}

// The confirmation the customer gets after accepting, from the mailbox of the proposal, with
// the default text.
async function confirmAccepted(admin: Admin, appointmentId: number, started: boolean) {
  await sendActionEmail({
    admin,
    kind: "CUSTOMER_CONFIRMATION",
    targetId: appointmentId,
    started,
    send: async (mark) => await sendVisitEmail(admin, "CUSTOMER_CONFIRMATION", appointmentId, {
      delivery: await customerEmailDeliveryFromEnv(admin), mark,
    }),
  });
}

// The email to the coordinator who sent the proposal: the customer picked another day, asked
// for a call (with when and where), or tried to accept a day that is no longer available.
async function notifyAnswer(
  admin: Admin,
  proposal: ProposalRecord,
  kind: "CUSTOMER_PICKED_DAY" | "CALL_CUSTOMER" | "OFFERED_DAY_UNAVAILABLE",
  started: boolean,
) {
  await sendActionEmail({
    admin,
    kind,
    targetId: proposal.id,
    started,
    send: async (mark) => await sendAnswerNotice(admin, kind, proposal.id, {
      delivery: await customerEmailDeliveryFromEnv(admin), mark,
    }),
  });
}

// Finding 10 (22 Dec 2026): the day's technician was deactivated after it was offered, so the
// customer cannot accept it. The coordinator is told once per proposal. A failure here never
// changes what the customer reads.
async function notifyDayUnavailable(admin: Admin, proposal: ProposalRecord, startsAt: string) {
  const { data, error } = await admin.rpc("start_customer_service_email", {
    p_kind: "OFFERED_DAY_UNAVAILABLE",
    p_target_id: proposal.id,
    p_request_id: proposal.request_id,
    p_payload: { startsAt },
    p_lease_minutes: REMINDER_CLAIM_MINUTES,
  });
  if (error) console.error("The coordinator could not be told about a day that is no longer available.", proposal.id, error);
  else await notifyAnswer(admin, proposal, "OFFERED_DAY_UNAVAILABLE", data === true);
}

Deno.serve(async (req) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  try {
    const input = parseResponseInput(await req.json().catch(() => null));
    const admin = serviceClient();
    const proposal = await loadProposal(admin, input.token);

    if (input.action !== "view") {
      if (proposal.status !== "SENT") {
        return json({ proposal: await answeredView(admin, proposal) });
      }
      if (input.action === "accept") {
        const option = proposal.service_proposal_options?.find((entry) => entry.option_number === input.optionNumber);
        if (!option) throw new PageError("That day is not part of this proposal.", 404);
        const { data, error, emailStarted } = await saveWithEmail(admin, "accept_customer_service_proposal", {
          p_actor_id: null,
          p_proposal_id: proposal.id,
          p_option_id: option.id,
        }, { kind: "CUSTOMER_CONFIRMATION", payload: { mailbox: proposal.sender_mailbox, from: "CUSTOMER_LINK" } });
        if (error) {
          if (technicianInactive(error)) await notifyDayUnavailable(admin, proposal, option.window_starts_at);
          databaseFailure(error);
        }
        if (!data.alreadyRecorded) await confirmAccepted(admin, data.appointmentId, emailStarted);
      } else {
        const alternative = input.action === "choose" ? proposal.alternatives?.[input.alternative] : undefined;
        const note = customerAnswerNote(
          input.action === "none" ? { bestTime: input.bestTime, phone: input.phone } : { alternative },
        );
        let answer;
        if (input.action === "choose") {
          // Checked again and held in one step: it is the day the customer is told.
          const check = (await checkAlternatives(admin, proposal))[input.alternative];
          if (
            !alternative || !check?.rpcArgs ||
            !customerProposalView(proposal).alternatives.some((entry) => entry.index === input.alternative)
          ) {
            throw new PageError(DAY_TAKEN, 409);
          }
          const { acceptance: _acceptance, ...option } = check.rpcArgs.p_appointment;
          answer = await saveWithEmail(admin, "choose_customer_service_proposal_day", {
            p_proposal_id: proposal.id,
            p_option: option,
            p_counter_day_part: dayPartForWindow(alternative.windowStart),
            p_note: note,
            p_expected_appointment_ids: check.rpcArgs.p_expected_appointment_ids,
            p_expected_option_ids: check.rpcArgs.p_expected_option_ids,
          }, { kind: "CUSTOMER_PICKED_DAY" });
        } else {
          answer = await saveWithEmail(admin, "decline_customer_service_proposal", {
            p_actor_id: null,
            p_proposal_id: proposal.id,
            p_counter_dates: null,
            p_counter_day_part: null,
            p_note: note,
          }, { kind: "CALL_CUSTOMER", payload: { bestTime: input.bestTime, phone: input.phone } });
        }
        const { data, error, emailStarted } = answer;
        if (error) databaseFailure(error);
        if (!data.alreadyRecorded) {
          await notifyAnswer(admin, proposal, input.action === "none" ? "CALL_CUSTOMER" : "CUSTOMER_PICKED_DAY", emailStarted);
        }
      }
    }
    return json({ proposal: await pageView(admin, input.token) });
  } catch (error) {
    if (error instanceof PageError) return json({ error: error.message }, error.status);
    if (error instanceof AppointmentInputError) return json({ error: error.message }, 400);
    console.error("Customer proposal response failed.", error);
    return json({ error: "We could not save your answer. Please try again or reply to the email." }, 500);
  }
});
