import {
  EmailAttachmentValidationError,
  type EmailImportAttachment,
  importContentType,
  importFilename,
  importFileType,
  MAX_IMPORT_ATTACHMENT_BYTES,
  MAX_IMPORT_ATTACHMENTS,
  MAX_IMPORT_TOTAL_BYTES,
} from "./customerServiceEmailAttachments.ts";
import {
  type EmailConnectionErrorCode,
  type EmailConnectionIdentity,
  type EmailSyncCursor,
  graphMailFolderPathSegments,
  validateEmailSyncCursor,
} from "./customerServiceEmailConnection.ts";
import {
  assertEmailSourceWithoutBinary,
  containsEmailBinary,
  withoutEmbeddedImages,
} from "./customerServiceEmailSourcePolicy.ts";
import { PHOTO_MIN_BYTES } from "./customerServiceEmailPhotos.ts";

export class MicrosoftGraphSyncError extends Error {
  constructor(
    readonly code: EmailConnectionErrorCode,
    readonly retryAfterSeconds = 0,
  ) {
    // Never retain the provider's raw error, URL, token or response body.
    super(code);
  }
}

// One log line per failed call to Microsoft, so the Supabase logs show why a sync
// answered 503 (added 12 Nov 2026). It keeps only the step, Microsoft's HTTP status,
// its error codes, request id and server: never the URL, token, secret, mailbox
// content or the provider's message.
export type GraphFailureStep = "token" | "delta" | "source" | "attachment" | "send";

// Why Microsoft did not take an email to send (block B, step B4). Like sync errors,
// it keeps only a code, never the provider's message.
export type GraphSendErrorCode =
  | "FORBIDDEN" // the mailbox is outside the app's Exchange sending scope
  | "MAILBOX_NOT_FOUND"
  | "REJECTED"
  | "THROTTLED"
  | "UNAVAILABLE"
  | "SIGN_IN_UNAVAILABLE" // the sign-in did not answer: nothing was posted (finding 11)
  | "AUTH_FAILED";
export class MicrosoftGraphSendError extends Error {
  constructor(readonly code: GraphSendErrorCode) {
    super(code);
  }
}
export type GraphFailureDiagnostic = {
  step: GraphFailureStep;
  status?: number;
  providerCode?: string;
  requestId?: string;
  server?: string;
  network?: string;
};
export function logGraphFailure(diagnostic: GraphFailureDiagnostic) {
  console.warn(
    JSON.stringify({ event: "MICROSOFT_GRAPH_FAILURE", ...diagnostic }),
  );
}
function diagnosticText(value: unknown, limit = 120): string {
  return typeof value === "string"
    ? value.replace(/https?:\/\/\S+/g, "[url]").slice(0, limit)
    : "";
}
function responseDiagnostic(response: Response) {
  let server = response.headers.get("x-ms-ests-server") ?? "";
  try {
    const ags = JSON.parse(response.headers.get("x-ms-ags-diagnostic") ?? "null");
    if (typeof ags?.ServerInfo?.DataCenter === "string") {
      server = ags.ServerInfo.DataCenter;
    }
  } catch { /* An unreadable diagnostic header is left out. */ }
  return {
    requestId: diagnosticText(
      response.headers.get("request-id") ??
        response.headers.get("x-ms-request-id"),
    ),
    server: diagnosticText(server),
  };
}
// Microsoft's error code from an error body: Graph `error.code` (and
// `innerError.code`) or the sign-in `error` with its AADSTS numbers. Empty when
// the body is not JSON. The provider's message is never read.
async function providerErrorCode(response: Response): Promise<string> {
  try {
    const bytes = await readBytes(response, 64_000, () => {
      throw new Error("Error body too large");
    });
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!object(value)) return "";
    if (object(value.error)) {
      const inner = object(value.error.innerError)
        ? value.error.innerError.code
        : undefined;
      return [value.error.code, inner]
        .filter((code) => typeof code === "string" && code)
        .map((code) => diagnosticText(code, 60)).join("/");
    }
    if (typeof value.error === "string") {
      const codes = Array.isArray(value.error_codes)
        ? value.error_codes.filter(Number.isInteger).map((code) => `AADSTS${code}`)
        : [];
      return diagnosticText([value.error, ...codes].join(" "));
    }
  } catch { /* Only the codes are kept; an unreadable body gives none. */ }
  return "";
}

export type GraphMessage = Record<string, unknown> & { id: string };
export type GraphDeltaPage = {
  messages: GraphMessage[];
  cursor: EmailSyncCursor;
};
export type GraphAttachmentMetadata = {
  id: string;
  name: string;
  contentType: string;
  size: number;
  isInline: boolean;
  contentId?: string | null;
  "@odata.type": string;
};

