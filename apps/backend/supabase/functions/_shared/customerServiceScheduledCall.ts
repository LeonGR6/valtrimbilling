// Plan v2 step 1.5 (30 Nov 2026; migration 20261130170000): only pg_cron runs the five
// scheduled Customer Service tasks. private.call_customer_service_scheduled_task sends
// each call with a single-use pass in the x-valtrim-scheduled-call header, issued for one
// task and valid for 3 minutes. The function consumes it in the database before doing
// anything else. A call without a valid pass does no work and is not recorded as a run, so
// it cannot fill the monitoring notice with errors either.
import type { AdminClient } from "./customerServiceCoordinator.ts";
import type { AutomationJob } from "./customerServiceAutomationRuns.ts";

export const SCHEDULED_CALL_HEADER = "x-valtrim-scheduled-call";
const PASS = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The answer for a call that may not run the task, or null when it may.
export async function refuseUnscheduledCall(
  admin: Pick<AdminClient, "rpc">,
  job: AutomationJob,
  request: Request,
): Promise<Response | null> {
  const pass = request.headers.get(SCHEDULED_CALL_HEADER)?.trim().toLowerCase() ?? "";
  if (!PASS.test(pass)) return Response.json({ error: "Only the scheduler can run this task." }, { status: 401 });
  try {
    const { data, error } = await admin.rpc("consume_customer_service_scheduled_call", { p_job: job, p_pass: pass });
    if (error) throw error;
    return data === true ? null : Response.json({ error: "Only the scheduler can run this task." }, { status: 401 });
  } catch (error) {
    // Without the database the pass cannot be checked, and the task could not run anyway.
    console.error("The scheduled call could not be checked.", job, error);
    return Response.json({ error: "The scheduled call could not be checked." }, { status: 503 });
  }
}
