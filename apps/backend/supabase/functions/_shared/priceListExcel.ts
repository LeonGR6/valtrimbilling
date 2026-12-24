import { PriceListError } from "./priceListTypes.ts";

// Reading a builder's Excel file sheet by sheet, with each cell's value and its formula: what the
// code readers and the checks look at, and what the AI reads as text.
//
// An .xlsx (or .xlsm) file is a zip of XML parts. This reads them with the platform's own
// DecompressionStream and a few regular expressions, so no spreadsheet library is loaded:
// workbook.xml names the sheets, its rels say which part each one is, sharedStrings.xml holds the
// text, and each sheet lists its cells (<c r="B12" t="s"><f>SUM(B3:B11)</f><v>4</v></c>).
// The old binary .xls is not read: save it as .xlsx. A .csv file is one sheet.

const MAX_PART_BYTES = 40 * 1024 * 1024;
const MAX_CELLS = 250_000;

export interface SheetCell {
  ref: string;
  row: number;
  column: string;
  /** The value Excel saved: text, number, true/false, or null. */
  value: string | number | boolean | null;
  /** The formula without "=", or null. A cell that shares the formula of another says so. */
  formula: string | null;
}

export interface Sheet {
  name: string;
  hidden: boolean;
  cells: SheetCell[];
}

export interface Workbook {
  sheets: Sheet[];
  /** True when the file had more cells than are read. */
  truncated: boolean;
}

// --- Zip ---------------------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

function zipEntries(bytes: Uint8Array): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65_557); at--) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new PriceListError("The Excel file could not be opened (it is not an .xlsx file).");

  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  for (let index = 0; index < count; index++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) {
      throw new PriceListError("The Excel file is damaged.");
    }
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    entries.push({
      method: view.getUint16(at + 10, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      localOffset: view.getUint32(at + 42, true),
      name: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function zipPart(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  if (entry.size > MAX_PART_BYTES) throw new PriceListError("The Excel file is too large to read.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = entry.localOffset;
  if (at + 30 > bytes.length || view.getUint32(at, true) !== 0x04034b50) {
    throw new PriceListError("The Excel file is damaged.");
  }
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  const data = bytes.subarray(start, start + entry.compressedSize);
  let raw: Uint8Array;
  if (entry.method === 0) {
    raw = data;
  } else if (entry.method === 8) {
    const stream = new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    raw = new Uint8Array(await new Response(stream).arrayBuffer());
  } else {
    throw new PriceListError("The Excel file uses a compression that cannot be read.");
  }
  if (raw.length > MAX_PART_BYTES) throw new PriceListError("The Excel file is too large to read.");
  return new TextDecoder().decode(raw);
}

// --- XML -----------------------------------------------------------------------------------------

export function decodeXml(text: string): string {
  return text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "amp") return "&";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    const code = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

function attributes(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of text.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) result[match[1]] = decodeXml(match[2]);
  return result;
}

/** The text of an <si> or <is>: every <t>, without the phonetic runs. */
function richText(xml: string): string {
  const plain = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  return [...plain.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)].map((match) => decodeXml(match[1] ?? "")).join("");
}

function sharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)].map((match) => richText(match[1] ?? ""));
}

function resolveTarget(target: string): string {
  const clean = target.replace(/^\/+/, "");
  return clean.startsWith("xl/") ? clean : `xl/${clean.replace(/^\.\//, "")}`;
}

