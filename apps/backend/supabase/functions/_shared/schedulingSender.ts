// The emails that come out of the Calendar (the DM reminder, the Builder follow-ups and what follows
// them) are sent by the Job's Scheduling contact (Company Contacts, the "Scheduling" of the Job): from
// that person's Microsoft 365 mailbox, so they show who wrote them, stay in that person's Sent Items and
// replies reach them.
//
// When the Job has no Scheduling contact with an email, the email goes out as before (Resend, the
// general sender). When Microsoft does not take it (the app may not send from that mailbox, Microsoft is
// down, the MS365 secrets are missing) it also goes out through Resend, but with that person's name and
// replies going to that person. Never both: an email Microsoft may have sent is not sent again.

import {
  MicrosoftMailError,
  type MicrosoftSecrets,
  sendMailWithMicrosoft,
} from "./microsoftMail.ts";

export interface SchedulingSender {
  name: string;
  email: string;
}

// Only what is used of the Supabase client.
// deno-lint-ignore no-explicit-any
type Client = { from(table: string): any };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/** A person row as the sender, or null without a usable email or when the person is not active. */
export function toSchedulingSender(person: Record<string, unknown> | null | undefined): SchedulingSender | null {
  const email = String(person?.email ?? "").trim().toLowerCase();
  if (!person || person.is_active === false || !EMAIL.test(email)) return null;
  return { name: String(person.name ?? "").replace(/\s+/gu, " ").trim(), email };
}

/** The Scheduling contact of a Job, or null. */
export async function schedulingSenderOfJob(client: Client, jobId: string | number | null | undefined) {
  if (jobId === null || jobId === undefined || jobId === "") return null;
  const { data: job, error } = await client.from("jobs").select("scheduling_id").eq("id", jobId).maybeSingle();
  if (error) throw error;
  if (!job?.scheduling_id) return null;
  const { data: person, error: personError } = await client
    .from("people").select("name, email, is_active").eq("id", job.scheduling_id).maybeSingle();
  if (personError) throw personError;
  return toSchedulingSender(person);
}

/** The Scheduling contact of the Job a Calendar event (a production schedule) belongs to, or null. */
export async function schedulingSenderOfSchedule(client: Client, scheduleId: string | number | null | undefined) {
  if (scheduleId === null || scheduleId === undefined || scheduleId === "") return null;
  const { data: schedule, error } = await client
    .from("production_schedules").select("activity_id").eq("id", scheduleId).maybeSingle();
  if (error) throw error;
  if (!schedule?.activity_id) return null;
  const { data: activity, error: activityError } = await client
    .from("production_activities").select("job_id").eq("id", schedule.activity_id).maybeSingle();
  if (activityError) throw activityError;
  return schedulingSenderOfJob(client, activity?.job_id);
}

/**
 * The Resend sender with the person's name shown instead of the general one: "Anelda Calvillo
 * <scheduling@…>". The address stays the one Resend is allowed to send from.
 */
export function fromWithName(from: string, name: string) {
  const address = /<([^>]+)>/u.exec(from)?.[1]?.trim() ?? from.trim();
  const clean = name.replace(/["<>\r\n]/gu, "").trim();
  return clean ? `"${clean}" <${address}>` : from;
}

export interface CalendarEmailDelivery {
  provider: "MICROSOFT" | "RESEND";
  // Resend's id, or "microsoft:<reference>" for an email Microsoft sent (it gives no id back).
  providerMessageId: string;
  // The mailbox it left from, when it was the Scheduling contact's.
  mailbox: string | null;
  // Why it did not leave from that mailbox, when it should have.
  fallbackReason: string | null;
}

export interface CalendarEmailOptions {
  sender: SchedulingSender | null;
  microsoft: MicrosoftSecrets | null;
  to: string[];
  rendered: { subject: string; html: string };
  // Our own reference for an email Microsoft sends, kept as its provider id.
  reference: string;
  // The Resend sending as it was, with the sender and reply-to it should use.
  sendWithResend: (envelope: { from?: string; replyTo?: string }) => Promise<string>;
  resendFrom: string;
  fetcher?: typeof fetch;
}

/** Sends a Calendar email as the Scheduling contact (see the top of this file). */
export async function deliverCalendarEmail(options: CalendarEmailOptions): Promise<CalendarEmailDelivery> {
  const { sender, microsoft } = options;
  if (!sender) {
    return {
      provider: "RESEND",
      providerMessageId: await options.sendWithResend({}),
      mailbox: null,
      fallbackReason: null,
    };
  }

  let fallbackReason = "Microsoft 365 is not set up (MS365 secrets).";
  if (microsoft) {
    try {
      await sendMailWithMicrosoft({
        ...microsoft,
        mailbox: sender.email,
        to: options.to,
        subject: options.rendered.subject,
        html: options.rendered.html,
      }, options.fetcher);
      return {
        provider: "MICROSOFT",
        providerMessageId: `microsoft:${options.reference}`,
        mailbox: sender.email,
        fallbackReason: null,
      };
    } catch (error) {
      // It may have gone out: sending it again through Resend could send it twice.
      if (!(error instanceof MicrosoftMailError) || error.mayHaveBeenSent) throw error;
      fallbackReason = error.message;
    }
  }

  return {
    provider: "RESEND",
    providerMessageId: await options.sendWithResend({
      from: fromWithName(options.resendFrom, sender.name),
      replyTo: sender.email,
    }),
    mailbox: null,
    fallbackReason,
  };
}
