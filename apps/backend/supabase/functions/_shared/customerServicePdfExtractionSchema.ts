import customerServicePdfExtractionJsonSchema from "./customerServicePdfExtraction.schema.json" with {
  type: "json",
};
import { californiaClockAt } from "./customerServiceScheduling.mjs";

export const CUSTOMER_SERVICE_PDF_EXTRACTION_SCHEMA_VERSION = "1.0" as const;

export const customerServicePdfDocumentTypes = [
  "HOMEOWNER_WARRANTY_REQUEST",
  "WORK_ORDER",
  "EMAIL_EXPORT",
  "OTHER",
  "UNKNOWN",
] as const;

export const customerServicePdfContactRoles = [
  "HOMEOWNER",
  "PRIMARY_CONTACT",
  "BUILDER_CONTACT",
  "WARRANTY_REP",
  "OTHER",
  "UNKNOWN",
] as const;

export const customerServicePdfPhoneTypes = [
  "HOME",
  "MOBILE",
  "WORK",
  "OTHER",
  "UNKNOWN",
] as const;

export const customerServicePdfServiceKinds = [
  "Adjustment",
  "Replacement",
  "Paid Extra",
] as const;

export const customerServicePdfWorkTypes = [
  "Exterior Frames",
  "Doors",
  "Moldings",
  "Hardware",
  "Weatherstripping",
  "Shelving",
] as const;

export const customerServicePdfServiceTasks = [
  "GENERAL_FIX",
  "EXTERIOR_DOOR_REPLACEMENT",
  "EXTERIOR_FRAME_REPLACEMENT",
  "SHUTTER_REPLACEMENT",
  "SHELVING_REPLACEMENT",
] as const;

export type CustomerServicePdfDocumentType =
  typeof customerServicePdfDocumentTypes[number];
export type CustomerServicePdfContactRole =
  typeof customerServicePdfContactRoles[number];
export type CustomerServicePdfPhoneType =
  typeof customerServicePdfPhoneTypes[number];
export type CustomerServicePdfServiceKind =
  typeof customerServicePdfServiceKinds[number];
export type CustomerServicePdfWorkType =
  typeof customerServicePdfWorkTypes[number];
export type CustomerServicePdfServiceTask =
  typeof customerServicePdfServiceTasks[number];

export interface CustomerServicePdfDocument {
  documentType: CustomerServicePdfDocumentType;
  issuerName: string | null;
  documentTitle: string | null;
  workOrderNumbers: string[];
  orderDate: string | null;
  scheduledDate: string | null;
  sourceEmailSentDate: string | null;
  sourceEmailFrom: string | null;
  sourceEmailSubject: string | null;
}

export interface CustomerServicePdfAddress {
  street: string | null;
  unit: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  formatted: string | null;
}

export interface CustomerServicePdfCoordinates {
  raw: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface CustomerServicePdfProperty {
  builderName: string | null;
  communityName: string | null;
  lotNumber: string | null;
  model: string | null;
  address: CustomerServicePdfAddress;
  coordinates: CustomerServicePdfCoordinates;
}

export interface CustomerServicePdfPhone {
  type: CustomerServicePdfPhoneType;
  number: string;
}

export interface CustomerServicePdfContact {
  role: CustomerServicePdfContactRole;
  name: string | null;
  phones: CustomerServicePdfPhone[];
  email: string | null;
  sourceLabel: string | null;
  sourcePage: number | null;
}

export interface CustomerServicePdfServiceItem {
  sourceItemNumber: string | null;
  description: string | null;
  requestedAction: string | null;
  location: string | null;
  assignedVendor: string | null;
  assignedToValtrim: boolean | null;
  sourceCategory: string | null;
  suggestedServiceKind: CustomerServicePdfServiceKind | null;
  suggestedWorkType: CustomerServicePdfWorkType | null;
  suggestedServiceTask: CustomerServicePdfServiceTask | null;
  sourcePage: number | null;
  reviewReasons: string[];
}

export interface CustomerServicePdfExtraction {
  schemaVersion: typeof CUSTOMER_SERVICE_PDF_EXTRACTION_SCHEMA_VERSION;
  document: CustomerServicePdfDocument;
  property: CustomerServicePdfProperty;
  contacts: CustomerServicePdfContact[];
  serviceItems: CustomerServicePdfServiceItem[];
  warnings: string[];
}

export { customerServicePdfExtractionJsonSchema };

export class CustomerServicePdfExtractionValidationError extends Error {
  constructor(readonly path: string, detail = "has an invalid value") {
    super(`Customer Service PDF extraction ${path} ${detail}.`);
    this.name = "CustomerServicePdfExtractionValidationError";
  }
}

type UnknownRecord = Record<string, unknown>;

function record(value: unknown, path: string): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CustomerServicePdfExtractionValidationError(
      path,
      "must be an object",
    );
  }
  return value as UnknownRecord;
}

