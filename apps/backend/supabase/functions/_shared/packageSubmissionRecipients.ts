// Who a Package email goes to. An address that is not in the Builder's setup or contacts, nor in the company, is
// "external": it is only sent once the person confirms those very addresses, it is kept with the record of the
// email, and the Admins are told. The notice is what a stolen session cannot skip: it could confirm by itself.

import { escapeHtml } from "./packageSubmissionEmail.ts";

const EMAILS = /[^\s@,;<>()"']+@[^\s@,;<>()"']+\.[^\s@,;<>()"']+/gu;

/** The addresses written in some texts (a setup's destination may hold several), lowercase. */
export function addressesIn(texts: string[]): Set<string> {
  return new Set(texts.flatMap((text) => text.toLowerCase().match(EMAILS) ?? []));
}

export function externalRecipients(recipients: string[], known: Set<string>) {
  return recipients.filter((email) => !known.has(email));
}

/** Whether the person confirmed every external address (not just "yes": the list they were shown). */
export function externalRecipientsConfirmed(external: string[], confirmed: unknown) {
  if (external.length === 0) return true;
  if (!Array.isArray(confirmed)) return false;
  const accepted = new Set(confirmed.map((email) => String(email).trim().toLowerCase()));
  return external.every((email) => accepted.has(email));
}

export interface ExternalNotice {
  packageNumber: string;
  builderName: string;
  jobCode: string;
  community: string;
  sentBy: string;
  sentAt: string;
  mailbox: string;
  external: string[];
  recipients: string[];
  subject: string;
  sha256: string;
}

/** The email the Admins get when a Package went to an external address. */
export function renderExternalNotice(notice: ExternalNotice) {
  const when = new Date(notice.sentAt).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    dateStyle: "medium",
    timeStyle: "short",
  });
  const rows: [string, string][] = [
    ["Not in the Builder's setup or contacts", notice.external.join(", ")],
    ["All the recipients", notice.recipients.join(", ")],
    ["Sent by", notice.sentBy],
    ["When", `${when} (California)`],
    ["Builder", notice.builderName],
    ["Job", `#${notice.jobCode} ${notice.community}`.trim()],
    ["Subject", notice.subject],
    ["PDF SHA-256", notice.sha256],
  ];
  const cells = rows.map(([label, value]) =>
    `<tr><td style="padding:6px 14px 6px 0;color:#64748b;vertical-align:top;">${escapeHtml(label)}</td>`
    + `<td style="padding:6px 0;color:#1e293b;word-break:break-word;">${escapeHtml(value)}</td></tr>`
  ).join("");
  return {
    subject: `Package ${notice.packageNumber} was emailed to an address outside the Builder's contacts`,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;max-width:680px;">`
      + `<p style="margin:0 0 14px;color:#1e293b;">Package ${escapeHtml(notice.packageNumber)} left from `
      + `${escapeHtml(notice.mailbox)} to an address that is not in the Builder's setup or contacts. The person who `
      + `sent it confirmed the address. If you do not recognize it, check with them right away.</p>`
      + `<table style="border-collapse:collapse;font-size:14px;">${cells}</table></div>`,
  };
}
