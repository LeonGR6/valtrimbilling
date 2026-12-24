import { groupRows } from "./paymentScheduleTypes.ts";
import { answerText, collapseLetterSpacing, providerErrorDetail } from "./paymentScheduleAi.ts";
import type { ReleasePdfContent } from "./releasePdf.ts";
import { chatEvent, ocrEvent, ocrPagesOf, report, type TokenUsage, tokenUsageOf, type UsageSink } from "./aiUsage.ts";

// Reading the builders' Purchase Orders of the Extras / Change Orders.
//
// A PDF can hold several orders (a Purchase Order, a Change Order, a customer service Work Order, a Field
// PO, an Olson Contract), each of them over one or more pages, for one Lot or many. The text of the PDF is
// read (pages without text, a scan, are read with OCR) and an AI model (Gemini, or Mistral as backup) says where each order is and what
// it says. The model never writes an amount: every amount printed in the PDF is tagged with a reference
// ([#12]) and the model answers with those. Every number it gives (the order number, the Lots) is checked
// against the printed text, and what cannot be checked is dropped or flagged before anyone sees it.
//
// Nothing from a document is logged here.

export const AI_ENDPOINT = "https://api.mistral.ai/v1/chat/completions";
// Gemini reads first, through its OpenAI-compatible endpoint (GEMINI_API_KEY); Mistral is the backup.
export const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
export const GEMINI_DEFAULT_MODEL = "gemini-pro-latest";
// Gemini thinks before it writes: nothing streams in meanwhile, so it gets a longer quiet time.
export const GEMINI_IDLE_MS = 75_000;
// Gemini never takes the whole budget: Mistral must still have time to read when Gemini fails.
export const GEMINI_TIMEOUT_MS = 80_000;
const GEMINI_ANSWER_TOKENS = 32_000;
export const OCR_ENDPOINT = "https://api.mistral.ai/v1/ocr";
export const AI_DEFAULT_MODEL = "mistral-large-latest";
// Asked once more when the first model stalls or runs away; it answers faster.
export const AI_FALLBACK_MODEL = "mistral-medium-latest";
export const OCR_MODEL = "mistral-ocr-latest";
export const AI_TIMEOUT_MS = 110_000;
// The answer streams in; this long without a new piece means the model stalled.
export const AI_IDLE_MS = 30_000;
// A second try is only worth starting with at least this much time left.
const MIN_RETRY_MS = 30_000;
// In JSON mode a model sometimes writes blanks without end instead of closing the answer.
const MAX_BLANK_RUN = 400;
export const MAX_DOCUMENT_CHARS = 180_000;
const MAX_ANSWER_TOKENS = 16_000;
const MAX_ORDERS = 60;
const MAX_LINES = 500;
const MAX_RANGE = 500;
// A page with less text than this is taken as a scan.
const MIN_PAGE_TEXT = 20;

export const ORDER_KINDS = [
  "PURCHASE_ORDER",
  "CHANGE_ORDER",
  "WORK_ORDER",
  "FIELD_PO",
  "CONTRACT",
  "OTHER",
] as const;
export type OrderKind = (typeof ORDER_KINDS)[number];

export class ChangeOrderPoReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChangeOrderPoReadError";
  }
}

// --- The text of the PDF -------------------------------------------------------------

export interface PoPage {
  page: number;
  lines: string[];
  source: "text" | "ocr";
}

/** Each page as lines of text, left to right and top to bottom. */
export function pagesFromPdf(content: ReleasePdfContent): PoPage[] {
  const pages: PoPage[] = content.pageSizes.map((size) => ({ page: size.page, lines: [], source: "text" }));
  for (const page of content.pages) {
    const target = pages.find((candidate) => candidate.page === page.page);
    if (!target) continue;
    target.lines = groupRows(page.runs).map((row) =>
      row.runs.map((run) => collapseLetterSpacing(run.text)).join(" ").replace(/\s+/gu, " ").trim()
    ).filter((line) => line !== "");
  }
  return pages;
}

/** The pages with (almost) no text: scans, which only OCR can read. */
export function pagesWithoutText(pages: PoPage[]) {
  return pages
    .filter((page) => page.lines.join("").replace(/\s/gu, "").length < MIN_PAGE_TEXT)
    .map((page) => page.page);
}