// M7 (7 Dec 2026): a file that cannot be imported is skipped with its reason instead
// of rejecting the whole email; the email keeps the list (source skippedAttachments)
// so the review says what was left out.
export type SkippedAttachment = { name: string; reason: string };
export const skippedAttachmentReasons = {
  format: "not a PDF, JPG or PNG",
  item: "an Outlook item or a link, not a file",
  empty: "empty file",
  size: "larger than 10 MB",
  total: "the email's files pass 50 MB",
  signature: "its content does not match its format",
  limit: "over the 10-file limit",
  small: "small image inside the text, such as a logo",
  embedded: "part of the email's text, not a file",
} as const;
// Beyond this the listing itself is suspect: the whole email still goes to review.
export const MAX_LISTED_ATTACHMENTS = 50;

// A download larger than the limits: the file is skipped, unlike a broken transfer.
class AttachmentTooLargeError extends EmailAttachmentValidationError {}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const graphOrigin = "https://graph.microsoft.com";
const jsonLimit = 16 * 1024 * 1024; // Transport protection; never truncate a source.

// UTF-8 text as base64, for a file attachment's contentBytes.
function base64(text: string) {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function hasControls(value: string) {
  return [...value].some((character) =>
    character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
  );
}
export function validGraphId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 &&
    new TextEncoder().encode(value).length <= 2048 &&
    value === value.trim() && !hasControls(value) &&
    value !== "." && value !== "..";
}
function sourceError(message: string): never {
  throw new EmailAttachmentValidationError("SOURCE_METADATA", message);
}
function sameResource(url: string, expectedPath: string) {
  try {
    if (/[\s\\#]/.test(url) || hasControls(url)) throw new Error();
    const parsed = new URL(url);
    const actual = graphMailFolderPathSegments(
      url.slice(graphOrigin.length).split("?")[0],
    );
    const expected = graphMailFolderPathSegments(expectedPath);
    if (
      !url.startsWith(`${graphOrigin}/`) || parsed.origin !== graphOrigin ||
      parsed.username || parsed.password ||
      actual.length !== expected.length ||
      actual.some((part, index) => part !== expected[index])
    ) throw new Error();
  } catch {
    throw new MicrosoftGraphSyncError("SYNC_ERROR");
  }
}
function retryAfter(response: Response, now: number): number {
  const value = response.headers.get("retry-after");
  const seconds = value && /^\d+$/.test(value)
    ? Number(value)
    : value
    ? Math.ceil((Date.parse(value) - now) / 1000)
    : 60;
  return Number.isFinite(seconds)
    ? Math.min(2_147_483_647, Math.max(1, Math.ceil(seconds)))
    : 60;
}
async function readBytes(
  response: Response,
  maximum: number,
  overflow: () => never,
) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximum) {
        await reader.cancel();
        overflow();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

// Postgres text and jsonb cannot hold U+0000: one stray NUL in a subject or body
// would make every save of that email fail. It is dropped; nothing else changes.
function withoutNul(value: unknown) {
  return typeof value === "string" ? value.replaceAll("\u0000", "") : value;
}

export type GraphMessageHeader = {
  subject: string | null;
  sender: string | null;
  receivedAt: string | null;
  conversationId: string | null;
};

// The plain-text header View emails shows (subject, sender, date) and the Outlook
// conversation, from the listing fields only. Anything that is not short safe text is null.
export function graphMessageHeader(entry: GraphMessage): GraphMessageHeader {
  const header = (value: unknown): string | null => typeof value === "string" && value.length <= 1000 &&
      !hasControls(value) && !containsEmailBinary(value) ? value : null;
  const source = graphEmailSource(entry, false);
  const from = source.from;
  const address = object(from) && object(from.emailAddress) ? from.emailAddress : null;
  const sender = typeof from === "string" ? from : address
    ? [header(address.name), header(address.address)].filter(Boolean).join(" · ") : null;
  const date = source.receivedDateTime;
  const conversation = source.conversationId;
  return {
    subject: header(source.subject),
    sender: header(sender),
    receivedAt: typeof date === "string" && date.length <= 80 && Number.isFinite(Date.parse(date)) ? date : null,
    conversationId: typeof conversation === "string" && conversation.length > 0 && conversation.length <= 1024 &&
        !hasControls(conversation) ? conversation : null,
  };
}

// The email's Outlook link, only when it is an https link to Outlook on the web.
export function graphWebLink(entry: GraphMessage): string | null {
  const link = entry.webLink;
  if (typeof link !== "string" || link.length > 8192 || /[\s\\]/.test(link) || hasControls(link) || containsEmailBinary(link)) {
    return null;
  }
  try {
    const parsed = new URL(link);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port &&
      ["outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft", "outlook.live.com"].includes(parsed.hostname)) {
      return parsed.href;
    }
  } catch { /* Missing/invalid original links never become executable UI. */ }
  return null;
}

// Keep only the fields accepted by the existing immutable-source RPC. The delta
// receipt is metadata only; body and files are pinned together after validation.
export function graphEmailSource(message: GraphMessage, includeBody = true) {
  const source: Record<string, unknown> = {};
  function metadata(key: string, raw: unknown) {
    const value = withoutNul(raw);
    if (value === undefined) return;
    if ((value !== null && typeof value !== "string") || containsEmailBinary(value)) {
      if (includeBody) sourceError("Microsoft returned headers that cannot be kept as text.");
      return; // The initial receipt keeps only safe, typed technical metadata.
    }
    source[key] = value;
  }
  function recipient(raw: unknown): unknown {
    const value = withoutNul(raw);
    if (typeof value === "string" || value === null) {
      if (containsEmailBinary(value)) throw new Error("Invalid address.");
      return value;
    }
    if (!object(value) || !object(value.emailAddress)) throw new Error("Invalid address.");
    const address: Record<string, unknown> = {};
    for (const key of ["name", "address"]) {
      const part = withoutNul(value.emailAddress[key]);
      if (part === undefined) continue;
      if ((part !== null && typeof part !== "string") || containsEmailBinary(part)) throw new Error("Invalid address.");
      address[key] = part;
    }
    return { emailAddress: address };
  }
  for (
    const key of [
      "subject",
      "sentDateTime",
      "receivedDateTime",
      "internetMessageId",
      "conversationId",
      "webLink",
    ]
  ) {
    metadata(key, message[key]);
  }
  if (message.from !== undefined) {
    try { source.from = recipient(message.from); } catch {
      if (includeBody) sourceError("Microsoft returned a sender that cannot be kept as text.");
    }
  }
  if (includeBody) {
    for (const key of ["toRecipients", "ccRecipients", "bccRecipients"]) {
      if (message[key] === undefined) continue;
      if (!Array.isArray(message[key])) sourceError("Microsoft returned an invalid recipient list.");
      try { source[key] = message[key].map(recipient); } catch { sourceError("Microsoft returned recipients that cannot be kept as text."); }
    }
    if (
      !object(message.body) || typeof message.body.content !== "string" ||
      !["text", "html"].includes(String(message.body.contentType).toLowerCase())
    ) sourceError("Microsoft did not return the complete email body.");
    // An image written inside the text ("data:") is taken out of it: the text is kept without
    // it, and one large enough to be a photo is listed for the review.
    const text = withoutEmbeddedImages(withoutNul(message.body.content) as string);
    source.body = {
      contentType: String(message.body.contentType).toLowerCase(),
      content: text.content,
    };
    const photos = text.images.filter((bytes) => bytes >= PHOTO_MIN_BYTES).length;
    if (photos) {
      source.skippedAttachments = [{
        name: photos === 1 ? "Image pasted in the text" : `${photos} images pasted in the text`,
        reason: skippedAttachmentReasons.embedded,
      }];
    }
    assertEmailSourceWithoutBinary(source);
  }
  return source;
}

// Adds the files a read left out to the ones its text already lists, up to what an email keeps.
export function addSkippedAttachments(source: Record<string, unknown>, skipped: SkippedAttachment[] = []) {
  const all = [...(source.skippedAttachments as SkippedAttachment[] | undefined ?? []), ...skipped];
  if (all.length) source.skippedAttachments = all.slice(0, MAX_LISTED_ATTACHMENTS);
}

// What a file may be, from its name or the type the email declares; "unknown" when neither
// says anything, and null when it is another format. Its content has the last word once it is
// downloaded (finding 20).
function possibleFileType(file: GraphAttachmentMetadata) {
  const named = importFileType(file.name);
  if (named) return named;
  const declared = file.contentType.split(";")[0].trim().toLowerCase();
  if (["application/pdf", "application/x-pdf"].includes(declared)) return "application/pdf";
  if (["image/jpeg", "image/jpg", "image/pjpeg"].includes(declared)) return "image/jpeg";
  if (["image/png", "image/x-png"].includes(declared)) return "image/png";
  return (!declared || declared === "application/octet-stream") && !/\.[a-z][a-z0-9]{1,4}$/i.test(file.name)
    ? "unknown"
    : null;
}
// True unless its name and its declared type both say it is something else.
export function mayBePdf(file: GraphAttachmentMetadata) {
  return ["application/pdf", "unknown"].includes(possibleFileType(file) ?? "") ||
    /^application\/(x-)?pdf\b/i.test(file.contentType);
}

// The attachments to import and the ones skipped. Real attachments go first, PDFs
// before images, and images inside the text last, so when an email has more than 10 usable
// files those are the ones left out. A small image inside the text is a logo or a signature,
// not a photo: it is not downloaded or analyzed (finding 6). The same limit as the photos:
// of the 38 images received up to 23 Dec 2026, the 27 logos weigh 71 KB or less and the 11
// photos 158 KB or more. Contradictory metadata from Microsoft still sends the whole email
// to review.
export function selectGraphAttachments(value: unknown[]): {
  files: GraphAttachmentMetadata[];
  skipped: SkippedAttachment[];
} {
  if (value.length > MAX_LISTED_ATTACHMENTS) {
    throw new EmailAttachmentValidationError(
      "ATTACHMENT_COUNT",
      `The email has more than ${MAX_LISTED_ATTACHMENTS} files, including inline images.`,
    );
  }
  const usable: GraphAttachmentMetadata[] = [];
  const skipped: SkippedAttachment[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!object(raw) || !validGraphId(raw.id) || seen.has(raw.id)) {
      throw new EmailAttachmentValidationError(
        "ATTACHMENT_METADATA",
        "Microsoft returned incomplete or contradictory attachment metadata.",
      );
    }
    seen.add(raw.id);
    if (raw["@odata.type"] !== "#microsoft.graph.fileAttachment") {
      const named = typeof raw.name === "string" && raw.name.trim() &&
          [...raw.name].length <= 255 && !hasControls(raw.name)
        ? raw.name
        : "Outlook item";
      skipped.push({ name: named, reason: skippedAttachmentReasons.item });
      continue;
    }
    // A file attachment still needs complete metadata.
    const [file] = validateGraphAttachmentMetadata([raw], false);
    if (!possibleFileType(file)) {
      skipped.push({ name: file.name, reason: skippedAttachmentReasons.format });
      continue;
    }
    if (file.isInline && file.size < PHOTO_MIN_BYTES && !mayBePdf(file)) {
      skipped.push({ name: file.name, reason: skippedAttachmentReasons.small });
      continue;
    }
    usable.push(file);
  }
  const rank = (file: GraphAttachmentMetadata) =>
    mayBePdf(file) ? 0 : file.isInline ? 2 : 1;
  const ordered = usable.map((file, index) => ({ file, index }))
    .sort((a, b) => rank(a.file) - rank(b.file) || a.index - b.index)
    .map(({ file }) => file);
  for (const file of ordered.slice(MAX_IMPORT_ATTACHMENTS)) {
    skipped.push({ name: file.name, reason: skippedAttachmentReasons.limit });
  }
  return { files: ordered.slice(0, MAX_IMPORT_ATTACHMENTS), skipped };
}

