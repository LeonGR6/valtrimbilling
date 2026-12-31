import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { answerText, buildParts, PriceListAiError, readPriceListWithAi, settingsText } from "./priceListAi.ts";
import { basePlan, checkPriceList, coercePriceList, orderRows, parseMoney } from "./priceListCheck.ts";
import { readValtrimLayout, readWithCode } from "./priceListCodeReader.ts";
import { columnName, readCsv, readXlsx, workbookText } from "./priceListExcel.ts";
import { amountsInText, fileOfSource, groundPrices, sourceParts } from "./priceListSources.ts";
import { EMPTY_SETTINGS, PriceListError, type PriceRow } from "./priceListTypes.ts";

// Sample data only: invented plans, options and prices (the repository is public).

const plan = (code: string, price: string | null, extra: Record<string, unknown> = {}) => ({
  kind: "plan",
  plan: code,
  option: "",
  description: "",
  plan_name: "",
  price,
  hardware_price: null,
  check: "",
  source: "prices.xlsx, Prices!2",
  ...extra,
});
const option = (planCode: string, code: string, price: string | null, extra: Record<string, unknown> = {}) => ({
  kind: "option",
  plan: planCode,
  option: code,
  description: `Option ${code}`,
  plan_name: "",
  price,
  hardware_price: null,
  check: "",
  source: "prices.xlsx, Prices!3",
  ...extra,
});
const list = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ job: "T-1", rows, ...extra });
const flagsOf = (row: PriceRow) => row.flags.map((flag) => `${flag.level}: ${flag.message}`);

// --- Money ---------------------------------------------------------------------------------------

Deno.test("parseMoney reads the ways prices are written", () => {
  assertEquals(parseMoney(4190).text, "4190.00");
  assertEquals(parseMoney("4,190.5").text, "4190.50");
  assertEquals(parseMoney("$1,234.00").text, "1234.00");
  assertEquals(parseMoney("(94.00)").text, "-94.00");
  assertEquals(parseMoney("-$94").text, "-94.00");
  assertEquals(parseMoney("").text, null);
  assertEquals(parseMoney(null).problem, null);
  assert(parseMoney("N/C").problem);
  assert(parseMoney(12.345).problem);
});

// --- Shape, settings and order -------------------------------------------------------------------

Deno.test("coercePriceList refuses what is not a price list", () => {
  assertThrows(() => coercePriceList("not json"), PriceListError);
  assertThrows(() => coercePriceList({ files: [] }), PriceListError);
  const parsed = coercePriceList('```json\n{"rows": []}\n```');
  assertEquals(parsed.rows.length, 0);
});

Deno.test("the Job settings rename Plans and leave $0 Options out", () => {
  const raw = list([plan("1", "4190.00"), option("1", "A1", "0.00"), option("1", "A2", "15.00")]);
  const checked = checkPriceList(raw, { ...EMPTY_SETTINGS, plan_renames: [{ from: "1", to: "1X" }] });
  assertEquals(checked.list.rows.map((row) => `${row.plan}/${row.option}`), ["1X/", "1X/A2"]);
  assertEquals(checked.list.removed.length, 1);
  assertEquals(checked.list.removed[0].plan, "1X");

  const kept = checkPriceList(raw, { ...EMPTY_SETTINGS, keep_zero_options: true });
  assertEquals(kept.list.rows.length, 3);
});

Deno.test("orderRows puts Options under their Plan by OPT # and Utilities last", () => {
  const rows = coercePriceList(list([
    plan("UTILITY", "900.00", { kind: "utility" }),
    plan("1A", "4190.00"),
    option("1A", "OPT10", "5.00"),
    option("1A", "OPT2", "5.00"),
    plan("1B", "4190.00"),
    option("1B", "OPT1", "5.00"),
  ])).rows;
  assertEquals(orderRows(rows).map((row) => `${row.plan}/${row.option}`), [
    "1A/",
    "1A/OPT2",
    "1A/OPT10",
    "1B/",
    "1B/OPT1",
    "UTILITY/",
  ]);
});

// --- Checks --------------------------------------------------------------------------------------

Deno.test("basePlan finds the Plan of an elevation", () => {
  assertEquals(basePlan("1A"), "1");
  assertEquals(basePlan("4XC"), "4X");
  assertEquals(basePlan("121.1444"), null);
  assertEquals(basePlan("UTILITY"), null);
});

