import type { JobFact, JobFactKey } from "./priceListTypes.ts";
import type { Sheet, SheetCell } from "./priceListExcel.ts";
import type { SourceFile } from "./priceListSources.ts";

// What the documents say about the Job itself (builder, community, contract numbers, dates,
// jobsite superintendent), to fill the form of a Job that does not exist yet.
//
//   factsFromSheets   the labelled cells of an Excel header ("Project:" and the cell after it).
//   factsFromAnswer   what the AI found ("job_facts"), for PDFs and headers without labels.
//   mergeFacts        the code's facts first; the AI only adds what the code did not find, and
//                     what it adds is looked for in the files.
//
// A fact that is not printed in a file that has text is kept but marked (printed: false), so the
// form never fills itself with something the AI knew or guessed. Pure: no network, no database.

export const JOB_FACT_KEYS: JobFactKey[] = [
  "builder",
  "community",
  "project_number",
  "contract_number",
  "effective_date",
  "expiry_date",
  "address",
  "superintendent",
  "superintendent_phone",
  "superintendent_email",
];

const HEADER_ROWS = 40;
const MAX_VALUE = 200;
const MAX_FACTS = 60;

// Labels as builders print them, without the colon.
const LABELS: [RegExp, JobFactKey | "project"][] = [
  [/^project( name)?$/i, "project"],
  [/^(community|subdivision|tract|development)( name)?$/i, "community"],
  [/^(builder|general contractor|developer)( name)?$/i, "builder"],
  [/^(sub)?contract( ?(no\.?|number|#))?$/i, "contract_number"],
  [/^(eff\.?|effective) date$/i, "effective_date"],
  [/^(expiry|expiration|exp\.?) date$/i, "expiry_date"],
  [/^(job ?site|job|project|site) address$/i, "address"],
  [/^(job ?site )?superintendent( name)?$/i, "superintendent"],
];

function clean(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/\s+/g, " ").trim().slice(0, MAX_VALUE);
}

/** An Excel date (days since 1899-12-30) as 2026-12-10; any other text stays as it is printed. */
export function dateText(value: unknown): string {
  const text = clean(value);
  if (!/^\d{5}(\.\d+)?$/.test(text)) return text;
  const days = Math.floor(Number(text));
  if (days < 30_000 || days > 80_000) return text;
  return new Date(Date.UTC(1899, 11, 30) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * "111H - 1110001L Sample Landing - Linden" -> number "111H - 1110001L", name "Sample Landing -
 * Linden". Only leading codes of 3 or more characters with a digit are taken, so "55 Palms" stays.
 */
export function splitProject(value: string): { number: string; name: string } {
  const text = clean(value);
  const match = /^((?:(?=[A-Z0-9.]*\d)[A-Z0-9.]{3,}(?:\s*[-–:/]\s*|\s+))+)(?=\S)/i.exec(text);
  if (!match) return { number: "", name: text };
  return { number: match[1].replace(/[\s\-–:/]+$/, ""), name: text.slice(match[1].length).trim() };
}

function labelOf(cell: SheetCell): JobFactKey | "project" | null {
  if (typeof cell.value !== "string") return null;
  const text = clean(cell.value).replace(/\s*:$/, "");
  return LABELS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

const isLabel = (cell: SheetCell) => typeof cell.value === "string" && (/:\s*$/.test(cell.value) || labelOf(cell) !== null);

function factsOfSheet(sheet: Sheet, fileName: string): JobFact[] {
  const facts: JobFact[] = [];
  const rows = new Map<number, SheetCell[]>();
  for (const cell of sheet.cells) {
    if (cell.row > HEADER_ROWS || cell.value === null || clean(cell.value) === "") continue;
    rows.set(cell.row, [...(rows.get(cell.row) ?? []), cell]);
  }
  for (const cells of rows.values()) {
    cells.forEach((cell, at) => {
      const key = labelOf(cell);
      const next = cells[at + 1];
      // A title of a table ("Contract" over a column) is followed by another title, not by a value.
      if (!key || !next || isLabel(next) || (!/:\s*$/.test(String(cell.value)) && cells.length > 2)) return;
      const source = `${fileName}, ${sheet.name}!${next.ref}`;
      const add = (factKey: JobFactKey, value: string) => {
        if (value) facts.push({ key: factKey, value, source, by: "code", printed: true });
      };
      if (key === "project") {
        const project = splitProject(clean(next.value));
        add("project_number", project.number);
        add("community", project.name);
      } else if (key === "effective_date" || key === "expiry_date") {
        add(key, dateText(next.value));
      } else {
        add(key, clean(next.value));
      }
    });
  }
  return facts;
}

/** The labelled header cells of every Excel file. */
export function factsFromSheets(files: SourceFile[]): JobFact[] {
  return files.flatMap((file) =>
    (file.workbook?.sheets ?? []).filter((sheet) => !sheet.hidden).flatMap((sheet) => factsOfSheet(sheet, file.name))
  );
}

/** The AI's "job_facts": unknown keys and empty values are dropped. */
export function factsFromAnswer(raw: unknown): JobFact[] {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, ""));
    } catch {
      return [];
    }
  }
  const items = (value as { job_facts?: unknown } | null)?.job_facts;
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_FACTS).flatMap((item) => {
    const fact = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const key = JOB_FACT_KEYS.find((known) => known === fact.key);
    const text = clean(fact.value);
    if (!key || !text || /^(not in the documents|n\/?a|none|unknown)\.?$/i.test(text)) return [];
    return [{ key, value: text, source: clean(fact.source), by: "ai" as const, printed: null }];
  });
}

