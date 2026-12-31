import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  type ApprovedEmailSource,
  buildChangeOrderApprovedDraft,
  buildChangeOrderApprovedSnapshot,
  changeOrderApprovedSubject,
  renderChangeOrderApprovedEmail,
} from "./changeOrderApprovedEmail.ts";

const source = (overrides: Partial<ApprovedEmailSource> = {}): ApprovedEmailSource => ({
  number: "CO-0016",
  internalNumber: "CO-0016",
  poCoNumber: "4400102/247",
  requestedBy: "Carlos Ramirez",
  jobCode: "1295",
  community: "Indigo",
  builderName: "The Olson Company",
  sentBy: "Jordan Admin",
  sentOn: "Dec 3, 2026",
  jobCoordinator: { name: "Jo Coordinator", email: "Jo@Valtriminc.com" },
  scheduling: { name: "Sam  Scheduler", email: "sam@valtriminc.com" },
  lines: [
    { lotNumber: "12", location: "", phaseCode: "Phase 2", building: "1", planCode: "Plan 1", scopeOfWork: "Change <locks>" },
    { lotNumber: "3", location: "", phaseCode: "2", building: "1", planCode: "2A", scopeOfWork: "Add a door" },
    { lotNumber: "", location: "Sales  Office", phaseCode: "", building: "", planCode: "", scopeOfWork: "Counter" },
    { lotNumber: "7", location: "", phaseCode: "1", building: ".", planCode: "1", scopeOfWork: "Add a door" },
  ],
  planRules: [],
  ...overrides,
});

Deno.test("the email starts addressed to the Job Coordinator and Scheduling", () => {
  const snapshot = buildChangeOrderApprovedSnapshot(source());
  assertEquals(snapshot.recipients, [
    { role: "Job Coordinator", name: "Jo Coordinator", email: "jo@valtriminc.com" },
    { role: "Scheduling", name: "Sam Scheduler", email: "sam@valtriminc.com" },
  ]);
  assertEquals(snapshot.missingRoles, []);
  assertEquals(buildChangeOrderApprovedDraft(snapshot).recipients.length, 2);
});

Deno.test("a role without a person or without an email is reported, not addressed", () => {
  const snapshot = buildChangeOrderApprovedSnapshot(source({
    jobCoordinator: null,
    scheduling: { name: "Sam", email: " " },
  }));
  assertEquals(snapshot.recipients, []);
  assertEquals(snapshot.missingRoles, ["Job Coordinator", "Scheduling"]);
});

Deno.test("the same person in both roles gets it once", () => {
  const snapshot = buildChangeOrderApprovedSnapshot(source({
    jobCoordinator: { name: "Sam Scheduler", email: "SAM@valtriminc.com" },
  }));
  assertEquals(snapshot.recipients, [
    { role: "Job Coordinator and Scheduling", name: "Sam Scheduler", email: "sam@valtriminc.com" },
  ]);
});

Deno.test("the Lots go by Phase, Building and number; the lines without a Lot last", () => {
  const snapshot = buildChangeOrderApprovedSnapshot(source());
  assertEquals(
    snapshot.lines.map((line) => line.lotNumber || line.location),
    ["7", "3", "12", "Sales Office"],
  );
  // "Phase 2" and "Plan 1" are stored with the word by some Jobs; the column already says it.
  assertEquals(snapshot.lines[2], {
    lotNumber: "12",
    location: "",
    phaseCode: "2",
    building: "1",
    planCode: "1",
    scopeOfWork: "Change <locks>",
  });
  // A placeholder Building is no Building.
  assertEquals(snapshot.lines[0].building, "");
  assertEquals(snapshot.columns, { phase: true, building: true, plan: true });
});

Deno.test("a column nobody has is left out", () => {
  const snapshot = buildChangeOrderApprovedSnapshot(source({
    lines: [
      { lotNumber: "", location: "Sales Office", phaseCode: "", building: "", planCode: "", scopeOfWork: "Counter" },
    ],
  }));
  assertEquals(snapshot.columns, { phase: false, building: false, plan: false });
  const { html } = renderChangeOrderApprovedEmail(snapshot);
  assert(!html.includes(">Phase<"));
  assert(!html.includes(">Building<"));
  assert(!html.includes(">Plan Type<"));
  assertStringIncludes(html, ">Place<");
  assertStringIncludes(html, "It covers 1 line without a lot");
});

Deno.test("the email says where and what, and never an amount", () => {
  const snapshot = buildChangeOrderApprovedSnapshot(source());
  const rendered = renderChangeOrderApprovedEmail(snapshot);
  assertEquals(
    rendered.subject,
    "Approved: Extra / Change Order CO-0016 · Job #1295 · Indigo",
  );
  assertEquals(rendered.subject, changeOrderApprovedSubject(snapshot));
  for (const heading of [">Phase<", ">Building<", ">Lot / Place<", ">Plan Type<", ">Scope of Work<"]) {
    assertStringIncludes(rendered.html, heading);
  }
  assertStringIncludes(rendered.html, "Lot 12");
  assertStringIncludes(rendered.html, "Sales Office");
  assertStringIncludes(rendered.html, "Change &lt;locks&gt;");
  assertStringIncludes(rendered.html, "4400102/247");
  assertStringIncludes(rendered.html, "It covers 3 lots and 1 other line");
  assertStringIncludes(rendered.html, "Sent by Jordan Admin on Dec 3, 2026.");
  assert(!/\$|amount|total/iu.test(rendered.html));
  assert(!/\$|amount|total/iu.test(rendered.text));
  assertStringIncludes(rendered.text, "Phase 2\tBuilding 1\tLot 12\tPlan 1\tChange <locks>");
  assertStringIncludes(rendered.text, "PO / CO #: 4400102/247");
});

Deno.test("what is not on file is not printed empty", () => {
  const rendered = renderChangeOrderApprovedEmail(buildChangeOrderApprovedSnapshot(source({
    poCoNumber: " ",
    requestedBy: "",
    community: "",
  })));
  assert(!rendered.html.includes("PO / CO #"));
  assert(!rendered.html.includes("Requested by"));
  assert(!rendered.html.includes(">Community<"));
  assertEquals(rendered.subject, "Approved: Extra / Change Order CO-0016 · Job #1295");
});

Deno.test("a Specific Plan Types Extra / CO also says what applies to Lots added later", () => {
  const rendered = renderChangeOrderApprovedEmail(buildChangeOrderApprovedSnapshot(source({
    planRules: [
      { planCode: "2", scopeOfWork: "Wider door" },
      { planCode: "Plan 1", scopeOfWork: "Change locks" },
      { planCode: "", scopeOfWork: "No plan" },
    ],
  })));
  assertStringIncludes(rendered.html, "every Lot of these Plans added to the Job later");
  assert(rendered.html.indexOf("Plan 1</td>") < rendered.html.indexOf("Plan 2</td>"));
  assert(!rendered.html.includes("No plan"));
  assertStringIncludes(rendered.text, "Plan 1\tChange locks");
});
