// Monitoring of the scheduled Customer Service functions, part M2 (30 Nov 2026; plan in
// docs/customer-service-monitoring-plan.md). pg_cron calls each function and reads no
// answer, so each one records how its run ended in valtrim.service_automation_runs: its
// last good run, with the summary it answered, or its last error. A run with nothing to
// do is a good run, because the function did answer. Customer Service shows a notice
// when a task goes longer than its margin without a good run (part M3).
import type { AdminClient } from "./customerServiceCoordinator.ts";
import { MicrosoftGraphSendError, MicrosoftGraphSyncError } from "./customerServiceMicrosoftGraph.ts";
import type { EmailSyncResult } from "./customerServiceEmailSync.ts";

export type AutomationJob =
  | "APPOINTMENT_TRANSITIONS"
  | "EMAIL_PHOTOS"
  | "PROPOSAL_REMINDERS"
  | "VISIT_REMINDERS"
  | "TRAVEL_CHECK"
  | "EMAIL_SYNC"
  | "EMAIL_IMPORTS"
  // Finding 4 (8 Dec 2026): the nightly cleanup of files without an owner.
  | "FILE_CLEANUP";
export type AutomationResult = Record<string, unknown>;
export type AutomationOutcome = { result: AutomationResult } | { error: unknown };
type RunsClient = Pick<AdminClient, "from">;

// valtrim.service_automation_runs.last_error is varchar(500).
const ERROR_LIMIT = 500;

// The last error the Customer Service team reads in the notice: the database's message, or the
// code Microsoft answered (its errors never keep the raw answer or a token).
export function automationErrorMessage(error: unknown): string {
  if (error instanceof MicrosoftGraphSyncError || error instanceof MicrosoftGraphSendError) {
    return `Microsoft 365 answered ${error.code}.`;
  }
  const message = typeof error === "string"
    ? error
    : typeof (error as { message?: unknown } | null)?.message === "string"
    ? (error as { message: string }).message
    : "";
  const text = message.trim() || "Unknown error.";
  return text.length > ERROR_LIMIT ? `${text.slice(0, ERROR_LIMIT - 1)}…` : text;
}

// Each outcome writes only its own columns, so the last good run and the last error stay
// side by side.
export function automationRunRow(
  job: AutomationJob,
  outcome: AutomationOutcome,
  now = new Date(),
): Record<string, unknown> {
  return "result" in outcome
    ? { job, last_success_at: now.toISOString(), last_result: outcome.result }
    : { job, last_failure_at: now.toISOString(), last_error: automationErrorMessage(outcome.error) };
}

// Recording never changes the run: if it fails, the function answers as before and the
// log keeps why. A task that stops recording ages and shows as late anyway.
export async function recordAutomationRun(admin: RunsClient, job: AutomationJob, outcome: AutomationOutcome) {
  try {
    const { error } = await admin.from("service_automation_runs")
      .upsert(automationRunRow(job, outcome), { onConflict: "job" });
    if (error) throw error;
  } catch (error) {
    console.error("The automation run could not be recorded.", job, error);
  }
}

// M6 (7 Dec 2026): the Outlook sync (every minute) and the email import (when an email is
// waiting) record their runs too. Their answers do not change: recordEmailRun only writes
// how each run ended. outcome gives null for a run that says nothing about the task's
// health (another run held the mailbox, or a temporary failure that is tried again).
export async function recordEmailRun<T>(
  admin: RunsClient,
  job: "EMAIL_SYNC" | "EMAIL_IMPORTS",
  run: () => Promise<T>,
  outcome: (result: T) => AutomationOutcome | null,
): Promise<T> {
  let result: T;
  try {
    result = await run();
  } catch (error) {
    await recordAutomationRun(admin, job, { error });
    throw error;
  }
  const ended = outcome(result);
  if (ended) await recordAutomationRun(admin, job, ended);
  return result;
}

// A sync that Microsoft refused or that could not confirm its progress is an error; a sync
// with nothing new is a good run.
export function emailSyncRunOutcome(result: EmailSyncResult): AutomationOutcome | null {
  if (result.status === "LEASE_LOST") return null;
  if (result.status === "FAILED" || result.status === "NEEDS_RECONCILIATION") {
    return {
      error: result.errorCode
        ? `Microsoft 365 answered ${result.errorCode}.`
        : "The Outlook sync failed.",
    };
  }
  if (result.status === "UNCONFIRMED") {
    return { error: "The Outlook sync could not confirm that its progress was saved." };
  }
  return {
    result: {
      status: result.status,
      retained: result.retained,
      replayed: result.replayed,
      removed: result.removed,
      ...(result.linkedReplies ? { linkedReplies: result.linkedReplies } : {}),
      ...(result.setAside ? { setAside: result.setAside } : {}),
    },
  };
}

// An import that ended in WORKER_ERROR or ran out of retries is an error of the task, with
// the cause the worker kept. An email that needs review for its content (a PDF that could
// not be read, missing facts) is a good run: the task did its job.
export function emailImportRunOutcome(result: unknown): AutomationOutcome | null {
  const value = (result ?? {}) as Record<string, unknown>;
  const status = String(value.status ?? "");
  const code = typeof value.errorCode === "string" ? value.errorCode : null;
  if (status === "LEASE_LOST" || code === "WORKER_TEMPORARY_FAILURE") return null;
  if (code === "WORKER_ERROR" || code === "WORKER_RETRIES_EXHAUSTED") {
    const cause = typeof value.cause === "string" && value.cause ? `: ${value.cause}` : ".";
    return { error: `An email import failed (${code})${cause}` };
  }
  return { result: { status, ...(code ? { errorCode: code } : {}) } };
}

// Runs the steps of one task in order (23 Dec 2026). One that fails does not keep the next ones
// from running: before, a reminder that could not be read left the confirmations of that run
// waiting. The summary says "FAILED" for it, and failed (from runAutomation) records the run as an
// error that names it.
export async function runSteps(
  steps: Record<string, () => Promise<unknown>>,
  failed: (error: unknown) => void,
): Promise<AutomationResult> {
  const summary: AutomationResult = {};
  for (const [name, step] of Object.entries(steps)) {
    try {
      summary[name] = await step();
    } catch (error) {
      console.error("A step of a scheduled task failed.", name, error);
      summary[name] = "FAILED";
      failed(`${name}: ${automationErrorMessage(error)}`);
    }
  }
  return summary;
}

// Runs one scheduled task, records how it ended and gives the function its answer.
// work answers the summary of a good run. It calls failed(error) when it answers without
// throwing but did not do its job (a photo that could not be converted), so the run is
// recorded as an error while the caller still gets the summary.
export async function runAutomation({ admin, job, failure, work }: {
  admin: RunsClient;
  job: AutomationJob;
  failure: string;
  work: (failed: (error: unknown) => void) => Promise<AutomationResult>;
}): Promise<{ status: 200 | 500; body: AutomationResult }> {
  const noted: unknown[] = [];
  try {
    const result = await work((error) => noted.push(error));
    await recordAutomationRun(admin, job, noted.length ? { error: noted.at(-1) } : { result });
    return { status: 200, body: result };
  } catch (error) {
    console.error(failure, error);
    await recordAutomationRun(admin, job, { error });
    return { status: 500, body: { error: failure } };
  }
}
