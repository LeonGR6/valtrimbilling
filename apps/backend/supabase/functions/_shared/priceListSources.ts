import { getDocumentProxy } from "npm:unpdf@^1.8.1";
import { moneyToCents, parseMoney } from "./priceListCheck.ts";
import type { PdfItem, PdfPage } from "./priceListAddendumReader.ts";
import type { Workbook } from "./priceListExcel.ts";
import type { Finding, PriceRow } from "./priceListTypes.ts";

// Is each price really in the file the row names? The reader says where every price comes from
// ("file name, page or sheet!row"); the code goes there and looks for the amount:
//
// - Excel: the cell, else the row, else the sheet. A price that is the sum of two amounts of the
//   row (trim + hardware) counts as found.
// - PDF with text: the page, else every page; a sum of two amounts of the page counts too.
// - Scans and images: there is no text to look at, so the row says to check it by eye.
//
// A price that is not found is a warning on its row, never a change: the person decides.

export type SourceKind = "excel" | "pdf" | "image";

export interface SourceFile {
  name: string;
  kind: SourceKind;
  workbook?: Workbook;
  /** The text of each page of a PDF; empty strings for pages without text (scans). */
  pages?: string[];
}

const MAX_PAIR_AMOUNTS = 400;

/** The text of each page of a PDF and where it is. A PDF that cannot be opened has none. */
export async function pdfPages(bytes: Uint8Array, maxPages = 200): Promise<PdfPage[]> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const pages: PdfPage[] = [];
    for (let number = 1; number <= Math.min(pdf.numPages, maxPages); number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      // The viewport turns a page stored sideways the way it is seen.
      const [a, b, c, d, e, f] = page.getViewport({ scale: 1 }).transform;
      const items: PdfItem[] = content.items.flatMap((item) => {
        if (!("str" in item) || !item.str.trim()) return [];
        const [x, y] = [item.transform[4], item.transform[5]];
        return [{ text: item.str.replace(/\s+/g, " ").trim(), x: a * x + c * y + e, y: b * x + d * y + f, width: item.width }];
      });
      const text = content.items.map((item) => ("str" in item ? item.str : "")).join(" ").replace(/\s+/g, " ").trim();
      pages.push({ text, items });
    }
    return pages;
  } catch {
    return [];
  }
}

/** Every amount printed in a text, in cents and without sign. */
export function amountsInText(text: string): number[] {
  const found: number[] = [];
  for (const match of text.matchAll(/\(?-?\$?\s?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\)?|\(?-?\$?\s?\d+(?:\.\d{1,2})?\)?/g)) {
    const cents = moneyToCents(parseMoney(match[0]).text);
    if (cents !== null && cents !== 0) found.push(Math.abs(cents));
  }
  return found;
}

function amountOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? Math.abs(Math.round(value * 100)) : null;
  if (typeof value === "string") {
    const cents = moneyToCents(parseMoney(value).text);
    return cents === null ? null : Math.abs(cents);
  }
  return null;
}

type Found = "found" | "sum" | "missing";

function look(target: number, amounts: number[], pairs: boolean): Found {
  if (amounts.includes(target)) return "found";
  if (!pairs || amounts.length > MAX_PAIR_AMOUNTS) return "missing";
  const set = new Set(amounts);
  for (const amount of amounts) {
    if (amount < target && set.has(target - amount)) return "sum";
  }
  return "missing";
}

function baseName(name: string): string {
  return name.replace(/\.[a-z0-9]{2,5}$/i, "");
}

/** Words of a file name ("finish", "carpentry", "trim"). */
function nameWords(name: string): string[] {
  return baseName(name).toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
}

/**
 * The uploaded file a source names: the longest file name it contains; else the file with a word no
 * other file has ("Trim!21" for "..._VE_TRIM.xlsx"); else the only file.
 */
export function fileOfSource(source: string, files: SourceFile[]): SourceFile | null {
  const text = source.toLowerCase();
  let best: SourceFile | null = null;
  let bestLength = 0;
  for (const file of files) {
    for (const candidate of [file.name, baseName(file.name)]) {
      const name = candidate.toLowerCase();
      if (name.length > bestLength && text.includes(name)) {
        best = file;
        bestLength = name.length;
      }
    }
  }
  if (best) return best;

  const words = new Set(text.split(/[^a-z0-9]+/).filter(Boolean));
  const counts = new Map<string, number>();
  for (const file of files) for (const word of new Set(nameWords(file.name))) counts.set(word, (counts.get(word) ?? 0) + 1);
  const hits = files.filter((file) => nameWords(file.name).some((word) => counts.get(word) === 1 && words.has(word)));
  if (hits.length === 1) return hits[0];
  return files.length === 1 ? files[0] : null;
}