/** Puts the OCR text in the pages that had none. `ocr` is in page order, 0-based `index`. */
export function withOcrText(pages: PoPage[], ocr: Array<{ index: number; markdown: string }>, onlyPages: number[]) {
  const wanted = new Set(onlyPages);
  return pages.map((page) => {
    if (!wanted.has(page.page)) return page;
    const found = ocr.find((candidate) => candidate.index === page.page - 1);
    if (!found) return page;
    const lines = found.markdown
      .split(/\r?\n/u)
      .map((line) => line.replace(/^#+\s*/u, "").replace(/\*\*/gu, "").replace(/\s+/gu, " ").trim())
      .filter((line) => line !== "" && !/^[|:\-\s]+$/u.test(line));
    return { page: page.page, lines, source: "ocr" as const };
  });
}

// --- What the model reads --------------------------------------------------------------

export interface AmountRef {
  ref: string;
  cents: number;
  page: number;
}

export interface PoDocument {
  text: string;
  refs: Map<string, AmountRef>;
  pageCount: number;
  // Letters and digits only, upper case, per page: to check that a number is printed.
  compact: Map<number, string>;
  // Every number token per page with its leading zeros dropped ("0051" -> "51"), for Lots.
  numbers: Map<number, Set<string>>;
  // The text of each page as printed, on one line: to find a price per Lot ("20 lots x $495.00").
  plainText: Map<number, string>;
}

// An amount: two to four decimals, with or without $, thousands separators and a sign or parentheses.
const AMOUNT = /\(?-?\$?\s?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2,4}\)?/gu;

export function compactKey(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9]/gu, "");
}

/** A Lot as compared: upper case, no spaces, no leading zeros before the first digit ("007" -> "7"). */
export function lotKey(value: string) {
  const key = compactKey(value);
  const stripped = key.replace(/^0+(?=\d)/u, "");
  return stripped;
}

/** A token as the Lots it can stand for: itself and, for "L27", "LT27" or "LOT27", the number alone. */
function lotKeysOf(token: string): string[] {
  const key = lotKey(token);
  const short = /^(?:L|LT|LOT)0*(\d+[A-Z]?)$/u.exec(key);
  return short ? [key, short[1]] : [key];
}

export function amountCents(text: string): number | null {
  const negative = /\(|-/u.test(text);
  const digits = text.replace(/[()$,\s-]/gu, "");
  const value = Number(digits);
  if (!Number.isFinite(value)) return null;
  const cents = Math.round(value * 100);
  return negative ? -cents : cents;
}

/** The text the model reads, with a reference after every printed amount. */
export function buildPoDocument(pages: PoPage[]): PoDocument {
  const refs = new Map<string, AmountRef>();
  const compact = new Map<number, string>();
  const numbers = new Map<number, Set<string>>();
  const plainText = new Map<number, string>();
  const out: string[] = [];

  for (const page of pages) {
    out.push(`=== Page ${page.page}${page.source === "ocr" ? " (scanned, read with OCR)" : ""} ===`);
    const pageNumbers = new Set<string>();
    for (const line of page.lines) {
      for (const token of line.match(/[A-Za-z]*\d[\dA-Za-z]*/gu) ?? []) {
        for (const key of lotKeysOf(token)) pageNumbers.add(key);
      }
      out.push(line.replace(AMOUNT, (match) => {
        const cents = amountCents(match);
        if (cents === null) return match;
        const ref = `#${refs.size + 1}`;
        refs.set(ref, { ref, cents, page: page.page });
        return `${match} [${ref}]`;
      }));
    }
    compact.set(page.page, compactKey(page.lines.join(" ")));
    plainText.set(page.page, page.lines.join(" ").replace(/\s+/gu, " "));
    numbers.set(page.page, pageNumbers);
  }

  const text = out.join("\n");
  if (text.length > MAX_DOCUMENT_CHARS) {
    throw new ChangeOrderPoReadError("This PDF is too long to be read. Split it into smaller PDFs.");
  }
  return { text, refs, pageCount: pages.length, compact, numbers, plainText };
}

// --- The request -------------------------------------------------------------------------

const INSTRUCTIONS = `You read documents a home builder sent to ValTrim Inc., a finish carpentry subcontractor, for extra work:
purchase orders, change orders, customer service work orders, field purchase orders, work agreements, contract
change authorizations. One PDF can hold several separate orders, even several on one page. Pages of terms and
conditions, lien releases, signature pages or a certificate of completion that belong to an order are part of
that order, not a new order.

Every amount printed in the document is followed by a reference like [#12]. You NEVER write an amount: you
answer with the reference of the printed amount. Copy every other value exactly as printed.

Answer with JSON only, in this shape:
{"orders":[{
  "number": "the identifier the builder pays this order by: the Purchase Order #, Change Order #, Work order #, Builder's Order Number, Contract No.",
  "number_label": "the label printed next to it, e.g. Purchase Order #",
  "kind": "PURCHASE_ORDER | CHANGE_ORDER | WORK_ORDER | FIELD_PO | CONTRACT | OTHER",
  "pages": [1, 2],
  "date": "YYYY-MM-DD issue or order date, or null",
  "builder": "the builder or company that issued it, as printed",
  "project": "the project the order is for (Project, Project Name, Job, Subdivision, Sub-division, Community Name), as printed",
  "community": "any other name of the community or subdivision the order prints (in its notes, its description, next to its Lot), as printed, when it is not already in project; never a street address; else null",
  "requested_by": "the person at the builder who asked for or issued the work (Requestor, Your contact, Contact, Contact Name, Issuer, Order By), as printed; never someone of ValTrim; null when none is printed",
  "description": "the scope of work, short, as printed",
  "total_ref": "#n of the total of this order, or null",
  "net_total_ref": "#n of the amount after an OCIP or other deduction when one is printed, else null",
  "other_numbers": [{"label": "FPO Request", "value": "2079438"}],
  "lines": [{
    "lots": ["12", "13"],
    "lots_text": "the exact printed text the Lots were read from, e.g. Lots 12 - 17",
    "phase": "as printed or null",
    "building": "as printed or null",
    "plan": "as printed or null",
    "place": "where the work is when it is not on a Lot (Sales Office, Restroom, Design Center, Rec Center), as printed, else null",
    "description": "as printed or null",
    "amount_ref": "#n of the amount of this line, or null"
  }]
}]}

Rules:
- One entry in "orders" per distinct order. Two orders never share a number unless the document prints them as separate orders.
- On a Field Purchase Order the number is the "Purchase Order #", not the "FPO Request" (put that in other_numbers).
- "lines": one line per Lot (or per group of Lots that share one printed amount) with the amount printed for it.
  When the order prints no amount per Lot, give one line with all its Lots and the order total as amount_ref.
  When no Lot is printed (a sales office, a design center), give one line with "lots": [] and its "place".
- The Lots of a line are the Lot the order is issued for (its Lot, Unit or Lot / Block field, or the Lot column of
  its price table). Lots named only inside the scope of work ("for Lots 12 - 17") stay in the description; they are
  the Lots of the line only when the order has no Lot of its own.
- Lots are written without words: "Lot: 012" -> "012"; "Lots 12 - 17" -> "12","13","14","15","16","17".
  A Lot with letters is copied as printed ("H0051", "20adu"). A Lot of only zeros ("0000") means no Lot: "lots": [].
- KB Home prints the community, a number and the Lot together: "Astaire at Starlite/83399/026" is Lot "026",
  "Rancho Madrina 425921/32247/66" is Lot "66"; "Lot / Block 1 / 32247" is Lot "1".
- Pulte prints the Lot as five digits ending in 00 before the address: "04500 - 108 Sorrel Court" is Lot "45".
- The amount of a line is its extended or line total, never a quantity, a unit price or a percentage.
- A total that prints the sales tax and then the amount ("Grand total 0.00 [#5] 438.03 [#6]") is the last one (#6).
- The description of a line is the work to do as the builder wrote it for that line: its "Scope of Work",
  "Description", repair note or notes. A cost code, an activity, a trade or an account category
  ("40-240 Finish Carpentry-Exterior Frames", "Interior Trim - Material") is not a description: when a line
  has nothing else, give it the scope of work of the order.
- An amount reference is written exactly as "#12": no brackets, never the amount itself.
- Ignore amounts of earlier change orders, original contract sums, unit costs and quantities: only this order's line amounts and total.
- Use null when something is not printed. Do not guess.`;

export function buildPoRequest(document: PoDocument, model: string, provider: AiProvider = "mistral") {
  return {
    model,
    temperature: 0,
    max_tokens: provider === "gemini" ? GEMINI_ANSWER_TOKENS : MAX_ANSWER_TOKENS,
    ...(provider === "gemini" ? { reasoning_effort: "low", stream_options: { include_usage: true } } : {}),
    stream: true,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: INSTRUCTIONS },
      { role: "user", content: `The document:\n\n${document.text}` },
    ],
  };
}

