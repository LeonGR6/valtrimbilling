import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import {
  MAX_DIRECT_ATTACHMENT_BYTES,
  PackageMicrosoftError,
  sendPackageSubmissionWithMicrosoft,
} from "./packageSubmissionMicrosoft.ts";

const MAILBOX = "billing@example.com";
const UPLOAD_URL = "https://upload.example.com/session?auth=abc";

interface Call {
  method: string;
  url: string;
  headers: Headers;
  body: BodyInit | null | undefined;
}

function pdf(size: number) {
  const bytes = new Uint8Array(size).map((_, index) => index % 251);
  bytes.set(new TextEncoder().encode("%PDF-"));
  let binary = "";
  for (let start = 0; start < size; start += 32768) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
  }
  return { bytes, attachment: { fileName: "DP-00000004.pdf", base64: btoa(binary), size } };
}

const small = pdf(2000);

function options(attachment = small.attachment) {
  return {
    tenantId: "tenant",
    clientId: "client",
    clientSecret: "s3cret&value",
    mailbox: MAILBOX,
    recipients: ["ap@builder.com", "cc@builder.com"],
    rendered: { subject: "Invoice 15001", text: "Hello", html: "<p>Hello</p>" },
    attachment,
  };
}

/** A Microsoft that accepts everything, except what `override` answers. */
function fakeMicrosoft(override: (call: Call) => Response | Error | undefined = () => undefined) {
  const calls: Call[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    const call = {
      method: init?.method ?? "GET",
      url: String(input),
      headers: new Headers(init?.headers),
      body: init?.body,
    };
    calls.push(call);
    const custom = override(call);
    if (custom instanceof Error) return Promise.reject(custom);
    if (custom) return Promise.resolve(custom);
    if (call.url.endsWith("/oauth2/v2.0/token")) {
      return Promise.resolve(Response.json({ access_token: "token" }));
    }
    if (call.url.endsWith("/messages")) {
      return Promise.resolve(Response.json({ id: "draft/1=" }, { status: 201 }));
    }
    if (call.url.endsWith("/createUploadSession")) {
      return Promise.resolve(Response.json({ uploadUrl: UPLOAD_URL }, { status: 201 }));
    }
    if (call.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.resolve(new Response(null, { status: 202 }));
  }) as typeof fetch;
  return { calls, fetcher };
}

function failure(status: number, code: string) {
  return Response.json({ error: { code, message: "private detail" } }, { status });
}

async function failedSend(
  override: (call: Call) => Response | Error | undefined,
  attachment = small.attachment,
) {
  const { calls, fetcher } = fakeMicrosoft(override);
  const error = await assertRejects(
    () => sendPackageSubmissionWithMicrosoft(options(attachment), fetcher),
    PackageMicrosoftError,
  );
  return { calls, error };
}

Deno.test("a small PDF goes in one message from the mailbox, unchanged, to every recipient", async () => {
  const { calls, fetcher } = fakeMicrosoft();
  await sendPackageSubmissionWithMicrosoft(options(), fetcher);

  assertEquals(calls.length, 2);
  assertEquals(calls[0].url, "https://login.microsoftonline.com/tenant/oauth2/v2.0/token");
  const signIn = new URLSearchParams(String(calls[0].body));
  assertEquals(signIn.get("client_secret"), "s3cret&value");
  assertEquals(signIn.get("grant_type"), "client_credentials");

  assertEquals(
    calls[1].url,
    "https://graph.microsoft.com/v1.0/users/billing%40example.com/sendMail",
  );
  assertEquals(calls[1].headers.get("authorization"), "Bearer token");
  const sent = JSON.parse(String(calls[1].body));
  assertEquals(sent.saveToSentItems, true);
  assertEquals(sent.message.body, { contentType: "HTML", content: "<p>Hello</p>" });
  assertEquals(sent.message.toRecipients, [
    { emailAddress: { address: "ap@builder.com" } },
    { emailAddress: { address: "cc@builder.com" } },
  ]);
  assertEquals(sent.message.attachments[0].name, "DP-00000004.pdf");
  assertEquals(sent.message.attachments[0].contentBytes, small.attachment.base64);
});

