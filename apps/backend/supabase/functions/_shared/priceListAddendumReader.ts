import { centsToText, moneyToCents, parseMoney } from "./priceListCheck.ts";
import type { Finding, JobFact, PriceList, PriceRow } from "./priceListTypes.ts";

// The "Options Addendum" Tri Pointe sends as a PDF, read by code: one line per Option and Plan with
// its Total, many pages long, followed by pages of notes without prices. The AI cannot return a list
// this long in one answer, and the text of the PDF has every figure in its column.
//
// It is read whole or not at all: a page with amounts that does not fit the layout, or a line whose
// columns do not add up, sends the file to the AI (readAddendum returns null).
//
// Pure: it gets the text of each page with its position (priceListSources.ts, pdfPages).

export interface PdfItem {
  text: string;
  /** Position as the page is seen: x to the right, y down. */
  x: number;
  y: number;
  width: number;
}

export interface PdfPage {
  text: string;
  items: PdfItem[];
}

export interface Addendum {
  file: string;
  /** "CPF Trim Carpentry - Draw 3", and its number "582030". */
  costName: string;
  costCode: string;
  /** When the builder printed it, as text to compare: "2026-12-16 13:47". */
  printed: string;
  list: PriceList;
  facts: JobFact[];
}

export const ADDENDUM_READER = "Options Addendum";

// Lines are about 21 points apart; a cell written in two lines is 7 points above and below its row.
const SAME_LINE = 3;
const SAME_ROW = 9;
const PLAN = /^(\d{1,4}[A-Z]?|\+)$/i;
const AMOUNT = /^(\(Included\)\s*)?(\(?-?\s*\$?\s*[\d,]+\.\d{2}\)?)$/i;
const ANY_AMOUNT = /\$\s*[\d,]*\d\.\d{2}/;

const center = (item: PdfItem) => item.x + item.width / 2;

interface Columns {
  y: number;
  plan: number;
  elevation: number;
  category: number;
  type: number;
  cost: number;
  credit: number;
  total: number;
}

function columnsOf(page: PdfPage): Columns | null {
  const total = page.items.find((item) => /^total$/i.test(item.text));
  if (!total) return null;
  const header = page.items.filter((item) => Math.abs(item.y - total.y) <= 16);
  const at = (pattern: RegExp) => header.find((item) => pattern.test(item.text));
  const plan = at(/^plan$/i);
  const elevation = at(/^elevatio/i);
  const category = at(/^category$/i);
  const type = at(/^type$/i);
  const cost = at(/^cost$/i);
  const credit = at(/^credit$/i);
  if (!plan || !elevation || !category || !type || !cost || !credit) return null;
  return {
    y: total.y,
    plan: plan.x,
    elevation: elevation.x,
    category: center(category),
    type: center(type),
    cost: cost.x,
    credit: credit.x,
    total: total.x,
  };
}

const join = (items: PdfItem[]) =>
  [...items].sort((a, b) => (Math.abs(a.y - b.y) > SAME_LINE ? a.y - b.y : a.x - b.x))
    .map((item) => item.text).join(" ").replace(/\s+/g, " ").replace(/ ([,;)])/g, "$1").trim();

interface Line {
  option: string;
  plan: string;
  elevation: string;
  description: string;
  price: string;
}

