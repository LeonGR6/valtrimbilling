import { assert, assertEquals, assertRejects } from "@std/assert";
import { loadChangeOrderApprovedSnapshot } from "./changeOrderApprovedEmailLoader.ts";

// A stand-in for the user client: it answers each table with the rows it was given and ignores the
// filters, so these tests cover what the loader itself decides (what is in the email, who is
// addressed), not the database. It keeps the columns asked of each table.
type Row = Record<string, unknown>;

function fakeClient(tables: Record<string, Row[]>, asked: Record<string, string> = {}) {
  return {
    from(table: string) {
      const rows = tables[table] ?? [];
      const builder = {
        select: (columns: string) => {
          asked[table] = columns;
          return builder;
        },
        eq: () => builder,
        in: () => builder,
        order: () => builder,
        maybeSingle: () =>
          Promise.resolve({ data: rows[0] ?? null, error: null }),
        then: (
          resolve: (value: { data: Row[]; error: null }) => unknown,
          reject?: (reason: unknown) => unknown,
        ) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
      };
      return builder;
    },
  };
}

const tables = (): Record<string, Row[]> => ({
  change_orders: [{
    id: 16,
    change_order_number: "CO-0016",
    internal_number: "CO-0016",
    po_co_number: "4400102/247",
    status: "APPROVED",
    job_id: 4,
    requested_by: "Carlos Ramirez",
  }],
  jobs: [{
    id: 4,
    code: "1295",
    builder_id: 2,
    community: "Indigo",
    job_coordinator_id: 9,
    scheduling_id: 7,
  }],
  builders: [{ id: 2, name: "The Olson Company" }],
  people: [
    { id: 7, name: "Sam Scheduler", email: "sam@valtriminc.com", is_active: true },
    { id: 9, name: "Jo Coordinator", email: "jo@valtriminc.com", is_active: true },
  ],
  change_order_lines: [
    {
      line_number: 1,
      phase_code: "2",
      building: "1",
      lot_number: "7",
      plan_code: "1",
      location: null,
      scope_of_work: "Change locks",
      billing_phase: null,
    },
    {
      line_number: 2,
      phase_code: null,
      building: null,
      lot_number: null,
      plan_code: null,
      location: "Sales Office",
      scope_of_work: "Counter",
      billing_phase: { code: "3", building: "2" },
    },
  ],
  change_order_plan_rules: [
    { scope_of_work: "Change locks", plan: { code: "1" } },
  ],
});

Deno.test("it loads the lines, the plan rules and both contacts of an approved Extra / CO", async () => {
  const { changeOrderId, lineCount, snapshot } = await loadChangeOrderApprovedSnapshot(
    fakeClient(tables()),
    "Jordan Admin",
    "16",
  );
  assertEquals(changeOrderId, "16");
  assertEquals(lineCount, 2);
  assertEquals(snapshot.number, "CO-0016");
  assertEquals(snapshot.poCoNumber, "4400102/247");
  assertEquals(snapshot.builderName, "The Olson Company");
  assertEquals(snapshot.recipients.map((recipient) => `${recipient.role}:${recipient.email}`), [
    "Job Coordinator:jo@valtriminc.com",
    "Scheduling:sam@valtriminc.com",
  ]);
  assertEquals(snapshot.lines, [
    { lotNumber: "7", location: "", phaseCode: "2", building: "1", planCode: "1", scopeOfWork: "Change locks" },
    // A line without a Lot shows the Phase / Building whose event it is charged with.
    { lotNumber: "", location: "Sales Office", phaseCode: "3", building: "2", planCode: "", scopeOfWork: "Counter" },
  ]);
  assertEquals(snapshot.planRules, [{ planCode: "1", scopeOfWork: "Change locks" }]);
  assertEquals(snapshot.sentBy, "Jordan Admin");
});

Deno.test("no amount is ever read", async () => {
  const asked: Record<string, string> = {};
  await loadChangeOrderApprovedSnapshot(fakeClient(tables(), asked), "Jordan Admin", "16");
  for (const [table, columns] of Object.entries(asked)) {
    assert(!/amount|price|total/iu.test(columns), `${table} asks for ${columns}`);
  }
});

Deno.test("only an approved Extra / CO is announced as approved", async () => {
  for (const status of ["DRAFT", "PENDING", "CANCELLED"]) {
    const data = tables();
    data.change_orders[0].status = status;
    await assertRejects(
      () => loadChangeOrderApprovedSnapshot(fakeClient(data), "Jordan Admin", "16"),
      Error,
      "Only an approved Extra / Change Order",
    );
  }
});

Deno.test("an Extra / CO that is gone, or has no lines, is not announced", async () => {
  await assertRejects(
    () => loadChangeOrderApprovedSnapshot(fakeClient({ ...tables(), change_orders: [] }), "Jordan Admin", "16"),
    Error,
    "no longer available",
  );
  await assertRejects(
    () => loadChangeOrderApprovedSnapshot(fakeClient({ ...tables(), change_order_lines: [] }), "Jordan Admin", "16"),
    Error,
    "no lines to announce",
  );
});

Deno.test("a role with nobody, or with someone no longer active, is reported as missing", async () => {
  const data = tables();
  data.jobs[0].job_coordinator_id = null;
  data.people[0].is_active = false;
  const { snapshot } = await loadChangeOrderApprovedSnapshot(fakeClient(data), "Jordan Admin", "16");
  assertEquals(snapshot.recipients, []);
  assertEquals(snapshot.missingRoles, ["Job Coordinator", "Scheduling"]);
});
