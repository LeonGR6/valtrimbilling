import type { PriceRow } from "./priceListTypes.ts";

// Documents write an Option once for several Plans: "Plan 0001, elevation +", "ALL PLANS". A reader
// keeps it that way (so a long list stays short) and the code gives it to each elevation here:
//
//   "1A, 1B"   those two
//   "1*"       every elevation of Plan 1
//   "*"        every Plan
//
// The elevations come from the Plan lines of the same read and from the Plans the Job already has.
// Pure: no network, no database.

/** What the Job has now, to complete a list that only brings Options and to notice what it stops charging. */
export interface JobCatalog {
  /** Codes of the active Plans. */
  plans: string[];
  /** Current price in cents by catalogKey(plan, option); null when it has none or does not apply. */
  options: Map<string, number | null>;
}

export function catalogKey(plan: string, option: string): string {
  return `${plan.trim().toUpperCase()}\u0000${option.trim().toUpperCase()}`;
}

const UTILITY = /^(util|utility|utilities|building|bldg|closet)\b/i;

/** "1A" -> "1", "2CS" -> "2", "1XA" -> "1X", "1851-ADA" -> "1851"; "1X" and "UTILITY" are their own. */
export function planNumber(plan: string): string {
  const text = plan.trim().toUpperCase();
  const match = /^(\d[\d.]*X?)-?([A-Z]{1,3})$/.exec(text);
  return match && match[2] !== "X" ? match[1] : text;
}

/** The codes a Plan cell names: "1A, 1B" -> ["1A", "1B"]. */
export function splitPlans(plan: string): string[] {
  const codes = plan.split(/\s*[,;]\s*/).filter(Boolean);
  return codes.length > 0 ? [...new Set(codes)] : [plan];
}

export function isWildcard(plan: string): boolean {
  return /[*+]$/.test(plan.trim());
}

/** The Plans a code stands for. A Plan whose elevations nobody lists stays as its number ("1"). */
export function expandPlan(plan: string, known: string[]): string[] {
  const text = plan.trim();
  if (!isWildcard(text)) return [text];
  const number = text.slice(0, -1).replace(/[\s-]+$/, "").toUpperCase();
  const matches = number === ""
    ? known.filter((code) => !UTILITY.test(code))
    : known.filter((code) => planNumber(code) === number);
  return matches.length > 0 ? matches : [number || text];
}

/** Every Plan code the read and the Job have, once, in the order they appear. */
export function knownPlans(rows: Pick<PriceRow, "kind" | "plan">[], catalog: JobCatalog | null): string[] {
  const codes = new Map<string, string>();
  const add = (code: string) => {
    if (code && !isWildcard(code) && !codes.has(code.toUpperCase())) codes.set(code.toUpperCase(), code);
  };
  rows.filter((row) => row.kind === "plan").forEach((row) => add(row.plan));
  // The Job's own building lines ("C200") are not Plans an "all Plans" Option goes under.
  const own = catalog?.plans ?? [];
  const numbered = own.filter((code) => /^\d/.test(code));
  (numbered.length > 0 ? numbered : own).forEach(add);
  return [...codes.values()];
}
