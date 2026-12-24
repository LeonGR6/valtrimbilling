import { assertEquals, assertRejects } from "@std/assert";
import {
  automationErrorMessage,
  automationRunRow,
  emailImportRunOutcome,
  emailSyncRunOutcome,
  recordAutomationRun,
  recordEmailRun,
  runAutomation,
  runSteps,
} from "./customerServiceAutomationRuns.ts";
import type { EmailSyncResult } from "./customerServiceEmailSync.ts";
import { MicrosoftGraphSyncError } from "./customerServiceMicrosoftGraph.ts";

type Admin = Parameters<typeof recordAutomationRun>[0];

function fakeAdmin(answer: "ok" | "error" | "throw" = "ok") {
  const writes: { table: string; row: Record<string, unknown>; options: unknown }[] = [];
  const admin = {
    from: (table: string) => ({
      upsert: (row: Record<string, unknown>, options: unknown) => {
        writes.push({ table, row, options });
        if (answer === "throw") return Promise.reject(new Error("network down"));
        return Promise.resolve({ error: answer === "error" ? { message: "permission denied" } : null });
      },
    }),
  } as unknown as Admin;
  return { admin, writes };
}

// The functions log failures on purpose; the tests keep the output clean.
async function quietly<T>(work: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await work();
  } finally {
    console.error = original;
  }
}

const now = new Date("2026-11-30T23:15:00Z");

Deno.test("a good run and an error each write only their own columns", () => {
  assertEquals(automationRunRow("VISIT_REMINDERS", { result: { status: "DONE", sent: 2, failed: 0 } }, now), {
    job: "VISIT_REMINDERS",
    last_success_at: "2026-11-30T23:15:00.000Z",
    last_result: { status: "DONE", sent: 2, failed: 0 },
  });
  assertEquals(automationRunRow("TRAVEL_CHECK", { error: new Error("relation does not exist") }, now), {
    job: "TRAVEL_CHECK",
    last_failure_at: "2026-11-30T23:15:00.000Z",
    last_error: "relation does not exist",
  });
});

Deno.test("the last error is readable and fits its column", () => {
  assertEquals(automationErrorMessage(new MicrosoftGraphSyncError("AUTH_FAILED")), "Microsoft 365 answered AUTH_FAILED.");
  // Supabase answers plain objects, not Errors.
  assertEquals(automationErrorMessage({ message: "permission denied for table service_appointments", code: "42501" }),
    "permission denied for table service_appointments");
  assertEquals(automationErrorMessage("timed out"), "timed out");
  assertEquals(automationErrorMessage(undefined), "Unknown error.");
  assertEquals(automationErrorMessage(new Error("   ")), "Unknown error.");
  const long = automationErrorMessage(new Error("x".repeat(800)));
  assertEquals(long.length, 500);
  assertEquals(long.endsWith("…"), true);
});

Deno.test("a good run answers its summary and records it", async () => {
  const { admin, writes } = fakeAdmin();
  const run = await runAutomation({
    admin,
    job: "APPOINTMENT_TRANSITIONS",
    failure: "The appointment transitions could not be applied.",
    work: () => Promise.resolve({ status: "IDLE", working: 0, completed: 0, skipped: 0 }),
  });
  assertEquals(run, { status: 200, body: { status: "IDLE", working: 0, completed: 0, skipped: 0 } });
  assertEquals(writes.length, 1);
  assertEquals(writes[0].table, "service_automation_runs");
  assertEquals(writes[0].options, { onConflict: "job" });
  assertEquals(writes[0].row.job, "APPOINTMENT_TRANSITIONS");
  assertEquals(writes[0].row.last_result, { status: "IDLE", working: 0, completed: 0, skipped: 0 });
  assertEquals("last_error" in writes[0].row, false);
});

Deno.test("a run that throws answers 500 and records the error", async () => {
  const { admin, writes } = fakeAdmin();
  const run = await quietly(() =>
    runAutomation({
      admin,
      job: "VISIT_REMINDERS",
      failure: "The visit reminders could not be sent.",
      work: () => Promise.reject({ message: "JWT expired" }),
    })
  );
  assertEquals(run, { status: 500, body: { error: "The visit reminders could not be sent." } });
  assertEquals(writes[0].row.last_error, "JWT expired");
  assertEquals("last_success_at" in writes[0].row, false);
});

Deno.test("a run that answers but did not do its job is recorded as an error", async () => {
  const { admin, writes } = fakeAdmin();
  const run = await runAutomation({
    admin,
    job: "EMAIL_PHOTOS",
    failure: "The email photos could not be processed.",
    work: (failed) => {
      failed(new Error("The WebP encoder ran out of memory."));
      return Promise.resolve({ status: "RETRY", photoId: 7 });
    },
  });
  assertEquals(run, { status: 200, body: { status: "RETRY", photoId: 7 } });
  assertEquals(writes[0].row.last_error, "The WebP encoder ran out of memory.");
  assertEquals("last_success_at" in writes[0].row, false);
});

Deno.test("a run that could not be recorded still answers as before", async () => {
  for (const answer of ["error", "throw"] as const) {
    const { admin, writes } = fakeAdmin(answer);
    const run = await quietly(() =>
      runAutomation({
        admin,
        job: "PROPOSAL_REMINDERS",
        failure: "The follow-ups could not be sent.",
        work: () => Promise.resolve({ status: "EMAILS_OFF", reason: null }),
      })
    );
    assertEquals(run, { status: 200, body: { status: "EMAILS_OFF", reason: null } });
    assertEquals(writes.length, 1);
  }
});