/** The lines of a page of prices, or null when something on it does not fit the columns. */
function linesOf(page: PdfPage, columns: Columns): Line[] | null {
  const body = page.items.filter((item) => item.y > columns.y + SAME_LINE);
  const anchors = body.filter((item) => PLAN.test(item.text) && Math.abs(item.x - columns.plan) <= 12);
  const totals = body.filter((item) => item.x > columns.credit + 40 && ANY_AMOUNT.test(item.text));
  if (totals.length !== anchors.length) return null;

  const lines: Line[] = [];
  for (const anchor of anchors) {
    // A cell of two lines belongs to the nearest row.
    const cells = body.filter((item) =>
      Math.abs(item.y - anchor.y) <= SAME_ROW &&
      !anchors.some((other) => Math.abs(item.y - other.y) < Math.abs(item.y - anchor.y))
    );
    const option = join(cells.filter((item) => item.x + item.width <= columns.plan && item.x < columns.plan - 12));
    const elevation = join(cells.filter((item) => item.x >= columns.elevation - 6 && item.x < columns.elevation + 30));
    // The category is centered under its title; what is left of it is the description.
    const description = join(cells.filter((item) => item.x >= columns.elevation + 30 && center(item) < columns.category - 45));
    const total = totals.filter((item) => cells.includes(item));
    const match = total.length === 1 ? AMOUNT.exec(total[0].text) : null;
    const price = match ? parseMoney(match[2].replace(/\s+/g, "")).text : null;
    if (!option || /\s/.test(option) || !elevation || !description || price === null) return null;

    // Cost and Credit are printed only on some lists; when they are, they must make the Total.
    const parts = cells
      .filter((item) => item.x >= columns.cost - 40 && item.x <= columns.credit + 40 && /\d/.test(item.text))
      .map((item) => moneyToCents(parseMoney(item.text.replace(/\s+/g, "")).text));
    if (parts.some((part) => part === null)) return null;
    if (parts.length > 0) {
      const sum = parts.reduce<number>((all, part) => all + part!, 0);
      const less = parts.length === 2 ? parts[0]! - Math.abs(parts[1]!) : sum;
      if (![sum, less].includes(moneyToCents(price)!)) return null;
    }
    lines.push({ option, plan: anchor.text, elevation, description, price });
  }
  return lines;
}

/** "0001" + "+" -> "1*" (every elevation), "0001" + "A" -> "1A", "+" + "+" -> "*". */
function planOf(plan: string, elevation: string): string | null {
  const number = plan === "+" ? "" : plan.replace(/^0+(?=\d)/, "").toUpperCase();
  if (elevation === "+") return `${number}*`;
  if (!number || !/^[A-Z]{1,3}$/i.test(elevation)) return null;
  return `${number}${elevation.toUpperCase()}`;
}

function printedAt(text: string): string {
  const match = /\b(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}) ([AP])M\b/.exec(text);
  if (!match) return "";
  const [, month, day, year, hour, minute, half] = match;
  const hours = (Number(hour) % 12) + (half === "P" ? 12 : 0);
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")} ${String(hours).padStart(2, "0")}:${minute}`;
}

/** The value printed after a label of the page's header ("COMMUNITY", ":", "PINE GROVE (1234)"). */
function headerValue(page: PdfPage, label: RegExp): string {
  const title = page.items.find((item) => label.test(item.text));
  if (!title) return "";
  const cells = page.items
    .filter((item) => Math.abs(item.y - title.y) <= SAME_LINE && item.x > title.x + title.width && item.text !== ":")
    .sort((a, b) => a.x - b.x);
  // The title of the page can be on the same line, far to the right.
  const end = cells.findIndex((item, at) => at > 0 && item.x - (cells[at - 1].x + cells[at - 1].width) > 30);
  return join(end < 0 ? cells : cells.slice(0, end));
}

const splitCode = (value: string) => {
  const match = /^(.*?)\s*\(([^()]+)\)$/.exec(value);
  return match ? { name: match[1], code: match[2] } : { name: value, code: "" };
};

