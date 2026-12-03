// The DM reminder email: tells a Job's Supervisor and Project Manager, the day before, that a
// DM is scheduled and which Sequence Sheet lots it covers (no prices).
//
// POST body: {
//   action: 'list' | 'preview' | 'send',
//   date?: 'YYYY-MM-DD'           // the day of the DMs; default: tomorrow, California time
//   scheduleId?, recipientEmails?, subject?, requestId?     // preview and send
// }
//
// The browser only names the DM (`scheduleId` and `date`). Everything the email says, and who
// it is addressed to, is loaded here with the signed-in user's own permissions
// (dmReminderLoader.ts).
//
// Who it goes to is the person's choice: the Job's Supervisor and Project Manager come
// preloaded and can be removed or joined by anyone else. Nothing is sent until "send". Each send
// is recorded, so the list can say when a DM was last announced. A scheduled run would reuse
// loadDmReminders and the same sending code; it does not exist yet.
//
// It is sent from the mailbox of the Job's Scheduling contact through Microsoft 365 (MS365_* secrets).
// Without one, or when Microsoft does not take it, Resend sends it like the Sequence Sheet email, with
// that person's name and replies going to them (schedulingSender.ts).

import { handlePreflight, json } from "../_shared/cors.ts";
import {
  buildDmReminderDraft,
  dmReminderSubject,
  isIsoDate,
  nextDay,
  renderDmReminderEmail,
  todayInLosAngeles,
} from "../_shared/dmReminderEmail.ts";
import { loadDmReminders } from "../_shared/dmReminderLoader.ts";
import {
  recipientEmails,
  requiredPositiveId,
  subjectOverride,
} from "../_shared/optionsEmailRequestParsing.ts";
import { microsoftSecretsFromEnv } from "../_shared/microsoftMail.ts";
import { deliverCalendarEmail } from "../_shared/schedulingSender.ts";
import { sendSequenceSheetWithResend } from "../_shared/sequenceSheetEmail.ts";
import { serviceClient, userClient } from "../_shared/supabase.ts";

type Action = "list" | "preview" | "send";

interface RequestBody {
  action?: Action;
  date?: string;
  scheduleId?: string | number;
  recipientEmails?: string[];
  subject?: string;
  requestId?: string;
}

function firstEnv(names: string[]) {
  for (const name of names) {
    const value = Deno.env.get(name)?.trim();
    if (value) return value;
  }
  throw new Error(`Missing Edge Function secret: ${names.join(" or ")}.`);
}

function safeError(error: unknown) {
  if (!(error instanceof Error)) return "Unknown DM reminder error.";
  return error.message.slice(0, 1000);
}

