// Nightly cleanup of Customer Service files without an owner (finding 4, decided 8 Dec 2026).
// pg_cron calls it every night at 11:00 UTC. It removes, through the Storage API, the files
// of the three Customer Service buckets that nothing refers to and are more than a day old:
// those of a request or an email import deleted by hand in SQL. Each run is recorded in
// service_automation_runs and shows in System status.
//
// Only pg_cron runs it (plan v2 step 1.5): each call carries a single-use pass for this task,
// valid for 3 minutes. A call without a valid one gets 401 and does nothing.
import { json } from "../_shared/cors.ts";
import { runAutomation } from "../_shared/customerServiceAutomationRuns.ts";
import { cleanUpCustomerServiceFiles } from "../_shared/customerServiceFileCleanup.ts";
import { refuseUnscheduledCall } from "../_shared/customerServiceScheduledCall.ts";
import { serviceClient } from "../_shared/supabase.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const admin = serviceClient();
  const refused = await refuseUnscheduledCall(admin, "FILE_CLEANUP", req);
  if (refused) return refused;
  const run = await runAutomation({
    admin,
    job: "FILE_CLEANUP",
    failure: "The file cleanup could not be completed.",
    work: (failed) => cleanUpCustomerServiceFiles(admin, failed),
  });
  return json(run.body, run.status);
});