// --- The answer ------------------------------------------------------------------------------

export interface ReadPoLine {
  lots: string[];
  lotsText: string | null;
  lotsChecked: boolean;
  phase: string | null;
  building: string | null;
  plan: string | null;
  // Where the work is when it is not on a Lot ("Sales Office"), as printed.
  place: string | null;
  description: string | null;
  amountCents: number | null;
  // When the order prints a price per Lot for this line ("20 lots x $495.00", and 20 x $495.00 is the
  // amount of the line): that price, and how many Lots it prints. Else null.
  lotAmountCents: number | null;
  lotsPrinted: number | null;
}

export interface ReadPo {
  position: number;
  number: string | null;
  numberLabel: string | null;
  kind: OrderKind;
  pages: number[];
  date: string | null;
  builder: string | null;
  project: string | null;
  // Another name of the community the order prints, and who at the builder asked for it: both as printed.
  community: string | null;
  requestedBy: string | null;
  description: string | null;
  totalCents: number | null;
  netTotalCents: number | null;
  otherNumbers: Array<{ label: string; value: string }>;
  lines: ReadPoLine[];
  warnings: string[];
}

const text = (value: unknown, max: number) => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const result = String(value).replace(/\s+/gu, " ").trim().slice(0, max);
  return result === "" || result.toLowerCase() === "null" ? null : result;
};

