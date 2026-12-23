// Resend from Customer Service (plan v2 step 1.3, decided 30 Nov 2026): one more attempt
// for an automatic reminder or coordinator notice that failed for good. Someone signed
// in with Customer Service access asks for it from the system status panel or from the request, usually
// after fixing the cause (for example, the customer's email). It reads the current
// proposal, visit and request, so the corrected data is used, and it is sent from the same
// mailbox as the automatic one. The attempt is recorded in service_communications with the
// coordinator as its author. A reminder that no longer applies (the visit started, the
// customer answered) is not sent, and the answer says why.
// M1 and M2 (7 Dec 2026): the emails sent when someone acts and the picked-day notices can be
// resent too. One that no longer applies (the visit moved, the day was approved) is closed
// without sending and leaves the failed list. Nothing is claimed while emails are off.
// 23 Dec 2026: one that stops halfway comes back to the failed list within half an hour: the
// scheduled follow-ups settle its claim (settleStoppedEmails).
// 10 Dec 2026 (docs/customer-service-notificaciones-plan.md): with { kind, targetId } instead
// of a deliveryId, an email that already went out to the customer is sent again, for example
// when they say it never came. The same senders build it with today's data; it needs a
// previous one that went out and waits 10 minutes after the last. Nothing is claimed: its
// record names who sent it again, and a failure is answered right away instead of retried.
// customerEmail (optional): the customer's address corrected first, saved to the request as in
// Send to customer, because a request with a proposal or a visit cannot be edited; to a new
// address it may go at once, without the 10-minute wait.
// Email review of 10 Dec 2026 (D1 and D2): { kind: "PROPOSAL_REMINDER", targetId: proposalId }
// sends the customer another reminder, with the reminder's text and the days that have not
// started, once the automatic one went out and when no email about the proposal went out
// today. To a corrected address it may go the same day.
import { handlePreflight, json } from "../_shared/cors.ts";
import { AppointmentInputError, parseCustomerEmail } from "../_shared/customerServiceAppointments.ts";
import { emailsOffMessage } from "../_shared/customerServiceConfirmationEmail.ts";
import {
  type Actor,
  type AdminClient,
  applyCustomerEmail,
  authorizeCoordinator,
  customerEmailDeliveryFromEnv,
  REQUEST_COLUMNS,
  RequestError,
} from "../_shared/customerServiceCoordinator.ts";
import {
  automaticEmailKinds,
  manualReminderKinds,
  reminderRefusal,
  resendableEmailKinds,
  resendRecordTypes,
  resendRefusal,
} from "../_shared/customerServiceEmailResend.mjs";
import {
  finishReminder,
  REMINDER_CLAIM_MINUTES,
  type ReminderKind,
  type SendOutcome,
} from "../_shared/customerServiceReminderRetries.ts";
import { sendReminder } from "../_shared/customerServiceReminderSenders.ts";
import { serviceClient } from "../_shared/supabase.ts";

type Body = { deliveryId?: unknown; kind?: unknown; targetId?: unknown; customerEmail?: unknown } | null;