Deno.test("rows with no price, no source or no Plan line are errors", () => {
  const checked = checkPriceList(list([
    plan("1", null),
    option("1", "A1", "10.00", { source: "" }),
    option("9", "A1", "10.00"),
  ]), EMPTY_SETTINGS);
  const [planLine, noSource, orphan] = checked.list.rows;
  assert(flagsOf(planLine).some((flag) => flag.startsWith("error: No price")));
  assert(flagsOf(noSource).includes("error: The price has no source"));
  assert(flagsOf(orphan).includes("error: Plan 9 has no Plan line"));
  assert(checked.checks.filter((finding) => finding.level === "error").length >= 3);
});

Deno.test("an elevation with another Plan's price or swapped digits is flagged", () => {
  const checked = checkPriceList(list([
    plan("1A", "4190.00"),
    plan("1B", "4190.00"),
    plan("1C", "5210.00"),
    plan("2A", "5210.00"),
    plan("2B", "5210.00"),
    plan("2C", "5120.00"),
  ]), EMPTY_SETTINGS);
  const byPlan = new Map(checked.list.rows.map((row) => [row.plan, flagsOf(row)]));
  assert(byPlan.get("1C")!.some((flag) => flag.includes("Same price as Plan 2A")));
  assert(byPlan.get("2C")!.some((flag) => flag.includes("swapped digits")));
  assertEquals(byPlan.get("1A"), []);
});

Deno.test("elevations missing Options of the others, and all-plan Options, are flagged", () => {
  const checked = checkPriceList(list([
    plan("1A", "4190.00"),
    option("1A", "DOOR", "10.00"),
    option("1A", "HW", "20.00"),
    plan("1B", "4190.00"),
    option("1B", "DOOR", "10.00"),
    plan("2A", "5000.00"),
    option("2A", "DOOR", "10.00"),
    plan("2B", "5000.00"),
    option("2B", "DOOR", "10.00"),
    plan("3A", "6000.00"),
    option("3A", "DOOR", "10.00"),
    plan("4A", "7000.00"),
  ]), EMPTY_SETTINGS);
  const planB = checked.list.rows.find((row) => row.plan === "1B" && row.kind === "plan")!;
  assert(flagsOf(planB).some((flag) => flag.includes("Missing Options") && flag.includes("HW")));
  assert(checked.checks.some((finding) => finding.where === "OPT DOOR" && finding.level === "info" && finding.message.includes("not on Plan 4")));
});

Deno.test("repeated Plan lines and Options are errors; hardware on an Option is dropped", () => {
  const checked = checkPriceList(list([
    plan("1", "100.00"),
    plan("1", "100.00"),
    option("1", "A", "5.00", { hardware_price: "3.00" }),
    option("1", "A", "5.00"),
  ]), EMPTY_SETTINGS);
  const options = checked.list.rows.filter((row) => row.kind === "option");
  assertEquals(options[0].hardware_price, null);
  assert(options.some((row) => flagsOf(row).some((flag) => flag.includes("is repeated"))));
  assert(checked.checks.some((finding) => finding.message.includes("has 2 Plan lines")));
});

Deno.test("a Plan line is checked against how the Job bills hardware", () => {
  const separate = checkPriceList(list([plan("1", "100.00"), plan("2", "100.00", { hardware_price: "5.00" })]), EMPTY_SETTINGS, {
    separateHardware: true,
  });
  assert(flagsOf(separate.list.rows[0]).some((flag) => flag.includes("no hardware price")));
  assertEquals(flagsOf(separate.list.rows[1]), []);
  const together = checkPriceList(list([plan("2", "100.00", { hardware_price: "5.00" })]), EMPTY_SETTINGS, { separateHardware: false });
  assert(flagsOf(together.list.rows[0]).some((flag) => flag.includes("on top of the Plan price")));
});

// --- Excel ----------------------------------------------------------------------------------------

const encoder = new TextEncoder();

