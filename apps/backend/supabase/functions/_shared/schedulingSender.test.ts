import { assertEquals, assertRejects } from "@std/assert";
import { microsoftSecretsFromEnv, MicrosoftMailError, sendMailWithMicrosoft } from "./microsoftMail.ts";
import {
  deliverCalendarEmail,
  fromWithName,
  schedulingSenderOfSchedule,
  toSchedulingSender,
} from "./schedulingSender.ts";

const microsoft = { tenantId: "tenant", clientId: "client", clientSecret: "secret" };
const sender = { name: "Anelda Calvillo", email: "anelda@valtriminc.com" };

/** A fake fetch: the token call, then the sendMail call with the status given. */
function graph(sendStatus: number | "network", calls: Array<{ url: string; body: unknown }> = []) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: init?.body ? (url.includes("oauth2") ? String(init.body) : JSON.parse(String(init.body))) : null });
    if (url.includes("oauth2")) return new Response(JSON.stringify({ access_token: "token" }), { status: 200 });
    if (sendStatus === "network") throw new TypeError("network");
    return new Response(sendStatus === 202 ? null : JSON.stringify({ error: { code: "ErrorAccessDenied" } }), { status: sendStatus });
  }) as typeof fetch;
}

const base = {
  microsoft,
  to: ["super@builder.com"],
  rendered: { subject: "DM tomorrow", html: "<p>Hi</p>" },
  reference: "dm-reminder-1",
  resendFrom: "ValTrim Scheduling <scheduling@valtrimbilling.com>",
};

Deno.test("the MS365 secrets are read together, or not at all", () => {
  const all = { MS365_TENANT_ID: "t", MS365_CLIENT_ID: "c", MS365_CLIENT_SECRET: "s" } as Record<string, string>;
  assertEquals(microsoftSecretsFromEnv((name) => all[name]), { tenantId: "t", clientId: "c", clientSecret: "s" });
  assertEquals(microsoftSecretsFromEnv((name) => (name === "MS365_CLIENT_SECRET" ? "" : all[name])), null);
});

Deno.test("a Calendar email leaves from the Scheduling contact's mailbox, kept in Sent Items", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  let resend = 0;
  const delivery = await deliverCalendarEmail({
    ...base,
    sender,
    fetcher: graph(202, calls),
    sendWithResend: () => { resend += 1; return Promise.resolve("re_1"); },
  });
  assertEquals(delivery, {
    provider: "MICROSOFT",
    providerMessageId: "microsoft:dm-reminder-1",
    mailbox: "anelda@valtriminc.com",
    fallbackReason: null,
  });
  assertEquals(resend, 0);
  assertEquals(calls[1].url, "https://graph.microsoft.com/v1.0/users/anelda%40valtriminc.com/sendMail");
  assertEquals(calls[1].body, {
    message: {
      subject: "DM tomorrow",
      body: { contentType: "HTML", content: "<p>Hi</p>" },
      toRecipients: [{ emailAddress: { address: "super@builder.com" } }],
    },
    saveToSentItems: true,
  });
});

Deno.test("when Microsoft does not let it send from that mailbox, Resend sends it with that person's name and reply-to", async () => {
  const envelopes: Array<{ from?: string; replyTo?: string }> = [];
  const delivery = await deliverCalendarEmail({
    ...base,
    sender,
    fetcher: graph(403),
    sendWithResend: (envelope) => { envelopes.push(envelope); return Promise.resolve("re_2"); },
  });
  assertEquals(delivery.provider, "RESEND");
  assertEquals(delivery.providerMessageId, "re_2");
  assertEquals(delivery.fallbackReason?.includes("does not let the app send from anelda@valtriminc.com"), true);
  assertEquals(envelopes, [{ from: '"Anelda Calvillo" <scheduling@valtrimbilling.com>', replyTo: "anelda@valtriminc.com" }]);
});

Deno.test("an email Microsoft may have sent is never sent again through Resend", async () => {
  let resend = 0;
  for (const status of [500, "network"] as const) {
    await assertRejects(
      () => deliverCalendarEmail({ ...base, sender, fetcher: graph(status), sendWithResend: () => { resend += 1; return Promise.resolve("x"); } }),
      MicrosoftMailError,
      "may have been sent",
    );
  }
  assertEquals(resend, 0);
});

Deno.test("without a Scheduling contact, or without the MS365 secrets, it goes out through Resend", async () => {
  const envelopes: Array<{ from?: string; replyTo?: string }> = [];
  const send = (envelope: { from?: string; replyTo?: string }) => { envelopes.push(envelope); return Promise.resolve("re"); };
  const none = await deliverCalendarEmail({ ...base, sender: null, sendWithResend: send });
  assertEquals([none.provider, none.mailbox, none.fallbackReason], ["RESEND", null, null]);
  const noSecrets = await deliverCalendarEmail({ ...base, microsoft: null, sender, sendWithResend: send });
  assertEquals(noSecrets.fallbackReason, "Microsoft 365 is not set up (MS365 secrets).");
  assertEquals(envelopes, [{}, { from: '"Anelda Calvillo" <scheduling@valtrimbilling.com>', replyTo: "anelda@valtriminc.com" }]);
});

Deno.test("the person's name replaces the general one; the address Resend may send from stays", () => {
  assertEquals(fromWithName("ValTrim <scheduling@valtrimbilling.com>", "Anelda Calvillo"), '"Anelda Calvillo" <scheduling@valtrimbilling.com>');
  assertEquals(fromWithName("scheduling@valtrimbilling.com", 'Bad "Name" <x>'), '"Bad Name x" <scheduling@valtrimbilling.com>');
  assertEquals(fromWithName("scheduling@valtrimbilling.com", ""), "scheduling@valtrimbilling.com");
});

Deno.test("a person is a sender only while active and with an email", () => {
  assertEquals(toSchedulingSender({ name: "ANELDA  CALVILLO", email: " Anelda@ValtrimInc.com ", is_active: true }), {
    name: "ANELDA CALVILLO",
    email: "anelda@valtriminc.com",
  });
  assertEquals(toSchedulingSender({ name: "Gone", email: "gone@valtriminc.com", is_active: false }), null);
  assertEquals(toSchedulingSender({ name: "No email", email: "" }), null);
  assertEquals(toSchedulingSender(null), null);
});

Deno.test("the sender of a Calendar event is the Scheduling contact of its Job", async () => {
  const rows: Record<string, Record<string, unknown>> = {
    production_schedules: { activity_id: 7 },
    production_activities: { job_id: 40 },
    jobs: { scheduling_id: 9 },
    people: { name: "Anelda Calvillo", email: "anelda@valtriminc.com", is_active: true },
  };
  const client = {
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: rows[table], error: null }) }) }),
    }),
  };
  assertEquals(await schedulingSenderOfSchedule(client, "11"), sender);
  assertEquals(await schedulingSenderOfSchedule(client, null), null);
  rows.jobs = { scheduling_id: null };
  assertEquals(await schedulingSenderOfSchedule(client, "11"), null);
});

Deno.test("Microsoft is sent the copy recipients only when there are some", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  await sendMailWithMicrosoft({ ...microsoft, mailbox: "a@b.com", to: ["x@y.com"], cc: ["c@d.com"], subject: "S", html: "H" }, graph(202, calls));
  assertEquals((calls[1].body as { message: { ccRecipients: unknown } }).message.ccRecipients, [{ emailAddress: { address: "c@d.com" } }]);
});