Deno.serve(async (req) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  try {
    const actor = await authorizeCoordinator(req, "You do not have permission to resend Customer Service emails.");
    const body = await req.json().catch(() => null) as Body;
    if (body?.kind !== undefined) return await sendAgain(actor, body);
    const deliveryId = Number(body?.deliveryId);
    if (!Number.isSafeInteger(deliveryId) || deliveryId <= 0) return json({ error: "Choose an email to resend." }, 400);

    const admin = serviceClient();
    const delivery = await customerEmailDeliveryFromEnv(admin);
    if (delivery.mode === "OFF") {
      return json({ error: emailsOffMessage(delivery, "Customer emails are turned off on the server.") }, 409);
    }
    const claim = await admin.rpc("claim_customer_service_reminder_resend", {
      p_delivery_id: deliveryId,
      p_lease_minutes: REMINDER_CLAIM_MINUTES,
    });
    if (claim.error) throw claim.error;
    const row = (claim.data ?? [])[0] as { kind: ReminderKind; target_id: number } | undefined;
    if (!row) return json({ error: "This email is no longer waiting to be resent. Refresh the status." }, 409);

    const targetId = Number(row.target_id);
    let result: SendOutcome;
    try {
      result = await sendReminder(admin, row.kind, targetId, {
        delivery,
        actorId: actor.id,
        now: new Date(),
        mark: { kind: row.kind, targetId },
      });
    } catch (error) {
      console.error("A reminder could not be resent.", deliveryId, error);
      result = { sent: false, retryable: false, message: "The email could not be prepared. Try again in a few minutes." };
    }
    try {
      await finishReminder(admin, row.kind, targetId, result.sent
        ? { outcome: "SENT" }
        : { outcome: result.skipped ? "SKIPPED" : "FAILED", error: result.message });
    } catch (error) {
      // How it went is still answered: "could not be resent" after an email that did go out would
      // get it sent twice. Its claim is settled by the scheduled follow-ups.
      console.error("The result of a resent email was not recorded.", deliveryId, error);
    }
    if (result.sent) return json({ status: "SENT", message: "The email was sent." });
    return result.skipped
      ? json({ status: "SKIPPED", message: `It no longer applies, so it was not sent: ${result.message}` })
      : json({ status: "FAILED", message: result.message });
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    if (error instanceof AppointmentInputError) return json({ error: error.message }, 400);
    console.error("Customer Service reminder resend failed.", error);
    return json({ error: "The email could not be resent." }, 500);
  }
});

// Every recorded attempt of one email to the customer, as { sent, at }.
async function recordedAttempts(admin: AdminClient, kind: ReminderKind, targetId: number) {
  let query = admin.from("service_communications")
    .select("status, occurred_at")
    .eq("communication_type", resendRecordTypes[kind as keyof typeof resendRecordTypes]);
  query = kind === "PROPOSAL_INVITATION" || kind === "PROPOSAL_REMINDER"
    ? query.eq("metadata->>proposalId", String(targetId))
    : query.eq("appointment_id", targetId);
  if (kind === "VISIT_REMINDER") query = query.eq("metadata->>kind", "VISIT");
  const { data, error } = await query;
  if (error) throw error;
  return ((data ?? []) as { status: string; occurred_at: string }[])
    .map((row) => ({ sent: row.status === "SENT", at: row.occurred_at }));
}

// Why another reminder of this proposal cannot go out now, or "" when it can (D2). sameDay:
// whether the one-a-day rule counts (not for a corrected address).
async function anotherReminderRefusal(admin: AdminClient, proposalId: number, now: Date, sameDay: boolean) {
  const proposal = await admin.from("service_proposals").select("status, reminder_sent_at").eq("id", proposalId).maybeSingle();
  if (proposal.error) throw proposal.error;
  const row = proposal.data as { status: string; reminder_sent_at: string | null } | null;
  if (!row) return "The proposal was not found.";
  if (row.status !== "SENT") return "The proposal is no longer waiting for the customer.";
  if (!row.reminder_sent_at) {
    return "The automatic reminder has not gone out yet: it goes out on its own if the customer does not answer.";
  }
  if (!sameDay) return "";
  const { data, error } = await admin.from("service_communications")
    .select("status, occurred_at, communication_type")
    .in("communication_type", ["APPOINTMENT_PROPOSAL", "REMINDER"])
    .eq("metadata->>proposalId", String(proposalId));
  if (error) throw error;
  return reminderRefusal(
    ((data ?? []) as { status: string; occurred_at: string; communication_type: string }[]).map((row) => ({
      sent: row.status === "SENT",
      at: row.occurred_at,
      name: row.communication_type === "REMINDER" ? "Proposal reminder" : "Invitation",
    })),
    now,
  );
}

// The request an email to the customer belongs to, through its proposal or its visit.
async function requestOf(admin: AdminClient, kind: ReminderKind, targetId: number) {
  const proposal = kind === "PROPOSAL_INVITATION" || kind === "PROPOSAL_REMINDER";
  const owner = await admin.from(proposal ? "service_proposals" : "service_appointments")
    .select("request_id").eq("id", targetId).maybeSingle();
  if (owner.error) throw owner.error;
  const requestId = Number((owner.data as { request_id?: number } | null)?.request_id);
  if (!Number.isSafeInteger(requestId)) throw new RequestError("This email no longer belongs to a request.", 404);
  const request = await admin.from("service_requests").select(REQUEST_COLUMNS).eq("id", requestId).single();
  if (request.error) throw request.error;
  return request.data as unknown as { id: number; homeowner_email: string | null; updated_at: string };
}

