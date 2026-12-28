import {
  BILLING_TERM_KEYS,
  type BillingTerms,
  type Finding,
  type FindingLevel,
  type PriceList,
  PriceListError,
  type PriceListSettings,
  type PriceRow,
  type ReadFile,
  type RemovedRow,
  type RowKind,
} from "./priceListTypes.ts";
import { catalogKey, expandPlan, isWildcard, type JobCatalog, knownPlans, splitPlans } from "./priceListPlans.ts";

// The code checks of a price list. Nothing a reader returns is trusted: the AI's rows go through the
// same checks as the rows the code read, before anyone sees them. A check never changes a price; it
// flags the row (row.flags) and lists what it found (findings). Pure: no network, no database.
//
//   coercePriceList   the reader's JSON, made into the expected shape; prices made into text with
//                     2 decimals, or null with an error when they are not a number.
//   applySettings     the Job's decisions (Plan renames, $0 Options left out unless kept), and each
//                     Option written for several Plans given to every one of them.
//   orderRows         each Plan line followed by its Options sorted by OPT #, Utilities last.
//   checkPriceList    everything above, then the checks.

const MAX_PLAN = 40;
const MAX_OPTION = 40;
const MAX_DESCRIPTION = 240;
const MAX_PLAN_NAME = 100;
const MAX_ROWS = 5000;
const MAX_GONE = 40;
const MONEY = /^-?\d{1,12}(\.\d{1,2})?$/;

// --- Money ------------------------------------------------------------------------------------

/**
 * A price as text with 2 decimals. Accepts numbers and text such as "$1,234.5", "(94.00)" (a
 * credit) or "-94". Empty means no price (null). Anything else is a problem the caller reports.
 */
export function parseMoney(value: unknown): { text: string | null; problem: string | null } {
  if (value === null || value === undefined) return { text: null, problem: null };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { text: null, problem: `${value} is not a number` };
    const cents = Math.round(value * 100);
    if (Math.abs(value * 100 - cents) > 1e-6) {
      return { text: null, problem: `${value} has more than 2 decimals` };
    }
    return { text: centsToText(cents), problem: null };
  }
  if (typeof value !== "string") return { text: null, problem: "the price is not a number" };

  let text = value.trim();
  if (text === "") return { text: null, problem: null };
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  text = text.replace(/^\$\s*/, "").replace(/^-\s*\$\s*/, "-").replace(/,/g, "").replace(/\s+/g, "");
  if (text.startsWith("-")) {
    negative = !negative;
    text = text.slice(1);
  }
  if (!MONEY.test(text)) return { text: null, problem: `"${value}" is not a price` };
  const cents = Math.round(Number(text) * 100) * (negative ? -1 : 1);
  return { text: centsToText(cents), problem: null };
}

