// Monitoring of the scheduled Customer Service functions, part M2 (30 Nov 2026; plan in
// docs/customer-service-monitoring-plan.md). pg_cron calls each function and reads no
// answer, so each one records how its run ended in valtrim.service_automation_runs: its
// last good run, with the summary it answered, or its last error. A run with nothing to
// do is a good run, because the function did answer. Customer Service shows a notice
// when a task goes longer than its margin without a good run (part M3).
import type { AdminClient } from "./customerServiceCoordinator.ts";
import { MicrosoftGraphSendError, MicrosoftGraphSyncError } from "./customerServiceMicrosoftGraph.ts";

export type AutomationJob =
  | "APPOINTMENT_TRANSITIONS"
  | "EMAIL_PHOTOS"
  | "PROPOSAL_REMINDERS"
  | "VISIT_REMINDERS"
  | "TRAVEL_CHECK";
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
