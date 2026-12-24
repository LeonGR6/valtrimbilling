import { assertEquals, assertStringIncludes } from "@std/assert";
import {
  addressesIn,
  externalRecipients,
  externalRecipientsConfirmed,
  renderExternalNotice,
} from "./packageSubmissionRecipients.ts";

const known = addressesIn(["AP@Builder.com, cc@builder.com; <pm@builder.com>", "", "office@example.com"]);

Deno.test("the addresses of the setup, the contacts and the company are known", () => {
  assertEquals([...known], ["ap@builder.com", "cc@builder.com", "pm@builder.com", "office@example.com"]);
  assertEquals(externalRecipients(["ap@builder.com", "office@example.com"], known), []);
});

Deno.test("anything else is external, a look-alike domain included", () => {
  assertEquals(
    externalRecipients(["ap@builder.com", "ap@bui1der.com", "ap@builder.com.example.org"], known),
    ["ap@bui1der.com", "ap@builder.com.example.org"],
  );
});

Deno.test("only the very addresses that were shown count as confirmed", () => {
  const external = ["a@example.org", "b@example.org"];
  assertEquals(externalRecipientsConfirmed([], undefined), true);
  assertEquals(externalRecipientsConfirmed(external, undefined), false);
  assertEquals(externalRecipientsConfirmed(external, true), false);
  assertEquals(externalRecipientsConfirmed(external, ["a@example.org"]), false);
  assertEquals(externalRecipientsConfirmed(external, ["B@example.org", "a@example.org"]), true);
});

Deno.test("the notice says who sent what to whom, escaped", () => {
  const notice = renderExternalNotice({
    packageNumber: "DP-00000004",
    builderName: "Sample <Homes>",
    jobCode: "1000",
    community: "Sample Park",
    sentBy: "Sample User",
    sentAt: "2026-12-21T20:00:00Z",
    mailbox: "billing@example.com",
    external: ["a@example.org"],
    recipients: ["ap@builder.com", "a@example.org"],
    subject: "Invoice 15001",
    sha256: "f".repeat(64),
  });
  assertStringIncludes(notice.subject, "DP-00000004");
  for (const text of ["Sample &lt;Homes&gt;", "Sample User", "a@example.org", "12:00", "f".repeat(64)]) {
    assertStringIncludes(notice.html, text);
  }
});