Deno.test("a large PDF is uploaded whole in pieces to a draft that is then sent", async () => {
  const large = pdf(7 * 1024 * 1024);
  const { calls, fetcher } = fakeMicrosoft();
  await sendPackageSubmissionWithMicrosoft(options(large.attachment), fetcher);

  const uploads = calls.filter((call) => call.method === "PUT");
  assertEquals(uploads.length, 3);
  const uploaded = new Uint8Array(large.bytes.length);
  let offset = 0;
  for (const upload of uploads) {
    const chunk = upload.body as Uint8Array;
    assertEquals(upload.url, UPLOAD_URL);
    assertEquals(upload.headers.has("authorization"), false);
    assertEquals(chunk.length < 4 * 1024 * 1024, true);
    assertEquals(
      upload.headers.get("content-range"),
      `bytes ${offset}-${offset + chunk.length - 1}/${large.bytes.length}`,
    );
    uploaded.set(chunk, offset);
    offset += chunk.length;
  }
  assertEquals(offset, large.bytes.length);
  assertEquals(uploaded.every((byte, index) => byte === large.bytes[index]), true);

  const last = calls[calls.length - 1];
  assertEquals(last.method, "POST");
  assertEquals(last.url.endsWith("/messages/draft%2F1%3D/send"), true);
  assertEquals(calls.some((call) => call.url.endsWith("/sendMail")), false);
});

Deno.test("the upload starts exactly at the direct limit", async () => {
  for (
    const [size, direct] of [
      [MAX_DIRECT_ATTACHMENT_BYTES - 1, true],
      [MAX_DIRECT_ATTACHMENT_BYTES, false],
    ] as const
  ) {
    const { calls, fetcher } = fakeMicrosoft();
    await sendPackageSubmissionWithMicrosoft(options(pdf(size).attachment), fetcher);
    assertEquals(calls.some((call) => call.url.endsWith("/sendMail")), direct);
  }
});

Deno.test("a rejected sign-in says so and keeps Microsoft's details private", async () => {
  const { calls, error } = await failedSend((call) =>
    call.url.endsWith("/token")
      ? Response.json({ error: "invalid_client", error_description: "private detail" }, {
        status: 401,
      })
      : undefined
  );
  assertEquals(calls.length, 1);
  assertStringIncludes(error.message, "invalid_client");
  assertStringIncludes(error.message, "MS365");
  assertEquals(error.message.includes("private detail"), false);
  assertEquals(error.message.includes("s3cret"), false);
});

Deno.test("each rejection says the email was not sent, and is not retried", async () => {
  for (
    const [status, code, expected] of [
      [403, "ErrorAccessDenied", "Mail.Send"],
      [404, "ErrorInvalidUser", "could not find the mailbox"],
      [413, "ErrorMessageSizeExceeded", "ErrorMessageSizeExceeded"],
      [429, "TooManyRequests", "busy"],
    ] as const
  ) {
    const { calls, error } = await failedSend((call) =>
      call.url.endsWith("/sendMail") ? failure(status, code) : undefined
    );
    assertEquals(calls.length, 2);
    assertEquals(error.mayHaveBeenSent, false);
    assertStringIncludes(error.message, "not sent");
    assertStringIncludes(error.message, expected);
    assertEquals(error.message.includes("private detail"), false);
  }
});

Deno.test("an unconfirmed send asks to check Sent Items, and is not retried", async () => {
  for (const answer of [() => new Error("timeout"), () => failure(503, "Unavailable")]) {
    const { calls, error } = await failedSend((call) =>
      call.url.endsWith("/sendMail") ? answer() : undefined
    );
    assertEquals(calls.length, 2);
    assertEquals(error.mayHaveBeenSent, true);
    assertStringIncludes(error.message, `Sent Items in ${MAILBOX}`);
  }
});

Deno.test("a large PDF without Mail.ReadWrite names the missing permission", async () => {
  const { calls, error } = await failedSend(
    (call) => call.url.endsWith("/messages") ? failure(403, "ErrorAccessDenied") : undefined,
    pdf(MAX_DIRECT_ATTACHMENT_BYTES).attachment,
  );
  assertEquals(calls.length, 2);
  assertStringIncludes(error.message, "Mail.ReadWrite");
});

Deno.test("a failed upload deletes its draft; an unconfirmed send keeps it", async () => {
  const { attachment } = pdf(MAX_DIRECT_ATTACHMENT_BYTES);

  const upload = await failedSend(
    (call) => call.method === "PUT" ? new Error("network") : undefined,
    attachment,
  );
  assertEquals(upload.error.mayHaveBeenSent, false);
  assertEquals(upload.calls[upload.calls.length - 1].method, "DELETE");
  assertEquals(upload.calls.some((call) => call.url.endsWith("/send")), false);

  const send = await failedSend(
    (call) => call.url.endsWith("/send") ? new Error("timeout") : undefined,
    attachment,
  );
  assertEquals(send.error.mayHaveBeenSent, true);
  assertEquals(send.calls.some((call) => call.method === "DELETE"), false);
});
