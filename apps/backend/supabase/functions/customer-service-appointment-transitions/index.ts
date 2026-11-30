// Moves Customer Service appointments with the clock: WORKING when the customer
// window starts and COMPLETED when it ends (approved 2026-11-05). pg_cron calls
// this every minute. Each run is recorded in service_automation_runs (monitoring, M2).
//
// Only pg_cron runs it (plan v2 step 1.5, 30 Nov 2026): each call carries a single-use pass
// for this task, valid for 3 minutes. A call without a valid one gets 401 and does nothing.
import { json } from "../_shared/cors.ts";
import {
  type TransitionCandidate,
  dueAppointmentTransitions,
} from "../_shared/customerServiceAppointmentTransitions.ts";
import { runAutomation } from "../_shared/customerServiceAutomationRuns.ts";
import { refuseUnscheduledCall } from "../_shared/customerServiceScheduledCall.ts";
import { serviceClient } from "../_shared/supabase.ts";

type Admin = ReturnType<typeof serviceClient>;

async function applyTransitions(admin: Admin) {
  const now = new Date();
  const { data, error } = await admin.from("service_appointments")
    .select("id, request_id, window_starts_at, window_ends_at, state, is_current, service_requests(workflow_stage)")
    .eq("is_current", true)
    .eq("state", "SCHEDULED")
    .lte("window_starts_at", now.toISOString());
  if (error) throw error;

  const transitions = dueAppointmentTransitions((data ?? []) as unknown as TransitionCandidate[], now);
  if (!transitions.length) return { status: "IDLE", working: 0, completed: 0, skipped: 0 };

  const { data: result, error: applyError } = await admin.rpc("apply_customer_service_appointment_transitions", {
    p_transitions: transitions,
  });
  if (applyError) throw applyError;
  return { status: "APPLIED", ...result };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const admin = serviceClient();
  const refused = await refuseUnscheduledCall(admin, "APPOINTMENT_TRANSITIONS", req);
  if (refused) return refused;
  const run = await runAutomation({
    admin,
    job: "APPOINTMENT_TRANSITIONS",
    failure: "The appointment transitions could not be applied.",
    work: () => applyTransitions(admin),
  });
  return json(run.body, run.status);
});