function requestId(value: unknown) {
  const normalized = String(value ?? "").trim();
  if (!/^[A-Za-z0-9_-]{8,100}$/u.test(normalized)) {
    throw new Error("The email request identifier is invalid. Reopen the email.");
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

async function authorizeUser(req: Request) {
  const caller = userClient(req);
  const {
    data: { user },
    error: authError,
  } = await caller.auth.getUser();
  if (authError || !user) return null;

  const { data: profile, error: profileError } = await caller
    .from("app_users")
    .select("role, is_active")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) throw profileError;
  if (
    !profile?.is_active ||
    !["ADMIN", "SCHEDULING"].includes(profile.role)
  ) {
    return null;
  }
  return { caller, userId: user.id };
}

function requiredDate(value: unknown) {
  if (!isIsoDate(value)) throw new Error("Choose the date of the DM.");
  return value;
}

async function loadOne(
  caller: Parameters<typeof loadDmReminders>[0],
  body: RequestBody,
) {
  const date = requiredDate(body.date);
  const scheduleId = requiredPositiveId(body.scheduleId, "DM");
  const [event] = await loadDmReminders(caller, date, scheduleId);
  if (!event) {
    throw new Error("That DM is no longer scheduled for that day. Refresh the list.");
  }
  return event;
}

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  try {
    const auth = await authorizeUser(req);
    if (!auth) {
      return json({ error: "Sign in with a Scheduling role first." }, 401);
    }

    const body = await req.json().catch(() => ({})) as RequestBody;
    const action = body.action ?? "list";
    if (!["list", "preview", "send"].includes(action)) {
      return json({ error: "Select a supported DM reminder action." }, 400);
    }

    if (action === "list") {
      const today = todayInLosAngeles();
      const date = body.date == null ? nextDay(today) : requiredDate(body.date);
      const events = await loadDmReminders(auth.caller, date);
      return json({
        today,
        date,
        events: events.map((event) => ({
          ...event,
          draft: buildDmReminderDraft(event),
        })),
      });
    }

    const event = await loadOne(auth.caller, body);
    const draft = buildDmReminderDraft(event);

    if (action === "preview") {
      return json({ event, draft, rendered: renderDmReminderEmail(event) });
    }

    // --- send ---
    const chosen = recipientEmails(body.recipientEmails);
    const rendered = renderDmReminderEmail(event);
    const subject = subjectOverride(body.subject, dmReminderSubject(event));
    const reference = [
      "dm-reminder",
      event.scheduleId,
      event.eventDate,
      requestId(body.requestId),
      await fingerprint([chosen.join(","), subject]),
    ].join("-");

    // Microsoft has no idempotency key: the same request sent again (a retry) is not emailed twice.
    const { data: earlier, error: earlierError } = await serviceClient().from("dm_reminder_emails")
      .select("sent_at")
      .eq("provider_message_id", `microsoft:${reference}`)
      .maybeSingle();
    if (earlierError) throw earlierError;
    if (earlier) {
      return json({ sent: true, alreadySent: true, sentAt: earlier.sent_at, recipients: chosen, subject });
    }

    const resendFrom = firstEnv([
      "DM_REMINDER_FROM_EMAIL",
      "SEQUENCE_SHEET_FROM_EMAIL",
      "FOLLOW_UP_FROM_EMAIL",
    ]);
    const delivery = await deliverCalendarEmail({
      sender: event.sender ?? null,
      microsoft: microsoftSecretsFromEnv(),
      to: chosen,
      rendered: { subject, html: rendered.html },
      reference,
      resendFrom,
      sendWithResend: (envelope) =>
        sendSequenceSheetWithResend({
          apiKey: firstEnv(["RESEND_API_KEY"]),
          from: envelope.from ?? resendFrom,
          replyTo: envelope.replyTo ?? firstEnv([
            "DM_REMINDER_REPLY_TO",
            "SEQUENCE_SHEET_REPLY_TO",
            "FOLLOW_UP_REPLY_TO",
          ]),
          idempotencyKey: reference,
          recipients: chosen,
          rendered: { ...rendered, subject },
        }),
    });
    const providerMessageId = delivery.providerMessageId;
    if (delivery.fallbackReason) console.error("DM reminder left through Resend:", delivery.fallbackReason);

    // The email is out. Recording it is what lets the list say when the DM was announced; a
    // failure here is logged, not reported as a failed send.
    const sentAt = new Date().toISOString();
    const { error: logError } = await serviceClient().from("dm_reminder_emails")
      .insert({
        schedule_id: event.scheduleId,
        event_date: event.eventDate,
        recipients: chosen,
        subject,
        provider_message_id: providerMessageId,
        sent_by: auth.userId,
        sent_at: sentAt,
      });
    if (logError) console.error("DM reminder was sent but not recorded:", logError);

    return json({
      sent: true,
      sentAt,
      providerMessageId,
      // Who it left from: the Scheduling contact's mailbox, or the general sender (and why).
      sentFrom: delivery.mailbox,
      fallbackReason: delivery.fallbackReason,
      recipients: chosen,
      rendered: { ...rendered, subject },
    });
  } catch (error) {
    console.error("DM reminder failed:", error);
    return json({ error: safeError(error) }, 400);
  }
});
