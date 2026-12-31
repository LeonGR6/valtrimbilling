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

Deno.test("the default email names the community and the amount, never the Package's own number", () => {
  const rendered = renderPackageSubmissionEmail(context);
  assertEquals(rendered.subject, "El Monte - INVOICE");
  assertEquals(rendered.text.includes("$53,138.25"), true);
  assertEquals(/DP-/u.test(rendered.subject + rendered.text + rendered.html), false);
});

Deno.test("once the Package has an invoice, the email names it by its number, whatever its type", () => {
  for (const packageType of ["DRAW", "PRICE_ADJUSTMENT", "OPTIONS", "RETENTION_RELEASE", "CHANGE_ORDER"]) {
    const rendered = renderPackageSubmissionEmail({ ...context, packageType, invoiceNumber: "15001" });
    assertEquals(rendered.subject, "El Monte - INVOICE 15001");
    assertEquals(rendered.text.includes("attached Invoice 15001"), true);
    assertEquals(rendered.text.includes("DP-00000004"), false);
  }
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
