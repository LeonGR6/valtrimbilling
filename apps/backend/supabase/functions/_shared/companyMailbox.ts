// The emails people send from the app (Sequence Sheet, the options emails, the Extra / CO event email)
// leave from the company Microsoft 365 mailbox the Package emails use, so they show who sent them,
// stay in that mailbox's Sent Items and replies reach it. Each email may have its own mailbox secret;
// without one it takes the Package emails' (PACKAGE_SUBMISSION_MAILBOX). The mailbox never comes from
// the request.
//
// Microsoft has no idempotency key: the caller keeps the reference it gives (as "microsoft:<reference>")
// when it records the email, so a retry of the same request is not emailed twice.

import {
  type MicrosoftSecrets,
  microsoftSecretsFromEnv,
  sendMailWithMicrosoft,
} from "./microsoftMail.ts";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const FALLBACK = "PACKAGE_SUBMISSION_MAILBOX";

type EnvGetter = (name: string) => string | undefined;
const fromDeno: EnvGetter = (name) => Deno.env.get(name);

/** The mailbox an email leaves from: its own secret (when given and set), or the Package emails' one. */
export function companyMailbox(ownSecret?: string, get: EnvGetter = fromDeno): string {
  const names = ownSecret ? [ownSecret, FALLBACK] : [FALLBACK];
  for (const name of names) {
    const value = get(name)?.trim().toLowerCase();
    if (value && EMAIL.test(value)) return value;
  }
  throw new Error(`Missing Edge Function secret: ${names.join(" or ")}.`);
}

export interface CompanyMailOptions {
  mailbox: string;
  to: string[];
  subject: string;
  html: string;
  /** Our own reference for the email; returned as its provider id, "microsoft:<reference>". */
  reference: string;
}

export interface CompanyMailDeps {
  secrets?: MicrosoftSecrets | null;
  send?: typeof sendMailWithMicrosoft;
}

/** Sends the email from the company mailbox through Microsoft 365; resolves to its provider id. */
export async function sendFromCompanyMailbox(
  options: CompanyMailOptions,
  deps: CompanyMailDeps = {},
): Promise<string> {
  const secrets = deps.secrets === undefined ? microsoftSecretsFromEnv() : deps.secrets;
  if (!secrets) {
    throw new Error(
      "Missing Edge Function secret: MS365_TENANT_ID, MS365_CLIENT_ID or MS365_CLIENT_SECRET.",
    );
  }
  await (deps.send ?? sendMailWithMicrosoft)({
    ...secrets,
    mailbox: options.mailbox,
    to: options.to,
    subject: options.subject,
    html: options.html,
  });
  return `microsoft:${options.reference}`;
}