function onlyKeys(value: UnknownRecord, keys: readonly string[], path: string) {
  const allowed = new Set(keys);
  const extra = Object.keys(value).find((key) => !allowed.has(key));
  if (extra) {
    throw new CustomerServicePdfExtractionValidationError(
      `${path}.${extra}`,
      "is not allowed",
    );
  }
}

function field(value: UnknownRecord, key: string, path: string): unknown {
  if (!Object.hasOwn(value, key)) {
    throw new CustomerServicePdfExtractionValidationError(
      `${path}.${key}`,
      "is required",
    );
  }
  return value[key];
}

// Finding 12 (22 Dec 2026): an empty text stays pending and one that is too long keeps its
// beginning, with a note for the reviewer, instead of failing the whole email. An email address
// is never cut (keepStart false): half an address could belong to someone else.
function nullableText(
  value: unknown,
  path: string,
  maximumLength: number,
  notes: string[],
  keepStart = true,
): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new CustomerServicePdfExtractionValidationError(
      path,
      "must be text or null",
    );
  }
  const normalized = value.trim();
  if (normalized.length <= maximumLength) return normalized || null;
  notes.push(
    `The ${path} was longer than ${maximumLength} characters; ${
      keepStart ? "only its beginning was kept" : "it was left empty"
    }. Check the original.`,
  );
  // Never end in half a character: the database refuses it.
  return keepStart ? normalized.slice(0, maximumLength).replace(/[\uD800-\uDBFF]$/, "").trim() : null;
}

function textArray(
  value: unknown,
  path: string,
  maximumItems: number,
  maximumItemLength: number,
  notes: string[],
): string[] {
  if (!Array.isArray(value)) {
    throw new CustomerServicePdfExtractionValidationError(path, "must be an array");
  }
  const items = value
    .map((item, index) => nullableText(item, `${path}[${index}]`, maximumItemLength, notes))
    .filter((item) => item !== null);
  if (items.length > maximumItems) {
    notes.push(`The ${path} had more than ${maximumItems} values; only the first ones were kept. Check the original.`);
  }
  return items.slice(0, maximumItems);
}

function enumValue<const T extends readonly string[]>(
  value: unknown,
  options: T,
  path: string,
): T[number] {
  if (typeof value !== "string" || !options.includes(value)) {
    throw new CustomerServicePdfExtractionValidationError(
      path,
      `must be one of: ${options.join(", ")}`,
    );
  }
  return value as T[number];
}

function nullableEnumValue<const T extends readonly string[]>(
  value: unknown,
  options: T,
  path: string,
): T[number] | null {
  return value === null || value === "" ? null : enumValue(value, options, path);
}

function nullableInteger(value: unknown, path: string): number | null {
  if (value === null) return null;
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new CustomerServicePdfExtractionValidationError(
      path,
      "must be a positive integer or null",
    );
  }
  return value as number;
}

function nullableCoordinate(
  value: unknown,
  path: string,
  minimum: number,
  maximum: number,
): number | null {
  if (value === null) return null;
  if (
    typeof value !== "number" || !Number.isFinite(value) ||
    value < minimum || value > maximum
  ) {
    throw new CustomerServicePdfExtractionValidationError(
      path,
      `must be between ${minimum} and ${maximum}, or null`,
    );
  }
  return value;
}

function nullableBoolean(value: unknown, path: string): boolean | null {
  if (value === null || typeof value === "boolean") return value;
  throw new CustomerServicePdfExtractionValidationError(
    path,
    "must be true, false or null",
  );
}

const monthNumbers: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function calendarDay(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.toISOString().slice(0, 10)
    : null;
}

