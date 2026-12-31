import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { companyMailbox, sendFromCompanyMailbox } from "./companyMailbox.ts";
import type { MicrosoftMailOptions } from "./microsoftMail.ts";

const env = (values: Record<string, string>) => (name: string) => values[name];
const secrets = { tenantId: "tenant", clientId: "client", clientSecret: "secret" };

Deno.test("companyMailbox takes the email's own secret first", () => {
  assertEquals(
    companyMailbox("SEQUENCE_SHEET_MAILBOX", env({
      SEQUENCE_SHEET_MAILBOX: " Sheets@Example.com ",
      PACKAGE_SUBMISSION_MAILBOX: "billing@example.com",
    })),
    "sheets@example.com",
  );
});

Deno.test("companyMailbox falls back to the Package emails' mailbox", () => {
  assertEquals(
    companyMailbox("SEQUENCE_SHEET_MAILBOX", env({ PACKAGE_SUBMISSION_MAILBOX: "billing@example.com" })),
    "billing@example.com",
  );
  assertEquals(
    companyMailbox("SEQUENCE_SHEET_MAILBOX", env({
      SEQUENCE_SHEET_MAILBOX: "not an email",
      PACKAGE_SUBMISSION_MAILBOX: "billing@example.com",
    })),
    "billing@example.com",
  );
});

Deno.test("companyMailbox names the missing secrets", () => {
  assertThrows(
    () => companyMailbox("SEQUENCE_SHEET_MAILBOX", env({})),
    Error,
    "SEQUENCE_SHEET_MAILBOX or PACKAGE_SUBMISSION_MAILBOX",
  );
});

Deno.test("sendFromCompanyMailbox sends through Microsoft and returns its reference", async () => {
  const sent: MicrosoftMailOptions[] = [];
  const id = await sendFromCompanyMailbox(
    {
      mailbox: "billing@example.com",
      to: ["dana@example.com"],
      subject: "Sequence Sheet",
      html: "<p>Hi</p>",
      reference: "sequence-sheet-12-abc",
    },
    { secrets, send: (options) => Promise.resolve(void sent.push(options)) },
  );
  assertEquals(id, "microsoft:sequence-sheet-12-abc");
  assertEquals(sent, [{
    ...secrets,
    mailbox: "billing@example.com",
    to: ["dana@example.com"],
    subject: "Sequence Sheet",
    html: "<p>Hi</p>",
  }]);
});

Deno.test("sendFromCompanyMailbox refuses without the MS365 secrets", async () => {
  await assertRejects(
    () =>
      sendFromCompanyMailbox(
        { mailbox: "billing@example.com", to: ["dana@example.com"], subject: "s", html: "h", reference: "r" },
        { secrets: null, send: () => Promise.reject(new Error("must not send")) },
      ),
    Error,
    "MS365_TENANT_ID",
  );
});