// formats: false checks only the metadata, for selectGraphAttachments to decide the
// format itself.
export function validateGraphAttachmentMetadata(
  value: unknown[],
  formats = true,
): GraphAttachmentMetadata[] {
  if (value.length > MAX_IMPORT_ATTACHMENTS) {
    throw new EmailAttachmentValidationError(
      "ATTACHMENT_COUNT",
      "The email exceeds 10 files, including inline images.",
    );
  }
  const seen = new Set<string>();
  for (const raw of value) {
    if (
      !object(raw) || !validGraphId(raw.id) || seen.has(raw.id) ||
      typeof raw.name !== "string" || !raw.name.trim() ||
      [...raw.name].length > 255 ||
      hasControls(raw.name) ||
      typeof raw.contentType !== "string" ||
      typeof raw.isInline !== "boolean" ||
      !Number.isSafeInteger(raw.size) || (raw.size as number) < 0 ||
      (raw.contentId != null && typeof raw.contentId !== "string")
    ) {
      throw new EmailAttachmentValidationError(
        "ATTACHMENT_METADATA",
        "Microsoft returned incomplete or contradictory attachment metadata.",
      );
    }
    seen.add(raw.id);
    if (!formats) continue;
    const extension = raw.name.toLowerCase().match(/\.(pdf|jpe?g|png)$/)?.[1];
    const expected = extension === "pdf"
      ? "application/pdf"
      : extension === "png"
      ? "image/png"
      : extension
      ? "image/jpeg"
      : null;
    if (
      raw["@odata.type"] !== "#microsoft.graph.fileAttachment" || !expected ||
      (raw.contentType &&
        raw.contentType.toLowerCase() !== "application/octet-stream" &&
        raw.contentType.toLowerCase() !== expected)
    ) {
      throw new EmailAttachmentValidationError(
        "ATTACHMENT_FORMAT",
        "The email contains an unsupported file, an Outlook item, or an external link.",
      );
    }
  }
  // Graph's metadata size can differ from the raw /$value download. Enforce the
  // business limits on streamed file bytes, never on this reported size.
  return value as GraphAttachmentMetadata[];
}