// A document date as YYYY-MM-DD. The model sometimes returns the date with its time
// ("2026-10-19T17:15"), in US form ("10/19/2026") or with the month name ("Monday,
// October 19, 2026 5:15 PM"); those are read as the same day. Anything else becomes
// null with a warning for the reviewer instead of failing the whole import (decided
// 23 Nov 2026: one unreadable date must not stop the PDF from being analyzed).
function documentDate(value: unknown, path: string, warnings: string[]): string | null {
  if (value === null) return null;
  const text = typeof value === "string" ? value.trim() : "";
  if (typeof value === "string" && !text) return null;
  let day: string | null = null;
  // A time with its zone ("2026-12-08T01:30:00Z") is an instant: its day is the
  // California day, not the UTC one (M4, 7 Dec 2026). A time without a zone is
  // already the clock the document shows, so its written day stands.
  const zoned = /^((\d{4})-(\d{2})-(\d{2}))[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}:?\d{2})$/iu
    .exec(text);
  if (zoned && calendarDay(Number(zoned[2]), Number(zoned[3]), Number(zoned[4]))) {
    const zone = zoned[6].toUpperCase() === "Z" ? "Z" : zoned[6].replace(/^([+-]\d{2}):?(\d{2})$/u, "$1:$2");
    const instant = new Date(`${zoned[1]}T${zoned[5]}${zone}`);
    if (Number.isFinite(instant.getTime())) return californiaClockAt(instant).date;
  }
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/u.exec(text);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/u.exec(text);
  const named = /(?:^|[\s,])([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})(?:\D|$)/u.exec(text);
  if (iso) day = calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  else if (us) {
    const year = Number(us[3]) + (us[3].length === 2 ? 2000 : 0);
    day = calendarDay(year, Number(us[1]), Number(us[2]));
  } else if (named) {
    const month = monthNumbers[named[1].slice(0, 3).toLowerCase()];
    if (month) day = calendarDay(Number(named[3]), month, Number(named[2]));
  }
  if (!day) {
    const shown = text ? `"${text.slice(0, 60)}"` : "a value that is not text";
    warnings.push(`The ${path} could not be read (${shown}); it was left empty for review.`);
  }
  return day;
}

function parseDocument(value: unknown, warnings: string[]): CustomerServicePdfDocument {
  const path = "document";
  const source = record(value, path);
  onlyKeys(source, [
    "documentType",
    "issuerName",
    "documentTitle",
    "workOrderNumbers",
    "orderDate",
    "scheduledDate",
    "sourceEmailSentDate",
    "sourceEmailFrom",
    "sourceEmailSubject",
  ], path);
  return {
    documentType: enumValue(
      field(source, "documentType", path),
      customerServicePdfDocumentTypes,
      `${path}.documentType`,
    ),
    issuerName: nullableText(
      field(source, "issuerName", path),
      `${path}.issuerName`,
      200,
      warnings,
    ),
    documentTitle: nullableText(
      field(source, "documentTitle", path),
      `${path}.documentTitle`,
      250,
      warnings,
    ),
    workOrderNumbers: textArray(
      field(source, "workOrderNumbers", path),
      `${path}.workOrderNumbers`,
      20,
      100,
      warnings,
    ),
    orderDate: documentDate(
      field(source, "orderDate", path),
      `${path}.orderDate`,
      warnings,
    ),
    scheduledDate: documentDate(
      field(source, "scheduledDate", path),
      `${path}.scheduledDate`,
      warnings,
    ),
    sourceEmailSentDate: documentDate(
      field(source, "sourceEmailSentDate", path),
      `${path}.sourceEmailSentDate`,
      warnings,
    ),
    sourceEmailFrom: nullableText(
      field(source, "sourceEmailFrom", path),
      `${path}.sourceEmailFrom`,
      200,
      warnings,
    ),
    sourceEmailSubject: nullableText(
      field(source, "sourceEmailSubject", path),
      `${path}.sourceEmailSubject`,
      250,
      warnings,
    ),
  };
}

