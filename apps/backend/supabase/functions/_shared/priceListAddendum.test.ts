import { assert, assertEquals } from "@std/assert";
import { mergeAddenda, type PdfItem, type PdfPage, readAddendum } from "./priceListAddendumReader.ts";
import { buildParts } from "./priceListAi.ts";
import { checkPriceList } from "./priceListCheck.ts";
import { catalogKey, expandPlan, type JobCatalog, planNumber, splitPlans } from "./priceListPlans.ts";
import { EMPTY_SETTINGS } from "./priceListTypes.ts";

// Sample data only: invented builder, community, codes and prices in the layout of the document.

const at = (x: number, y: number, text: string, width = text.length * 5): PdfItem => ({ x, y, text, width });

function page(items: PdfItem[]): PdfPage {
  return { items, text: items.map((item) => item.text).join(" ") };
}

type Row = [option: string, plan: string, elevation: string, description: string, total: string];

function pricePage(rows: Row[], { cost = "Trim Carpentry - Draw 3 (111)", printed = "12/16/2026 1:47 PM", extra = [] as PdfItem[] } = {}) {
  return page([
    at(34, 58, "OPTIONS ADDENDUM (Sorted by Option Code, Plan, Elevation)"),
    at(388, 87, "SAMPLE HOMES - OPTIONS ADDENDUM"),
    at(34, 86.8, "COMMUNITY", 55), at(173, 86.8, ":", 3), at(180, 86.8, "SAMPLE GROVE (5550000)", 93),
    at(34, 113, "COST CODE DESCRIPTION", 105), at(173, 113, ":", 3), at(180, 113, cost, 161),
    at(34, 187, "Number", 38), at(91, 187, "Plan", 21), at(139, 187, "Elevatio Option Description", 130),
    at(569, 187, "Category", 43), at(631, 187, "Type", 23), at(747, 187, "Cost", 22), at(833, 187, "Credit", 29), at(924, 187, "Total", 24),
    ...rows.flatMap(([option, plan, elevation, description, total], index) => {
      const y = 205 + index * 21.4;
      return [
        at(34, y, option, 31), at(91, y, plan, 20), at(139, y, elevation, 5), at(180, y, description, 218),
        // A category of two lines, above and below its row.
        at(569, y - 6.5, "Secondary", 42), at(578, y + 6.5, "Baths", 25),
        at(635, y, "100", 15), at(680, y, "150", 15),
        at(725, y, "$", 5), at(780, y, "-", 3), at(813, y, "$", 5), at(868, y, "-", 3), at(940, y, total, 33),
      ];
    }),
    at(25, 583, printed, 86), at(490, 608, "1 of 2", 28),
    ...extra,
  ]);
}

const NOTES = page([
  at(28, 48, "OPTIONS ADDENDUM - OPTION NOTES"),
  at(28, 130, "AA10"), at(80, 130, "0001"), at(384, 130, "Allowance of $25.00 in the notes is not a price"),
]);

const PAGES = [
  pricePage([
    ["AA10", "0001", "+", "Extra door , priced per room", "$452.00"],
    ["AA10", "0002", "B", "Extra door , priced per room", "-$1,028.50"],
    ["BB20", "+", "+", "Pantry door", "(Included) $0.00"],
  ]),
  NOTES,
];

const CATALOG: JobCatalog = {
  plans: ["1A", "1C", "2A", "2B", "UTILITY"],
  options: new Map([
    [catalogKey("1A", "BB20"), -2800],
    [catalogKey("1C", "BB20"), 0],
    [catalogKey("1A", "ZZ90"), 9400],
  ]),
};

Deno.test("planNumber, splitPlans and expandPlan give an Option to its elevations", () => {
  assertEquals(["1A", "2CS", "1XA", "1X", "150-ADA", "UTILITY"].map(planNumber), ["1", "2", "1X", "1X", "150", "UTILITY"]);
  assertEquals(splitPlans("1A, 1B; 1A"), ["1A", "1B"]);
  assertEquals(expandPlan("1*", CATALOG.plans), ["1A", "1C"]);
  assertEquals(expandPlan("*", CATALOG.plans), ["1A", "1C", "2A", "2B"]);
  assertEquals(expandPlan("9*", CATALOG.plans), ["9"]);
  assertEquals(expandPlan("2B", CATALOG.plans), ["2B"]);
});

Deno.test("an Options Addendum is read by code, one row per printed line", () => {
  const read = readAddendum(PAGES, "opt.pdf")!;
  assertEquals(
    read.list.rows.map((row) => [row.plan, row.option, row.description, row.price, row.source]),
    [
      ["1*", "AA10", "Extra door, priced per room", "452.00", "opt.pdf, page 1"],
      ["2B", "AA10", "Extra door, priced per room", "-1028.50", "opt.pdf, page 1"],
      ["*", "BB20", "Pantry door", "0.00", "opt.pdf, page 1"],
    ],
  );
  assertEquals([read.costName, read.costCode, read.printed], ["Trim Carpentry - Draw 3", "111", "2026-12-16 13:47"]);
  assertEquals(read.facts.map((fact) => [fact.key, fact.value]), [
    ["builder", "SAMPLE HOMES"],
    ["community", "SAMPLE GROVE"],
    ["project_number", "5550000"],
  ]);
});

Deno.test("an addendum that does not fit the layout is not read by code at all", () => {
  // A price with no Plan beside it.
  assertEquals(readAddendum([pricePage([["AA10", "0001", "+", "Door", "$1.00"]], { extra: [at(940, 500, "$9.00", 33)] })], "a.pdf"), null);
  // A page with amounts and no columns, and a page without text (a scan).
  assertEquals(readAddendum([...PAGES, page([at(10, 10, "Total due $500.00")])], "a.pdf"), null);
  assertEquals(readAddendum([...PAGES, page([])], "a.pdf"), null);
  assertEquals(readAddendum([page([at(10, 10, "Proposal $500.00")])], "a.pdf"), null);
});

