import { assert, assertEquals } from "@std/assert";
import { buildParts } from "./priceListAi.ts";
import { readCsv } from "./priceListExcel.ts";
import { dateText, drawsFromSheets, factsFromAnswer, factsFromSheets, mergeFacts, printedInFiles, splitProject } from "./priceListJobFacts.ts";
import type { SourceFile } from "./priceListSources.ts";
import { EMPTY_SETTINGS } from "./priceListTypes.ts";

const sheet = (name: string, text: string): SourceFile => ({ name, kind: "excel", workbook: readCsv(text, name) });

const HEADER = (contract: string) =>
  [
    ",Sample Download",
    "Project:,111A - 1234567B Sample Meadows - Oak",
    "Supplier:,Valtrim Inc.",
    `Subcontract:,${contract},Eff. Date:,46366,,Expiry Date:,47827,,Stop Date:,`,
    "",
    "Product Code,PO Description,Contract,Community,Unit Price",
    "0000Base,Base Model,A,B,100",
  ].join("\n");

Deno.test("splitProject takes leading codes off the community", () => {
  assertEquals(splitProject("111A - 1234567B Sample Meadows - Oak"), { number: "111A - 1234567B", name: "Sample Meadows - Oak" });
  assertEquals(splitProject("1264 Oak Park"), { number: "1264", name: "Oak Park" });
  assertEquals(splitProject("55 Palms"), { number: "", name: "55 Palms" });
  assertEquals(splitProject("Oak Park 2000"), { number: "", name: "Oak Park 2000" });
});

Deno.test("dateText reads Excel dates and leaves other text", () => {
  assertEquals(dateText(46366), "2026-12-10");
  assertEquals(dateText("12/10/2026"), "12/10/2026");
  assertEquals(dateText("12345"), "12345");
});

Deno.test("the labelled header of two files gives one Job, with both contracts", () => {
  const files = [sheet("Trim.csv", HEADER("C-1")), sheet("Hardware.csv", HEADER("C-2"))];
  const facts = mergeFacts(factsFromSheets(files), [], files);
  const values = (key: string) => facts.filter((fact) => fact.key === key).map((fact) => fact.value);
  assertEquals(values("community"), ["Sample Meadows - Oak"]);
  assertEquals(values("project_number"), ["111A - 1234567B"]);
  assertEquals(values("contract_number"), ["C-1", "C-2"]);
  assertEquals(values("effective_date"), ["2026-12-10"]);
  assertEquals(values("expiry_date"), ["2030-12-10"]);
  assertEquals(values("builder"), []);
  const community = facts.find((fact) => fact.key === "community")!;
  assert(community.source.includes("Trim.csv") && community.source.includes("Hardware.csv"));
  assert(facts.every((fact) => fact.by === "code" && fact.printed === true));
});

Deno.test("what the AI adds is looked for in the files, and the code's facts win", () => {
  const files = [sheet("Trim.csv", `${HEADER("C-1")}\nPrepared for Sample Homes LLC`)];
  const answer = {
    job_facts: [
      { key: "builder", value: "Sample Homes, LLC", source: "Trim.csv, Sheet!A8" },
      { key: "builder", value: "Valtrim Inc.", source: "" },
      { key: "superintendent", value: "Pat Example", source: "" },
      { key: "community", value: "Other name", source: "" },
      { key: "address", value: "Not in the documents", source: "" },
      { key: "nonsense", value: "x", source: "" },
    ],
  };
  const facts = mergeFacts(factsFromSheets(files), factsFromAnswer(JSON.stringify(answer)), files);
  const builders = facts.filter((fact) => fact.key === "builder");
  assertEquals(builders.map((fact) => [fact.value, fact.by, fact.printed]), [["Sample Homes, LLC", "ai", true]]);
  assertEquals(facts.find((fact) => fact.key === "superintendent")?.printed, false);
  assertEquals(facts.filter((fact) => fact.key === "community").map((fact) => fact.value), ["Sample Meadows - Oak"]);
  assertEquals(facts.some((fact) => fact.key === "address"), false);
});

Deno.test("a scan cannot say a value is missing", () => {
  assertEquals(printedInFiles("Sample Homes", [{ name: "scan.pdf", kind: "pdf", pages: [] }]), null);
  assertEquals(printedInFiles("Sample Homes", [{ name: "a.pdf", kind: "pdf", pages: ["SAMPLE  HOMES"] }]), true);
  assertEquals(printedInFiles("Sample Homes", [{ name: "a.pdf", kind: "pdf", pages: ["Something else"] }]), false);
});

Deno.test("the AI is asked for the Job's data only when there is no Job", () => {
  const text = (parts: unknown[]) => JSON.stringify(parts);
  const file = { name: "a.xlsx", kind: "sheet" as const, text: "Row 1" };
  assert(text(buildParts(null, [file], EMPTY_SETTINGS, new Map())).includes("job_facts"));
  assert(!text(buildParts({ code: "1001", name: "", builder: "" }, [file], EMPTY_SETTINGS, new Map())).includes("job_facts"));
});

Deno.test("the Draw columns give the percentages only when every row agrees", () => {
  const table = (rows: string[]) => [sheet("Trim.csv", ["Plan,Price,Draws,Draws", ...rows].join("\n"))];
  assertEquals(drawsFromSheets(table(["1,100,0.15,0.85", "2,200,0.15,0.85", "OPT,5,,", "OPT2,5,1,"]))?.text, "15% / 85%");
  assertEquals(drawsFromSheets(table(["1,100,15,85"]))?.text, "15% / 85%");
  assertEquals(drawsFromSheets(table(["1,100,0.15,0.85", "2,200,0.5,0.5"])), null);
  assertEquals(drawsFromSheets(table(["1,100,700,300"])), null);
  assertEquals(drawsFromSheets([sheet("a.csv", "Plan,Price\n1,100")]), null);
});