export function readAddendum(pages: PdfPage[], fileName: string): Addendum | null {
  if (!pages.some((page) => /\boptions addendum\b/i.test(page.text))) return null;

  const rows: PriceRow[] = [];
  let first: PdfPage | null = null;
  const costs = new Set<string>();
  for (const [index, page] of pages.entries()) {
    const columns = /\boption notes\b/i.test(page.text) ? null : columnsOf(page);
    if (!columns) {
      // Notes, a cover, a signature certificate: no prices there, or this is not the known layout.
      const isNotes = /\boptions addendum\b.*\boption notes\b/i.test(page.text);
      if (!isNotes && (ANY_AMOUNT.test(page.text) || page.text === "")) return null;
      continue;
    }
    const lines = linesOf(page, columns);
    if (!lines) return null;
    first ??= page;
    costs.add(headerValue(page, /^cost code description$/i));
    for (const line of lines) {
      const plan = planOf(line.plan, line.elevation);
      if (plan === null) return null;
      rows.push({
        kind: "option",
        plan,
        option: line.option,
        description: line.description,
        plan_name: "",
        price: line.price,
        hardware_price: null,
        check: "",
        source: `${fileName}, page ${index + 1}`,
        flags: [],
      });
    }
  }
  // One cost code per file is the layout known today.
  if (!first || rows.length === 0 || costs.size !== 1) return null;

  const cost = splitCode([...costs][0]);
  const community = splitCode(headerValue(first, /^community$/i));
  const builder = /^(.+?) - options addendum$/i.exec(first.items.find((item) => /.+ - options addendum$/i.test(item.text))?.text ?? "")?.[1] ?? "";
  const printed = printedAt(first.text);
  const findings: Finding[] = [];
  const said = Number(/\b1 of (\d{1,4})\b/i.exec(pages[0].text)?.[1] ?? 0);
  if (said > pages.length) {
    findings.push({ level: "warning", where: fileName, message: `The document says it has ${said} pages and the file has ${pages.length}: Options may be missing` });
  }
  const note = /Revision Note:\s*([^_]+?)(?=\s*(?:Docusign|$))/i.exec(join(first.items.filter((item) => /^revision note:/i.test(item.text))))?.[1];
  if (note) findings.push({ level: "info", where: fileName, message: `Revision note: ${note}` });

  const source = `${fileName}, page 1`;
  const unknown = "Not in the documents";
  const facts = ([
    ["builder", builder],
    ["community", community.name],
    ["project_number", community.code],
  ] as const).filter(([, value]) => value).map(([key, value]): JobFact => ({ key, value, source, by: "code", printed: true }));
  return {
    file: fileName,
    costName: cost.name,
    costCode: cost.code || cost.name,
    printed,
    facts,
    list: {
      job: "",
      files: [{ name: fileName, type: `options addendum (${cost.name || "no cost code"})`, date: printed, used_for: "Option prices" }],
      rows,
      removed: [],
      billing_terms: { retention: unknown, wrap: unknown, draws: unknown, cutoff: unknown, payment_terms: unknown, documents: unknown },
      findings,
      questions: [],
    },
  };
}

/**
 * Several addenda of one Job as one list. Two prints of the same cost code: only the newest counts.
 * Different cost codes (trim and hardware): the amounts of the same Option and Plan are added.
 */
export function mergeAddenda(addenda: Addendum[]): PriceList | null {
  if (addenda.length === 0) return null;
  const newest = new Map<string, Addendum>();
  const findings: Finding[] = [];
  for (const addendum of addenda) {
    const other = newest.get(addendum.costCode);
    if (!other) {
      newest.set(addendum.costCode, addendum);
      continue;
    }
    const [used, old] = addendum.printed > other.printed ? [addendum, other] : [other, addendum];
    newest.set(addendum.costCode, used);
    findings.push({
      level: "warning",
      where: old.file,
      message: `Not used: ${used.file} is the same cost code${used.printed ? `, printed ${used.printed}` : ""}`,
    });
  }

  const used = [...newest.values()];
  const key = (row: PriceRow) => `${row.plan}\u0000${row.option}\u0000${row.description.toLowerCase()}`;
  const rows = used[0].list.rows.map((row) => ({ ...row, flags: [...row.flags] }));
  for (const addendum of used.slice(1)) {
    const byKey = new Map(rows.map((row) => [key(row), row]));
    for (const row of addendum.list.rows) {
      const base = byKey.get(key(row));
      if (!base) {
        rows.push({ ...row, flags: [...row.flags] });
        continue;
      }
      const [one, two] = [moneyToCents(base.price)!, moneyToCents(row.price)!];
      base.price = centsToText(one + two);
      base.source = `${base.source} + ${row.source}`;
      if (one !== 0 && two !== 0) {
        base.flags.push({ level: "warning", message: `Adds ${centsToText(one)} and ${centsToText(two)} (${addendum.costName}): check that both are Valtrim's` });
      }
    }
  }
  return {
    ...used[0].list,
    files: addenda.flatMap((addendum) => addendum.list.files),
    rows,
    findings: [...used.flatMap((addendum) => addendum.list.findings), ...findings],
  };
}