export function pageOfSource(source: string): number | null {
  const match = /\b(?:page|pg\.?|p\.)\s*(\d{1,4})\b/i.exec(source);
  return match ? Number(match[1]) : null;
}

/** The sheet, column and row a source names ("Prices!C12", "'Option List'!12"). */
export function cellOfSource(source: string, workbook: Workbook) {
  const text = source.toLowerCase();
  const sheets = [...workbook.sheets].sort((a, b) => b.name.length - a.name.length);
  for (const sheet of sheets) {
    const name = sheet.name.toLowerCase();
    for (const prefix of [`'${name}'!`, `${name}!`]) {
      const at = text.indexOf(prefix);
      if (at < 0) continue;
      const ref = /^\s*\$?([a-z]{1,3})?\$?(\d+)/i.exec(source.slice(at + prefix.length));
      return {
        sheet,
        column: ref?.[1]?.toUpperCase() ?? null,
        row: ref ? Number(ref[2]) : null,
      };
    }
  }
  if (workbook.sheets.length === 1) {
    // One sheet: whatever the source calls it ("Trim!21"), the cell or row is in it.
    const ref = /!\s*\$?([a-z]{1,3})?\$?(\d+)/i.exec(source) ?? null;
    const rowOnly = /\brow\s*(\d+)\b/i.exec(source);
    return {
      sheet: workbook.sheets[0],
      column: ref?.[1]?.toUpperCase() ?? null,
      row: ref ? Number(ref[2]) : rowOnly ? Number(rowOnly[1]) : null,
    };
  }
  return null;
}

/**
 * The places a source names. "a.xlsx, Prices!9" is one; "Trim!97, Hardware!39" and
 * "a.xlsx, Prices!9 + b.xlsx, Prices!4" are two (a price that adds them).
 */
export function sourceParts(source: string): string[] {
  const parts: string[] = [];
  for (const segment of source.split(/\s*[+;]\s*/)) {
    const pieces = segment.split(",");
    if (pieces.filter((piece) => piece.includes("!")).length < 2) {
      if (segment.trim()) parts.push(segment.trim());
      continue;
    }
    let pending = "";
    for (const piece of pieces) {
      if (piece.includes("!")) {
        parts.push(`${pending}${pending ? "," : ""}${piece}`.trim());
        pending = "";
      } else {
        pending += `${pending ? "," : ""}${piece}`;
      }
    }
    if (pending.trim()) parts.push(pending.trim());
  }
  return parts.length > 0 ? parts : [source];
}

interface Place {
  file: SourceFile;
  label: string;
  scan: boolean;
  /** The amount of the exact cell the source names, when it names one. */
  exact: number | null;
  /** The amounts around it: its row, its page, else the whole sheet or file. */
  amounts: number[];
  /** Whether a sum of two of `amounts` may be the price (a row or a page, not a whole file). */
  pairs: boolean;
}

function placeOf(part: string, files: SourceFile[]): Place | null {
  const file = fileOfSource(part, files);
  if (!file) return null;
  if (file.kind === "image" || (file.kind === "pdf" && (file.pages ?? []).every((page) => page === ""))) {
    return { file, label: file.name, scan: true, exact: null, amounts: [], pairs: false };
  }
  const numbers = (values: (number | null)[]) => values.filter((value): value is number => value !== null && value !== 0);

  if (file.kind === "excel" && file.workbook) {
    const cell = cellOfSource(part, file.workbook);
    if (cell?.row) {
      const rowCells = cell.sheet.cells.filter((candidate) => candidate.row === cell.row);
      const exactCell = cell.column ? rowCells.find((candidate) => candidate.column === cell.column) : undefined;
      return {
        file,
        label: `${file.name}, ${cell.sheet.name}!${cell.column ?? ""}${cell.row}`,
        scan: false,
        exact: exactCell ? amountOf(exactCell.value) : null,
        amounts: numbers(rowCells.map((candidate) => amountOf(candidate.value))),
        pairs: true,
      };
    }
    const sheets = cell ? [cell.sheet] : file.workbook.sheets;
    return {
      file,
      label: cell ? `${file.name}, ${cell.sheet.name}` : file.name,
      scan: false,
      exact: null,
      amounts: numbers(sheets.flatMap((sheet) => sheet.cells.map((candidate) => amountOf(candidate.value)))),
      pairs: false,
    };
  }

  const pages = file.pages ?? [];
  const page = pageOfSource(part);
  if (page !== null && pages[page - 1]) {
    return { file, label: `${file.name}, page ${page}`, scan: false, exact: null, amounts: amountsInText(pages[page - 1]), pairs: true };
  }
  return { file, label: file.name, scan: false, exact: null, amounts: amountsInText(pages.join(" ")), pairs: false };
}

