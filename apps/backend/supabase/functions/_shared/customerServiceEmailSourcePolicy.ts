import { EmailAttachmentValidationError } from "./customerServiceEmailAttachments.ts";

// Same transport signatures rejected by the V2 SQL contract. This is a guard
// against copying provider payloads, not a serializer for arbitrary provider data.
export function containsEmailBinary(value: unknown): boolean {
  if (
    value instanceof Blob || value instanceof ArrayBuffer ||
    ArrayBuffer.isView(value)
  ) return true;
  if (typeof value === "string") {
    return /data:[^,\s]*;base64\s*,/i.test(value) ||
      /(^|[^A-Za-z0-9+/])(iVBORw0KGgo|\/9j\/)[A-Za-z0-9+/]{32,}={0,2}/.test(
        value,
      );
  }
  if (Array.isArray(value)) return value.some(containsEmailBinary);
  if (value && typeof value === "object") {
    return Object.entries(value).some(([key, part]) =>
      [
        "contentbytes",
        "imageurl",
        "base64",
        "imagebase64",
        "bytes",
        "binary",
        "buffer",
        "arraybuffer",
        "blob",
      ].includes(key.toLowerCase().replaceAll("_", "")) ||
      containsEmailBinary(part)
    );
  }
  return false;
}

// An email body without the images written inside it as "data:…;base64,…", and about how many
// bytes each one had. The rest of the text is not touched, and an image in any other form is
// still refused by assertEmailSourceWithoutBinary.
export function withoutEmbeddedImages(content: string): { content: string; images: number[] } {
  const images: number[] = [];
  const drop = (data: string) => {
    images.push(Math.floor(data.slice(data.indexOf(",") + 1).replace(/[^A-Za-z0-9+/]/g, "").length * 3 / 4));
  };
  const text = content
    // A whole quoted attribute, whose data may be cut in lines.
    .replace(/(["'])\s*(data:[^,"'\s]*;base64\s*,[^"']*)\1/gi, (_match, quote: string, data: string) => {
      drop(data);
      return quote + quote;
    })
    // Without quotes, as in url(data:…): its data and the full lines that follow it.
    .replace(/data:[^,\s]*;base64\s*,[A-Za-z0-9+/=%]*(?:\s+[A-Za-z0-9+/=%]{40,})*/gi, (data) => {
      drop(data);
      return "";
    });
  return { content: text, images };
}

export function assertEmailSourceWithoutBinary(value: unknown): void {
  if (containsEmailBinary(value)) {
    throw new EmailAttachmentValidationError(
      "SOURCE_METADATA",
      "The email contains embedded binary content that cannot be kept as text. Manual recovery is required; its body and files were not saved.",
    );
  }
}

export function emailImportUsageCounters(
  value: unknown,
): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const counters = Object.fromEntries(
    Object.entries(value).filter(([key, count]) =>
      [
        "prompt_tokens",
        "completion_tokens",
        "total_tokens",
        "pages_processed",
        "doc_size_bytes",
      ].includes(key) &&
      Number.isSafeInteger(count) && (count as number) >= 0
    ),
  );
  return Object.keys(counters).length ? counters : null;
}