/** A text the model copied, without the amount references it may have copied along ("$498.29 [#3]"). */
const plain = (value: unknown, max: number) =>
  text(typeof value === "string" ? value.replace(/\s*\[#\d+\]/gu, "") : value, max);

const list = (value: unknown) => (Array.isArray(value) ? value : []);

const money = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The JSON the model answered. */
export function parsePoAnswer(content: string): unknown[] {
  let payload: unknown;
  try {
    payload = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/gu, ""));
  } catch {
    throw new ChangeOrderPoReadError("The AI answer could not be read. Try again.");
  }
  const orders = (payload as { orders?: unknown })?.orders;
  if (!Array.isArray(orders)) throw new ChangeOrderPoReadError("The AI answer had no orders. Try again.");
  return orders.slice(0, MAX_ORDERS);
}

/** Every Lot a printed text names, ranges included: "Lots 12 - 17, 20" -> 12..17, 20. */
export function lotsInText(value: string): Set<string> {
  const found = new Set<string>();
  const ranges = /(\d+)\s*(?:-|–|—|to|thru|through)\s*(\d+)/giu;
  for (const match of value.matchAll(ranges)) {
    const from = Number(match[1]);
    const to = Number(match[2]);
    if (to >= from && to - from <= MAX_RANGE) {
      for (let lot = from; lot <= to; lot += 1) found.add(String(lot));
    }
  }
  for (const token of value.match(/[A-Za-z]*\d[\dA-Za-z]*/gu) ?? []) {
    for (const key of lotKeysOf(token)) found.add(key);
  }
  return found;
}

/**
 * The Lots a scope of work names in words: "Lots 12 - 17", "(Lots 3, 4, 8 & 9)", "lot 7". Only numbers
 * that follow the word Lot count, so a door size or a plan number in the same text is not taken for one.
 */
export function lotsNamedInScope(value: string): Set<string> {
  const found = new Set<string>();
  const phrases = /\blots?\b\s*[:#]?\s*((?:\d+[A-Za-z]?\s*(?:,|;|&|and|-|–|—|to|thru|through)?\s*)+)/giu;
  for (const match of value.matchAll(phrases)) {
    for (const lot of lotsInText(match[1])) found.add(lot);
  }
  return found;
}

export interface LotPrice {
  count: number;
  cents: number;
}

// "20 lots x $495.00", "20 Lots @ $495", "12 homes × 1,250.00": a count of Lots times a price for each one.
// The price has cents or a dollar sign, so a door size ("2 lots x 6/8") is not taken for one.
const LOT_PRICE =
  /\b(\d{1,4})\s*(?:lots?|homes?|houses?|units?)\s*(?:x|×|@|at)\s*(\$\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?|(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2})(?:\s*(?:each|ea\.?|per\s+lot))?/giu;

/** Every price per Lot a printed text gives ("20 lots x $495.00" -> 20 Lots at 49500 cents). */
export function lotPricesInText(value: string): LotPrice[] {
  const found: LotPrice[] = [];
  for (const match of value.matchAll(LOT_PRICE)) {
    const count = Number(match[1]);
    const cents = amountCents(match[2]);
    if (count > 0 && cents !== null && cents > 0) found.push({ count, cents });
  }
  return found;
}

/** The Lots a printed list names more than once ("Lots 70, 67, … 80, 70" -> 70). Ranges are not expanded. */
export function lotsPrintedTwice(value: string): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const token of value.match(/\d+[A-Za-z]?/gu) ?? []) {
    const key = lotKey(token);
    if (seen.has(key)) twice.add(key);
    seen.add(key);
  }
  return [...twice];
}

/**
 * A Lot that looks like two Lots of the same line printed without a comma ("54, 56, 5759, 85" -> 57 and 59):
 * its digits split in two halves as long as the other Lots, both within the Lots of the line and not in it.
 */
export function lotsPrintedTogether(lots: string[]): Array<{ lot: string; parts: [string, string] }> {
  const numeric = lots.filter((lot) => /^\d+$/u.test(lot)).map((lot) => lot.replace(/^0+(?=\d)/u, ""));
  const found: Array<{ lot: string; parts: [string, string] }> = [];
  for (const lot of numeric) {
    const others = numeric.filter((other) => other !== lot);
    if (others.length < 2 || lot.length < 4 || lot.length % 2 !== 0) continue;
    const half = lot.length / 2;
    if (!others.every((other) => other.length === half)) continue;
    const parts: [string, string] = [lot.slice(0, half), lot.slice(half)];
    const values = others.map(Number);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const fits = parts.every((part) =>
      !/^0/u.test(part) && Number(part) >= low && Number(part) <= high && !others.includes(part)
    );
    if (fits) found.push({ lot, parts });
  }
  return found;
}

/** Lots in short, in order: "12–17, 20". */
function shortLots(lots: string[]) {
  const numeric = lots.filter((lot) => /^\d+$/u.test(lot)).map(Number).sort((left, right) => left - right);
  const other = lots.filter((lot) => !/^\d+$/u.test(lot)).sort();
  const parts: string[] = [];
  for (let index = 0; index < numeric.length; index += 1) {
    let end = index;
    while (end + 1 < numeric.length && numeric[end + 1] === numeric[end] + 1) end += 1;
    if (end - index >= 2) parts.push(`${numeric[index]}–${numeric[end]}`);
    else for (let at = index; at <= end; at += 1) parts.push(String(numeric[at]));
    index = end;
  }
  return [...parts, ...other].join(", ");
}