export function centsToText(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function moneyToCents(text: string | null): number | null {
  if (text === null || !MONEY.test(text)) return null;
  return Math.round(Number(text) * 100);
}

// --- Shape -----------------------------------------------------------------------------------

function str(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function level(value: unknown): FindingLevel {
  const text = str(value).toLowerCase();
  return text === "error" || text === "warning" ? text : "info";
}

function kindOf(value: unknown, option: string): RowKind | null {
  const text = str(value).toLowerCase();
  if (text === "plan" || text === "option" || text === "utility") return text;
  if (text === "") return option ? "option" : "plan";
  return null;
}

/** The reader's answer as a price list. A JSON text is parsed first (code fences are tolerated). */
export function coercePriceList(raw: unknown): PriceList {
  let value = raw;
  if (typeof value === "string") {
    const text = value.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try {
      value = JSON.parse(text);
    } catch {
      throw new PriceListError("The answer is not valid JSON.");
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new PriceListError("The answer is not a price list (an object with rows).");
  }
  const source = value as Record<string, unknown>;
  if (!Array.isArray(source.rows)) throw new PriceListError("The answer has no rows.");
  if (source.rows.length > MAX_ROWS) throw new PriceListError(`The answer has over ${MAX_ROWS} rows.`);

  const rows: PriceRow[] = source.rows.map((item) => {
    const row = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const option = str(row.option);
    const kind = kindOf(row.kind, option);
    const price = parseMoney(row.price);
    const hardware = parseMoney(row.hardware_price);
    // What a code reader noted on the row stays with it.
    const flags: PriceRow["flags"] = (Array.isArray(row.flags) ? row.flags : []).slice(0, 20).flatMap((flag) => {
      const { level: given, message } = (flag && typeof flag === "object" ? flag : {}) as Record<string, unknown>;
      return str(message) ? [{ level: level(given), message: str(message).slice(0, 500) }] : [];
    });
    if (kind === null) flags.push({ level: "error", message: `"${str(row.kind)}" is not a Plan, Option or Utility line` });
    if (price.problem) flags.push({ level: "error", message: `Price: ${price.problem}` });
    if (hardware.problem) flags.push({ level: "error", message: `Hardware price: ${hardware.problem}` });
    return {
      kind: kind ?? "option",
      plan: Array.isArray(row.plan) ? row.plan.map(str).filter(Boolean).join(", ") : str(row.plan),
      option,
      description: str(row.description),
      plan_name: str(row.plan_name),
      price: price.text,
      hardware_price: hardware.text,
      check: str(row.check),
      source: str(row.source),
      flags,
    };
  });

  const list = (key: string) => (Array.isArray(source[key]) ? (source[key] as unknown[]) : []);
  const object = (item: unknown) => (item && typeof item === "object" ? item : {}) as Record<string, unknown>;

  const files: ReadFile[] = list("files").map((item) => {
    const file = object(item);
    return { name: str(file.name), type: str(file.type), date: str(file.date), used_for: str(file.used_for) };
  });
  const removed: RemovedRow[] = list("removed").map((item) => {
    const row = object(item);
    return { plan: str(row.plan), option: str(row.option), description: str(row.description), reason: str(row.reason) };
  });
  const terms = object(source.billing_terms);
  const billing_terms = Object.fromEntries(BILLING_TERM_KEYS.map((key) => [key, str(terms[key])])) as unknown as BillingTerms;
  const findings: Finding[] = list("findings").map((item) => {
    const finding = object(item);
    return { level: level(finding.level), where: str(finding.where), message: str(finding.message) };
  }).filter((finding) => finding.message !== "");
  const questions = list("questions").map(str).filter(Boolean);

  return { job: str(source.job), files, rows, removed, billing_terms, findings, questions };
}

// --- The Job's decisions -------------------------------------------------------------------------

/** Each row under the Plans of this Job it is for: lists split, Plans renamed, "1*" and "*" expanded. */
function placeRows(rows: PriceRow[], rename: (plan: string) => string, known: string[]): PriceRow[] {
  return rows.flatMap((row) => {
    if (row.kind !== "option") {
      const plan = rename(row.plan);
      if (plan === row.plan) return [row];
      return [{
        ...row,
        plan,
        flags: [...row.flags, { level: "info" as const, message: `Plan ${row.plan} is ${plan} for this Job (Job settings)` }],
      }];
    }
    const plans = [...new Set(splitPlans(row.plan).flatMap((code) => expandPlan(rename(code), known)))];
    return plans.map((plan) => ({ ...row, plan, flags: [...row.flags] }));
  });
}

/**
 * The rows with the Job's decisions. `exact` are rows the code read from a builder's own list: where
 * the AI has the same Option on the same Plan, the code's row stays and says what the AI had.
 */
export function applySettings(
  list: PriceList,
  settings: PriceListSettings,
  catalog: JobCatalog | null = null,
  exact: PriceRow[] = [],
): PriceList {
  const renames = new Map(
    settings.plan_renames
      .filter((rename) => rename.from.trim() && rename.to.trim())
      .map((rename) => [rename.from.trim().toUpperCase(), rename.to.trim()]),
  );
  const rename = (plan: string) => {
    const every = isWildcard(plan) ? plan.slice(-1) : "";
    return every && renames.has(plan.slice(0, -1).toUpperCase())
      ? `${renames.get(plan.slice(0, -1).toUpperCase())}${every}`
      : renames.get(plan.toUpperCase()) ?? plan;
  };
  const known = knownPlans(list.rows.map((row) => ({ kind: row.kind, plan: rename(row.plan) })), catalog);

  const read = placeRows(exact, rename, known);
  const readByKey = new Map(read.map((row) => [catalogKey(row.plan, row.option), row]));
  const placed = placeRows(list.rows, rename, known).filter((row) => {
    const own = row.kind === "option" ? readByKey.get(catalogKey(row.plan, row.option)) : undefined;
    if (!own) return true;
    if (row.price !== own.price) {
      own.flags.push({ level: "warning", message: `The AI read ${row.price ?? "no price"} in ${row.source || "another document"}; the addendum says ${own.price}` });
    }
    return false;
  });

  const rows: PriceRow[] = [];
  const removed: RemovedRow[] = list.removed.map((row) => ({ ...row, plan: rename(row.plan) }));
  const reason = "$0 Option (left out; the Job settings can keep them)";
  const zeros = new Map<string, RemovedRow>();
  for (const next of [...placed, ...read]) {
    if (next.kind === "option" && !settings.keep_zero_options && moneyToCents(next.price) === 0) {
      // Leaving it out would keep billing the old price.
      const current = catalog?.options.get(catalogKey(next.plan, next.option)) ?? 0;
      if (current !== 0) {
        next.flags.push({ level: "info", message: `$0 in the documents; the Job charges ${centsToText(current)} now` });
        rows.push(next);
        continue;
      }
      const key = `${next.option}\u0000${next.description}`;
      const same = zeros.get(key);
      if (same) {
        same.plan = `${same.plan}, ${next.plan}`;
      } else {
        const zero = { plan: next.plan, option: next.option, description: next.description, reason };
        zeros.set(key, zero);
        removed.push(zero);
      }
      continue;
    }
    rows.push(next);
  }
  return { ...list, rows, removed };
}

// --- Order -----------------------------------------------------------------------------------

const byCode = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

/** Each Plan line followed by its Options sorted by OPT #; Utility lines (and theirs) after all Plans. */
export function orderRows(rows: PriceRow[]): PriceRow[] {
  const headers: PriceRow[] = [];
  const optionsByPlan = new Map<string, PriceRow[]>();
  const orphanPlans: string[] = [];
  for (const row of rows) {
    if (row.kind === "option") {
      const key = row.plan.toUpperCase();
      if (!optionsByPlan.has(key)) {
        optionsByPlan.set(key, []);
        orphanPlans.push(key);
      }
      optionsByPlan.get(key)!.push(row);
    } else {
      headers.push(row);
    }
  }
  const ordered: PriceRow[] = [];
  const placed = new Set<string>();
  const group = (header: PriceRow) => {
    const key = header.plan.toUpperCase();
    ordered.push(header);
    if (placed.has(key)) return;
    placed.add(key);
    const options = [...(optionsByPlan.get(key) ?? [])].sort((a, b) =>
      byCode(a.option, b.option) || byCode(a.description, b.description)
    );
    ordered.push(...options);
  };
  headers.filter((row) => row.kind === "plan").forEach(group);
  headers.filter((row) => row.kind === "utility").forEach(group);
  for (const key of orphanPlans) {
    if (placed.has(key)) continue;
    placed.add(key);
    ordered.push(...[...optionsByPlan.get(key)!].sort((a, b) => byCode(a.option, b.option)));
  }
  return ordered;
}

// --- Checks ----------------------------------------------------------------------------------

/** "1A" -> "1", "4XC" -> "4X", "121.1444" -> null (no elevation). */
export function basePlan(plan: string): string | null {
  const match = /^(\d[\d.]*X?)([A-Z])$/i.exec(plan.trim());
  return match ? match[1].toUpperCase() : null;
}

function sameDigits(a: number, b: number): boolean {
  if (a === b) return false;
  const digits = (cents: number) => String(Math.abs(cents)).split("").sort().join("");
  return digits(a) === digits(b) && String(Math.abs(a)).length === String(Math.abs(b)).length;
}

function where(row: PriceRow): string {
  return row.kind === "option" ? `Plan ${row.plan}, OPT ${row.option}` : `${row.kind === "utility" ? "Utility" : "Plan"} ${row.plan}`;
}

export interface CheckedPriceList {
  list: PriceList;
  /** What the code found. The reader's own findings stay in list.findings. */
  checks: Finding[];
}

export interface JobFacts {
  /** The Job's Billing Setup bills hardware apart from the Plan price; null when unknown. */
  separateHardware?: boolean | null;
  /** The Plans and Option prices the Job has now; null for a Job that does not exist yet. */
  catalog?: JobCatalog | null;
  /** What the code read exactly from a builder's options list (mergeAddenda). */
  exact?: PriceList | null;
}

/** The reader's answer, shaped, with the Job's decisions applied, ordered and checked. */
export function checkPriceList(raw: unknown, settings: PriceListSettings, job: JobFacts = {}): CheckedPriceList {
  const answer = coercePriceList(raw);
  const { exact, catalog } = job;
  if (exact) {
    answer.files = [...exact.files, ...answer.files.filter((file) => !exact.files.some((own) => own.name === file.name))];
    answer.findings = [...exact.findings, ...answer.findings];
  }
  const shaped = applySettings(answer, settings, catalog, exact?.rows);
  const rows = orderRows(shaped.rows).map((row) => ({ ...row, flags: [...row.flags] }));
  const checks: Finding[] = [];
  const flag = (row: PriceRow, level: FindingLevel, message: string, list = true) => {
    if (!row.flags.some((existing) => existing.message === message)) row.flags.push({ level, message });
    if (list) checks.push({ level, where: where(row), message });
  };

  // Each row on its own.
  for (const row of rows) {
    for (const existing of row.flags) {
      if (existing.level === "error") checks.push({ level: "error", where: where(row), message: existing.message });
    }
    if (!row.plan) flag(row, "error", "No Plan");
    else if (/^plan\s/i.test(row.plan)) flag(row, "warning", `Plan should be the code ("1A"), not "${row.plan}"`);
    if (row.plan.length > MAX_PLAN) flag(row, "error", `The Plan is over ${MAX_PLAN} characters`);
    if (row.kind === "option") {
      if (!row.option) flag(row, "error", "No OPT #");
      if (row.option.length > MAX_OPTION) flag(row, "error", `The OPT # is over ${MAX_OPTION} characters`);
      if (row.description.length > MAX_DESCRIPTION) {
        flag(row, "error", `The description is over ${MAX_DESCRIPTION} characters`);
      }
      if (row.hardware_price !== null) {
        flag(row, "warning", "A hardware price on an Option is not saved: the Option price must include it");
        row.hardware_price = null;
      }
      if (moneyToCents(row.price) === 0 && settings.keep_zero_options) flag(row, "info", "$0 Option kept (Job settings)", false);
    } else {
      // "1" as the name of Plan "1A" is the Plan number, not a name (KB, Trumark and Toll have real ones).
      const base = basePlan(row.plan);
      if (row.plan_name && (row.plan_name.toUpperCase() === row.plan.toUpperCase() || (base && row.plan_name.toUpperCase() === base))) {
        flag(row, "info", `Plan name "${row.plan_name}" is only the Plan number: left blank`, false);
        row.plan_name = "";
      }
      if (row.plan_name.length > MAX_PLAN_NAME) flag(row, "error", `The Plan name is over ${MAX_PLAN_NAME} characters`);
      const cents = moneyToCents(row.price);
      if (cents !== null && cents < 0) flag(row, "error", "A Plan price cannot be negative");
      const hardware = moneyToCents(row.hardware_price);
      if (hardware !== null && hardware < 0) flag(row, "error", "A hardware price cannot be negative");
      if (row.kind === "plan" && job.separateHardware === true && row.hardware_price === null) {
        flag(row, "warning", "The Job's Billing Setup bills hardware separately, and this Plan line has no hardware price", false);
      }
      if (job.separateHardware === false && row.hardware_price !== null) {
        flag(row, "warning", "The Job's Billing Setup does not bill hardware separately: this hardware price would be billed on top of the Plan price", false);
      }
    }
    if (row.price === null && !row.flags.some((existing) => existing.message.startsWith("Price:"))) {
      flag(row, "error", "No price: fix it in the documents or leave the row out");
    }
    if (row.price !== null && !row.source) flag(row, "error", "The price has no source");
  }

  // Plan lines.
  const planLines = rows.filter((row) => row.kind !== "option");
  const linesByPlan = new Map<string, PriceRow[]>();
  for (const row of planLines) {
    const key = row.plan.toUpperCase();
    linesByPlan.set(key, [...(linesByPlan.get(key) ?? []), row]);
  }
  for (const [plan, lines] of linesByPlan) {
    if (lines.length > 1) lines.forEach((row) => flag(row, "error", `Plan ${plan} has ${lines.length} Plan lines`, row === lines[0]));
  }

  // Options: a Plan line for each, no repeats.
  const options = rows.filter((row) => row.kind === "option");
  const seen = new Map<string, PriceRow>();
  const codes = new Map<string, Set<string>>();
  const jobPlans = new Set((catalog?.plans ?? []).map((plan) => plan.toUpperCase()));
  const onlyInJob = new Set<string>();
  const nowhere = new Map<string, number>();
  for (const row of options) {
    const planKey = row.plan.toUpperCase();
    if (!linesByPlan.has(planKey)) {
      if (jobPlans.has(planKey)) {
        onlyInJob.add(row.plan);
      } else {
        flag(row, "error", `Plan ${row.plan} has no Plan line`, false);
        nowhere.set(row.plan, (nowhere.get(row.plan) ?? 0) + 1);
      }
    }
    const key = `${planKey}\u0000${row.option.toUpperCase()}\u0000${row.description.toLowerCase()}`;
    const first = seen.get(key);
    if (first) {
      flag(row, "error", `OPT ${row.option} is repeated under Plan ${row.plan}`);
    } else {
      seen.set(key, row);
    }
    const codeKey = `${planKey}\u0000${row.option.toUpperCase()}`;
    const descriptions = codes.get(codeKey) ?? new Set<string>();
    descriptions.add(row.description.toLowerCase());
    codes.set(codeKey, descriptions);
    const planLine = linesByPlan.get(planKey)?.[0];
    const cents = moneyToCents(row.price);
    if (planLine && cents !== null && cents !== 0 && cents === moneyToCents(planLine.price)) {
      flag(row, "warning", "The Option has the same price as its Plan: a shifted row?");
    }
  }
  if (onlyInJob.size > 0) {
    checks.push({
      level: "info",
      where: "Plans",
      message: `The documents have no base price for ${[...onlyInJob].sort(byCode).join(", ")}: only their Options are compared, and the Plan prices stay as they are`,
    });
  }
  for (const [plan, count] of nowhere) {
    checks.push({
      level: "error",
      where: `Plan ${plan}`,
      message: `${count} ${count === 1 ? "Option is" : "Options are"} for Plan ${plan}, which has no Plan line in the documents and is not in the Job. Read them together with the document that has the base prices, or create its elevations first`,
    });
  }
  for (const [key, descriptions] of codes) {
    if (descriptions.size > 1) {
      const [plan, option] = key.split("\u0000");
      checks.push({
        level: "info",
        where: `Plan ${plan}, OPT ${option}`,
        message: `OPT ${option} is under Plan ${plan} ${descriptions.size} times with different descriptions`,
      });
    }
  }

  // Elevations of one Plan.
  const plans = planLines.filter((row) => row.kind === "plan");
  const elevations = new Map<string, PriceRow[]>();
  for (const row of plans) {
    const base = basePlan(row.plan);
    if (base) elevations.set(base, [...(elevations.get(base) ?? []), row]);
  }
  const optionCodesOf = (plan: string) =>
    new Set(options.filter((row) => row.plan.toUpperCase() === plan.toUpperCase()).map((row) => row.option.toUpperCase()));

  for (const [base, group] of elevations) {
    if (group.length < 2) continue;
    const prices = group.map((row) => moneyToCents(row.price));
    const counts = new Map<number, number>();
    prices.forEach((cents) => cents !== null && counts.set(cents, (counts.get(cents) ?? 0) + 1));
    if (counts.size > 1) {
      const [usual] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      const listed = group.map((row) => `${row.plan} ${row.price ?? "?"}`).join(", ");
      checks.push({ level: "info", where: `Plan ${base}`, message: `Its elevations have different prices: ${listed}` });
      for (const row of group) {
        const cents = moneyToCents(row.price);
        if (cents === null || cents === usual) continue;
        const other = plans.find((candidate) =>
          basePlan(candidate.plan) !== base && moneyToCents(candidate.price) === cents
        );
        if (other) {
          flag(row, "warning", `Same price as Plan ${other.plan} (${other.price}), unlike the other elevations: a shifted row?`);
        } else if (sameDigits(cents, usual)) {
          flag(row, "warning", `${row.price} has the digits of ${centsToText(usual)}, the price of the other elevations: swapped digits?`);
        }
      }
    }

    const sets = group.map((row) => ({ row, codes: optionCodesOf(row.plan) }));
    const all = new Set(sets.flatMap((entry) => [...entry.codes]));
    for (const { row, codes: own } of sets) {
      const missing = [...all].filter((code) => !own.has(code)).sort(byCode);
      if (missing.length > 0) {
        flag(row, "warning", `Missing Options the other elevations of Plan ${base} have: ${missing.join(", ")}`);
      }
    }
  }

  // Options most Plans have, counted by Plan (its elevations together): the elevation check above
  // already reports an Option missing on some elevations of a Plan. Many Options are for some Plans
  // only, so this is information, not a warning.
  const planKey = (code: string) => basePlan(code) ?? code.toUpperCase();
  const basePlans = [...new Set(plans.map((plan) => planKey(plan.plan)))];
  if (basePlans.length >= 3) {
    const plansWith = new Map<string, Set<string>>();
    for (const row of options) {
      if (!plans.some((plan) => plan.plan.toUpperCase() === row.plan.toUpperCase())) continue;
      const code = row.option.toUpperCase();
      plansWith.set(code, (plansWith.get(code) ?? new Set()).add(planKey(row.plan)));
    }
    for (const [code, with_] of plansWith) {
      if (with_.size === basePlans.length || with_.size < Math.max(2, Math.ceil(basePlans.length * 0.75))) continue;
      const missing = basePlans.filter((plan) => !with_.has(plan));
      checks.push({
        level: "info",
        where: `OPT ${code}`,
        message: `On ${with_.size} of ${basePlans.length} Plans; not on Plan ${missing.join(", ")}. If it is for all Plans, it goes under every elevation`,
      });
    }
  }

  // What the reader left out as standard or not offered, when the Job charges for it.
  const listed = new Set(options.map((row) => catalogKey(row.plan, row.option)));
  const known = knownPlans(planLines, catalog ?? null);
  for (const row of shaped.removed) {
    if (!row.option || !catalog) continue;
    const charged = splitPlans(row.plan).flatMap((plan) => expandPlan(plan, known)).filter((plan) => {
      const key = catalogKey(plan, row.option);
      return (catalog.options.get(key) ?? 0) !== 0 && !listed.has(key);
    });
    if (charged.length === 0) continue;
    checks.push({
      level: "warning",
      where: `OPT ${row.option}`,
      message: `Left out by the reader (${row.reason || "no reason given"}), but the Job charges for it on ${charged.join(", ")}: check whether that price should stay`,
    });
  }

  // Options the Job charges for that a document without base prices no longer brings. With a Plan line
  // in the documents, the comparison with the Job lists them (apply_price_list_import).
  if (catalog && onlyInJob.size > 0) {
    const mentioned = new Set(shaped.removed.flatMap((row) =>
      splitPlans(row.plan).flatMap((plan) => expandPlan(plan, known)).map((plan) => catalogKey(plan, row.option))
    ));
    const gone = new Map<string, string[]>();
    for (const plan of catalog.plans.filter((code) => onlyInJob.has(code))) {
      for (const [key, cents] of catalog.options) {
        const [own, option] = key.split("\u0000");
        if (own !== plan.toUpperCase() || !cents || listed.has(key) || mentioned.has(key)) continue;
        gone.set(option, [...(gone.get(option) ?? []), `${plan} ${centsToText(cents)}`]);
      }
    }
    for (const [option, prices] of [...gone].sort((a, b) => byCode(a[0], b[0])).slice(0, MAX_GONE)) {
      checks.push({
        level: "warning",
        where: `OPT ${option}`,
        message: `The Job charges for it (${prices.join(", ")}) and these documents do not mention it. Its price stays as it is`,
      });
    }
    if (gone.size > MAX_GONE) {
      checks.push({ level: "warning", where: "Options", message: `${gone.size - MAX_GONE} more Options the Job charges for are not in these documents` });
    }
  }

  return { list: { ...shaped, rows }, checks };
}

/** Whether any row or check stops the list from being applied as it is. */
export function errorCount(checked: CheckedPriceList): number {
  return checked.list.rows.filter((row) => row.flags.some((flag) => flag.level === "error")).length;
}
