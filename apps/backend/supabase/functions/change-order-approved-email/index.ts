// Tells the Job Coordinator and Scheduling of a Job that an Extra / Change Order was approved, with the
// work to do: each Lot (or place) and its Scope of Work, and its Phase, Building and Plan Type when they
// are on file. Never an amount. It renders the email for review (preview) and sends it (send).
//
// POST body: {
//   action: 'preview' | 'send',
//   changeOrderId: number,
//   recipientEmails?, subject?, requestId?               // send only
// }
//
// The browser only names the Extra / CO. Everything the email says, and the contacts it starts
// addressed to, is loaded here with the signed-in user's own permissions
// (changeOrderApprovedEmailLoader.ts). Who it goes to is the person's choice: the Job Coordinator and
// Scheduling come preloaded and can be removed or joined by anyone else. Nothing is sent until "send".
// Each send is recorded, so the Extra / CO can say when its approval was announced.
//
// It leaves from the company mailbox (the CHANGE_ORDER_APPROVED_MAILBOX secret, or the one the Package
// emails use), through Microsoft 365, so replies go there too. The mailbox never comes from the request.

import { handlePreflight, json } from "../_shared/cors.ts";
import {
  buildChangeOrderApprovedDraft,
  renderChangeOrderApprovedEmail,
} from "../_shared/changeOrderApprovedEmail.ts";
import { loadChangeOrderApprovedSnapshot } from "../_shared/changeOrderApprovedEmailLoader.ts";
import {
  microsoftSecretsFromEnv,
  sendMailWithMicrosoft,
} from "../_shared/microsoftMail.ts";
import {
  recipientEmails,
  requiredPositiveId,
  subjectOverride,
} from "../_shared/optionsEmailRequestParsing.ts";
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

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/** The mailbox the email leaves from: its own secret, or the one of the Package emails. */
function senderMailbox() {
  for (const name of ["CHANGE_ORDER_APPROVED_MAILBOX", "PACKAGE_SUBMISSION_MAILBOX"]) {
    const value = Deno.env.get(name)?.trim().toLowerCase();
    if (value && EMAIL.test(value)) return value;
  }
  throw new Error(
    "Missing Edge Function secret: CHANGE_ORDER_APPROVED_MAILBOX or PACKAGE_SUBMISSION_MAILBOX.",
  );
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

// The roles that work Extras / Change Orders (the ones the application lets in).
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
        error: "Sign in with an Admin, Project Management or Scheduling role first.",
      }, 401);
    }

    const body = await req.json().catch(() => ({})) as RequestBody;
    const action = body.action ?? "preview";
    if (!["preview", "send"].includes(action)) {
      return json({ error: "Select a supported email action." }, 400);
    }

    const { changeOrderId, lineCount, snapshot } =
      await loadChangeOrderApprovedSnapshot(
        auth.caller,
        auth.name,
        requiredPositiveId(body.changeOrderId, "Extra / Change Order"),
      );
    const rendered = renderChangeOrderApprovedEmail(snapshot);
    const mailbox = senderMailbox();

    if (action === "preview") {
      return json({
        preview: true,
        snapshot,
        rendered,
        draft: buildChangeOrderApprovedDraft(snapshot),
        // Who it will leave from, so the person sees it before sending.
        sentFrom: mailbox,
      });
    }

    // --- send ---
    const recipients = recipientEmails(body.recipientEmails);
    const subject = subjectOverride(body.subject, rendered.subject);
    const reference = [
      "change-order-approved",
      changeOrderId,
      requestId(body.requestId),
      await fingerprint([recipients.join(","), subject]),
    ].join("-");
    const providerMessageId = `microsoft:${reference}`;

    // Microsoft has no idempotency key: the same request sent again (a retry) is not emailed twice.
    const { data: earlier, error: earlierError } = await serviceClient()
      .from("change_order_approval_emails")
      .select("sent_at")
      .eq("provider_message_id", providerMessageId)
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

    const microsoft = microsoftSecretsFromEnv();
    if (!microsoft) {
      throw new Error(
        "Missing Edge Function secret: MS365_TENANT_ID, MS365_CLIENT_ID or MS365_CLIENT_SECRET.",
      );
    }
    await sendMailWithMicrosoft({
      ...microsoft,
      mailbox,
      to: recipients,
      subject,
      html: rendered.html,
    });

    // The email is out. Recording it is what lets the Extra / CO say when its approval was announced;
    // a failure here is logged, not reported as a failed send.
    const sentAt = new Date().toISOString();
    const { error: logError } = await serviceClient()
      .from("change_order_approval_emails")
      .insert({
        change_order_id: changeOrderId,
        line_count: lineCount,
        recipients,
        subject,
        sent_from: mailbox,
        provider_message_id: providerMessageId,
        sent_by: auth.userId,
        sent_at: sentAt,
      });
    if (logError) {
      console.error("Extra / CO approval email was sent but not recorded:", logError);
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
    console.error("Extra / Change Order approval email failed:", error);
    return json({ error: safeError(error) }, 400);
  }
});
