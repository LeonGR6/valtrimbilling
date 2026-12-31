import { assertEquals, assertRejects } from "@std/assert";
import {
  foldSupportPages,
  buildPoDocument,
  lotPricesInText,
  lotsInText,
  lotsNamedInScope,
  lotsPrintedTogether,
  lotsPrintedTwice,
  type PoPage,
  readOrdersWithAi,
  readWithOcr,
  verifyPoAnswer,
  withOcrText,
  pagesWithoutText,
} from "./changeOrderPoRead.ts";
import type { AiUsageEvent } from "./aiUsage.ts";

const page = (number: number, lines: string[]): PoPage => ({ page: number, lines, source: "text" });

const document = buildPoDocument([
  page(1, [
    "Purchase Order # 50593297 FPO Request 2079438 - ON",
    "Lot / Block 1 / 32247",
    "Exterior Trim - 327010 1.00 $0.00 $453.08 $453.08",
    "Total FPO Amount $453.08",
  ]),
  page(2, [
    "Purchase Order # 50593294 FPO Request 2079548 - ON",
    "Lot / Block 2 / 32247",
    "Exterior Trim - 327010 1.00 $0.00 $437.10 $437.10",
    "Total FPO Amount $437.10",
  ]),
]);

const refOf = (cents: number, pageNumber: number) =>
  [...document.refs.values()].find((ref) => ref.cents === cents && ref.page === pageNumber)!.ref;

Deno.test("every printed amount gets a reference, parentheses read as negative", () => {
  const doc = buildPoDocument([page(1, ["Credit $ (7,660.80) and 1,689.6000 each"])]);
  assertEquals([...doc.refs.values()].map((ref) => ref.cents), [-766080, 168960]);
  assertEquals(doc.text.includes("[#1]"), true);
});

Deno.test("Lot ranges and lists are expanded", () => {
  assertEquals([...lotsInText("Lots 12 - 17")].filter((lot) => /^\d+$/u.test(lot) && Number(lot) >= 12), [
    "12", "13", "14", "15", "16", "17",
  ]);
  assertEquals(lotsInText("L48-50,56").has("49"), true);
  assertEquals(lotsInText("Lot: 012").has("12"), true);
});

Deno.test("two Field POs in one PDF: numbers and amounts come from the PDF", () => {
  const orders = verifyPoAnswer([
    {
      number: "50593297", kind: "FIELD_PO", pages: [1], total_ref: refOf(45308, 1),
      other_numbers: [{ label: "FPO Request", value: "2079438" }],
      lines: [{ lots: ["1"], lots_text: "Lot / Block 1 / 32247", amount_ref: refOf(45308, 1) }],
    },
    {
      number: "50593294", kind: "FIELD_PO", pages: [2], total_ref: refOf(43710, 2),
      lines: [{ lots: ["2"], lots_text: "Lot / Block 2 / 32247", amount_ref: refOf(43710, 2) }],
    },
  ], document);
  assertEquals(orders.map((order) => [order.number, order.totalCents, order.warnings]), [
    ["50593297", 45308, []],
    ["50593294", 43710, []],
  ]);
  assertEquals(orders[0].otherNumbers, [{ label: "FPO Request", value: "2079438" }]);
  assertEquals(orders[0].lines[0].lotsChecked, true);
});

Deno.test("what is not printed is dropped or flagged", () => {
  const [order] = verifyPoAnswer([{
    number: "99999999", pages: [1], total_ref: "#999",
    lines: [{ lots: ["7"], lots_text: "Lot 7", amount_ref: refOf(45308, 1) }],
  }], document);
  assertEquals(order.number, null);
  assertEquals(order.totalCents, null);
  assertEquals(order.lines[0].lotsChecked, false);
  assertEquals(order.warnings.length, 4);
});