async function zip(files: Record<string, string>, deflate = false): Promise<Uint8Array> {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const raw = encoder.encode(content);
    const data = deflate
      ? new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer())
      : raw;
    const header = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(8, deflate ? 8 : 0, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, raw.length, true);
    view.setUint16(26, nameBytes.length, true);
    header.set(nameBytes, 30);
    const entry = new Uint8Array(46 + nameBytes.length);
    const entryView = new DataView(entry.buffer);
    entryView.setUint32(0, 0x02014b50, true);
    entryView.setUint16(10, deflate ? 8 : 0, true);
    entryView.setUint32(20, data.length, true);
    entryView.setUint32(24, raw.length, true);
    entryView.setUint16(28, nameBytes.length, true);
    entryView.setUint32(42, offset, true);
    entry.set(nameBytes, 46);
    local.push(header, data);
    central.push(entry);
    offset += header.length + data.length;
  }
  const centralSize = central.reduce((total, part) => total + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, central.length, true);
  endView.setUint16(10, central.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  const parts = [...local, ...central, end];
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const WORKBOOK = {
  "xl/workbook.xml":
    '<workbook xmlns:r="r"><sheets><sheet name="Prices" sheetId="1" r:id="rId1"/><sheet name="Notes &amp; Terms" sheetId="2" r:id="rId2" state="hidden"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels":
    '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
  "xl/sharedStrings.xml":
    "<sst><si><t>Plan</t></si><si><t>OPT #</t></si><si><t>Price</t></si><si><r><t>Door </t></r><r><t>&amp; frame</t></r></si><si><t>Description</t></si></sst>",
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>4</v></c><c r="D1" t="s"><v>2</v></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>1A</t></is></c><c r="D2"><v>4190</v></c></row>
    <row r="3"><c r="B3" t="str"><v>D1</v></c><c r="C3" t="s"><v>3</v></c><c r="D3"><f t="shared" ref="D3:D4" si="0">D2/10</f><v>419</v></c></row>
    <row r="4"><c r="A4" t="inlineStr"><is><t>1B</t></is></c><c r="D4"><f t="shared" si="0"/><v>4190</v></c><c r="E4" s="2"/><c r="F4"><v>419</v></c></row>
  </sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="b"><v>1</v></c></row></sheetData></worksheet>',
};

Deno.test("readXlsx reads values, shared text and formulas, stored or deflated", async () => {
  for (const deflate of [false, true]) {
    const workbook = await readXlsx(await zip(WORKBOOK, deflate));
    assertEquals(workbook.sheets.map((sheet) => `${sheet.name}${sheet.hidden ? " (hidden)" : ""}`), [
      "Prices",
      "Notes & Terms (hidden)",
    ]);
    const cells = new Map(workbook.sheets[0].cells.map((cell) => [cell.ref, cell]));
    assertEquals(cells.get("C3")?.value, "Door & frame");
    assertEquals(cells.get("D3")?.formula, "D2/10");
    assertEquals(cells.get("D4")?.formula, "D2/10 (shared from D3)");
    assertEquals(cells.get("D4")?.value, 4190);
    assertEquals(cells.has("E4"), false);
    assertEquals(workbook.sheets[1].cells[0].value, true);
    const text = workbookText(workbook);
    assert(text.includes('Row 3: B3 "D1" | C3 "Door & frame" | D3 419 [=D2/10]'));
  }
});

Deno.test("readXlsx refuses a file that is not an xlsx", async () => {
  await assertRejects(() => readXlsx(encoder.encode("not a zip file at all, just text here....")), PriceListError);
});

Deno.test("readCsv reads quotes and numbers", () => {
  const workbook = readCsv('Plan,OPT #,Description,Price\r\n1A,,,"4,190.00"\n,D1,"Door, frame",419\n', "prices.csv");
  const cells = workbook.sheets[0].cells;
  assertEquals(cells.find((cell) => cell.ref === "D2")?.value, "4,190.00");
  assertEquals(cells.find((cell) => cell.ref === "C3")?.value, "Door, frame");
  assertEquals(cells.find((cell) => cell.ref === "D3")?.value, 419);
  assertEquals(columnName(27), "AB");
});

// --- Code reader ----------------------------------------------------------------------------------

Deno.test("the Valtrim layout is read by code, with a source for every row", async () => {
  const workbook = await readXlsx(await zip(WORKBOOK));
  const read = readWithCode(workbook, "prices.xlsx");
  assert(read);
  assertEquals(read.reader, "Valtrim layout");
  const checked = checkPriceList(read.list, EMPTY_SETTINGS);
  assertEquals(
    checked.list.rows.map((row) => `${row.kind} ${row.plan} ${row.option} ${row.price} ${row.source}`),
    [
      "plan 1A  4190.00 prices.xlsx, Prices!2",
      "option 1A D1 419.00 prices.xlsx, Prices!3",
      "plan 1B  4190.00 prices.xlsx, Prices!4",
    ],
  );
  assertEquals(checked.list.rows[1].description, "Door & frame");
});

Deno.test("a sheet without the layout's header is not read by code", () => {
  const workbook = readCsv("Model,Sq Ft,Base\n1X-3307,3307,4190\n", "builder.csv");
  assertEquals(readValtrimLayout(workbook, "builder.csv"), null);
});

// --- Sources --------------------------------------------------------------------------------------

Deno.test("amountsInText finds amounts however they are written", () => {
  assertEquals(amountsInText("Base $4,190.00 credit (94.00) and 581"), [419000, 9400, 58100]);
});

Deno.test("groundPrices looks for each price where its row says", async () => {
  const workbook = await readXlsx(await zip(WORKBOOK));
  const rows = checkPriceList(list([
    plan("1A", "4190.00", { source: "prices.xlsx, Prices!D2" }),
    plan("1B", "4609.00", { source: "prices.xlsx, Prices!4" }),
    plan("1C", "4000.00", { source: "prices.xlsx, Prices!4" }),
    plan("2A", "5100.00", { source: "Contract.pdf, page 2" }),
    plan("2B", "777.00", { source: "Contract.pdf, page 1" }),
    plan("3A", "9000.00", { source: "scan.jpg" }),
    plan("4A", "100.00", { source: "a note" }),
  ]), EMPTY_SETTINGS).list.rows;
  const findings = groundPrices(rows, [
    { name: "prices.xlsx", kind: "excel", workbook },
    { name: "Contract.pdf", kind: "pdf", pages: ["Draws 50%", "Plan 2 base $5,100.00"] },
    { name: "scan.jpg", kind: "image" },
  ]);
  const flags = new Map(rows.map((row) => [row.plan, flagsOf(row).join(" / ")]));
  assertEquals(flags.get("1A"), "");
  assert(flags.get("1B")!.includes("sum of two amounts"));
  assert(flags.get("1C")!.includes("not printed in prices.xlsx, Prices!4"));
  assertEquals(flags.get("2A"), "");
  assert(flags.get("2B")!.includes("not printed"));
  assert(flags.get("3A")!.includes("check the price by eye"));
  assert(flags.get("4A")!.includes("names no uploaded file"));
  assertEquals(findings.map((finding) => finding.where).sort(), ["Contract.pdf", "Sources", "prices.xlsx", "scan.jpg"]);
});

Deno.test("a Plan name that is only the Plan number is left blank", () => {
  const checked = checkPriceList(list([plan("1A", "10.00", { plan_name: "1" }), plan("121.1444", "10.00", { plan_name: "1" })]), EMPTY_SETTINGS);
  assertEquals(checked.list.rows.map((row) => row.plan_name), ["", "1"]);
});

Deno.test("sourceParts splits a source that adds several places", () => {
  assertEquals(sourceParts("prices.xlsx, Prices!9"), ["prices.xlsx, Prices!9"]);
  assertEquals(sourceParts("Trim!97, Hardware!39"), ["Trim!97", "Hardware!39"]);
  assertEquals(sourceParts("a.xlsx, S!9 + b.xlsx, S!4"), ["a.xlsx, S!9", "b.xlsx, S!4"]);
});

Deno.test("groundPrices finds short file names and prices that add two files", () => {
  const trim = readCsv("Code,Price\nBASE,4754\nOPT,604\n", "FINISH_VE_TRIM.csv");
  const hardware = readCsv("Code,Price\nBASE,654\nOPT,53\n", "FINISH_VE_HARDWARE.csv");
  const files = [
    { name: "FINISH_VE_TRIM.csv", kind: "excel" as const, workbook: trim },
    { name: "FINISH_VE_HARDWARE.csv", kind: "excel" as const, workbook: hardware },
  ];
  assertEquals(fileOfSource("Hardware!3", files)?.name, "FINISH_VE_HARDWARE.csv");
  const rows = checkPriceList(list([
    plan("1A", "4754.00", { hardware_price: "654.00", source: "Trim!2, Hardware!2" }),
    option("1A", "OPT", "657.00", { source: "Trim!3, Hardware!3" }),
    option("1A", "OPT2", "700.00", { source: "Trim!3 + Hardware!3" }),
  ]), EMPTY_SETTINGS).list.rows;
  groundPrices(rows, files);
  assertEquals(flagsOf(rows[0]), []);
  assertEquals(flagsOf(rows[1]), []);
  assert(flagsOf(rows[2]).some((flag) => flag.includes("is not the sum")));
});

Deno.test("fileOfSource prefers the longest name", () => {
  const files = [{ name: "Prices.xlsx", kind: "excel" as const }, { name: "Prices rev 2.xlsx", kind: "excel" as const }];
  assertEquals(fileOfSource("Prices rev 2.xlsx, Sheet1!4", files)?.name, "Prices rev 2.xlsx");
  assertEquals(fileOfSource("prices, Sheet1!4", files)?.name, "Prices.xlsx");
});

// --- AI -------------------------------------------------------------------------------------------

Deno.test("settingsText tells the model the Job's decisions", () => {
  const text = settingsText({ plan_renames: [{ from: "1", to: "1X" }], keep_zero_options: true, notes: "Split $407 deadbolt" });
  assert(text.includes("1 is now 1X"));
  assert(text.includes("rows with price \"0.00\""));
  assert(text.includes("Split $407 deadbolt"));
});

Deno.test("buildParts sends documents inline and sheets as text", () => {
  const parts = buildParts(
    { code: "1001", name: "Sample Ranch", builder: "Sample Homes" },
    [
      { name: "a.pdf", kind: "document", mimeType: "application/pdf", bytes: new Uint8Array([37, 80, 68, 70]) },
      { name: "b.xlsx", kind: "sheet", text: "Row 1: A1 1" },
    ],
    EMPTY_SETTINGS,
    new Map(),
  ) as Record<string, unknown>[];
  assert(String((parts[0] as { text: string }).text).includes("Job 1001 - Sample Ranch, builder Sample Homes"));
  assertEquals((parts[2] as { inline_data: { data: string } }).inline_data.data, "JVBERg==");
  assert(String((parts[3] as { text: string }).text).includes("Row 1: A1 1"));
});

Deno.test("answerText leaves the thinking out and reports a cut answer", () => {
  assertEquals(
    answerText({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "x", thought: true }, { text: '{"rows":[]}' }] } }] }),
    '{"rows":[]}',
  );
  assertThrows(() => answerText({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [] } }] }), PriceListAiError);
  assertThrows(() => answerText({ promptFeedback: { blockReason: "SAFETY" } }), PriceListAiError);
});