function parseSheet(xml: string, strings: string[], budget: { cells: number }): SheetCell[] {
  const cells: SheetCell[] = [];
  const shared = new Map<string, { ref: string; formula: string }>();
  for (const match of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    if (budget.cells <= 0) break;
    const attrs = attributes(match[1]);
    const body = match[2] ?? "";
    const ref = (attrs.r ?? "").toUpperCase();
    const position = /^([A-Z]{1,3})(\d+)$/.exec(ref);
    if (!position) continue;

    let formula: string | null = null;
    const formulaMatch = /<f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/.exec(body);
    if (formulaMatch) {
      const formulaAttrs = attributes(formulaMatch[1]);
      const text = decodeXml(formulaMatch[2] ?? "").trim();
      if (formulaAttrs.t === "shared" && formulaAttrs.si !== undefined) {
        if (text) {
          shared.set(formulaAttrs.si, { ref, formula: text });
          formula = text;
        } else {
          const master = shared.get(formulaAttrs.si);
          formula = master ? `${master.formula} (shared from ${master.ref})` : "(shared formula)";
        }
      } else if (text) {
        formula = text;
      }
    }

    const rawValue = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
    let value: SheetCell["value"] = null;
    switch (attrs.t) {
      case "s":
        value = rawValue === undefined ? null : strings[Number(rawValue)] ?? null;
        break;
      case "inlineStr":
        value = richText(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
        break;
      case "str":
      case "e":
        value = rawValue === undefined ? null : decodeXml(rawValue);
        break;
      case "b":
        value = rawValue === undefined ? null : rawValue.trim() === "1";
        break;
      default:
        if (rawValue !== undefined && rawValue.trim() !== "") {
          const number = Number(rawValue);
          value = Number.isFinite(number) ? number : decodeXml(rawValue);
        }
    }
    if (value === null && formula === null) continue;
    if (typeof value === "string" && value.trim() === "" && formula === null) continue;
    cells.push({ ref, row: Number(position[2]), column: position[1], value, formula });
    budget.cells--;
  }
  return cells;
}

/** The sheets of an .xlsx / .xlsm file, with every cell's value and formula. */
export async function readXlsx(bytes: Uint8Array): Promise<Workbook> {
  const entries = zipEntries(bytes);
  const byName = new Map(entries.map((entry) => [entry.name.replace(/^\/+/, ""), entry]));
  const part = async (name: string) => {
    const entry = byName.get(name);
    return entry ? await zipPart(bytes, entry) : null;
  };

  const workbookXml = await part("xl/workbook.xml");
  if (!workbookXml) throw new PriceListError("The Excel file has no workbook (it is not an .xlsx file).");
  const relsXml = (await part("xl/_rels/workbook.xml.rels")) ?? "";
  const targets = new Map<string, string>();
  for (const match of relsXml.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const attrs = attributes(match[1]);
    if (attrs.Id && attrs.Target) targets.set(attrs.Id, resolveTarget(attrs.Target));
  }
  const strings = sharedStrings(await part("xl/sharedStrings.xml"));

  const budget = { cells: MAX_CELLS };
  const sheets: Sheet[] = [];
  for (const match of workbookXml.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const attrs = attributes(match[1]);
    const relation = attrs["r:id"] ?? Object.entries(attrs).find(([key]) => key.endsWith(":id"))?.[1];
    const target = relation ? targets.get(relation) : undefined;
    const xml = target ? await part(target) : null;
    if (xml === null) continue;
    sheets.push({
      name: attrs.name ?? `Sheet ${sheets.length + 1}`,
      hidden: attrs.state === "hidden" || attrs.state === "veryHidden",
      cells: parseSheet(xml, strings, budget),
    });
  }
  if (sheets.length === 0) throw new PriceListError("The Excel file has no sheets that can be read.");
  return { sheets, truncated: budget.cells <= 0 };
}

// --- CSV ---------------------------------------------------------------------------------------

export function columnName(index: number): string {
  let name = "";
  let rest = index + 1;
  while (rest > 0) {
    const digit = (rest - 1) % 26;
    name = String.fromCharCode(65 + digit) + name;
    rest = Math.floor((rest - 1) / 26);
  }
  return name;
}

/** A .csv file as one sheet. Numbers stay text unless they are plain numbers. */
export function readCsv(text: string, name: string): Workbook {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const clean = text.replace(/^﻿/, "");
  for (let index = 0; index < clean.length; index++) {
    const char = clean[index];
    if (quoted) {
      if (char === '"' && clean[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && clean[index + 1] === "\n") index++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  let budget = MAX_CELLS;
  const cells: SheetCell[] = [];
  rows.forEach((values, rowIndex) => {
    values.forEach((raw, columnIndex) => {
      const text = raw.trim();
      if (!text || budget <= 0) return;
      const number = /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : null;
      const column = columnName(columnIndex);
      cells.push({ ref: `${column}${rowIndex + 1}`, row: rowIndex + 1, column, value: number ?? text, formula: null });
      budget--;
    });
  });
  return { sheets: [{ name, hidden: false, cells }], truncated: budget <= 0 };
}

// --- As text, for the AI ------------------------------------------------------------------------

function show(value: SheetCell["value"]): string {
  if (value === null) return "(empty)";
  if (typeof value === "string") return JSON.stringify(value);
  return String(value);
}

/** Sheet by sheet, row by row: `B12 4190 [=SUM(B3:B11)]`. */
export function workbookText(workbook: Workbook): string {
  const lines: string[] = [];
  for (const sheet of workbook.sheets) {
    lines.push(`=== Sheet "${sheet.name}"${sheet.hidden ? " (hidden)" : ""} ===`);
    const rows = new Map<number, SheetCell[]>();
    for (const cell of sheet.cells) rows.set(cell.row, [...(rows.get(cell.row) ?? []), cell]);
    for (const [row, cells] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
      const parts = cells.map((cell) => `${cell.ref} ${show(cell.value)}${cell.formula ? ` [=${cell.formula}]` : ""}`);
      lines.push(`Row ${row}: ${parts.join(" | ")}`);
    }
    if (sheet.cells.length === 0) lines.push("(no cells)");
  }
  if (workbook.truncated) lines.push(`(Only the first ${MAX_CELLS} cells were read.)`);
  return lines.join("\n");
}
