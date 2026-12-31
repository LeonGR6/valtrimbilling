// Tells a Job's Jobsite Superintendent that dates changed on the Calendar and asks to confirm them.
//
// POST body: {
//   action: 'preview' | 'send',
//   activityId,
//   items: [{ scheduleId, from: 'YYYY-MM-DD', main: boolean }],   // the events that moved and their earlier date
//   requestId?                                                    // send: the same one again never sends twice
// }
//
// The browser only names the events. The dates, the Lots and who it is for are read from the Calendar by the
// database, which also checks the role (preview_ / begin_production_date_notice). It leaves from the mailbox of the
// Job's Scheduling contact (schedulingSender.ts). The answer comes back through builder-follow-up-response.
//
// Off until DATE_CHANGE_EMAIL_MODE=LIVE (see dateChangeMode).

import { createBuilderFollowUpResponseToken } from "../_shared/builderFollowUpResponse.ts";
import { handlePreflight, json } from "../_shared/cors.ts";
import {
  dateChangeLinks,
  dateChangeMode,
  type DateChangeSnapshot,
  renderDateChangeEmail,
} from "../_shared/dateChangeEmail.ts";
import { microsoftSecretsFromEnv } from "../_shared/microsoftMail.ts";
import { requiredPositiveId } from "../_shared/optionsEmailRequestParsing.ts";
import { deliverCalendarEmail, schedulingSenderOfJob } from "../_shared/schedulingSender.ts";
import { sendSequenceSheetWithResend } from "../_shared/sequenceSheetEmail.ts";
import { serviceClient, userClient } from "../_shared/supabase.ts";

interface RequestBody {
  action?: "preview" | "send";
  activityId?: string | number;
  items?: unknown;
  requestId?: string;
}

function env(name: string) {
  return Deno.env.get(name)?.trim() || undefined;
}

function requiredEnv(name: string) {
  const value = env(name);
  if (!value) throw new Error(`Missing Edge Function secret: ${name}.`);
  return value;
}

function safeError(error: unknown) {
  const message = error && typeof error === "object" && "message" in error ? String(error.message) : "";
  return (message || "The email could not be prepared.").slice(0, 1000);
}

function noticeItems(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 40) throw new Error("Choose the dates that changed.");
  return value.map((item) => {
    const from = String(item?.from ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(from)) throw new Error("An earlier date is not valid.");
    return { scheduleId: String(requiredPositiveId(item?.scheduleId, "event")), from, main: item?.main === true };
  });
}

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);

  try {
    const caller = userClient(req);
    const { data: { user }, error: authError } = await caller.auth.getUser();
    if (authError || !user) return json({ error: "Sign in first." }, 401);

    const body = await req.json().catch(() => ({})) as RequestBody;
    if (body.action !== "preview" && body.action !== "send") return json({ error: "Select a supported action." }, 400);
    const activityId = requiredPositiveId(body.activityId, "activity");
    const items = noticeItems(body.items);
    const publicAppUrl = env("FOLLOW_UP_PUBLIC_APP_URL");
    const mode = dateChangeMode(env("DATE_CHANGE_EMAIL_MODE"), publicAppUrl);

    if (body.action === "preview") {
      const { data, error } = await caller.rpc("preview_production_date_notice", { p_activity_id: activityId, p_items: items });
      if (error) throw error;
      const snapshot = data as DateChangeSnapshot & { jobId: string };
      const sender = await schedulingSenderOfJob(serviceClient(), snapshot.jobId);
      return json({
        mode,
        recipient: { name: snapshot.recipientName, email: snapshot.recipientEmail },
        sender,
        // The links of a preview go nowhere: the real ones exist once it is sent.
        rendered: renderDateChangeEmail(snapshot, dateChangeLinks(publicAppUrl ?? "https://example.com", "preview")),
      });
    }

    if (mode === "OFF") return json({ error: "Sending these emails is not turned on yet." }, 409);
    const secret = requiredEnv("FOLLOW_UP_RESPONSE_SECRET");
    const appUrl = requiredEnv("FOLLOW_UP_PUBLIC_APP_URL");
    // What a send needs is checked before anything is recorded.
    const resendFrom = mode === "LIVE" ? requiredEnv("FOLLOW_UP_FROM_EMAIL") : "";

    const { data, error } = await caller.rpc("begin_production_date_notice", {
      p_activity_id: activityId, p_items: items, p_request_id: String(body.requestId ?? ""),
    });
    if (error) throw error;
    if (data.alreadySent) return json({ sent: true, alreadySent: true });
    const snapshot = data as DateChangeSnapshot & { id: string; publicId: string; jobId: string };

    const admin = serviceClient();
    const finish = async (success: boolean, details: Record<string, string | null>) => {
      const { error: finishError } = await admin.rpc("finish_production_date_notice", {
        p_id: snapshot.id, p_success: success, ...details,
      });
      // The email is already out (or not): this only affects what the app shows of it.
      if (finishError) console.error("The date notice was not recorded:", finishError);
    };

    try {
      const links = dateChangeLinks(appUrl, await createBuilderFollowUpResponseToken(snapshot.publicId, secret));
      const rendered = renderDateChangeEmail(snapshot, links);
      if (mode === "LOCAL") {
        await finish(true, { p_subject: rendered.subject, p_provider_message_id: "local:not-sent" });
        return json({ sent: true, mode, answerLink: links.confirmed });
      }

      const reference = `date-change-${snapshot.id}`;
      const delivery = await deliverCalendarEmail({
        sender: await schedulingSenderOfJob(admin, snapshot.jobId),
        microsoft: microsoftSecretsFromEnv(),
        to: [snapshot.recipientEmail],
        rendered,
        reference,
        resendFrom,
        sendWithResend: (envelope) =>
          sendSequenceSheetWithResend({
            apiKey: requiredEnv("RESEND_API_KEY"),
            from: envelope.from ?? resendFrom,
            replyTo: envelope.replyTo ?? requiredEnv("FOLLOW_UP_REPLY_TO"),
            idempotencyKey: reference,
            recipients: [snapshot.recipientEmail],
            rendered,
          }),
      });
      if (delivery.fallbackReason) console.error("The date notice left through Resend:", delivery.fallbackReason);
      await finish(true, { p_subject: rendered.subject, p_provider_message_id: delivery.providerMessageId });
      return json({ sent: true, mode, sentFrom: delivery.mailbox });
    } catch (deliveryError) {
      await finish(false, { p_error: safeError(deliveryError) });
      throw deliveryError;
    }
  } catch (error) {
    console.error("Production date notice failed:", error);
    return json({ error: safeError(error) }, 400);
  }
});