const squash = (text: string) => text.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "");

/** Whether a value is printed in the files: null when no file has text the code can read. */
export function printedInFiles(value: string, files: SourceFile[]): boolean | null {
  const texts = files.flatMap((file) =>
    file.workbook
      ? file.workbook.sheets.flatMap((sheet) => [
        sheet.name,
        ...sheet.cells.map((cell) => `${clean(cell.value)} ${dateText(cell.value)}`),
      ])
      : (file.pages ?? [])
  ).map(squash).filter(Boolean);
  const wanted = squash(value);
  if (wanted && texts.some((text) => text.includes(wanted))) return true;
  // A scan may be where the AI saw it.
  const unreadable = files.some((file) => !file.workbook && (file.pages ?? []).every((page) => squash(page) === ""));
  return texts.length === 0 || unreadable ? null : false;
}

const isValtrim = (value: string) => /\bval-?trim\b/i.test(value);

/** One entry per value; the same value in two files keeps both places. */
export function mergeFacts(code: JobFact[], ai: JobFact[], files: SourceFile[]): JobFact[] {
  const known = new Set(code.map((fact) => fact.key));
  const added = ai
    .filter((fact) => !known.has(fact.key))
    .map((fact) => ({ ...fact, value: /_date$/.test(fact.key) ? dateText(fact.value) : fact.value }))
    .map((fact) => ({ ...fact, printed: printedInFiles(fact.value, files) }));
  const merged = new Map<string, JobFact>();
  for (const fact of [...code, ...added]) {
    // Valtrim is the supplier in these documents, never the builder.
    if (fact.key === "builder" && isValtrim(fact.value)) continue;
    const id = `${fact.key}:${squash(fact.value)}`;
    const existing = merged.get(id);
    if (!existing) merged.set(id, { ...fact });
    else if (fact.source && !existing.source.includes(fact.source)) {
      existing.source = [existing.source, fact.source].filter(Boolean).join(" + ");
    }
  }
  return [...merged.values()].sort((a, b) => JOB_FACT_KEYS.indexOf(a.key) - JOB_FACT_KEYS.indexOf(b.key));
}

const percentText = (share: number) => `${Number((share * 100).toFixed(3))}%`;

/**
 * The draw percentages of "Draw" columns ("15% / 85%"), when every row that splits its price agrees
 * and adds up to 100%. Rows billed whole in one draw (some Options) do not count. The AI does not
 * always report them.
 */
export function drawsFromSheets(files: SourceFile[]): { text: string; source: string } | null {
  const found = new Map<string, string>();
  for (const file of files) {
    for (const sheet of file.workbook?.sheets ?? []) {
      if (sheet.hidden) continue;
      const titles = sheet.cells.filter((cell) =>
        cell.row <= HEADER_ROWS && /^draws?( ?#? ?\d+)?( ?%)?$/i.test(clean(cell.value))
      );
      const header = titles[0]?.row;
      const columns = titles.filter((cell) => cell.row === header).map((cell) => cell.column);
      if (columns.length < 2) continue;
      const rows = new Map<number, Map<string, number>>();
      for (const cell of sheet.cells) {
        if (cell.row <= header || typeof cell.value !== "number" || !columns.includes(cell.column)) continue;
        rows.set(cell.row, (rows.get(cell.row) ?? new Map()).set(cell.column, cell.value));
      }
      for (const [row, values] of rows) {
        const list = columns.filter((column) => values.has(column)).map((column) => values.get(column)!);
        if (list.filter((value) => value > 0).length < 2) continue;
        const sum = list.reduce((total, value) => total + value, 0);
        const scale = Math.abs(sum - 1) < 0.0001 ? 1 : Math.abs(sum - 100) < 0.01 ? 100 : null;
        if (scale === null) return null;
        const text = list.filter((value) => value > 0).map((value) => percentText(value / scale)).join(" / ");
        if (!found.has(text)) found.set(text, `${file.name}, ${sheet.name}!${columns[0]}${row}`);
      }
    }
  }
  if (found.size !== 1) return null;
  const [[text, source]] = found;
  return { text, source };
}
