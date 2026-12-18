import { centsToText, moneyToCents, parseMoney } from "./priceListCheck.ts";
import type { SheetCell, Workbook } from "./priceListExcel.ts";
import type { PriceList, PriceRow } from "./priceListTypes.ts";

// The layouts the code reads without AI, exactly, every time. A reader returns null when it does
// not recognize the file; the file then goes to the AI.
//
// valtrimLayout: a sheet that already is a price list, with a header row naming its columns
// (Plan, OPT #, Description, Plan name, Price, Hardware): the layout of the bulk edit and of the
// reader's own output. A row without OPT # is a Plan line; a blank Plan takes the Plan above.
//
// subcontractLayout: the "Model SubContract Download" builders export, one file per trade: a header
// with the project and the craft, then Product Code, Model, Elevation and Unit Price. The hardware
// file and the trim file of one Job are joined by mergeCodeLists.
//
// The other builders' layouts (KB, Trumark, Toll...) get a reader here as samples come in.

const HEADERS: Record<keyof Omit<PriceRow, "check" | "source" | "flags"> | "kind", RegExp> = {
  kind: /^(kind|line|type)$/,
  plan: /^(plan|plan code|plan #|elevation|plan\/elev\.?)$/,
  option: /^(option|options|opt|opt\.|opt #|opt\.? #|option #|option code|opt code|p\.?o\.? ?\/ ?opt #)$/,
  description: /^(description|desc\.?|option description)$/,
  plan_name: /^(plan name|name|model)$/,
  price: /^(price|amount|base price|option price|total)$/,
  hardware_price: /^(hardware|hardware price|hw|hw price|separate hardware)$/,
};

type Column = keyof typeof HEADERS;

function text(cell: SheetCell | undefined): string {
  if (!cell || cell.value === null) return "";
  return String(cell.value).trim();
}

function headerColumns(cells: SheetCell[]): Map<Column, string> | null {
  const found = new Map<Column, string>();
  for (const cell of cells) {
    const label = text(cell).toLowerCase().replace(/\s+/g, " ");
    for (const [column, pattern] of Object.entries(HEADERS) as [Column, RegExp][]) {
      if (!found.has(column) && pattern.test(label)) found.set(column, cell.column);
    }
  }
  if (!found.has("plan") || !found.has("price") || !found.has("option")) return null;
  return found;
}

function raw(value: SheetCell["value"] | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  return String(value);
}

const UTILITY = /^(util|utility|building|bldg|closet)\b/i;

/** A sheet that already is a price list, in the Valtrim layout. */
export function readValtrimLayout(workbook: Workbook, fileName: string): PriceList | null {
  for (const sheet of workbook.sheets) {
    const byRow = new Map<number, SheetCell[]>();
    for (const cell of sheet.cells) byRow.set(cell.row, [...(byRow.get(cell.row) ?? []), cell]);
    const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);

    const headerRow = rowNumbers.slice(0, 10).find((row) => headerColumns(byRow.get(row)!) !== null);
    if (headerRow === undefined) continue;
    const columns = headerColumns(byRow.get(headerRow)!)!;
    const at = (cells: SheetCell[], column: Column) => {
      const letter = columns.get(column);
      return letter ? cells.find((cell) => cell.column === letter) : undefined;
    };

    const rows: PriceRow[] = [];
    let plan = "";
    for (const rowNumber of rowNumbers) {
      if (rowNumber <= headerRow) continue;
      const cells = byRow.get(rowNumber)!;
      const option = text(at(cells, "option"));
      const ownPlan = text(at(cells, "plan"));
      const priceCell = at(cells, "price");
      if (!ownPlan && !option && !priceCell) continue;
      if (ownPlan) plan = ownPlan;
      if (!plan) continue;
      const declared = text(at(cells, "kind")).toLowerCase();
      const kind = declared === "plan" || declared === "option" || declared === "utility"
        ? declared
        : option ? "option" : UTILITY.test(plan) ? "utility" : "plan";
      // Prices stay as written; the checks make them into 2 decimals or report them.
      const price = raw(priceCell?.value);
      const hardware = raw(at(cells, "hardware_price")?.value);
      rows.push({
        kind,
        plan,
        option,
        description: text(at(cells, "description")),
        plan_name: kind === "option" ? "" : text(at(cells, "plan_name")),
        price,
        hardware_price: kind === "option" ? null : hardware,
        check: "",
        source: `${fileName}, ${sheet.name}!${rowNumber}`,
        flags: [],
      });
    }
    if (rows.length === 0) continue;

    return {
      job: "",
      files: [{ name: fileName, type: "price list (Valtrim layout)", date: "", used_for: `Every row (sheet ${sheet.name})` }],
      rows,
      removed: [],
      billing_terms: {
        retention: "Not read by code",
        wrap: "Not read by code",
        draws: "Not read by code",
        cutoff: "Not read by code",
        payment_terms: "Not read by code",
        documents: "Not read by code",
      },
      findings: [],
      questions: [],
    };
  }
  return null;
}

// --- Model SubContract Download ------------------------------------------------------------------

const SUBCONTRACT_HEADERS = {
  option: /^product code$/,
  description: /^(po )?description$/,
  model: /^model$/,
  modelName: /^model description$/,
  elevation: /^elev(ation)?\.?$/,
  price: /^unit price$/,
  quantity: /^(qty|quantity)$/,
};
type SubcontractColumn = keyof typeof SUBCONTRACT_HEADERS;

const ANY = /^\*?$/;

/** "1" + "A" -> "1A", "5" + "ADA" -> "5-ADA"; the model's code when it has no short name. */
function modelPlan(name: string, model: string, elevation: string): string {
  const short = name.replace(/^plan\s*/i, "").trim();
  const base = short && short.length <= 12 ? short : model;
  if (ANY.test(elevation)) return base;
  return elevation.length === 1 ? `${base}${elevation.toUpperCase()}` : `${base}-${elevation.toUpperCase()}`;
}

export function readSubcontractLayout(workbook: Workbook, fileName: string): CodeRead | null {
  for (const sheet of workbook.sheets) {
    if (sheet.hidden) continue;
    const byRow = new Map<number, SheetCell[]>();
    for (const cell of sheet.cells) byRow.set(cell.row, [...(byRow.get(cell.row) ?? []), cell]);
    const rowNumbers = [...byRow.keys()].sort((a, b) => a - b);

    const columns = new Map<SubcontractColumn, string>();
    const headerRow = rowNumbers.slice(0, 20).find((row) => {
      columns.clear();
      for (const cell of byRow.get(row)!) {
        const label = text(cell).toLowerCase().replace(/\s+/g, " ");
        for (const [column, pattern] of Object.entries(SUBCONTRACT_HEADERS) as [SubcontractColumn, RegExp][]) {
          if (!columns.has(column) && pattern.test(label)) columns.set(column, cell.column);
        }
      }
      return (["option", "model", "elevation", "price"] as const).every((column) => columns.has(column));
    });
    if (headerRow === undefined) continue;

    // The craft of the file: "Craft Code: FNSHHDWR Hardware".
    const craft = rowNumbers.filter((row) => row < headerRow)
      .map((row) => byRow.get(row)!)
      .find((cells) => cells.some((cell) => /^craft code:?$/i.test(text(cell))))
      ?.map(text).join(" ") ?? fileName;
    const hardware = /hardware|hdwr/i.test(craft);

    interface Line {
      option: string;
      description: string;
      model: string;
      elevation: string;
      plan: string;
      price: string | null;
      ref: string;
      quantity: string;
    }
    const lines: Line[] = [];
    for (const rowNumber of rowNumbers) {
      if (rowNumber <= headerRow) continue;
      const cells = byRow.get(rowNumber)!;
      const at = (column: SubcontractColumn) => cells.find((cell) => cell.column === columns.get(column));
      const option = text(at("option"));
      if (!option) continue;
      const model = text(at("model"));
      const elevation = text(at("elevation"));
      lines.push({
        option,
        description: text(at("description")).replace(/\s+/g, " "),
        model,
        elevation,
        plan: modelPlan(text(at("modelName")), model, elevation),
        price: raw(at("price")?.value),
        ref: `${columns.get("price")}${rowNumber}`,
        quantity: text(at("quantity")),
      });
    }

    const isBase = (line: Line) => /^0*base$/i.test(line.option);
    const plans = lines.filter((line) => isBase(line) && !ANY.test(line.model));
    if (plans.length === 0) continue;
    const rows: PriceRow[] = lines.flatMap((line) => {
      const base = isBase(line);
      if (base && ANY.test(line.model)) return [];
      // "*" is every model or every elevation that has a base price.
      const targets = !base && (ANY.test(line.model) || ANY.test(line.elevation))
        ? plans.filter((plan) =>
          (ANY.test(line.model) || plan.model === line.model) && (ANY.test(line.elevation) || plan.elevation === line.elevation)
        ).map((plan) => plan.plan)
        : [line.plan];
      return targets.map((plan): PriceRow => ({
        kind: base ? "plan" : "option",
        plan,
        option: base ? "" : line.option,
        description: base ? "" : line.description,
        plan_name: "",
        price: base && hardware ? null : line.price,
        hardware_price: base && hardware ? line.price : null,
        check: "",
        source: `${fileName}, ${sheet.name}!${line.ref}`,
        flags: line.quantity && Number(line.quantity) !== 1
          ? [{ level: "warning", message: `The file has a quantity of ${line.quantity}: the price here is for one` }]
          : [],
      }));
    });

    const unknown = "Not in the documents";
    return {
      hardware,
      list: {
        job: "",
        files: [{
          name: fileName,
          type: "builder price sheet (Model SubContract Download)",
          date: "",
          used_for: hardware ? "Hardware prices" : "Plan and Option prices",
        }],
        rows,
        removed: [],
        billing_terms: {
          retention: unknown,
          wrap: unknown,
          draws: unknown,
          cutoff: unknown,
          payment_terms: unknown,
          documents: unknown,
        },
        findings: [],
        questions: [],
      },
    };
  }
  return null;
}

// --- All readers -----------------------------------------------------------------------------------

export interface CodeRead {
  list: PriceList;
  /** The file only has the hardware part of each price (see mergeCodeLists). */
  hardware?: boolean;
}

export interface CodeReader {
  name: string;
  read(workbook: Workbook, fileName: string): CodeRead | null;
}

/**
 * Every file the code read, as one list. The hardware file's Plan prices go to the hardware price of
 * the Plan line, and its Option prices are added to the same Option of the trim file.
 */
export function mergeCodeLists(reads: CodeRead[]): PriceList {
  const rows = reads.filter((read) => !read.hardware).flatMap((read) => read.list.rows.map((row) => ({ ...row, flags: [...row.flags] })));
  const key = (row: PriceRow) => `${row.plan.toUpperCase()}\u0000${row.option.toUpperCase()}`;
  const byKey = new Map<string, PriceRow>();
  for (const row of rows) if (!byKey.has(key(row))) byKey.set(key(row), row);
  const joined = new Set<string>();
  let added = 0;
  for (const row of reads.filter((read) => read.hardware).flatMap((read) => read.list.rows)) {
    const base = byKey.get(key(row));
    // A second hardware price for the same line stays apart, so the checks report it as repeated.
    if (!base || joined.has(key(row))) {
      rows.push({ ...row, flags: [...row.flags] });
      continue;
    }
    joined.add(key(row));
    base.flags.push(...row.flags);
    base.source = `${base.source} + ${row.source}`;
    if (row.kind !== "option") {
      base.hardware_price = row.hardware_price;
      continue;
    }
    const trim = moneyToCents(parseMoney(base.price).text);
    const extra = moneyToCents(parseMoney(row.price).text);
    if (trim === null || extra === null) {
      base.flags.push({ level: "error", message: `Price: trim ${base.price ?? "(empty)"} and hardware ${row.price ?? "(empty)"} cannot be added` });
      base.price = null;
      continue;
    }
    base.price = centsToText(trim + extra);
    if (trim !== 0 && extra !== 0) {
      base.flags.push({ level: "info", message: `Trim ${centsToText(trim)} + hardware ${centsToText(extra)}` });
      added += 1;
    }
  }
  return {
    job: "",
    files: reads.flatMap((read) => read.list.files),
    rows,
    removed: [],
    billing_terms: { ...reads[0].list.billing_terms },
    findings: added > 0
      ? [{ level: "info", where: "Options", message: `${added} Option prices add the trim file and the hardware file` }]
      : [],
    questions: [],
  };
}

export const CODE_READERS: CodeReader[] = [
  { name: "Model SubContract Download", read: readSubcontractLayout },
  {
    name: "Valtrim layout",
    read: (workbook, fileName) => {
      const list = readValtrimLayout(workbook, fileName);
      return list && { list };
    },
  },
];

/** The first reader that recognizes the file, and what it read; null when none does. */
export function readWithCode(workbook: Workbook, fileName: string): (CodeRead & { reader: string }) | null {
  for (const reader of CODE_READERS) {
    const read = reader.read(workbook, fileName);
    if (read) return { reader: reader.name, ...read };
  }
  return null;
}