function parseAddress(value: unknown, warnings: string[]): CustomerServicePdfAddress {
  const path = "property.address";
  const source = record(value, path);
  onlyKeys(source, [
    "street",
    "unit",
    "city",
    "state",
    "postalCode",
    "formatted",
  ], path);
  return {
    street: nullableText(field(source, "street", path), `${path}.street`, 250, warnings),
    unit: nullableText(field(source, "unit", path), `${path}.unit`, 100, warnings),
    city: nullableText(field(source, "city", path), `${path}.city`, 120, warnings),
    state: nullableText(field(source, "state", path), `${path}.state`, 80, warnings),
    postalCode: nullableText(
      field(source, "postalCode", path),
      `${path}.postalCode`,
      20,
      warnings,
    ),
    formatted: nullableText(
      field(source, "formatted", path),
      `${path}.formatted`,
      500,
      warnings,
    ),
  };
}

function parseCoordinates(value: unknown, warnings: string[]): CustomerServicePdfCoordinates {
  const path = "property.coordinates";
  const source = record(value, path);
  onlyKeys(source, ["raw", "latitude", "longitude"], path);
  return {
    raw: nullableText(field(source, "raw", path), `${path}.raw`, 100, warnings),
    latitude: nullableCoordinate(
      field(source, "latitude", path),
      `${path}.latitude`,
      -90,
      90,
    ),
    longitude: nullableCoordinate(
      field(source, "longitude", path),
      `${path}.longitude`,
      -180,
      180,
    ),
  };
}

function parseProperty(value: unknown, warnings: string[]): CustomerServicePdfProperty {
  const path = "property";
  const source = record(value, path);
  onlyKeys(source, [
    "builderName",
    "communityName",
    "lotNumber",
    "model",
    "address",
    "coordinates",
  ], path);
  return {
    builderName: nullableText(
      field(source, "builderName", path),
      `${path}.builderName`,
      200,
      warnings,
    ),
    communityName: nullableText(
      field(source, "communityName", path),
      `${path}.communityName`,
      200,
      warnings,
    ),
    lotNumber: nullableText(
      field(source, "lotNumber", path),
      `${path}.lotNumber`,
      80,
      warnings,
    ),
    model: nullableText(field(source, "model", path), `${path}.model`, 100, warnings),
    address: parseAddress(field(source, "address", path), warnings),
    coordinates: parseCoordinates(field(source, "coordinates", path), warnings),
  };
}

function parsePhones(
  value: unknown,
  contactPath: string,
  warnings: string[],
): CustomerServicePdfPhone[] {
  const path = `${contactPath}.phones`;
  if (!Array.isArray(value) || value.length > 10) {
    throw new CustomerServicePdfExtractionValidationError(
      path,
      "must be an array with at most 10 items",
    );
  }
  return value.flatMap((item, index) => {
    const itemPath = `${path}[${index}]`;
    const source = record(item, itemPath);
    onlyKeys(source, ["type", "number"], itemPath);
    const type = enumValue(
      field(source, "type", itemPath),
      customerServicePdfPhoneTypes,
      `${itemPath}.type`,
    );
    const number = nullableText(
      field(source, "number", itemPath),
      `${itemPath}.number`,
      50,
      warnings,
    );
    return number === null ? [] : [{ type, number }];
  });
}

function parseContacts(value: unknown, warnings: string[]): CustomerServicePdfContact[] {
  const path = "contacts";
  if (!Array.isArray(value) || value.length > 20) {
    throw new CustomerServicePdfExtractionValidationError(
      path,
      "must be an array with at most 20 items",
    );
  }
  return value.map((item, index) => {
    const itemPath = `${path}[${index}]`;
    const source = record(item, itemPath);
    onlyKeys(source, [
      "role",
      "name",
      "phones",
      "email",
      "sourceLabel",
      "sourcePage",
    ], itemPath);
    return {
      role: enumValue(
        field(source, "role", itemPath),
        customerServicePdfContactRoles,
        `${itemPath}.role`,
      ),
      name: nullableText(
        field(source, "name", itemPath),
        `${itemPath}.name`,
        200,
        warnings,
      ),
      phones: parsePhones(field(source, "phones", itemPath), itemPath, warnings),
      email: nullableText(
        field(source, "email", itemPath),
        `${itemPath}.email`,
        200,
        warnings,
        false,
      ),
      sourceLabel: nullableText(
        field(source, "sourceLabel", itemPath),
        `${itemPath}.sourceLabel`,
        100,
        warnings,
      ),
      sourcePage: nullableInteger(
        field(source, "sourcePage", itemPath),
        `${itemPath}.sourcePage`,
      ),
    };
  });
}

