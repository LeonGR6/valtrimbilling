// Sends an email from a company mailbox with Microsoft Graph, signed in as the Entra app (client
// credentials, the MS365_* secrets). Only plain emails without attachments: the Package email, which
// carries a PDF, has its own sender (packageSubmissionMicrosoft.ts).
//
// Microsoft has no idempotency key: nothing is retried here, and an error says whether the email may
// have gone out anyway (`mayHaveBeenSent`), so the caller never sends it a second time by mistake.

const GRAPH = "https://graph.microsoft.com/v1.0";
const TOKEN_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 60_000;

export interface MicrosoftSecrets {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}

export interface MicrosoftMailOptions extends MicrosoftSecrets {
  mailbox: string;
  to: string[];
  cc?: string[];
  subject: string;
  html: string;
}

export class MicrosoftMailError extends Error {
  /** True when Microsoft may have sent the email even though it did not confirm it. */
  readonly mayHaveBeenSent: boolean;

  constructor(message: string, mayHaveBeenSent = false) {
    super(message);
    this.name = "MicrosoftMailError";
    this.mayHaveBeenSent = mayHaveBeenSent;
  }
}

/** The MS365 secrets, or null when one of them is missing. */
export function microsoftSecretsFromEnv(
  get: (name: string) => string | undefined = (name) => Deno.env.get(name),
): MicrosoftSecrets | null {
  const tenantId = get("MS365_TENANT_ID")?.trim() ?? "";
  const clientId = get("MS365_CLIENT_ID")?.trim() ?? "";
  const clientSecret = get("MS365_CLIENT_SECRET")?.trim() ?? "";
  return tenantId && clientId && clientSecret ? { tenantId, clientId, clientSecret } : null;
}

// Only Microsoft's short error code is kept: its messages can hold account details.
async function errorCode(response: Response) {
  const payload = await response.json().catch(() => null) as
    | { error?: string | { code?: string } }
    | null;
  const code = typeof payload?.error === "string" ? payload.error : payload?.error?.code;
  return typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/u.test(code) ? code : "";
}

function unconfirmed(mailbox: string) {
  return new MicrosoftMailError(
    `Microsoft did not confirm the email, so it may have been sent. Check Sent Items in ${mailbox} before sending it again.`,
    true,
  );
}

async function rejected(response: Response, signIn: boolean, mailbox: string) {
  const code = await errorCode(response);
  const detail = `${response.status}${code ? ` ${code}` : ""}`;
  if (response.status === 429) {
    return new MicrosoftMailError("Microsoft is busy and the email was not sent. Try again in a few minutes.");
  }
  if (signIn) {
    return new MicrosoftMailError(
      `The email was not sent: Microsoft did not accept the app sign-in (${detail}). Check the MS365 secrets.`,
    );
  }
  if (response.status === 401 || response.status === 403) {
    return new MicrosoftMailError(
      `The email was not sent: Microsoft does not let the app send from ${mailbox} (${detail}).`,
    );
  }
  if (response.status === 404) {
    return new MicrosoftMailError(`The email was not sent: Microsoft could not find the mailbox ${mailbox} (${detail}).`);
  }
  return new MicrosoftMailError(`The email was not sent: Microsoft rejected it (${detail}).`);
}

/** Sends the email from `mailbox` (kept in its Sent Items) and resolves once Microsoft accepts it. */
export async function sendMailWithMicrosoft(
  options: MicrosoftMailOptions,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const { mailbox } = options;

  let tokenResponse: Response;
  try {
    tokenResponse = await fetcher(
      `https://login.microsoftonline.com/${encodeURIComponent(options.tenantId)}/oauth2/v2.0/token`,
      {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: options.clientId,
          client_secret: options.clientSecret,
          scope: "https://graph.microsoft.com/.default",
          grant_type: "client_credentials",
        }).toString(),
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
      },
    );
  } catch {
    throw new MicrosoftMailError("The email was not sent: Microsoft did not respond. Try again in a few minutes.");
  }
  if (!tokenResponse.ok) throw await rejected(tokenResponse, true, mailbox);
  const token = (await tokenResponse.json().catch(() => null) as { access_token?: unknown } | null)?.access_token;
  if (typeof token !== "string" || !token) {
    throw new MicrosoftMailError("The email was not sent: Microsoft returned an incomplete response.");
  }

  const address = (email: string) => ({ emailAddress: { address: email } });
  let response: Response;
  try {
    response = await fetcher(`${GRAPH}/users/${encodeURIComponent(mailbox)}/sendMail`, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          subject: options.subject,
          body: { contentType: "HTML", content: options.html },
          toRecipients: options.to.map(address),
          ...(options.cc?.length ? { ccRecipients: options.cc.map(address) } : {}),
        },
        saveToSentItems: true,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw unconfirmed(mailbox);
  }
  if (response.ok) {
    await response.body?.cancel();
    return;
  }
  // A server error while sending does not say whether the email went out.
  if (response.status >= 500 || response.status === 408) {
    await response.body?.cancel();
    throw unconfirmed(mailbox);
  }
  throw await rejected(response, false, mailbox);
}
