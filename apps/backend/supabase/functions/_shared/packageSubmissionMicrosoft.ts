// Sends the Package email from a company mailbox with Microsoft Graph, signed in
// as the Entra app (client credentials). The mailbox always comes from an Edge
// Function secret, never from the request.

import type { RenderedPackageSubmissionEmail } from "./packageSubmissionEmail.ts";

const GRAPH = "https://graph.microsoft.com/v1.0";

// Microsoft takes a file under 3 MB inside the message. From there it needs a
// draft and an upload session, which also need Mail.ReadWrite. The margin leaves
// room for the rest of the message in the same request.
export const MAX_DIRECT_ATTACHMENT_BYTES = 3 * 1024 * 1024 - 64 * 1024;
// Pieces of an upload session: under 4 MB, in multiples of 320 KB.
const UPLOAD_CHUNK_BYTES = 10 * 320 * 1024;

const TOKEN_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 60_000;

type Step = "sign-in" | "draft" | "upload" | "send";

export class PackageMicrosoftError extends Error {
  /** True when Microsoft may have sent the email even though it did not confirm it. */
  readonly mayHaveBeenSent: boolean;

  constructor(message: string, mayHaveBeenSent = false) {
    super(message);
    this.name = "PackageMicrosoftError";
    this.mayHaveBeenSent = mayHaveBeenSent;
  }
}

export interface PackageMicrosoftOptions {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  mailbox: string;
  recipients: string[];
  rendered: RenderedPackageSubmissionEmail;
  attachment: { fileName: string; base64: string; size: number };
}

function unconfirmed(mailbox: string) {
  return new PackageMicrosoftError(
    `Microsoft did not confirm the email, so it may have been sent. Check Sent Items in ${mailbox} before sending it again.`,
    true,
  );
}

// Only Microsoft's short error code is kept: its messages can hold account details.
async function errorCode(response: Response) {
  const payload = await response.json().catch(() => null) as
    | { error?: string | { code?: string } }
    | null;
  const code = typeof payload?.error === "string" ? payload.error : payload?.error?.code;
  return typeof code === "string" && /^[A-Za-z0-9_.-]{1,80}$/u.test(code) ? code : "";
}

async function rejected(response: Response, step: Step, mailbox: string) {
  const code = await errorCode(response);
  const detail = `${response.status}${code ? ` ${code}` : ""}`;

  if (response.status === 429) {
    return new PackageMicrosoftError(
      "Microsoft is busy and the email was not sent. Try again in a few minutes.",
    );
  }
  if (step === "sign-in") {
    return new PackageMicrosoftError(
      `The email was not sent: Microsoft did not accept the app sign-in (${detail}). Check the MS365 secrets and that the client secret has not expired.`,
    );
  }
  if (response.status === 401 || response.status === 403) {
    return new PackageMicrosoftError(
      step === "send"
        ? `The email was not sent: Microsoft does not let the app send from ${mailbox} (${detail}). Check its Mail.Send permission.`
        : `The email was not sent: a PDF of about 3 MB or more also needs the Mail.ReadWrite permission for ${mailbox} (${detail}).`,
    );
  }
  if (response.status === 404 && step !== "upload") {
    return new PackageMicrosoftError(
      `The email was not sent: Microsoft could not find the mailbox ${mailbox} (${detail}).`,
    );
  }
  return new PackageMicrosoftError(`The email was not sent: Microsoft rejected it (${detail}).`);
}

/**
 * Sends the email and resolves once Microsoft accepts it. Nothing is retried
 * here: Microsoft has no idempotency key, so a retry could send it twice.
 */
export async function sendPackageSubmissionWithMicrosoft(
  options: PackageMicrosoftOptions,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const { mailbox, attachment } = options;

  async function call(step: Step, url: string, init: RequestInit) {
    let response: Response;
    try {
      response = await fetcher(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.timeout(step === "sign-in" ? TOKEN_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
      });
    } catch {
      if (step === "send") throw unconfirmed(mailbox);
      throw new PackageMicrosoftError(
        "The email was not sent: Microsoft did not respond. Try again in a few minutes.",
      );
    }
    if (response.ok) return response;
    // A server error while sending does not say whether the email went out.
    if (step === "send" && (response.status >= 500 || response.status === 408)) {
      await response.body?.cancel();
      throw unconfirmed(mailbox);
    }
    throw await rejected(response, step, mailbox);
  }

  async function readField(response: Response, field: string) {
    const payload = await response.json().catch(() => null) as Record<string, unknown> | null;
    const value = payload?.[field];
    if (typeof value === "string" && value) return value;
    throw new PackageMicrosoftError(
      "The email was not sent: Microsoft returned an incomplete response.",
    );
  }

  const token = await readField(
    await call(
      "sign-in",
      `https://login.microsoftonline.com/${encodeURIComponent(options.tenantId)}/oauth2/v2.0/token`,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: options.clientId,
          client_secret: options.clientSecret,
          scope: "https://graph.microsoft.com/.default",
          grant_type: "client_credentials",
        }).toString(),
      },
    ),
    "access_token",
  );

  const user = `${GRAPH}/users/${encodeURIComponent(mailbox)}`;
  const authorization = { Authorization: `Bearer ${token}` };
  const post = (step: Step, url: string, body: unknown) =>
    call(step, url, {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  const message = {
    subject: options.rendered.subject,
    body: { contentType: "HTML", content: options.rendered.html },
    toRecipients: options.recipients.map((address) => ({ emailAddress: { address } })),
  };

  if (attachment.size < MAX_DIRECT_ATTACHMENT_BYTES) {
    const response = await post("send", `${user}/sendMail`, {
      message: {
        ...message,
        attachments: [{
          "@odata.type": "#microsoft.graph.fileAttachment",
          name: attachment.fileName,
          contentType: "application/pdf",
          contentBytes: attachment.base64,
        }],
      },
      saveToSentItems: true,
    });
    await response.body?.cancel();
    return;
  }

  const draftId = await readField(await post("draft", `${user}/messages`, message), "id");
  const draft = `${user}/messages/${encodeURIComponent(draftId)}`;

  try {
    const uploadUrl = await readField(
      await post("draft", `${draft}/attachments/createUploadSession`, {
        AttachmentItem: {
          attachmentType: "file",
          name: attachment.fileName,
          size: attachment.size,
          contentType: "application/pdf",
        },
      }),
      "uploadUrl",
    );
    if (!uploadUrl.startsWith("https://")) {
      throw new PackageMicrosoftError(
        "The email was not sent: Microsoft returned an invalid upload address.",
      );
    }

    const bytes = Uint8Array.from(atob(attachment.base64), (char) => char.charCodeAt(0));
    for (let start = 0; start < bytes.length; start += UPLOAD_CHUNK_BYTES) {
      const chunk = bytes.slice(start, start + UPLOAD_CHUNK_BYTES);
      // The upload address already carries its own access: the token must not go with it.
      const response = await call("upload", uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Range": `bytes ${start}-${start + chunk.length - 1}/${bytes.length}`,
        },
        body: chunk,
      });
      await response.body?.cancel();
    }

    const response = await call("send", `${draft}/send`, {
      method: "POST",
      headers: authorization,
    });
    await response.body?.cancel();
  } catch (error) {
    // Leave no unsent draft in the mailbox, unless it may be the email going out.
    if (!(error instanceof PackageMicrosoftError && error.mayHaveBeenSent)) {
      await call("draft", draft, { method: "DELETE", headers: authorization })
        .then((response) => response.body?.cancel())
        .catch(() => console.error("The unsent Package email draft could not be deleted."));
    }
    throw error;
  }
}