/**
 * The orders as they can be trusted: every amount comes from the PDF, a number or a name that is not
 * printed is dropped, and every Lot that cannot be found printed is flagged.
 */
export function verifyPoAnswer(orders: unknown[], document: PoDocument): ReadPo[] {
  return foldSupportPages(verifyOrders(orders, document));
}

/**
 * A page with no order number of its own (the Change Order Request behind a Purchase Order, a cost
 * breakdown) is support of a numbered order, not an order: it joins that order's pages. It joins the
 * numbered order with the same total, or, when it shows no amount, the only numbered order of the PDF.
 * One that matches no order, or several, stays apart with its warning.
 */
export function foldSupportPages(orders: ReadPo[]): ReadPo[] {
  const numbered = orders.filter((order) => order.number !== null);
  if (numbered.length === 0) return orders;
  const folded = new Set<ReadPo>();
  const extraPages = new Map<ReadPo, number[]>();
  for (const order of orders) {
    if (order.number !== null) continue;
    const hasAmount = order.totalCents !== null || order.lines.some((line) => line.amountCents !== null);
    const targets = order.totalCents !== null
      ? numbered.filter((candidate) => candidate.totalCents === order.totalCents)
      : hasAmount
      ? []
      : numbered.length === 1
      ? numbered
      : [];
    if (targets.length !== 1) continue;
    folded.add(order);
    extraPages.set(targets[0], [...(extraPages.get(targets[0]) ?? []), ...order.pages]);
  }
  if (folded.size === 0) return orders;
  return orders
    .filter((order) => !folded.has(order))
    .map((order, index) => ({
      ...order,
      position: index + 1,
      pages: [...new Set([...order.pages, ...(extraPages.get(order) ?? [])])].sort((left, right) => left - right),
    }));
}