async function sendAgain(actor: Actor, body: NonNullable<Body>) {
  const kind = String(body.kind ?? "") as ReminderKind;
  const targetId = Number(body.targetId);
  const anotherReminder = manualReminderKinds.includes(kind);
  if (automaticEmailKinds.includes(kind) && !anotherReminder) {
    return json({
      error: "The system sends the visit reminder on its own. To send the visit details again, resend the confirmation.",
    }, 409);
  }
  if ((!resendableEmailKinds.includes(kind) && !anotherReminder) || !Number.isSafeInteger(targetId) || targetId <= 0) {
    return json({ error: "Choose an email to send again." }, 400);
  }
  const customerEmail = parseCustomerEmail(body.customerEmail);
  const admin = serviceClient();
  const delivery = await customerEmailDeliveryFromEnv(admin);
  if (delivery.mode === "OFF") {
    return json({ error: emailsOffMessage(delivery, "Customer emails are turned off on the server.") }, 409);
  }
  // Finding H-22c (14 Dec 2026): checked and sent under a lease, so two presses at the same
  // moment send it once. Before migration 20270108135600 there is no lease, as before.
  const lease = await admin.rpc("claim_customer_service_email_resend", { p_kind: kind, p_target_id: targetId });
  if (lease.error && lease.error.code !== "PGRST202") throw lease.error;
  if (!lease.error && lease.data !== true) {
    return json({ error: "Someone is sending this email right now. Refresh in a minute to see how it went." }, 409);
  }
  try {
    return await sendAgainNow(admin, actor, { kind, targetId, customerEmail, anotherReminder, delivery });
  } finally {
    if (!lease.error) {
      const freed = await admin.rpc("release_customer_service_email_resend", { p_kind: kind, p_target_id: targetId });
      if (freed.error) console.error("A resend lease was not freed; it expires on its own.", freed.error.message);
    }
  }
}

// The checks and the send of one email sent again, under its lease.
async function sendAgainNow(admin: AdminClient, actor: Actor, { kind, targetId, customerEmail, anotherReminder, delivery }: {
  kind: ReminderKind;
  targetId: number;
  customerEmail: string | undefined;
  anotherReminder: boolean;
  delivery: Awaited<ReturnType<typeof customerEmailDeliveryFromEnv>>;
}) {
  const now = new Date();
  const request = customerEmail ? await requestOf(admin, kind, targetId) : null;
  const newAddress = Boolean(request) && (request?.homeowner_email ?? "").trim().toLowerCase() !== customerEmail;
  const refusal = anotherReminder
    ? await anotherReminderRefusal(admin, targetId, now, !newAddress)
    : newAddress
    ? ""
    : resendRefusal(await recordedAttempts(admin, kind, targetId), now);
  if (refusal) return json({ error: refusal }, 409);
  if (newAddress && request) {
    await applyCustomerEmail(admin, actor, request, {
      requestId: request.id,
      expectedRequestUpdatedAt: request.updated_at,
      customerEmail,
    });
  }

  let result: SendOutcome;
  try {
    result = await sendReminder(admin, kind, targetId, {
      delivery,
      actorId: actor.id,
      now,
      mark: { kind, targetId, resentBy: actor.name },
    });
  } catch (error) {
    console.error("An email could not be sent again.", kind, targetId, error);
    result = { sent: false, retryable: false, message: "The email could not be prepared. Try again in a few minutes." };
  }
  if (result.sent) {
    if (result.unconfirmed) return json({ status: "UNCERTAIN", message: result.unconfirmed });
    if (anotherReminder) {
      return json({ status: "SENT", message: result.to ? `Reminder sent to ${result.to}.` : "The reminder was sent." });
    }
    return json({ status: "SENT", message: result.to ? `Sent again to ${result.to}.` : "The email was sent again." });
  }
  return result.skipped
    ? json({ status: "SKIPPED", message: `It no longer applies, so it was not sent: ${result.message}` })
    : json({ status: "FAILED", message: result.message });
}
