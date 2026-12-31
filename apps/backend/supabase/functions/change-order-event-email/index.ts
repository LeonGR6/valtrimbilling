// Tells a Job's Scheduling contact which lots of an Extra / Change Order will be charged with an
// event already on the Calendar (EXT, DM or HW): it renders the email for review (preview) and
// sends it (send).
//
// POST body: {
//   action: 'preview' | 'send',
//   changeOrderId: number,
//   recipientEmails?, subject?, requestId?               // send only
// }
//
// The browser only names the Extra / CO. Everything the email says, and the Scheduling contact it
// starts addressed to, is loaded here with the signed-in user's own permissions
// (changeOrderEventEmailLoader.ts). Who it goes to is the person's choice: the Scheduling contact
// comes preloaded and can be removed or joined by anyone else. Nothing is sent until "send".
// Each send is recorded, so the Extra / CO can say when Scheduling was told.
//
// It leaves from the company Microsoft 365 mailbox, like the Package emails (companyMailbox.ts;
// CHANGE_ORDER_EVENT_MAILBOX can name another one), so replies go there too.

import { handlePreflight, json } from "../_shared/cors.ts";
import {
  buildChangeOrderEmailDraft,
  renderChangeOrderEmail,
} from "../_shared/changeOrderEventEmail.ts";
import { loadChangeOrderEmailSnapshot } from "../_shared/changeOrderEventEmailLoader.ts";
import {
  recipientEmails,
  requiredPositiveId,
  subjectOverride,
} from "../_shared/optionsEmailRequestParsing.ts";
import { companyMailbox, sendFromCompanyMailbox } from "../_shared/companyMailbox.ts";
import { hasAnyRole, ROLE_COLUMNS } from "../_shared/appRoles.ts";
import { serviceClient, userClient } from "../_shared/supabase.ts";

type Action = "preview" | "send";

interface RequestBody {
  action?: Action;
  changeOrderId?: string | number;
  recipientEmails?: string[];
  subject?: string;
  requestId?: string;
}

function safeError(error: unknown) {
  if (!(error instanceof Error)) return "Unknown Extra / Change Order email error.";
  return error.message.slice(0, 1000);
}

function requestId(value: unknown) {
  const normalized = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_-]{8,100}$/u.test(normalized)) {
    throw new Error(
      "The email request identifier is invalid. Reopen the email dialog.",
    );
  }
  return normalized;
}

async function fingerprint(parts: string[]) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(parts.join("|")),
  );
  return Array.from(new Uint8Array(digest).slice(0, 6))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

// The roles that create and change Extras / Change Orders (the ones the application lets in).
async function authorizeUser(req: Request) {
  const caller = userClient(req);
  const {
    data: { user },
    error: authError,
  } = await caller.auth.getUser();
  if (authError || !user) return null;

  const { data: profile, error: profileError } = await caller
    .from("app_users")
    .select(`name, ${ROLE_COLUMNS}, is_active`)
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) throw profileError;
  if (
    !profile?.is_active ||
    !hasAnyRole(profile, ["ADMIN", "PROJECT_MANAGEMENT", "SCHEDULING", "CHANGE_ORDERS"])
  ) {
    return null;
  }

  return {
    caller,
    userId: user.id,
    name: String(profile.name ?? user.email ?? "A ValtrimBilling user"),
  };
}

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  try {
    const auth = await authorizeUser(req);
    if (!auth) {
      return json({
        error: "Sign in with an Admin or Project Management role first.",
      }, 401);
    }

    const body = await req.json().catch(() => ({})) as RequestBody;
    const action = body.action ?? "preview";
    if (!["preview", "send"].includes(action)) {
      return json({ error: "Select a supported email action." }, 400);
    }

    const { changeOrderId, lotCount, snapshot } =
      await loadChangeOrderEmailSnapshot(
        auth.caller,
        auth.name,
        requiredPositiveId(body.changeOrderId, "Extra / Change Order"),
      );
    const rendered = renderChangeOrderEmail(snapshot);
    const mailbox = companyMailbox("CHANGE_ORDER_EVENT_MAILBOX");

    if (action === "preview") {
      return json({
        preview: true,
        snapshot,
        rendered,
        draft: buildChangeOrderEmailDraft(snapshot),
        sentFrom: mailbox,
      });
    }

    // --- send ---
    const recipients = recipientEmails(body.recipientEmails);
    const subject = subjectOverride(body.subject, rendered.subject);
    const reference = [
      "change-order-event",
      changeOrderId,
      requestId(body.requestId),
      await fingerprint([recipients.join(","), subject]),
    ].join("-");

    // Microsoft has no idempotency key: the same request sent again (a retry) is not emailed twice.
    const { data: earlier, error: earlierError } = await serviceClient()
      .from("change_order_event_emails")
      .select("sent_at")
      .eq("provider_message_id", `microsoft:${reference}`)
      .maybeSingle();
    if (earlierError) throw earlierError;
    if (earlier) {
      return json({
        sent: true,
        alreadySent: true,
        sentAt: earlier.sent_at,
        sentFrom: mailbox,
        recipients,
        rendered: { ...rendered, subject },
      });
    }

    const providerMessageId = await sendFromCompanyMailbox({
      mailbox,
      to: recipients,
      subject,
      html: rendered.html,
      reference,
    });

    // The email is out. Recording it is what lets the Extra / CO say when Scheduling was told; a
    // failure here is logged, not reported as a failed send.
    const sentAt = new Date().toISOString();
    const { error: logError } = await serviceClient()
      .from("change_order_event_emails")
      .insert({
        change_order_id: changeOrderId,
        events: [...new Set(snapshot.groups.map((group) => group.event))],
        lot_count: lotCount,
        recipients,
        subject,
        provider_message_id: providerMessageId,
        sent_by: auth.userId,
        sent_at: sentAt,
      });
    if (logError) {
      console.error("Extra / CO email was sent but not recorded:", logError);
    }

    return json({
      sent: true,
      sentAt,
      providerMessageId,
      sentFrom: mailbox,
      recipients,
      rendered: { ...rendered, subject },
    });
  } catch (error) {
    console.error("Extra / Change Order email failed:", error);
    return json({ error: safeError(error) }, 400);
  }
});
