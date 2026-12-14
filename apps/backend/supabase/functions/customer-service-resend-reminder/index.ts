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
import { handlePreflight, json } from "../_shared/cors.ts";
import { emailsOffMessage } from "../_shared/customerServiceConfirmationEmail.ts";
import {
  authorizeCoordinator,
  customerEmailDeliveryFromEnv,
  RequestError,
} from "../_shared/customerServiceCoordinator.ts";
import {
  finishReminder,
  REMINDER_CLAIM_MINUTES,
  type ReminderKind,
  type SendOutcome,
} from "../_shared/customerServiceReminderRetries.ts";
import { sendReminder } from "../_shared/customerServiceReminderSenders.ts";
import { serviceClient } from "../_shared/supabase.ts";

Deno.serve(async (req) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  try {
    const actor = await authorizeCoordinator(req, "You do not have permission to resend Customer Service emails.");
    const body = await req.json().catch(() => null) as { deliveryId?: unknown } | null;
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
    if (result.sent) {
      await finishReminder(admin, row.kind, targetId, { outcome: "SENT" });
      return json({ status: "SENT", message: "The email was sent." });
    }
    await finishReminder(admin, row.kind, targetId, { outcome: result.skipped ? "SKIPPED" : "FAILED", error: result.message });
    return result.skipped
      ? json({ status: "SKIPPED", message: `It no longer applies, so it was not sent: ${result.message}` })
      : json({ status: "FAILED", message: result.message });
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status);
    console.error("Customer Service reminder resend failed.", error);
    return json({ error: "The email could not be resent." }, 500);
  }
});
