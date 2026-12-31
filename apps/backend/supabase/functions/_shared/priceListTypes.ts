// The shapes of a price list import: what a reader (code or AI) returns for one Job, and what the
// code checks add to it. The layout follows the reader's instructions (priceListPrompt.ts): one Plan
// line per elevation followed by its Options, then the Utility buildings.

export type RowKind = "plan" | "option" | "utility";
export type FindingLevel = "error" | "warning" | "info";

/** One line of the price list. Prices are text with 2 decimals ("1234.50", "-94.00") or null. */
export interface PriceRow {
  kind: RowKind;
  plan: string;
  option: string;
  description: string;
  plan_name: string;
  price: string | null;
  hardware_price: string | null;
  /** What the reader wrote about the row. */
  check: string;
  /** Where the price comes from: "file name, page or sheet!row". */
  source: string;
  /** What the code checks found on this row. */
  flags: RowFlag[];
}

export interface RowFlag {
  level: FindingLevel;
  message: string;
}

export interface ReadFile {
  name: string;
  type: string;
  date: string;
  used_for: string;
}

export interface RemovedRow {
  plan: string;
  option: string;
  description: string;
  reason: string;
}

export interface BillingTerms {
  retention: string;
  wrap: string;
  draws: string;
  cutoff: string;
  payment_terms: string;
  documents: string;
}

export interface Finding {
  level: FindingLevel;
  where: string;
  message: string;
}

export type JobFactKey =
  | "builder"
  | "community"
  | "project_number"
  | "contract_number"
  | "effective_date"
  | "expiry_date"
  | "address"
  | "superintendent"
  | "superintendent_phone"
  | "superintendent_email";

/** Something the documents say about the Job itself, to fill the form of a new Job. */
export interface JobFact {
  key: JobFactKey;
  value: string;
  source: string;
  by: "code" | "ai";
  /** Found in a file's text: false when it is not there, null when no text can be searched (scans). */
  printed: boolean | null;
}

export interface PriceList {
  job: string;
  /** Only for documents read before their Job exists. */
  job_facts?: JobFact[];
  files: ReadFile[];
  rows: PriceRow[];
  removed: RemovedRow[];
  billing_terms: BillingTerms;
  findings: Finding[];
  questions: string[];
}

/** The decisions Valtrim made for a Job (valtrim.price_list_settings). */
export interface PriceListSettings {
  plan_renames: { from: string; to: string }[];
  keep_zero_options: boolean;
  notes: string | null;
}

export const EMPTY_SETTINGS: PriceListSettings = { plan_renames: [], keep_zero_options: false, notes: null };

export const BILLING_TERM_KEYS: (keyof BillingTerms)[] = [
  "retention",
  "wrap",
  "draws",
  "cutoff",
  "payment_terms",
  "documents",
];

export class PriceListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PriceListError";
  }
}