Deno.test("lines that do not add up to the total are flagged", () => {
  const doc = buildPoDocument([page(1, ["CO# 4400102/247", "16 Plan1 184.18", "17 Plan1 184.18", "Current Change Order: 400.00"])]);
  const refs = [...doc.refs.values()];
  const [order] = verifyPoAnswer([{
    number: "4400102/247", total_ref: refs[2].ref,
    lines: [{ lots: ["16"], amount_ref: refs[0].ref }, { lots: ["17"], amount_ref: refs[1].ref }],
  }], doc);
  assertEquals(order.warnings, ["The lines add up to $368.36 but the total printed is $400.00."]);
});

Deno.test("a scanned page is found and filled with the OCR text", () => {
  const pages = [page(1, []), page(2, ["Purchase Order 1 with enough text to count as text"])];
  assertEquals(pagesWithoutText(pages), [1]);
  const filled = withOcrText(pages, [{ index: 0, markdown: "# Order\n| Total | $498.29 |\n|---|---|" }], [1]);
  assertEquals(filled[0].source, "ocr");
  assertEquals(filled[0].lines, ["Order", "| Total | $498.29 |"]);
});

Deno.test("the AI is asked with the document and its answer is checked", async () => {
  let sent = "";
  const fetcher = ((_url: string, init: RequestInit) => {
    sent = String(init.body);
    return Promise.resolve(new Response(JSON.stringify({
      choices: [{
        message: { content: JSON.stringify({ orders: [{ number: "50593297", pages: [1], total_ref: refOf(45308, 1) }] }) },
        finish_reason: "stop",
      }],
    })));
  }) as typeof fetch;
  const result = await readOrdersWithAi(document, { apiKey: "test", fetcher });
  assertEquals(sent.includes("Total FPO Amount $453.08 [#"), true);
  assertEquals(result.orders[0].totalCents, 45308);
});

Deno.test("an AI error is said plainly", async () => {
  const fetcher = (() => Promise.resolve(new Response(JSON.stringify({ message: "Invalid model" }), { status: 400 }))) as typeof fetch;
  await assertRejects(
    () => readOrdersWithAi(document, { apiKey: "test", fetcher }),
    Error,
    "The AI could not read this PDF (error 400: Invalid model).",
  );
});