function verifyOrders(orders: unknown[], document: PoDocument): ReadPo[] {
  const allPages = Array.from({ length: document.pageCount }, (_, index) => index + 1);
  return orders.map((raw, index) => {
    const order = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const warnings: string[] = [];
    let pages = [...new Set(list(order.pages).map(Number))]
      .filter((page) => Number.isInteger(page) && page >= 1 && page <= document.pageCount)
      .sort((left, right) => left - right);
    if (pages.length === 0) pages = allPages;
    const printed = pages.map((page) => document.compact.get(page) ?? "").join(" ");
    const isPrinted = (value: string) => compactKey(value) !== "" && printed.includes(compactKey(value));
    const pageNumbers = new Set(pages.flatMap((page) => [...(document.numbers.get(page) ?? [])]));

    const amount = (ref: unknown, what: string) => {
      const key = text(ref, 24);
      if (key === null) return null;
      // "#12", "[#12]" and "12" are the same reference.
      const reference = /^\[?\s*#?\s*(\d+)\s*\]?$/u.exec(key);
      let found = reference ? document.refs.get(`#${reference[1]}`) : undefined;
      if (!found && /\d\.\d{2}/u.test(key)) {
        // The model wrote the amount itself instead of its reference: it counts only when that very
        // amount is printed on the pages of the order, so the number still comes from the PDF.
        const cents = amountCents(key);
        found = [...document.refs.values()].find((printed) => printed.cents === cents && pages.includes(printed.page));
      }
      if (!found) {
        warnings.push(`The ${what} the AI gave is not an amount printed in the PDF; it was left out.`);
        return null;
      }
      return found.cents;
    };

    let number = text(order.number, 80);
    if (number !== null && !isPrinted(number)) {
      warnings.push(`The order number "${number}" is not printed on its pages; it was left out.`);
      number = null;
    }
    if (number === null) warnings.push("No order number was found.");

    const otherNumbers = list(order.other_numbers)
      .map((item) => {
        const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
        return { label: text(entry.label, 60) ?? "Number", value: text(entry.value, 80) ?? "" };
      })
      .filter((entry) => entry.value !== "" && isPrinted(entry.value))
      .slice(0, 10);

    const kindText = text(order.kind, 20)?.toUpperCase() ?? "";
    const kind = (ORDER_KINDS as readonly string[]).includes(kindText) ? kindText as OrderKind : "OTHER";
    const dateText = text(order.date, 10);
    const date = dateText && /^\d{4}-\d{2}-\d{2}$/u.test(dateText) && !Number.isNaN(Date.parse(dateText))
      ? dateText
      : null;

    // A name is kept only as it is printed on the order's pages: the model does not get to make one up.
    const printedText = (value: unknown, max: number) => {
      const found = plain(value, max);
      return found !== null && isPrinted(found) ? found : null;
    };
    const orderDescription = plain(order.description, 2000);

    const lines: ReadPoLine[] = list(order.lines).slice(0, MAX_LINES).map((item) => {
      const line = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const lots = [...new Set(
        list(line.lots).map((lot) => text(lot, 40))
          // A Lot of only zeros ("0000") is how some builders print "no Lot".
          .filter((lot): lot is string => lot !== null && !/^0+$/u.test(lot)),
      )];
      const lotsText = plain(line.lots_text, 300);
      const named = lotsText !== null && isPrinted(lotsText) ? lotsInText(lotsText) : new Set<string>();
      // Pulte prints Lot 45 as "04500": the Lot followed by two zeros counts as printed.
      const unchecked = lots.filter((lot) =>
        !named.has(lotKey(lot)) && !pageNumbers.has(lotKey(lot)) && !pageNumbers.has(`${lotKey(lot)}00`)
      );
      if (unchecked.length > 0) {
        warnings.push(`Lot${unchecked.length === 1 ? "" : "s"} ${unchecked.join(", ")} could not be found printed in the PDF.`);
      }
      const description = plain(line.description, 1000);
      return {
        lots,
        lotsText,
        lotsChecked: unchecked.length === 0,
        phase: text(line.phase, 40),
        building: text(line.building, 80),
        plan: text(line.plan, 80),
        place: printedText(line.place, 100),
        description,
        amountCents: amount(line.amount_ref, "line amount"),
        lotAmountCents: null,
        lotsPrinted: null,
      };
    });

    // A price per Lot printed on the order ("20 lots x $495.00") is the amount of each Lot of the line it
    // multiplies out to. It is read from the PDF text itself, never from the AI.
    const totalCents = amount(order.total_ref, "total");
    const pagesText = pages.map((page) => document.plainText.get(page) ?? "").join(" ");
    const multiLot = lines.filter((line) => line.lots.length > 1);
    for (const price of lotPricesInText(pagesText)) {
      const product = price.count * price.cents;
      let target = multiLot.filter((line) => line.amountCents === product && line.lotAmountCents === null);
      // The order has one line of Lots: the price is its own, even when the order's arithmetic is off
      // ("20 lots x $495.00", Amount $9,990.00), which is said.
      if (target.length === 0 && multiLot.length === 1 && multiLot[0].lotAmountCents === null) {
        target = multiLot;
        const printedAmount = multiLot[0].amountCents ?? totalCents;
        if (printedAmount !== null && printedAmount !== product) {
          warnings.push(
            `The PO prints ${price.count} Lots x ${money(price.cents)}, which is ${money(product)}, but its amount is ${money(printedAmount)}: check which one is right.`,
          );
        }
      }
      if (target.length !== 1) continue;
      target[0].lotAmountCents = price.cents;
      target[0].lotsPrinted = price.count;
    }

    for (const line of lines) {
      if (line.lotsPrinted !== null && line.lotsPrinted !== line.lots.length) {
        warnings.push(
          `The PO prints ${line.lotsPrinted} Lots x ${money(line.lotAmountCents ?? 0)}, but ${line.lots.length} Lots were read from it: check the Lots.`,
        );
      }
      const printedTwice = line.lotsText !== null && line.lots.length > 1 ? lotsPrintedTwice(line.lotsText) : [];
      if (printedTwice.length > 0) {
        warnings.push(`Lot${printedTwice.length === 1 ? "" : "s"} ${printedTwice.join(", ")} ${printedTwice.length === 1 ? "is" : "are"} printed twice in the Lots of the PO.`);
      }
      for (const { lot, parts } of lotsPrintedTogether(line.lots)) {
        warnings.push(`Lot ${lot} may be Lots ${parts[0]} and ${parts[1]} printed without a comma: check it.`);
      }
    }

    // An order issued for one Lot whose scope names others ("Lot: 012 ... Lots 12 - 17"): someone must
    // say which Lots the Extra / CO covers. The scope is the order's and its lines' descriptions together.
    const orderLots = new Set(lines.flatMap((line) => line.lots.map(lotKey)));
    if (orderLots.size > 0) {
      const scope = [orderDescription, ...lines.map((line) => line.description)].filter(Boolean).join(" | ");
      const others = [...lotsNamedInScope(scope)].filter((lot) => !orderLots.has(lot));
      if (others.length > 0) {
        const all = shortLots([...new Set([...orderLots, ...others])]);
        warnings.push(
          `The order is issued for Lot${orderLots.size === 1 ? "" : "s"} ${shortLots([...orderLots])}, but its Scope of Work names Lots ${all}: check which Lots it covers.`,
        );
      }
    }

    const netTotalCents = amount(order.net_total_ref, "net total");
    const lineAmounts = lines.map((line) => line.amountCents).filter((cents): cents is number => cents !== null);
    if (totalCents !== null && lineAmounts.length > 1) {
      const sum = lineAmounts.reduce((total, cents) => total + cents, 0);
      if (sum !== totalCents) {
        warnings.push(`The lines add up to ${money(sum)} but the total printed is ${money(totalCents)}.`);
      }
    }
    if (totalCents === null && lineAmounts.length === 0) warnings.push("No amount was found.");

    // Who asked for it is someone of the builder, never ValTrim (the PDF prints both).
    const requestedBy = printedText(order.requested_by, 100);

    return {
      position: index + 1,
      number,
      numberLabel: text(order.number_label, 60),
      kind,
      pages,
      date,
      builder: plain(order.builder, 200),
      project: plain(order.project, 200),
      community: printedText(order.community, 200),
      requestedBy: requestedBy !== null && !/val\s*trim/iu.test(requestedBy) ? requestedBy : null,
      description: orderDescription,
      totalCents,
      netTotalCents,
      otherNumbers,
      lines,
      warnings,
    };
  });
}

// --- The calls ---------------------------------------------------------------------------------

async function callMistral(url: string, apiKey: string, body: unknown, fetcher: typeof fetch, what: string) {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch {
    throw new ChangeOrderPoReadError(`The ${what} did not answer in time. Try again in a moment.`);
  }
  if (!response.ok) {
    if (response.status === 429) throw new ChangeOrderPoReadError(`The ${what} is busy. Try again in a minute.`);
    const detail = providerErrorDetail(await response.json().catch(() => null));
    throw new ChangeOrderPoReadError(
      `The ${what} could not read this PDF (error ${response.status}${detail ? `: ${detail}` : ""}).`,
    );
  }
  return await response.json().catch(() => null);
}

/** The text of every page of a scanned PDF, read with Mistral OCR. */
export async function readWithOcr(
  bytes: Uint8Array,
  options: { apiKey: string; fetcher?: typeof fetch; onUsage?: UsageSink },
): Promise<Array<{ index: number; markdown: string }>> {
  const startedAt = Date.now();
  let payload: { pages?: Array<{ index?: unknown; markdown?: unknown }> } | null = null;
  try {
    payload = await callOcr(bytes, options);
  } finally {
    report(options.onUsage, ocrEvent(OCR_MODEL, startedAt, payload ? ocrPagesOf(payload) : null, payload !== null));
  }
  return (payload?.pages ?? [])
    .filter((page) => typeof page.index === "number" && typeof page.markdown === "string")
    .map((page) => ({ index: page.index as number, markdown: page.markdown as string }));
}

async function callOcr(bytes: Uint8Array, options: { apiKey: string; fetcher?: typeof fetch }) {
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  const payload = await callMistral(OCR_ENDPOINT, options.apiKey, {
    model: OCR_MODEL,
    document: { type: "document_url", document_url: `data:application/pdf;base64,${btoa(binary)}` },
  }, options.fetcher ?? fetch, "OCR") as { pages?: Array<{ index?: unknown; markdown?: unknown }> } | null;
  return payload;
}

/** A try that is worth repeating with another model: it stalled, ran out of time or wrote blanks. */
class AiStalledError extends ChangeOrderPoReadError {}

const STALLED_MESSAGE = "The AI did not answer in time. Try again in a moment.";

/**
 * Asks the model with the answer streamed in, so a model that stops sending (AI_IDLE_MS) or writes
 * blanks without end is cut as soon as it happens instead of at the end of the whole wait.
 */
async function streamAnswer(
  body: unknown,
  options: {
    endpoint: string;
    apiKey: string;
    fetcher: typeof fetch;
    timeoutMs: number;
    idleMs: number;
    onTokens?: (usage: TokenUsage) => void;
  },
): Promise<string> {
  const controller = new AbortController();
  const total = setTimeout(() => controller.abort(), options.timeoutMs);
  let idle = setTimeout(() => controller.abort(), options.idleMs);
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(), options.idleMs);
  };
  try {
    let response: Response;
    try {
      response = await options.fetcher(options.endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      throw new AiStalledError(STALLED_MESSAGE);
    }
    if (!response.ok) {
      if (response.status === 429) throw new ChangeOrderPoReadError("The AI is busy. Try again in a minute.");
      const detail = providerErrorDetail(await response.json().catch(() => null));
      throw new ChangeOrderPoReadError(
        `The AI could not read this PDF (error ${response.status}${detail ? `: ${detail}` : ""}).`,
      );
    }

    // A plain JSON answer (no stream) is read whole.
    if (!(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
      const payload = await response.json().catch(() => null) as
        | { choices?: Array<{ message?: { content?: unknown }; finish_reason?: string }> }
        | null;
      const tokens = tokenUsageOf(payload);
      if (tokens) options.onTokens?.(tokens);
      const choice = payload?.choices?.[0];
      if (choice?.finish_reason === "length") {
        throw new ChangeOrderPoReadError("The AI answer was cut off. Split the PDF into smaller PDFs.");
      }
      const content = answerText(choice?.message?.content);
      if (content === null) throw new ChangeOrderPoReadError("The AI gave no answer. Try again.");
      return content;
    }

    if (!response.body) throw new ChangeOrderPoReadError("The AI gave no answer. Try again.");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    let content = "";
    let blankRun = 0;
    let finish: string | null = null;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        touch();
        buffer += value;
        const events = buffer.split("\n");
        buffer = events.pop() ?? "";
        for (const event of events) {
          const data = event.trim();
          if (!data.startsWith("data:")) continue;
          const raw = data.slice(5).trim();
          if (raw === "[DONE]") continue;
          const chunk = JSON.parse(raw) as {
            choices?: Array<{ delta?: { content?: unknown }; finish_reason?: string | null }>;
          };
          const tokens = tokenUsageOf(chunk);
          if (tokens) options.onTokens?.(tokens);
          const choice = chunk.choices?.[0];
          // Blank pieces count here (answerText drops them), since a run of them is what is watched.
          const delta = choice?.delta?.content;
          const piece = typeof delta === "string" ? delta : answerText(delta) ?? "";
          content += piece;
          blankRun = piece.trim() === "" ? blankRun + piece.length : piece.length - piece.trimEnd().length;
          if (blankRun > MAX_BLANK_RUN) throw new AiStalledError(STALLED_MESSAGE);
          if (choice?.finish_reason) finish = choice.finish_reason;
        }
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      if (error instanceof ChangeOrderPoReadError) throw error;
      throw new AiStalledError(STALLED_MESSAGE);
    }
    if (finish === "length") {
      throw new ChangeOrderPoReadError("The AI answer was cut off. Split the PDF into smaller PDFs.");
    }
    if (content.trim() === "") throw new ChangeOrderPoReadError("The AI gave no answer. Try again.");
    return content;
  } finally {
    clearTimeout(total);
    clearTimeout(idle);
  }
}