export function createCustomerServiceMicrosoftGraph(options: {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  fetcher?: typeof fetch;
  now?: () => number;
  deadline?: number;
  requestTimeoutMs?: number;
  diagnose?: (diagnostic: GraphFailureDiagnostic) => void;
}) {
  if (
    !uuid.test(options.tenantId) || !uuid.test(options.clientId) ||
    !options.clientSecret.trim()
  ) {
    throw new MicrosoftGraphSyncError("AUTH_FAILED");
  }
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  let accessToken = "";
  let expiresAt = 0;
  const report = (diagnostic: GraphFailureDiagnostic) => {
    try {
      (options.diagnose ?? logGraphFailure)(diagnostic);
    } catch { /* Logging never changes the result. */ }
  };
  // Timers cover the response body as well as headers. No auto redirect, sleeps,
  // remote image access or retry storm occurs in this client. The only mailbox write
  // is sendMail, used for customer emails.
  async function bounded<T>(
    step: GraphFailureStep,
    run: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const remaining = Math.min(
      options.requestTimeoutMs ?? 20_000,
      (options.deadline ?? Infinity) - now(),
    );
    if (remaining <= 0) throw new MicrosoftGraphSyncError("SYNC_INTERRUPTED");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      return await run(controller.signal);
    } catch (error) {
      if (
        error instanceof MicrosoftGraphSyncError ||
        error instanceof MicrosoftGraphSendError ||
        error instanceof EmailAttachmentValidationError
      ) throw error;
      // No response arrived: a network error or the timeout.
      report({
        step,
        network: diagnosticText(
          error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          300,
        ),
      });
      const interrupted = now() >= (options.deadline ?? Infinity);
      throw new MicrosoftGraphSyncError(
        interrupted ? "SYNC_INTERRUPTED" : "GRAPH_UNAVAILABLE",
        interrupted ? 0 : 60,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  async function token(refresh = false) {
    if (!refresh && accessToken && expiresAt > now() + 30_000) {
      return accessToken;
    }
    await bounded("token", async (signal) => {
      const response = await fetcher(
        `https://login.microsoftonline.com/${options.tenantId}/oauth2/v2.0/token`,
        {
          method: "POST",
          redirect: "error",
          signal,
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: options.clientId,
            client_secret: options.clientSecret,
            scope: `${graphOrigin}/.default`,
            grant_type: "client_credentials",
          }),
        },
      );
      if (!response.ok) {
        report({
          step: "token",
          status: response.status,
          ...responseDiagnostic(response),
          providerCode: await providerErrorCode(response),
        });
        throw new MicrosoftGraphSyncError(
          response.status === 429
            ? "GRAPH_THROTTLED"
            : response.status >= 500
            ? "GRAPH_UNAVAILABLE"
            : "AUTH_FAILED",
          response.status === 429 || response.status >= 500
            ? retryAfter(response, now())
            : 0,
        );
      }
      const bytes = await readBytes(response, 64_000, () => {
        throw new MicrosoftGraphSyncError("AUTH_FAILED");
      });
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        throw new MicrosoftGraphSyncError("AUTH_FAILED");
      }
      if (
        !object(value) || typeof value.access_token !== "string" ||
        !value.access_token ||
        String(value.token_type).toLowerCase() !== "bearer" ||
        typeof value.expires_in !== "number" ||
        !Number.isFinite(value.expires_in) || value.expires_in <= 0
      ) {
        throw new MicrosoftGraphSyncError("AUTH_FAILED");
      }
      accessToken = value.access_token;
      expiresAt = now() + value.expires_in * 1000;
    });
    return accessToken;
  }
  async function request(
    url: string,
    path: string,
    kind: "delta" | "source",
    remainingAttachmentBytes?: number,
  ) {
    const attachmentDownload = remainingAttachmentBytes !== undefined;
    const maximum = attachmentDownload
      ? Math.min(MAX_IMPORT_ATTACHMENT_BYTES, remainingAttachmentBytes)
      : jsonLimit;
    const overflow = (): never => {
      if (attachmentDownload) {
        throw new AttachmentTooLargeError(
          remainingAttachmentBytes < MAX_IMPORT_ATTACHMENT_BYTES
            ? "ATTACHMENT_TOTAL_SIZE"
            : "ATTACHMENT_SIZE",
          remainingAttachmentBytes < MAX_IMPORT_ATTACHMENT_BYTES
            ? "The downloaded attachments exceed 50 MB in total."
            : "A downloaded attachment exceeds 10 MB.",
        );
      }
      if (kind === "source") {
        sourceError(
          "The complete email could not be read within the transport capacity. Its content was not truncated; manual recovery is required.",
        );
      }
      throw new MicrosoftGraphSyncError("SYNC_ERROR");
    };
    const step: GraphFailureStep = attachmentDownload ? "attachment" : kind;
    sameResource(url, path); // Before acquiring/sending any credential.
    for (let attempt = 0; attempt < 2; attempt++) {
      const bearer = await token(attempt === 1);
      const result = await bounded(step, async (signal) => {
        const response = await fetcher(url, {
          method: "GET",
          redirect: "error",
          signal,
          headers: {
            Authorization: `Bearer ${bearer}`,
            Prefer: 'IdType="ImmutableId"',
            Accept: attachmentDownload
              ? "application/octet-stream"
              : "application/json",
          },
        });
        if (response.status === 401 && attempt === 0) {
          await response.body?.cancel();
          return null;
        }
        if (!response.ok) {
          const errorCode = await providerErrorCode(response);
          report({
            step,
            status: response.status,
            ...responseDiagnostic(response),
            providerCode: errorCode,
          });
          // Only these statuses decide on the provider code (expired cursor).
          const providerCode = [400, 404, 410].includes(response.status)
            ? errorCode.split("/")[0].toLowerCase()
            : "";
          if (
            kind === "delta" &&
            (response.status === 410 ||
              ["syncstatenotfound", "invaliddeltatoken", "resyncrequired"]
                .includes(providerCode))
          ) throw new MicrosoftGraphSyncError("CURSOR_EXPIRED");
          if (response.status === 401) {
            throw new MicrosoftGraphSyncError("AUTH_FAILED");
          }
          if (response.status === 403) {
            throw new MicrosoftGraphSyncError("FORBIDDEN");
          }
          if (response.status === 429) {
            throw new MicrosoftGraphSyncError(
              "GRAPH_THROTTLED",
              retryAfter(response, now()),
            );
          }
          if (response.status >= 500 || response.status === 408) {
            throw new MicrosoftGraphSyncError(
              "GRAPH_UNAVAILABLE",
              retryAfter(response, now()),
            );
          }
          if (kind === "delta" && response.status === 404) {
            throw new MicrosoftGraphSyncError("FOLDER_NOT_FOUND");
          }
          if (
            kind === "source" &&
            [400, 404, 410, 413, 415].includes(response.status)
          ) {
            sourceError(
              "The email or one of its attachments is unavailable for a complete read in Microsoft.",
            );
          }
          throw new MicrosoftGraphSyncError("SYNC_ERROR");
        }
        let contentLength: number | null = null;
        if (attachmentDownload) {
          if (
            response.status !== 200 || response.headers.has("content-range")
          ) {
            await response.body?.cancel();
            throw new EmailAttachmentValidationError(
              "ATTACHMENT_SIZE",
              "Microsoft did not return a complete attachment download.",
            );
          }
          // Content-Length describes transport bytes. Compare it to the body
          // only without content encoding; fetch may decompress encoded bodies.
          const encoding = response.headers.get("content-encoding")?.trim()
            .toLowerCase();
          const header = response.headers.get("content-length");
          if ((!encoding || encoding === "identity") && header !== null) {
            contentLength = Number(header);
            if (!/^\d+$/.test(header) || !Number.isSafeInteger(contentLength)) {
              await response.body?.cancel();
              throw new EmailAttachmentValidationError(
                "ATTACHMENT_SIZE",
                "Microsoft returned an invalid download length.",
              );
            }
            if (contentLength > maximum) {
              await response.body?.cancel();
              overflow();
            }
          }
        }
        const bytes = await readBytes(response, maximum, overflow);
        if (contentLength !== null && bytes.byteLength !== contentLength) {
          throw new EmailAttachmentValidationError(
            "ATTACHMENT_SIZE",
            "The downloaded size does not match the Content-Length of the Microsoft response.",
          );
        }
        return bytes;
      });
      if (result !== null) return result;
    }
    throw new MicrosoftGraphSyncError("AUTH_FAILED");
  }
  async function json(url: string, path: string, kind: "delta" | "source") {
    const bytes = await request(url, path, kind);
    try {
      const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
      if (!object(value)) throw new Error();
      return value;
    } catch {
      if (kind === "source") {
        sourceError(
          "Microsoft did not return a complete source that can be interpreted. Manual recovery is required.",
        );
      }
      throw new MicrosoftGraphSyncError("SYNC_ERROR");
    }
  }
  function folderPath(target: EmailConnectionIdentity) {
    if (
      target.tenantId.toLowerCase() !== options.tenantId.toLowerCase() ||
      !uuid.test(target.mailboxId) || !validGraphId(target.folderId)
    ) throw new MicrosoftGraphSyncError("AUTH_FAILED");
    return `/v1.0/users/${target.mailboxId.toLowerCase()}/mailFolders/${
      encodeURIComponent(target.folderId)
    }/messages`;
  }
  function messagePath(target: EmailConnectionIdentity, id: string) {
    if (!validGraphId(id)) throw new MicrosoftGraphSyncError("SYNC_ERROR");
    return `${folderPath(target)}/${encodeURIComponent(id)}`;
  }
  return {
    tenantId: options.tenantId.toLowerCase(),
    // Sends a plain-text email from a mailbox the app may send as (Exchange limits it to
    // the "Valtrim proposal senders" scope) and keeps it in that mailbox's Sent Items.
    // Microsoft answers 202 without a message id. Only a 401 is retried, with a fresh
    // token: any other failure may have been half processed, so it is never resent here.
    // attachments: small text files (the visit's .ics), sent as file attachments.
    async sendMail(
      mailbox: string,
      mail: {
        to: string;
        subject: string;
        text: string;
        html?: string;
        attachments?: { name: string; contentType: string; content: string }[];
      },
    ): Promise<void> {
      const url = `${graphOrigin}/v1.0/users/${encodeURIComponent(mailbox.trim())}/sendMail`;
      // The HTML version when there is one; the plain text otherwise.
      const body = JSON.stringify({
        message: {
          subject: mail.subject,
          body: mail.html ? { contentType: "HTML", content: mail.html } : { contentType: "Text", content: mail.text },
          toRecipients: [{ emailAddress: { address: mail.to } }],
          ...(mail.attachments?.length
            ? {
              attachments: mail.attachments.map((file) => ({
                "@odata.type": "#microsoft.graph.fileAttachment",
                name: file.name,
                contentType: file.contentType,
                contentBytes: base64(file.content),
              })),
            }
            : {}),
        },
        saveToSentItems: true,
      });
      for (let attempt = 0; attempt < 2; attempt++) {
        const bearer = await token(attempt === 1).catch((error) => {
          // Before anything is posted, unlike the same failure while sending.
          if (error instanceof MicrosoftGraphSyncError && ["GRAPH_UNAVAILABLE", "SYNC_INTERRUPTED"].includes(error.code)) {
            throw new MicrosoftGraphSendError("SIGN_IN_UNAVAILABLE");
          }
          throw error;
        });
        const sent = await bounded("send", async (signal) => {
          const response = await fetcher(url, {
            method: "POST",
            redirect: "error",
            signal,
            headers: {
              Authorization: `Bearer ${bearer}`,
              "Content-Type": "application/json",
            },
            body,
          });
          if (response.status === 401 && attempt === 0) {
            await response.body?.cancel();
            return false;
          }
          if (response.status === 202) {
            await response.body?.cancel();
            return true;
          }
          report({
            step: "send",
            status: response.status,
            ...responseDiagnostic(response),
            providerCode: await providerErrorCode(response),
          });
          throw new MicrosoftGraphSendError(
            response.status === 403
              ? "FORBIDDEN"
              : response.status === 404
              ? "MAILBOX_NOT_FOUND"
              : response.status === 429
              ? "THROTTLED"
              : response.status === 401
              ? "AUTH_FAILED"
              : response.status >= 500 || response.status === 408
              ? "UNAVAILABLE"
              : "REJECTED",
          );
        });
        if (sent) return;
      }
      throw new MicrosoftGraphSendError("AUTH_FAILED");
    },
    // An independent, metadata-only inventory. Never a substitute delta cursor.
    async folderMessageIds(target: EmailConnectionIdentity, nextUrl: string | null = null) {
      const path = folderPath(target);
      // conversationId: the email's conversation, to link it to the request of the same thread
      // (1 Dec 2026). Pages already started by the previous code keep their own $select.
      const url = nextUrl ?? `${graphOrigin}${path}?$select=id,webLink,subject,from,receivedDateTime,conversationId&$top=100`;
      const validate = (candidate: string) => {
        sameResource(candidate, path);
        if (candidate.length > 16384) throw new MicrosoftGraphSyncError("SYNC_ERROR");
        const params = new URL(candidate).searchParams;
        if ([...params.keys()].some((key) => !["$select", "$top", "$skip", "$skiptoken"].includes(key)) ||
          (params.has("$select") && !["id", "id,webLink", "id,webLink,subject,from,receivedDateTime",
            "id,webLink,subject,from,receivedDateTime,conversationId"].includes(params.get("$select")!)) ||
          params.getAll("$skip").length + params.getAll("$skiptoken").length > 1) {
          throw new MicrosoftGraphSyncError("SYNC_ERROR");
        }
      };
      validate(url);
      const value = await json(url, path, "source");
      if (!Array.isArray(value.value) || value.value.length > 1000 ||
        value.value.some((entry) => !object(entry) || !validGraphId(entry.id)) ||
        (value["@odata.nextLink"] !== undefined && typeof value["@odata.nextLink"] !== "string")) {
        throw new MicrosoftGraphSyncError("SYNC_ERROR");
      }
      const next = value["@odata.nextLink"] as string | undefined;
      if (next) {
        validate(next);
        if (next === url) throw new MicrosoftGraphSyncError("SYNC_ERROR");
      }
      const messageMetadata: ({ messageId: string } & GraphMessageHeader)[] = [];
      for (const entry of value.value as GraphMessage[]) {
        if (!["subject","from","receivedDateTime"].some((key) => Object.hasOwn(entry,key))) continue;
        messageMetadata.push({ messageId: entry.id, ...graphMessageHeader(entry) });
      }
      const webLinks: Record<string,string> = {};
      for (const entry of value.value as GraphMessage[]) {
        const link = graphWebLink(entry);
        if (link) webLinks[entry.id] = link;
      }
      return { messageIds: value.value.map((entry) => (entry as GraphMessage).id), webLinks, messageMetadata,nextUrl: next ?? null };
    },
    async page(
      target: EmailConnectionIdentity,
      cursor: EmailSyncCursor | null,
    ): Promise<GraphDeltaPage> {
      const path = `${folderPath(target)}/delta`;
      const url = cursor
        ? validateEmailSyncCursor(target, cursor).url
        : `${graphOrigin}${path}?changeType=created&$select=id,webLink,subject,from,sentDateTime,receivedDateTime,internetMessageId,conversationId&$top=1`;
      const value = await json(url, path, "delta");
      if (
        !Array.isArray(value.value) || value.value.length > 1000 ||
        Boolean(value["@odata.nextLink"]) === Boolean(value["@odata.deltaLink"])
      ) throw new MicrosoftGraphSyncError("SYNC_ERROR");
      const next: EmailSyncCursor = {
        kind: value["@odata.nextLink"] ? "NEXT" : "DELTA",
        url: (value["@odata.nextLink"] ?? value["@odata.deltaLink"]) as string,
      };
      validateEmailSyncCursor(target, next);
      if (next.kind === "NEXT" && next.url === url) {
        throw new MicrosoftGraphSyncError("SYNC_ERROR");
      }
      for (const entry of value.value) {
        if (
          !object(entry) || !validGraphId(entry.id) ||
          ("@removed" in entry &&
            (!object(entry["@removed"]) ||
              entry["@removed"].reason !== "deleted"))
        ) throw new MicrosoftGraphSyncError("SYNC_ERROR");
      }
      return { messages: value.value as GraphMessage[], cursor: next };
    },
    async message(
      target: EmailConnectionIdentity,
      id: string,
    ): Promise<GraphMessage> {
      const path = messagePath(target, id);
      const value = await json(
        `${graphOrigin}${path}?$select=id,parentFolderId,subject,from,toRecipients,ccRecipients,bccRecipients,sentDateTime,receivedDateTime,internetMessageId,conversationId,webLink,body`,
        path,
        "source",
      );
      if (value.id !== id || value.parentFolderId !== target.folderId) {
        sourceError(
          "The received message does not match the configured mailbox and folder.",
        );
      }
      return value as GraphMessage;
    },
    // The files to import and the ones skipped (M7). Above MAX_LISTED_ATTACHMENTS
    // the email still goes to review.
    async attachments(
      target: EmailConnectionIdentity,
      id: string,
    ): Promise<{ files: GraphAttachmentMetadata[]; skipped: SkippedAttachment[] }> {
      const path = `${messagePath(target, id)}/attachments`;
      let url: string | null =
        `${graphOrigin}${path}?$select=id,name,contentType,size,isInline`;
      const seen = new Set<string>();
      const files: unknown[] = [];
      // Always enumerate: hasAttachments=false does not rule out inline images.
      while (url) {
        if (seen.has(url)) throw new MicrosoftGraphSyncError("SYNC_ERROR");
        seen.add(url);
        const value = await json(url, path, "source");
        if (!Array.isArray(value.value)) {
          throw new MicrosoftGraphSyncError("SYNC_ERROR");
        }
        files.push(...value.value);
        if (files.length > MAX_LISTED_ATTACHMENTS) selectGraphAttachments(files);
        const next = value["@odata.nextLink"];
        if (next !== undefined && typeof next !== "string") {
          throw new MicrosoftGraphSyncError("SYNC_ERROR");
        }
        url = next as string | undefined ?? null;
        if (url) sameResource(url, path);
      }
      return selectGraphAttachments(files);
    },
    // With skipped, a file too large, empty or whose content is not a PDF, JPG or PNG is left
    // out and added there (M7), and the others are kept with the type their content gives
    // (finding 20); without it, as for a pinned manifest or a single photo, any file that is
    // not what it was still fails the whole read.
    async files(
      target: EmailConnectionIdentity,
      id: string,
      metadata: GraphAttachmentMetadata[],
      skipped?: SkippedAttachment[],
    ): Promise<EmailImportAttachment[]> {
      validateGraphAttachmentMetadata(metadata, !skipped);
      const files: EmailImportAttachment[] = [];
      let totalBytes = 0;
      for (const attachment of metadata) {
        const path = `${messagePath(target, id)}/attachments/${
          encodeURIComponent(attachment.id)
        }/$value`;
        let bytes: Awaited<ReturnType<typeof request>>;
        try {
          bytes = await request(
            `${graphOrigin}${path}`,
            path,
            "source",
            MAX_IMPORT_TOTAL_BYTES - totalBytes,
          );
        } catch (error) {
          if (!skipped || !(error instanceof AttachmentTooLargeError)) throw error;
          skipped.push({
            name: attachment.name,
            reason: error.code === "ATTACHMENT_TOTAL_SIZE"
              ? skippedAttachmentReasons.total
              : skippedAttachmentReasons.size,
          });
          continue;
        }
        if (bytes.byteLength === 0) {
          if (skipped) {
            skipped.push({ name: attachment.name, reason: skippedAttachmentReasons.empty });
            continue;
          }
          throw new EmailAttachmentValidationError(
            "ATTACHMENT_SIZE",
            "A downloaded attachment is empty.",
          );
        }
        const type = importContentType(bytes.subarray(0, 8));
        if (skipped && !type) {
          skipped.push({
            name: attachment.name,
            reason: importFileType(attachment.name)
              ? skippedAttachmentReasons.signature
              : skippedAttachmentReasons.format,
          });
          continue;
        }
        totalBytes += bytes.byteLength;
        files.push({
          id: attachment.id,
          file: skipped && type
            ? new File([bytes], importFilename(attachment.name, type), { type })
            : new File([bytes], attachment.name, { type: attachment.contentType }),
          isInline: attachment.isInline,
          contentId: attachment.contentId ?? null,
          attachmentType: "file",
          // Do not pass Graph's reported size as a raw file-length assertion.
          // The shared validator still checks actual size, signature and hash.
        });
      }
      return files;
    },
  };
}
