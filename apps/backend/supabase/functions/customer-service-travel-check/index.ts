// Day-before traffic check (docs/customer-service-proposal-fit-plan.md, block R6).
// pg_cron calls it every afternoon. It asks Google again, with traffic, for the legs
// between consecutive visits of each technician on the next business day and saves
// them; the screens show each visit's delay margin from those minutes (on screen only,
// decision D6 of 10 Nov 2026). Manual legs are never recalculated. Each run is recorded
// in service_automation_runs (monitoring, M2).
//
// Only pg_cron runs it (plan v2 step 1.5, 30 Nov 2026): each call carries a single-use pass
// for this task, valid for 3 minutes. A call without a valid one gets 401 and does nothing.
import { json } from "../_shared/cors.ts";
import { californiaDayRange } from "../_shared/customerServiceAppointments.ts";
import { runAutomation } from "../_shared/customerServiceAutomationRuns.ts";
import { refuseUnscheduledCall } from "../_shared/customerServiceScheduledCall.ts";
import { resolveTravelLegs, TRAFFIC_MODES, type TrafficMode } from "../_shared/customerServiceTravel.ts";
import {
  manualLegChecks,
  nextBusinessDay,
  recentlyChecked,
  travelCheckLegs,
} from "../_shared/customerServiceTravelCheck.ts";
import { loadCustomerServiceCalendarRules } from "../_shared/customerServiceHolidays.ts";
import { serviceClient } from "../_shared/supabase.ts";

type Admin = ReturnType<typeof serviceClient>;
const ESTIMATE_COLUMNS =
  "from_request_id, to_request_id, minutes, source, static_minutes, distance_miles, departure_at, traffic_model";

async function checkTraffic(admin: Admin) {
  // The next business day skips holidays.
  await loadCustomerServiceCalendarRules(admin);
  const now = new Date();
  const targetDate = nextBusinessDay(now);
  const last = await admin.from("service_travel_check_runs")
    .select("checked_at").eq("target_date", targetDate).maybeSingle();
  if (last.error) throw last.error;
  if (recentlyChecked(last.data?.checked_at, now)) return { status: "RECENTLY_CHECKED", targetDate };

  const day = californiaDayRange(targetDate)!;
  const appointments = await admin.from("service_appointments")
    .select("id, request_id, technician_ids, starts_at, ends_at, pickup_minutes")
    .eq("is_current", true)
    .eq("state", "SCHEDULED")
    .gte("window_starts_at", day.start)
    .lt("window_starts_at", day.end);
  if (appointments.error) throw appointments.error;
  const legs = travelCheckLegs(appointments.data ?? []);

  let refreshed = 0;
  let failed = 0;
  let manualChecked = 0;
  if (legs.length) {
    const ids = [...new Set(legs.flatMap((leg) => [leg.fromRequestId, leg.toRequestId]))];
    const [requestsResult, storedResult, settingsResult] = await Promise.all([
      admin.from("service_requests").select("id, folio, service_properties(latitude, longitude)").in("id", ids),
      admin.from("service_travel_estimates").select(ESTIMATE_COLUMNS).in("from_request_id", ids).in("to_request_id", ids),
      admin.from("service_scheduling_settings").select("travel_traffic_mode").eq("id", 1).single(),
    ]);
    for (const result of [requestsResult, storedResult, settingsResult]) {
      if (result.error) throw result.error;
    }
    const configuredMode = settingsResult.data?.travel_traffic_mode;
    const trafficMode: TrafficMode = (TRAFFIC_MODES as readonly string[]).includes(configuredMode)
      ? configuredMode as TrafficMode
      : "OFF";

    const { results, rowsToStore, rowsToReplace } = await resolveTravelLegs({
      legs,
      // deno-lint-ignore no-explicit-any
      requests: (requestsResult.data ?? []) as any,
      stored: storedResult.data ?? [],
      apiKey: Deno.env.get("GOOGLE_MAPS_API_KEY"),
      actorId: null,
      trafficMode,
      now,
      refresh: true,
    });
    if (rowsToStore.length) {
      // ignoreDuplicates: a value saved meanwhile (for example a manual one) wins.
      const { error } = await admin.from("service_travel_estimates")
        .upsert(rowsToStore, { onConflict: "from_request_id,to_request_id", ignoreDuplicates: true });
      if (error) console.error("Traffic check estimates could not be stored.", error);
    }
    for (const row of rowsToReplace) {
      // Only ROUTES_API rows are replaced; a manual value saved meanwhile is kept.
      const { from_request_id, to_request_id, created_by: _createdBy, ...values } = row;
      const { error } = await admin.from("service_travel_estimates")
        .update(values)
        .eq("from_request_id", from_request_id)
        .eq("to_request_id", to_request_id)
        .eq("source", "ROUTES_API");
      if (error) console.error("Traffic check estimate could not be refreshed.", error);
    }
    refreshed = results.filter((result) => result.status === "CALCULATED").length;
    failed = results.filter((result) => result.status !== "CALCULATED" && result.source !== "MANUAL").length;

    // Manual legs keep their minutes; Google's value is kept beside them for the warning (P5).
    const manualChecks = await manualLegChecks({
      legs,
      stored: storedResult.data ?? [],
      // deno-lint-ignore no-explicit-any
      requests: (requestsResult.data ?? []) as any,
      apiKey: Deno.env.get("GOOGLE_MAPS_API_KEY"),
      trafficMode,
      now,
    });
    for (const { from_request_id, to_request_id, google_minutes, route_polyline } of manualChecks) {
      // A route Google did not give keeps the one saved before.
      const route = route_polyline ? { route_polyline } : {};
      const { error } = await admin.from("service_travel_estimates")
        .update({ google_minutes, google_checked_at: now.toISOString(), ...route })
        .eq("from_request_id", from_request_id)
        .eq("to_request_id", to_request_id)
        .eq("source", "MANUAL");
      if (error) console.error("Manual leg check could not be saved.", error);
    }
    manualChecked = manualChecks.length;
  }

  const run = await admin.from("service_travel_check_runs").upsert(
    { target_date: targetDate, checked_at: now.toISOString(), legs: legs.length, refreshed, failed },
    { onConflict: "target_date" },
  );
  if (run.error) throw run.error;
  return { status: "CHECKED", targetDate, legs: legs.length, refreshed, failed, manualChecked };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST." }, 405);
  const admin = serviceClient();
  const refused = await refuseUnscheduledCall(admin, "TRAVEL_CHECK", req);
  if (refused) return refused;
  const run = await runAutomation({
    admin,
    job: "TRAVEL_CHECK",
    failure: "The traffic check could not be completed.",
    work: () => checkTraffic(admin),
  });
  return json(run.body, run.status);
});
