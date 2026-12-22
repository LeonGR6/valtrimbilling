// The email that sends a Draw Package PDF to a Builder whose setup says
// "submit by email". The PDF is attached; the recipients are the list the
// person confirmed, which starts with the address saved in the Builder's setup.

export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
export const MAX_RECIPIENTS = 10;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/** The recipients as a clean list: trimmed, lowercase, no repeats, each a valid address. */
export function parseRecipients(value: unknown) {
  if (!Array.isArray(value)) throw new Error("Enter at least one recipient email address.");

  const recipients = [...new Set(value.map((email) => String(email).trim().toLowerCase()))];
  if (recipients.length === 0 || recipients.some((email) => !EMAIL_PATTERN.test(email))) {
    throw new Error("Enter valid recipient email addresses separated by commas.");
  }
  if (recipients.length > MAX_RECIPIENTS) {
    throw new Error(`A Package email can have up to ${MAX_RECIPIENTS} recipients.`);
  }
  return recipients;
}

export interface PackageSubmissionContext {
  packageNumber: string;
  /** DRAW (default), RETENTION_RELEASE, PRICE_ADJUSTMENT or OPTIONS: only names the document. */
  packageType?: string | null;
  /** The serial invoice number (15001...), once the Package has an invoice. */
  invoiceNumber?: string | null;
  jobCode: string;
  community: string;
  builderName: string;
  /** The invoice net amount, when the Package has one. */
  netAmount: number | null;
}

export interface RenderedPackageSubmissionEmail {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

// What the email calls the document: the invoice by its number, or the Package
// by its own number while it has no invoice yet.
function documentName(context: PackageSubmissionContext) {
  if (context.invoiceNumber) return `Invoice ${context.invoiceNumber}`;
  if (context.packageType === "PRICE_ADJUSTMENT") {
    return `Price Adjustment ${context.packageNumber}`;
  }
  if (context.packageType === "RETENTION_RELEASE") {
    return `Retention Release ${context.packageNumber}`;
  }
  if (context.packageType === "OPTIONS") {
    return `Options Package ${context.packageNumber}`;
  }
  return `Draw Package ${context.packageNumber}`;
}

export function defaultSubmissionSubject(context: PackageSubmissionContext) {
  return `${documentName(context)} · Job #${context.jobCode} · ${context.community}`.trim();
}

export function defaultSubmissionMessage(context: PackageSubmissionContext) {
  const amount = context.netAmount == null
    ? ""
    : `\nInvoice amount: ${
      context.netAmount.toLocaleString("en-US", { style: "currency", currency: "USD" })
    }`;
  return `Hello,\n\nPlease find attached ${documentName(context)} for ${context.community} ` +
    `(Job #${context.jobCode}).${amount}\n\nThank you.`;
}

/** The subject and message may be edited by the person; only their shape is checked. */
export function submissionSubject(value: unknown, fallback: string) {
  if (value == null || String(value).trim() === "") return fallback;
  const subject = String(value).trim();
  if (/[\r\n]/u.test(subject)) throw new Error("The subject must be a single line.");
  if (subject.length > 200) throw new Error("Use 200 characters or fewer in the subject.");
  return subject;
}

export function submissionMessage(value: unknown, fallback: string) {
  if (value == null || String(value).trim() === "") return fallback;
  const message = String(value).trim();
  if (message.length > 3000) throw new Error("Use 3000 characters or fewer in the message.");
  return message;
}

export function renderPackageSubmissionEmail(
  context: PackageSubmissionContext,
  subjectText?: unknown,
  messageText?: unknown,
): RenderedPackageSubmissionEmail {
  const subject = submissionSubject(subjectText, defaultSubmissionSubject(context));
  const message = submissionMessage(messageText, defaultSubmissionMessage(context));
  const paragraphs = message
    .split(/\n{2,}/u)
    .map((paragraph) =>
      `<p style="margin:0 0 14px;color:#1e293b;font-size:14px;line-height:1.55;">${
        escapeHtml(paragraph).replaceAll("\n", "<br>")
      }</p>`
    )
    .join("");

  return {
    subject,
    text: message,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;">${paragraphs}</div>`,
  };
}

/** The name of the attached PDF, checked in shape. */
export function attachmentFileName(value: unknown) {
  const name = String(value ?? "").trim();
  if (!/^[^/\\\r\n]{1,180}\.pdf$/iu.test(name)) {
    throw new Error("Use a PDF file name without folders.");
  }
  return name;
}

/** The PDF as the email carries it: base64, measured. */
export function pdfAttachment(bytes: Uint8Array, fileName: string) {
  if (bytes.length < 1 || bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new Error("The Package PDF must be 15 MB or smaller to be emailed.");
  }
  let binary = "";
  // In pieces, so a large file does not overflow the call stack.
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return { fileName, base64: btoa(binary), size: bytes.length };
}
