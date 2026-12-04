// Loads what the "Extra / Change Order approved" email says, with the signed-in user's own permissions
// (RLS applies: `caller` is a user client, never the service role). The browser only names the Extra /
// CO; the Job, its lines, and the Job Coordinator and Scheduling it starts addressed to are all read
// here, so a tampered request cannot make the email say something the database does not.
//
// Every line is in it: a Lot with its Phase, Building and Plan Type, or a line without a Lot by its
// place (with the Phase / Building whose event it is charged with, when it has one).
//
// The email carries no amounts, so none is read. Kept apart from the Edge Function so it can be tested
// with a fake client.

import {
  type ApprovedEmailContact,
  buildChangeOrderApprovedSnapshot,
} from "./changeOrderApprovedEmail.ts";

// Only what the loader uses of the Supabase client.
// deno-lint-ignore no-explicit-any
type Caller = { from(table: string): any };

// The client is not typed with the database, so a row is read field by field.
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

function one(result: { data: unknown; error: unknown }) {
  if (result.error) throw result.error;
  return (result.data ?? null) as Row | null;
}

function many(result: { data: unknown; error: unknown }) {
  if (result.error) throw result.error;
  return (result.data ?? []) as Row[];
}

export async function loadChangeOrderApprovedSnapshot(
  caller: Caller,
  sentBy: string,
  changeOrderId: string,
) {
  const changeOrder = one(
    await caller
      .from("change_orders")
      .select(
        "id, change_order_number, internal_number, po_co_number, status, job_id, requested_by",
      )
      .eq("id", changeOrderId)
      .maybeSingle(),
  );
  if (!changeOrder) {
    throw new Error("The Extra / Change Order is no longer available.");
  }
  if (changeOrder.status !== "APPROVED") {
    throw new Error(
      "Only an approved Extra / Change Order can be announced as approved.",
    );
  }

  const [job, lines, planRules] = await Promise.all([
    caller
      .from("jobs")
      .select("id, code, builder_id, community, job_coordinator_id, scheduling_id")
      .eq("id", changeOrder.job_id)
      .maybeSingle(),
    caller
      .from("change_order_lines")
      .select(
        "line_number, phase_code, building, lot_number, plan_code, location, scope_of_work, billing_phase:phases!change_order_lines_billing_phase_id_fkey(code, building)",
      )
      .eq("change_order_id", changeOrder.id)
      .order("line_number", { ascending: true }),
    caller
      .from("change_order_plan_rules")
      .select(
        "scope_of_work, plan:plans!change_order_plan_rules_plan_id_job_id_fkey(code)",
      )
      .eq("change_order_id", changeOrder.id),
  ]);

  const jobRow = one(job);
  if (!jobRow) throw new Error("The Job is no longer available.");

  const lineRows = many(lines);
  if (lineRows.length === 0) {
    throw new Error("This Extra / Change Order has no lines to announce.");
  }

  // The Job Coordinator and Scheduling are Company Contacts (people).
  const personIds = [
    ...new Set(
      [jobRow.job_coordinator_id, jobRow.scheduling_id].filter((id) =>
        id !== null && id !== undefined
      ),
    ),
  ];
  const [builder, people] = await Promise.all([
    caller.from("builders").select("id, name").eq("id", jobRow.builder_id)
      .maybeSingle(),
    personIds.length > 0
      ? caller.from("people").select("id, name, email, is_active").in(
        "id",
        personIds,
      )
      : Promise.resolve({ data: [], error: null }),
  ]);

  const peopleRows = many(people);
  const contact = (id: unknown): ApprovedEmailContact | null => {
    if (id === null || id === undefined) return null;
    const person = peopleRows.find((row) => String(row.id) === String(id));
    // Someone who is no longer active is not written to: the role counts as having no email.
    if (!person) return null;
    return {
      name: String(person.name ?? ""),
      email: person.is_active === false ? "" : String(person.email ?? ""),
    };
  };

  return {
    changeOrderId: String(changeOrder.id),
    lineCount: lineRows.length,
    snapshot: buildChangeOrderApprovedSnapshot({
      number: String(changeOrder.change_order_number ?? ""),
      internalNumber: String(changeOrder.internal_number ?? ""),
      poCoNumber: String(changeOrder.po_co_number ?? ""),
      requestedBy: String(changeOrder.requested_by ?? ""),
      jobCode: String(jobRow.code ?? ""),
      community: String(jobRow.community ?? ""),
      builderName: String(one(builder)?.name ?? ""),
      sentBy,
      sentOn: new Date().toLocaleDateString("en-US", {
        timeZone: "America/Los_Angeles",
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
      jobCoordinator: contact(jobRow.job_coordinator_id),
      scheduling: contact(jobRow.scheduling_id),
      lines: lineRows.map((line) => ({
        lotNumber: String(line.lot_number ?? ""),
        location: String(line.location ?? ""),
        // A line without a Lot has no Phase of its own: it shows the one whose event it is charged with.
        phaseCode: String(line.phase_code ?? line.billing_phase?.code ?? ""),
        building: String(line.building ?? line.billing_phase?.building ?? ""),
        planCode: String(line.plan_code ?? ""),
        scopeOfWork: String(line.scope_of_work ?? ""),
      })),
      planRules: many(planRules).map((rule) => ({
        planCode: String(rule.plan?.code ?? ""),
        scopeOfWork: String(rule.scope_of_work ?? ""),
      })),
    }),
  };
}