function parseServiceItems(value: unknown, warnings: string[]): CustomerServicePdfServiceItem[] {
  const path = "serviceItems";
  if (!Array.isArray(value) || value.length > 100) {
    throw new CustomerServicePdfExtractionValidationError(
      path,
      "must be an array with at most 100 items",
    );
  }
  return value.map((item, index) => {
    const itemPath = `${path}[${index}]`;
    const source = record(item, itemPath);
    onlyKeys(source, [
      "sourceItemNumber",
      "description",
      "requestedAction",
      "location",
      "assignedVendor",
      "assignedToValtrim",
      "sourceCategory",
      "suggestedServiceKind",
      "suggestedWorkType",
      "suggestedServiceTask",
      "sourcePage",
      "reviewReasons",
    ], itemPath);
    return {
      sourceItemNumber: nullableText(
        field(source, "sourceItemNumber", itemPath),
        `${itemPath}.sourceItemNumber`,
        100,
        warnings,
      ),
      description: nullableText(
        field(source, "description", itemPath),
        `${itemPath}.description`,
        4000,
        warnings,
      ),
      requestedAction: nullableText(
        field(source, "requestedAction", itemPath),
        `${itemPath}.requestedAction`,
        2000,
        warnings,
      ),
      location: nullableText(
        field(source, "location", itemPath),
        `${itemPath}.location`,
        500,
        warnings,
      ),
      assignedVendor: nullableText(
        field(source, "assignedVendor", itemPath),
        `${itemPath}.assignedVendor`,
        200,
        warnings,
      ),
      assignedToValtrim: nullableBoolean(
        field(source, "assignedToValtrim", itemPath),
        `${itemPath}.assignedToValtrim`,
      ),
      sourceCategory: nullableText(
        field(source, "sourceCategory", itemPath),
        `${itemPath}.sourceCategory`,
        200,
        warnings,
      ),
      suggestedServiceKind: nullableEnumValue(
        field(source, "suggestedServiceKind", itemPath),
        customerServicePdfServiceKinds,
        `${itemPath}.suggestedServiceKind`,
      ),
      suggestedWorkType: nullableEnumValue(
        field(source, "suggestedWorkType", itemPath),
        customerServicePdfWorkTypes,
        `${itemPath}.suggestedWorkType`,
      ),
      suggestedServiceTask: nullableEnumValue(
        field(source, "suggestedServiceTask", itemPath),
        customerServicePdfServiceTasks,
        `${itemPath}.suggestedServiceTask`,
      ),
      sourcePage: nullableInteger(
        field(source, "sourcePage", itemPath),
        `${itemPath}.sourcePage`,
      ),
      reviewReasons: textArray(
        field(source, "reviewReasons", itemPath),
        `${itemPath}.reviewReasons`,
        20,
        500,
        [],
      ),
    };
  });
}

export function parseCustomerServicePdfExtraction(
  value: unknown,
): CustomerServicePdfExtraction {
  const source = record(value, "root");
  onlyKeys(source, [
    "schemaVersion",
    "document",
    "property",
    "contacts",
    "serviceItems",
    "warnings",
  ], "root");

  const schemaVersion = field(source, "schemaVersion", "root");
  if (schemaVersion !== CUSTOMER_SERVICE_PDF_EXTRACTION_SCHEMA_VERSION) {
    throw new CustomerServicePdfExtractionValidationError(
      "schemaVersion",
      `must be ${CUSTOMER_SERVICE_PDF_EXTRACTION_SCHEMA_VERSION}`,
    );
  }

  // What could not be read as it came: unreadable dates and texts that were too long.
  const notes: string[] = [];
  const document = parseDocument(field(source, "document", "root"), notes);
  const property = parseProperty(field(source, "property", "root"), notes);
  const contacts = parseContacts(field(source, "contacts", "root"), notes);
  const serviceItems = parseServiceItems(field(source, "serviceItems", "root"), notes);
  const warnings = textArray(
    field(source, "warnings", "root"),
    "warnings",
    50,
    500,
    [],
  );
  return {
    schemaVersion,
    document,
    property,
    contacts,
    serviceItems,
    // The model's own warnings first; the notes after, within the limit and never left out.
    warnings: [...warnings.slice(0, Math.max(0, 50 - notes.length)), ...notes].slice(0, 50),
  };
}