export type AiProvider = "gemini" | "mistral";

interface AiAttempt {
  provider: AiProvider;
  model: string;
  endpoint: string;
  apiKey: string;
  maxMs: number;
  idleMs: number;
}

/**
 * The orders of the document, read by the model and checked against the PDF. Gemini reads first when
 * its key is given; if it fails for any reason (an error, a stall, an answer that cannot be used) Mistral
 * reads instead. When the Mistral model stalls, the faster Mistral model is asked once. A try only starts
 * if the time left (until `deadline`) is enough.
 */
export async function readOrdersWithAi(
  document: PoDocument,
  options: {
    apiKey?: string;
    model?: string;
    gemini?: { apiKey?: string; model?: string };
    fetcher?: typeof fetch;
    deadline?: number;
    idleMs?: number;
    now?: () => number;
    onUsage?: UsageSink;
  },
): Promise<{ model: string; provider: AiProvider; orders: ReadPo[] }> {
  const now = options.now ?? Date.now;
  const attempts: AiAttempt[] = [];
  const geminiKey = options.gemini?.apiKey?.trim();
  if (geminiKey) {
    attempts.push({
      provider: "gemini",
      model: options.gemini?.model?.trim() || GEMINI_DEFAULT_MODEL,
      endpoint: GEMINI_ENDPOINT,
      apiKey: geminiKey,
      maxMs: options.apiKey ? GEMINI_TIMEOUT_MS : AI_TIMEOUT_MS,
      idleMs: options.idleMs ?? GEMINI_IDLE_MS,
    });
  }
  const mistralKey = options.apiKey?.trim();
  if (mistralKey) {
    const first = options.model?.trim() || AI_DEFAULT_MODEL;
    for (const model of first === AI_FALLBACK_MODEL ? [first] : [first, AI_FALLBACK_MODEL]) {
      attempts.push({
        provider: "mistral",
        model,
        endpoint: AI_ENDPOINT,
        apiKey: mistralKey,
        maxMs: AI_TIMEOUT_MS,
        idleMs: options.idleMs ?? AI_IDLE_MS,
      });
    }
  }
  if (attempts.length === 0) throw new ChangeOrderPoReadError("Reading Purchase Orders is not set up (the AI key is missing).");

  let lastError: unknown = null;
  for (const [index, attempt] of attempts.entries()) {
    const left = options.deadline === undefined ? attempt.maxMs : options.deadline - now();
    if (index > 0 && left < MIN_RETRY_MS) break;
    const startedAt = Date.now();
    let tokens: TokenUsage | null = null;
    let succeeded = false;
    try {
      const content = await streamAnswer(buildPoRequest(document, attempt.model, attempt.provider), {
        endpoint: attempt.endpoint,
        apiKey: attempt.apiKey,
        fetcher: options.fetcher ?? fetch,
        timeoutMs: Math.max(1_000, Math.min(attempt.maxMs, left)),
        idleMs: attempt.idleMs,
        onTokens: (usage) => void (tokens = usage),
      });
      const result = {
        model: attempt.model,
        provider: attempt.provider,
        orders: verifyPoAnswer(parsePoAnswer(content), document),
      };
      succeeded = true;
      return result;
    } catch (error) {
      // Gemini gives way to Mistral on any failure; a Mistral model only on a stall.
      const giveWay = attempt.provider === "gemini"
        ? error instanceof ChangeOrderPoReadError || error instanceof SyntaxError
        : error instanceof AiStalledError;
      if (!giveWay) throw error;
      lastError = error;
    } finally {
      report(options.onUsage, chatEvent(attempt.provider, attempt.model, startedAt, tokens, succeeded));
    }
  }
  throw lastError;
}
