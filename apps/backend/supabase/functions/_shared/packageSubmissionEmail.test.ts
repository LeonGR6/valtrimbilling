import { assertEquals, assertThrows } from "@std/assert";
import {
  attachmentFileName,
  defaultSubmissionSubject,
  MAX_ATTACHMENT_BYTES,
  parseRecipients,
  pdfAttachment,
  renderPackageSubmissionEmail,
} from "./packageSubmissionEmail.ts";

const context = {
  packageNumber: "DP-00000004",
  jobCode: "1319",
  community: "El Monte",
  builderName: "G3 Urban Homes",
  netAmount: 53138.25,
};

Deno.test("the default email names the Package, Job and amount", () => {
  const rendered = renderPackageSubmissionEmail(context);
  assertEquals(rendered.subject, "Draw Package DP-00000004 · Job #1319 · El Monte");
  assertEquals(rendered.text.includes("$53,138.25"), true);
  assertEquals(rendered.html.includes("DP-00000004"), true);
});

Deno.test("once the Package has an invoice, the email names the invoice by its number", () => {
  const rendered = renderPackageSubmissionEmail({ ...context, invoiceNumber: "15001" });
  assertEquals(rendered.subject, "Invoice 15001 · Job #1319 · El Monte");
  assertEquals(rendered.text.includes("attached Invoice 15001"), true);
  assertEquals(rendered.text.includes("DP-00000004"), false);
});

Deno.test("an edited subject and message replace the defaults and are escaped", () => {
  const rendered = renderPackageSubmissionEmail(context, " Custom ", "Hi <b>there</b>");
  assertEquals(rendered.subject, "Custom");
  assertEquals(rendered.html.includes("&lt;b&gt;"), true);
  assertThrows(() => renderPackageSubmissionEmail(context, "two\nlines"));
  assertEquals(defaultSubmissionSubject(context).length > 0, true);
});

Deno.test("the attachment has a plain PDF name and a sane size", () => {
  assertEquals(attachmentFileName(" DP-00000004.pdf "), "DP-00000004.pdf");
  assertThrows(() => attachmentFileName("../secret.pdf"));
  assertThrows(() => attachmentFileName("notes.txt"));

  const bytes = new Uint8Array(100_000).map((_, index) => index % 251);
  const attachment = pdfAttachment(bytes, "x.pdf");
  assertEquals(attachment.size, 100_000);
  assertEquals(Uint8Array.from(atob(attachment.base64), (char) => char.charCodeAt(0)), bytes);
  assertThrows(() => pdfAttachment(new Uint8Array(0), "x.pdf"));
  assertThrows(() => pdfAttachment(new Uint8Array(MAX_ATTACHMENT_BYTES + 1), "x.pdf"));
});

Deno.test("recipients are cleaned, limited and checked", () => {
  assertEquals(
    parseRecipients([" AP@Builder.com ", "ap@builder.com", "cc@builder.com"]),
    ["ap@builder.com", "cc@builder.com"],
  );
  assertThrows(() => parseRecipients([]));
  assertThrows(() => parseRecipients(["not-an-email"]));
  assertThrows(() => parseRecipients("ap@builder.com"));
  assertThrows(() =>
    parseRecipients(Array.from({ length: 11 }, (_, index) => `a${index}@builder.com`))
  );
});

Deno.test("a Price Adjustment without an invoice number is named as one, and by invoice once it has it", () => {
  const adjustment = { ...context, packageNumber: "PA-00000301", packageType: "PRICE_ADJUSTMENT" };

  assertEquals(
    defaultSubmissionSubject(adjustment),
    "Price Adjustment PA-00000301 · Job #1319 · El Monte",
  );
  assertEquals(
    defaultSubmissionSubject({ ...adjustment, invoiceNumber: "15042" }),
    "Invoice 15042 · Job #1319 · El Monte",
  );
  // A Draw Package, and a record with no type, keep the original wording.
  assertEquals(defaultSubmissionSubject({ ...context, packageType: "DRAW" }).startsWith("Draw Package"), true);
  assertEquals(defaultSubmissionSubject(context).startsWith("Draw Package"), true);
});

Deno.test("a Package of Options only is named as one until it has an invoice number", () => {
  const options = { ...context, packageNumber: "OP-00000012", packageType: "OPTIONS" };

  assertEquals(
    defaultSubmissionSubject(options),
    "Options Package OP-00000012 · Job #1319 · El Monte",
  );
  assertEquals(
    defaultSubmissionSubject({ ...options, invoiceNumber: "15043" }),
    "Invoice 15043 · Job #1319 · El Monte",
  );
});