Deno.test("readPriceListWithAi calls Gemini once and reports the usage", async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const events: unknown[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return Promise.resolve(Response.json({
      candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"rows":[]}' }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 2, totalTokenCount: 17 },
    }));
  }) as typeof fetch;
  const read = await readPriceListWithAi(
    { code: "1001", name: "", builder: "" },
    [{ name: "b.xlsx", kind: "sheet", text: "Row 1" }],
    EMPTY_SETTINGS,
    { apiKey: "test-key", fetcher, onUsage: (event) => events.push(event) },
  );
  assertEquals(read.answer, '{"rows":[]}');
  assertEquals(calls.length, 1);
  assert(calls[0].url.endsWith("/v1beta/models/gemini-pro-latest:generateContent"));
  assertEquals((calls[0].body.generationConfig as { responseMimeType: string }).responseMimeType, "application/json");
  assertEquals((events[0] as { totalTokens: number; succeeded: boolean }).totalTokens, 17);
  assertEquals((events[0] as { succeeded: boolean }).succeeded, true);
});

Deno.test("readPriceListWithAi without a key says so", async () => {
  await assertRejects(
    () => readPriceListWithAi({ code: "1", name: "", builder: "" }, [], EMPTY_SETTINGS, { apiKey: " " }),
    PriceListAiError,
    "GEMINI_API_KEY",
  );
});