const sse = (pieces: string[], finish = "stop") =>
  new Response(
    [
      ...pieces.map((piece) => `data: ${JSON.stringify({ choices: [{ delta: { content: piece }, finish_reason: null }] })}\n\n`),
      `data: ${JSON.stringify({ choices: [{ delta: { content: "" }, finish_reason: finish }] })}\n\n`,
      "data: [DONE]\n\n",
    ].join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

const answer = () => JSON.stringify({ orders: [{ number: "50593297", pages: [1], total_ref: refOf(45308, 1) }] });

Deno.test("a streamed answer is put together and checked", async () => {
  const text = answer();
  const fetcher = (() => Promise.resolve(sse([text.slice(0, 20), text.slice(20)]))) as typeof fetch;
  const result = await readOrdersWithAi(document, { apiKey: "test", fetcher });
  assertEquals(result.orders[0].totalCents, 45308);
});

Deno.test("a model that writes blanks without end is cut and the faster model is asked", async () => {
  const asked: string[] = [];
  const fetcher = ((_url: string, init: RequestInit) => {
    const model = JSON.parse(String(init.body)).model;
    asked.push(model);
    return Promise.resolve(model === "mistral-large-latest" ? sse(["{", ...Array(50).fill("          ")]) : sse([answer()]));
  }) as typeof fetch;
  const result = await readOrdersWithAi(document, { apiKey: "test", fetcher });
  assertEquals(asked, ["mistral-large-latest", "mistral-medium-latest"]);
  assertEquals(result.model, "mistral-medium-latest");
  assertEquals(result.orders[0].number, "50593297");
});

Deno.test("a model that stops sending is cut, and with no time left it is not asked again", async () => {
  const asked: string[] = [];
  const fetcher = ((_url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)).model);
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "{" } }] })}\n\n`));
        init.signal?.addEventListener("abort", () => controller.error(new Error("aborted")));
      },
    });
    return Promise.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
  }) as typeof fetch;
  let clock = 0;
  await assertRejects(
    () =>
      readOrdersWithAi(document, {
        apiKey: "test",
        fetcher,
        idleMs: 20,
        deadline: 40_000,
        now: () => (clock += 15_000),
      }),
    Error,
    "The AI did not answer in time.",
  );
  assertEquals(asked, ["mistral-large-latest"]);
});

Deno.test("Gemini reads first, with its own endpoint and key", async () => {
  const calls: Array<{ url: string; model: string; auth: string }> = [];
  const fetcher = ((url: string, init: RequestInit) => {
    calls.push({
      url,
      model: JSON.parse(String(init.body)).model,
      auth: String((init.headers as Record<string, string>).Authorization),
    });
    return Promise.resolve(sse([answer()]));
  }) as typeof fetch;
  const result = await readOrdersWithAi(document, { apiKey: "mistral", gemini: { apiKey: "gemini" }, fetcher });
  assertEquals(calls, [{
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    model: "gemini-pro-latest",
    auth: "Bearer gemini",
  }]);
  assertEquals(result.provider, "gemini");
  assertEquals(result.orders[0].totalCents, 45308);
});

Deno.test("when Gemini fails, Mistral reads instead", async () => {
  const asked: string[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)).model);
    if (url.includes("googleapis")) {
      return Promise.resolve(new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 }));
    }
    return Promise.resolve(sse([answer()]));
  }) as typeof fetch;
  const result = await readOrdersWithAi(document, { apiKey: "mistral", gemini: { apiKey: "gemini" }, fetcher });
  assertEquals(asked, ["gemini-pro-latest", "mistral-large-latest"]);
  assertEquals(result.provider, "mistral");
  assertEquals(result.model, "mistral-large-latest");
});

Deno.test("an answer from Gemini that cannot be used also goes to Mistral", async () => {
  const asked: string[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    asked.push(JSON.parse(String(init.body)).model);
    return Promise.resolve(sse([url.includes("googleapis") ? "not json" : answer()]));
  }) as typeof fetch;
  const result = await readOrdersWithAi(document, { apiKey: "mistral", gemini: { apiKey: "gemini" }, fetcher });
  assertEquals(asked, ["gemini-pro-latest", "mistral-large-latest"]);
  assertEquals(result.orders[0].number, "50593297");
});

Deno.test("with Gemini only, its error is said plainly", async () => {
  const fetcher = (() => Promise.resolve(new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 400 }))) as typeof fetch;
  await assertRejects(
    () => readOrdersWithAi(document, { gemini: { apiKey: "gemini" }, fetcher }),
    Error,
    "The AI could not read this PDF (error 400: bad key).",
  );
});

const po = (fields: Partial<import("./changeOrderPoRead.ts").ReadPo>) => ({
  position: 1, number: null, numberLabel: null, kind: "PURCHASE_ORDER" as const, pages: [1], date: null, builder: null,
  project: null, community: null, requestedBy: null, description: null, totalCents: null, netTotalCents: null,
  otherNumbers: [], lines: [], warnings: [],
  ...fields,
});

Deno.test("a page with no number and the same total joins its Purchase Order (Simi Valley page 5)", () => {
  const orders = foldSupportPages([
    po({ number: "4010-C-003232", pages: [1, 2, 3, 4], totalCents: 5575680 }),
    po({ position: 2, kind: "CHANGE_ORDER", pages: [5], totalCents: 5575680, warnings: ["No order number was found."] }),
  ]);
  assertEquals(orders.length, 1);
  assertEquals(orders[0].number, "4010-C-003232");
  assertEquals(orders[0].pages, [1, 2, 3, 4, 5]);
});

Deno.test("a page with no number and no amount joins the only numbered order", () => {
  const orders = foldSupportPages([po({ pages: [1] }), po({ position: 2, number: "123", pages: [2], totalCents: 100 })]);
  assertEquals(orders.map((order) => [order.number, order.position, order.pages]), [["123", 1, [1, 2]]]);
});

Deno.test("a page with no number stays apart when it matches no order, or several", () => {
  const otherTotal = [po({ number: "A", totalCents: 100 }), po({ position: 2, pages: [2], totalCents: 999 })];
  assertEquals(foldSupportPages(otherTotal).length, 2);
  const twoMatches = [
    po({ number: "A", totalCents: 100 }),
    po({ position: 2, number: "B", pages: [2], totalCents: 100 }),
    po({ position: 3, pages: [3], totalCents: 100 }),
  ];
  assertEquals(foldSupportPages(twoMatches).length, 3);
  const noAmountTwoOrders = [po({ number: "A" }), po({ position: 2, number: "B", pages: [2] }), po({ position: 3, pages: [3] })];
  assertEquals(foldSupportPages(noAmountTwoOrders).length, 3);
});

// --- What the Job is worked out from, and the builders' own ways of printing a Lot -------------------

const mixed = buildPoDocument([
  page(1, [
    "ADC Rialto LLC Purchase Order M2068526708",
    "Project: 20685 - Rialto - Althea JV Phase: 1 Lot: 012",
    "Contact: ALEX RIVERA To: ValTrim Inc office@example.com",
    "Scope of Work: Lots 12 - 17. Man Door frame changed from 8/0 to 6/8 in height.",
    "TotalAmount: $688.58",
  ]),
  page(2, [
    "Purchase Order # 15411504 Issuer Morgan Ellis",
    "Community Name Lot Account Category Amount",
    "Pickwick Lane 04500 - 108 Sorrel Court Interior Trim - Material $190.00",
  ]),
  page(3, [
    "DRAFT Purchase Order: 9012-C-000854 Lot: 0000",
    "0010 - San Juan Design Center - Finish Carpentry Baseboards 1,963.87",
  ]),
]);
const mixedRef = (cents: number) => [...mixed.refs.values()].find((ref) => ref.cents === cents)!.ref;

Deno.test("the community and who asked for it are kept only as printed; ValTrim is never who asked", () => {
  const [printed, invented, valtrim] = verifyPoAnswer([
    { number: "M2068526708", pages: [1], community: "Althea JV", requested_by: "Alex Rivera", lines: [] },
    { number: "M2068526708", pages: [1], community: "Heritage Walk", requested_by: "Maria Lopez", lines: [] },
    { number: "M2068526708", pages: [1], requested_by: "ValTrim Inc", lines: [] },
  ], mixed);
  assertEquals([printed.community, printed.requestedBy], ["Althea JV", "Alex Rivera"]);
  assertEquals([invented.community, invented.requestedBy], [null, null]);
  assertEquals(valtrim.requestedBy, null);
});

Deno.test("an order issued for one Lot whose scope names others says so", () => {
  const [order] = verifyPoAnswer([{
    number: "M2068526708", pages: [1], total_ref: mixedRef(68858),
    lines: [{
      lots: ["012"], lots_text: "Lot: 012", amount_ref: mixedRef(68858),
      description: "Lots 12 - 17. Man Door frame changed from 8/0 to 6/8 in height.",
    }],
  }], mixed);
  assertEquals(order.lines[0].lots, ["012"]);
  assertEquals(order.warnings, [
    "The order is issued for Lot 12, but its Scope of Work names Lots 12–17: check which Lots it covers.",
  ]);
});

Deno.test("the Lots a scope names: only numbers after the word Lot", () => {
  assertEquals([...lotsNamedInScope("FOR ALL LOTS. (Lots 3, 4, 8, 9 & 14) based on sequence sheet dated 8/25/26")].sort(), [
    "14", "3", "4", "8", "9",
  ]);
  assertEquals([...lotsNamedInScope("replace lot 7 man door deadbolt, frame changed from 8/0 to 6/8")], ["7"]);
  assertEquals([...lotsNamedInScope("Lots 1-3; 29-30 Install Base shoe")].sort(), ["1", "2", "29", "3", "30"]);
  assertEquals(lotsNamedInScope("Plan 1 - 5-Stack at primary closet, 4 units").size, 0);
});

Deno.test("Pulte prints Lot 45 as 04500: it counts as printed", () => {
  const [order] = verifyPoAnswer([{
    number: "15411504", pages: [2], total_ref: mixedRef(19000),
    lines: [{ lots: ["45"], lots_text: "04500 - 108 Sorrel Court", amount_ref: mixedRef(19000) }],
  }], mixed);
  assertEquals([order.lines[0].lotsChecked, order.warnings], [true, []]);
});

Deno.test("a Lot of only zeros is no Lot; the place is kept when it is printed", () => {
  const [order] = verifyPoAnswer([{
    number: "9012-C-000854", pages: [3],
    lines: [
      { lots: ["0000"], place: "San Juan Design Center", amount_ref: mixedRef(196387) },
      { lots: [], place: "Sales Office", amount_ref: mixedRef(196387) },
    ],
  }], mixed);
  assertEquals(order.lines.map((line) => [line.lots, line.place]), [
    [[], "San Juan Design Center"],
    [[], null],
  ]);
});

Deno.test("an amount reference in brackets, or the printed amount itself, is still taken from the PDF", () => {
  const [order] = verifyPoAnswer([{
    number: "15411504", pages: [2], total_ref: "[#2]",
    lines: [
      { lots: ["45"], lots_text: "04500 - 108 Sorrel Court", amount_ref: "$190.00" },
      // Printed, but on another page of the PDF: not this order's.
      { lots: ["45"], lots_text: "04500 - 108 Sorrel Court", amount_ref: "688.58" },
      { lots: ["45"], lots_text: "04500 - 108 Sorrel Court", amount_ref: "123.45" },
    ],
  }], mixed);
  assertEquals(order.totalCents, 19000);
  assertEquals(order.lines.map((line) => line.amountCents), [19000, null, null]);
  assertEquals(order.warnings.filter((warning) => warning.includes("not an amount printed")).length, 2);
});

Deno.test("the Lots a scope names are compared with every Lot of the order, once, wherever the scope is written", () => {
  // The scope is on the order and the line only has its cost code.
  const [single] = verifyPoAnswer([{
    number: "M2068526708", pages: [1], total_ref: mixedRef(68858),
    description: "Lots 12 - 17. Man Door frame changed from 8/0 to 6/8 in height.",
    lines: [{ lots: ["012"], lots_text: "Lot: 012", amount_ref: mixedRef(68858), description: "40-240 Finish Carpentry-Exterior Frames" }],
  }], mixed);
  assertEquals(single.warnings, [
    "The order is issued for Lot 12, but its Scope of Work names Lots 12–17: check which Lots it covers.",
  ]);

  // Every Lot the scope names has its own line: nothing to say.
  const [covered] = verifyPoAnswer([{
    number: "M2068526708", pages: [1], description: "Lots 12 - 13. Man Door frame changed.",
    lines: [
      { lots: ["12"], lots_text: "Lots 12 - 17", amount_ref: mixedRef(68858) },
      { lots: ["13"], lots_text: "Lots 12 - 17", amount_ref: mixedRef(68858) },
    ],
  }], mixed);
  assertEquals(covered.warnings.filter((warning) => warning.includes("Scope of Work names")), []);
});

Deno.test("a Lot printed as L27 is Lot 27, and a copied amount reference is not part of a text", () => {
  const doc = buildPoDocument([page(1, [
    "Contract No.: 62989 OP - 000",
    "32066 Frame Walk Change - Dbl french door L27 Extra No 01 $237.51",
  ])]);
  const [order] = verifyPoAnswer([{
    number: "62989 OP - 000", pages: [1], total_ref: "#1",
    lines: [{
      lots: ["27"], lots_text: "L27", amount_ref: "#1",
      description: "Frame Walk Change - Dbl french door L27 Extra No 01 $237.51 [#1]",
    }],
  }], doc);
  assertEquals([order.lines[0].lotsChecked, order.warnings], [true, []]);
  assertEquals(order.lines[0].description, "Frame Walk Change - Dbl french door L27 Extra No 01 $237.51");
});

// The Change Order of The Heights (RC Homes): one line of Lots, its amount printed as "20 lots x $495.00".
const heights = buildPoDocument([
  page(1, [
    "CHANGE ORDER: 3",
    "T530 : Plan 2 Frame walk changes - Bath 2 door change to 6/8 & Laundry Pair of french door and shelving.",
    "(Lots 70,67,68,65, 71,73,74,76,62,60,54,56,5759,85,87,89,82,80,70); 20 lots x $495.00",
    "Amount: $9,990.00 OCIP Impact: (-$62.44) Total $9,927.56",
  ]),
]);
const heightsRef = (cents: number) => [...heights.refs.values()].find((ref) => ref.cents === cents)!.ref;
const heightsLots = ["70", "67", "68", "65", "71", "73", "74", "76", "62", "60", "54", "56", "5759", "85", "87", "89", "82", "80"];

Deno.test("a price per Lot printed as '20 lots x $495.00' is kept for the line, and a count that does not match is said", () => {
  const [order] = verifyPoAnswer([{
    number: "3", kind: "CHANGE_ORDER", pages: [1], total_ref: heightsRef(999000), net_total_ref: heightsRef(992756),
    lines: [{
      lots: heightsLots,
      lots_text: "Lots 70,67,68,65, 71,73,74,76,62,60,54,56,5759,85,87,89,82,80,70",
      plan: "Plan 2",
      amount_ref: heightsRef(999000),
    }],
  }], heights);
  assertEquals([order.lines[0].lotAmountCents, order.lines[0].lotsPrinted], [49500, 20]);
  assertEquals(order.warnings, [
    "The PO prints 20 Lots x $495.00, which is $9,900.00, but its amount is $9,990.00: check which one is right.",
    "The PO prints 20 Lots x $495.00, but 18 Lots were read from it: check the Lots.",
    "Lot 70 is printed twice in the Lots of the PO.",
    "Lot 5759 may be Lots 57 and 59 printed without a comma: check it.",
  ]);
});

Deno.test("with several lines of Lots, a price per Lot goes only to the line it multiplies out to", () => {
  const doc = buildPoDocument([page(1, [
    "Purchase Order # 777 Lots 1, 2 $990.00 Lots 3, 4, 5 $1,600.00 (2 lots x $495.00)",
  ])]);
  const ref = (cents: number) => [...doc.refs.values()].find((item) => item.cents === cents)!.ref;
  const [order] = verifyPoAnswer([{
    number: "777", kind: "PURCHASE_ORDER", pages: [1],
    lines: [
      { lots: ["1", "2"], lots_text: "Lots 1, 2", amount_ref: ref(99000) },
      { lots: ["3", "4", "5"], lots_text: "Lots 3, 4, 5", amount_ref: ref(160000) },
    ],
  }], doc);
  assertEquals(order.lines.map((line) => [line.lotAmountCents, line.lotsPrinted]), [[49500, 2], [null, null]]);
  assertEquals(order.warnings, []);
});

Deno.test("with several lines of Lots, a price per Lot that fits none of them is not used", () => {
  const doc = buildPoDocument([page(1, [
    "Purchase Order # 778 Lots 1, 2 $990.00 Lots 3, 4, 5 $1,600.00 (4 lots x $495.00)",
  ])]);
  const ref = (cents: number) => [...doc.refs.values()].find((item) => item.cents === cents)!.ref;
  const [order] = verifyPoAnswer([{
    number: "778", kind: "PURCHASE_ORDER", pages: [1],
    lines: [
      { lots: ["1", "2"], lots_text: "Lots 1, 2", amount_ref: ref(99000) },
      { lots: ["3", "4", "5"], lots_text: "Lots 3, 4, 5", amount_ref: ref(160000) },
    ],
  }], doc);
  assertEquals(order.lines.map((line) => line.lotAmountCents), [null, null]);
});

Deno.test("a line with only the order total takes the price per Lot when it multiplies out to it", () => {
  const [order] = verifyPoAnswer([{
    number: "3", kind: "CHANGE_ORDER", pages: [1], total_ref: heightsRef(999000),
    lines: [{ lots: heightsLots, lots_text: null, amount_ref: null }],
  }], heights);
  assertEquals([order.lines[0].lotAmountCents, order.lines[0].lotsPrinted], [49500, 20]);
});

Deno.test("prices per Lot, Lots printed twice and Lots printed together", () => {
  assertEquals(lotPricesInText("20 lots x $495.00; 3 Homes @ 1,250.00 each; 2 lots x 6/8 door"), [
    { count: 20, cents: 49500 },
    { count: 3, cents: 125000 },
  ]);
  assertEquals(lotsPrintedTwice("Lots 70, 67, 80, 70"), ["70"]);
  assertEquals(lotsPrintedTwice("Lots 12 - 17"), []);
  assertEquals(lotsPrintedTogether(["54", "56", "5759", "85"]), [{ lot: "5759", parts: ["57", "59"] }]);
  // A Lot of four digits among Lots of four digits, or whose halves are not between the others, is left alone.
  assertEquals(lotsPrintedTogether(["1001", "1002", "1003"]), []);
  assertEquals(lotsPrintedTogether(["12", "14", "9095"]), []);
});

// --- AI usage --------------------------------------------------------------------------------

const sseWithUsage = (pieces: string[], usage: Record<string, unknown>) =>
  new Response(
    [
      ...pieces.map((piece) => `data: ${JSON.stringify({ choices: [{ delta: { content: piece }, finish_reason: null }] })}\n\n`),
      `data: ${JSON.stringify({ choices: [{ delta: { content: "" }, finish_reason: "stop" }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [], usage })}\n\n`,
      "data: [DONE]\n\n",
    ].join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

Deno.test("Gemini is asked for its usage, and every attempt is counted with the tokens it reported", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const events: AiUsageEvent[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    if (url.includes("googleapis")) {
      // Gemini thinks, then writes something that cannot be used: its tokens are still counted.
      return Promise.resolve(sseWithUsage(["not json"], { prompt_tokens: 900, completion_tokens: 10, total_tokens: 1500 }));
    }
    return Promise.resolve(sseWithUsage([answer()], { prompt_tokens: 950, completion_tokens: 60, total_tokens: 1010 }));
  }) as typeof fetch;
  const result = await readOrdersWithAi(document, {
    apiKey: "mistral",
    gemini: { apiKey: "gemini" },
    fetcher,
    onUsage: (event) => void events.push(event),
  });
  assertEquals(result.provider, "mistral");
  assertEquals(bodies[0].stream_options, { include_usage: true });
  assertEquals(bodies[1].stream_options, undefined);
  assertEquals(
    events.map((event) => [event.provider, event.model, event.promptTokens, event.reasoningTokens, event.totalTokens, event.succeeded]),
    [
      ["gemini", "gemini-pro-latest", 900, 590, 1500, false],
      ["mistral", "mistral-large-latest", 950, null, 1010, true],
    ],
  );
});

Deno.test("a refused call is counted with no tokens", async () => {
  const events: AiUsageEvent[] = [];
  const fetcher = (() => Promise.resolve(new Response(JSON.stringify({ message: "Invalid model" }), { status: 400 }))) as typeof fetch;
  await assertRejects(() => readOrdersWithAi(document, { apiKey: "test", fetcher, onUsage: (event) => void events.push(event) }));
  assertEquals(events.map((event) => [event.provider, event.totalTokens, event.succeeded]), [["mistral", null, false]]);
});

Deno.test("OCR counts the pages Mistral processed", async () => {
  const events: AiUsageEvent[] = [];
  const fetcher = (() =>
    Promise.resolve(new Response(JSON.stringify({
      pages: [{ index: 0, markdown: "Order" }],
      usage_info: { pages_processed: 3 },
    })))) as typeof fetch;
  const pages = await readWithOcr(new Uint8Array([37, 80, 68, 70]), {
    apiKey: "key",
    fetcher,
    onUsage: (event) => void events.push(event),
  });
  assertEquals(pages, [{ index: 0, markdown: "Order" }]);
  assertEquals(events.map((event) => [event.kind, event.model, event.pages, event.succeeded]), [["ocr", "mistral-ocr-latest", 3, true]]);
});