/** Whether one amount from each place adds up to the price. */
function sumOfPlaces(target: number, places: Place[]): boolean {
  const options = places.map((place) => (place.exact !== null ? [place.exact] : place.amounts.slice(0, 60)));
  const search = (index: number, left: number): boolean => {
    if (index === options.length) return left === 0;
    return options[index].some((amount) => amount <= left && search(index + 1, left - amount));
  };
  return search(0, target);
}

/**
 * Looks for each price in the place its row names, and flags what is not found there. Returns one
 * finding per file that needs a look, so the list of findings stays short; the rows say which.
 */
export function groundPrices(rows: PriceRow[], files: SourceFile[]): Finding[] {
  const missingByFile = new Map<string, number>();
  const unknownSources: PriceRow[] = [];
  const byEye = new Map<string, number>();

  for (const row of rows) {
    const target = moneyToCents(row.price);
    if (target === null || target === 0 || !row.source) continue;
    const amount = Math.abs(target);
    const places = sourceParts(row.source).map((part) => placeOf(part, files));
    if (places.some((place) => place === null)) {
      unknownSources.push(row);
      continue;
    }
    const known = places as Place[];
    const scan = known.find((place) => place.scan);
    if (scan) {
      row.flags.push({ level: "warning", message: `Read from a scan (${scan.file.name}): check the price by eye` });
      byEye.set(scan.file.name, (byEye.get(scan.file.name) ?? 0) + 1);
      continue;
    }

    let result: Found;
    if (known.length === 1) {
      const place = known[0];
      result = place.exact === amount ? "found" : look(amount, place.amounts, place.pairs);
      // The reader may number pages differently; the whole PDF is the fallback.
      if (result === "missing" && place.file.kind === "pdf" && place.pairs) {
        result = look(amount, amountsInText((place.file.pages ?? []).join(" ")), false);
      }
    } else {
      // Several places: the price adds one amount of each (trim + hardware of an Option), or, on a
      // Plan line with hardware apart, the price is in one place and the hardware in another.
      const inOne = known.some((place) => place.exact === amount || place.amounts.includes(amount));
      result = sumOfPlaces(amount, known) || inOne ? "found" : "missing";
    }

    const hardware = row.kind === "option" ? null : moneyToCents(row.hardware_price);
    if (hardware !== null && hardware !== 0) {
      const inSource = known.some((place) => place.exact === Math.abs(hardware) || place.amounts.includes(Math.abs(hardware)));
      if (!inSource) {
        row.flags.push({ level: "warning", message: `Hardware ${row.hardware_price} is not printed where the row says: check it` });
      }
    }

    const label = known.map((place) => place.label).join(" + ");
    if (result === "sum") {
      row.flags.push({ level: "info", message: `${row.price} is the sum of two amounts in ${label}` });
    } else if (result === "missing") {
      row.flags.push({
        level: "warning",
        message: known.length > 1
          ? `${row.price} is not the sum of the amounts in ${label}: check it`
          : `${row.price} is not printed in ${label}: check it`,
      });
      for (const place of known) missingByFile.set(place.file.name, (missingByFile.get(place.file.name) ?? 0) + 1);
    }
  }

  const findings: Finding[] = [];
  for (const [name, count] of missingByFile) {
    findings.push({
      level: "warning",
      where: name,
      message: `${count} ${count === 1 ? "price is" : "prices are"} not printed where the row says. The rows marked say which`,
    });
  }
  for (const [name, count] of byEye) {
    findings.push({
      level: "warning",
      where: name,
      message: `${count} ${count === 1 ? "price was" : "prices were"} read from a scan: check them by eye before applying`,
    });
  }
  if (unknownSources.length > 0) {
    for (const row of unknownSources) {
      row.flags.push({ level: "info", message: "The source names no uploaded file: the code could not look for the price" });
    }
    findings.push({
      level: "info",
      where: "Sources",
      message: `${unknownSources.length} ${unknownSources.length === 1 ? "row names" : "rows name"} no uploaded file, so the code could not look for the price`,
    });
  }
  return findings;
}