Deno.test("a cut file says that pages are missing", () => {
  assert(readAddendum(PAGES.slice(0, 1), "opt.pdf")!.list.findings.some((finding) => /says it has 2 pages/.test(finding.message)));
});

Deno.test("a list with only Options is compared with the Plans of the Job", () => {
  const exact = mergeAddenda([readAddendum(PAGES, "opt.pdf")!])!;
  const { list, checks } = checkPriceList({ rows: [] }, EMPTY_SETTINGS, { catalog: CATALOG, exact });
  assertEquals(
    list.rows.map((row) => [row.plan, row.option, row.price]),
    // BB20 stays on 1A although it is $0: the Job charges -28.00 for it.
    [["1A", "AA10", "452.00"], ["1A", "BB20", "0.00"], ["1C", "AA10", "452.00"], ["2B", "AA10", "-1028.50"]],
  );
  assert(list.rows.every((row) => row.flags.every((flag) => flag.level !== "error")));
  assertEquals(list.removed.map((row) => [row.option, row.plan]), [["BB20", "1C, 2A, 2B"]]);
  assert(checks.some((check) => check.level === "info" && /no base price for 1A, 1C, 2B/.test(check.message)));
  assert(checks.some((check) => check.where === "OPT ZZ90" && /1A 94\.00/.test(check.message)));
});

Deno.test("without a Job or a base price the elevations are missing, and it says so once", () => {
  const exact = mergeAddenda([readAddendum(PAGES, "opt.pdf")!])!;
  const { list, checks } = checkPriceList({ rows: [] }, EMPTY_SETTINGS, { exact });
  assert(list.rows.every((row) => row.flags.some((flag) => flag.level === "error")));
  assertEquals(checks.filter((check) => check.where === "Plan 1").length, 1);
});

Deno.test("Plan lines of another document give the elevations, and the addendum's price wins over the AI's", () => {
  const exact = mergeAddenda([readAddendum(PAGES, "opt.pdf")!])!;
  const answer = {
    rows: [
      { kind: "plan", plan: "1A", price: "1000.00", source: "contract.pdf, page 1" },
      { kind: "plan", plan: "1B", price: "1000.00", source: "contract.pdf, page 1" },
      { plan: "1A, 1B", option: "AA10", description: "Extra door", price: "400.00", source: "contract.pdf, page 2" },
      { plan: "1*", option: "CC30", description: "Shelf", price: "10.00", source: "contract.pdf, page 2" },
    ],
  };
  const { list } = checkPriceList(answer, EMPTY_SETTINGS, { exact });
  const one = list.rows.filter((row) => row.plan.startsWith("1"));
  assertEquals(one.map((row) => [row.plan, row.option, row.price]), [
    ["1A", "", "1000.00"], ["1A", "AA10", "452.00"], ["1A", "CC30", "10.00"],
    ["1B", "", "1000.00"], ["1B", "AA10", "452.00"], ["1B", "CC30", "10.00"],
  ]);
  assert(one[1].flags.some((flag) => flag.level === "warning" && /The AI read 400\.00/.test(flag.message)));
});

Deno.test("Plan renames of the Job also move the Options for every elevation", () => {
  const settings = { ...EMPTY_SETTINGS, plan_renames: [{ from: "1", to: "1X" }] };
  const { list } = checkPriceList(
    { rows: [{ plan: "1*", option: "AA10", description: "Door", price: "5.00", source: "a.pdf" }] },
    settings,
    { catalog: { plans: ["1A", "1XA", "1XB"], options: new Map() } },
  );
  assertEquals(list.rows.map((row) => row.plan), ["1XA", "1XB"]);
});

Deno.test("what the reader leaves out is reported when the Job charges for it", () => {
  const { checks } = checkPriceList(
    { rows: [], removed: [{ plan: "1*", option: "BB20", description: "Pantry door", reason: "N/A" }] },
    EMPTY_SETTINGS,
    { catalog: CATALOG },
  );
  assert(checks.some((check) => check.where === "OPT BB20" && /charges for it on 1A:/.test(check.message)));
});

Deno.test("two addenda: the newest of a cost code counts, and two cost codes are added", () => {
  const read = (total: string, name: string, options = {}) =>
    readAddendum([pricePage([["AA10", "0001", "+", "Door", total]], options), NOTES], name)!;
  const old = read("$10.00", "old.pdf", { printed: "11/02/2026 9:00 AM" });
  const now = read("$12.00", "now.pdf");
  const hardware = read("$3.50", "hardware.pdf", { cost: "Hardware (222)" });

  for (const pair of [[old, now], [now, old]]) {
    const merged = mergeAddenda(pair)!;
    assertEquals(merged.rows.map((row) => row.price), ["12.00"]);
    assert(merged.findings.some((finding) => finding.where === "old.pdf"));
  }
  const both = mergeAddenda([now, hardware])!;
  assertEquals(both.rows.map((row) => [row.price, row.source]), [["15.50", "now.pdf, page 1 + hardware.pdf, page 1"]]);
  assertEquals(both.rows[0].flags[0].level, "warning");
});

Deno.test("the AI is told the Job's Plans and which files the code already read", () => {
  const job = { code: "1001", name: "", builder: "", plans: ["1A", "1C"] };
  const [first] = buildParts(job, [], EMPTY_SETTINGS, new Map(), ["opt.pdf"]) as { text: string }[];
  assert(first.text.includes("Plans the Job has today: 1A, 1C."));
  assert(first.text.includes('every option of "opt.pdf"'));
});