const sync = (overrides: Partial<EmailSyncResult>): EmailSyncResult => ({
  status: "ROUND_COMPLETE",
  connectionId: "C",
  retained: 2,
  replayed: 1,
  removed: 0,
  baselineSkipped: 0,
  importIds: ["A", "B"],
  ...overrides,
});

Deno.test("an Outlook sync records a good run, Microsoft's refusal, or an unconfirmed save (M6)", () => {
  assertEquals(emailSyncRunOutcome(sync({})), {
    result: { status: "ROUND_COMPLETE", retained: 2, replayed: 1, removed: 0 },
  });
  assertEquals(emailSyncRunOutcome(sync({ status: "IDLE", setAside: 1 })), {
    result: { status: "IDLE", retained: 2, replayed: 1, removed: 0, setAside: 1 },
  });
  assertEquals(emailSyncRunOutcome(sync({ linkedReplies: 2 })), {
    result: { status: "ROUND_COMPLETE", retained: 2, replayed: 1, removed: 0, linkedReplies: 2 },
  });
  assertEquals(emailSyncRunOutcome(sync({ status: "FAILED", errorCode: "AUTH_FAILED" })), {
    error: "Microsoft 365 answered AUTH_FAILED.",
  });
  assertEquals(emailSyncRunOutcome(sync({ status: "NEEDS_RECONCILIATION", errorCode: "CURSOR_EXPIRED" })), {
    error: "Microsoft 365 answered CURSOR_EXPIRED.",
  });
  assertEquals(emailSyncRunOutcome(sync({ status: "UNCONFIRMED" })), {
    error: "The Outlook sync could not confirm that its progress was saved.",
  });
  assertEquals(emailSyncRunOutcome(sync({ status: "LEASE_LOST" })), null);
});

Deno.test("an email import is an error only when the task failed, with the cause it kept (M6)", () => {
  assertEquals(emailImportRunOutcome({ status: "PROCESSED", requestId: 7 }), { result: { status: "PROCESSED" } });
  // A PDF that could not be read is the email's problem, shown in its review.
  assertEquals(emailImportRunOutcome({ status: "NEEDS_ATTENTION", errorCode: "ANALYSIS_FAILED" }), {
    result: { status: "NEEDS_ATTENTION", errorCode: "ANALYSIS_FAILED" },
  });
  assertEquals(
    emailImportRunOutcome({ status: "NEEDS_ATTENTION", errorCode: "WORKER_ERROR", cause: "23514: check violated" }),
    { error: "An email import failed (WORKER_ERROR): 23514: check violated" },
  );
  assertEquals(emailImportRunOutcome({ status: "NEEDS_ATTENTION", errorCode: "WORKER_RETRIES_EXHAUSTED" }), {
    error: "An email import failed (WORKER_RETRIES_EXHAUSTED).",
  });
  assertEquals(emailImportRunOutcome({ status: "PENDING", errorCode: "WORKER_TEMPORARY_FAILURE" }), null);
  assertEquals(emailImportRunOutcome({ status: "LEASE_LOST" }), null);
});

Deno.test("an email run answers as before and records how it ended, or why it threw (M6)", async () => {
  const good = fakeAdmin();
  assertEquals(
    await recordEmailRun(good.admin, "EMAIL_SYNC", () => Promise.resolve(sync({})), emailSyncRunOutcome),
    sync({}),
  );
  assertEquals(good.writes[0].row.job, "EMAIL_SYNC");
  assertEquals(good.writes[0].row.last_result, { status: "ROUND_COMPLETE", retained: 2, replayed: 1, removed: 0 });
  const quiet = fakeAdmin();
  await recordEmailRun(quiet.admin, "EMAIL_SYNC", () => Promise.resolve(sync({ status: "LEASE_LOST" })), emailSyncRunOutcome);
  assertEquals(quiet.writes.length, 0);
  const thrown = fakeAdmin();
  await assertRejects(
    () =>
      recordEmailRun(thrown.admin, "EMAIL_IMPORTS", () => Promise.reject(new Error("Invalid worker claim response.")),
        emailImportRunOutcome),
    Error,
    "Invalid worker claim response.",
  );
  assertEquals(thrown.writes[0].row.job, "EMAIL_IMPORTS");
  assertEquals(thrown.writes[0].row.last_error, "Invalid worker claim response.");
});

Deno.test("a step that fails does not keep the next ones from running, and the run says which one (23 Dec 2026)", async () => {
  const { admin, writes } = fakeAdmin();
  const ran: string[] = [];
  const step = (name: string, answer: () => Promise<unknown>) => () => {
    ran.push(name);
    return answer();
  };
  const run = await quietly(() =>
    runAutomation({
      admin,
      job: "PROPOSAL_REMINDERS",
      failure: "The follow-ups could not be sent.",
      work: async (failed) => ({
        status: "DONE",
        ...await runSteps({
          reminders: step("reminders", () => Promise.reject({ message: "canceling statement due to statement timeout" })),
          actionEmails: step("actionEmails", () => Promise.resolve({ sent: 1 })),
        }, failed),
      }),
    })
  );
  assertEquals(ran, ["reminders", "actionEmails"]);
  assertEquals(run, { status: 200, body: { status: "DONE", reminders: "FAILED", actionEmails: { sent: 1 } } });
  // Recorded as an error only: the last good run stays where it was.
  assertEquals(writes.length, 1);
  assertEquals(writes[0].row.last_error, "reminders: canceling statement due to statement timeout");
  assertEquals("last_success_at" in writes[0].row, false);
});
