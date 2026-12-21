// The PDF of a Package as the Builder receives it, joined here from what is saved: the invoice QuickBooks gave,
// the Release, the Payment Schedule and the Purchase Orders. The browser never sends a PDF. It says which
// documents it showed to the person (with the fingerprint of the saved ones), and each one is looked up again:
// it has to belong to this Package, to its Job or to its Extra / CO.
//
// The invoice is the one that matters most: only the server writes it to Storage (the insert policy of
// package-documents lets people write the release and payment_schedule folders only), so it cannot be a made-up one.

import { PDFDocument } from "npm:@cantoo/pdf-lib@2.11.1";

export const MAX_PURCHASE_ORDERS = 60;
/** What the documents may weigh before joining, so a send cannot run the function out of memory. */
export const MAX_SOURCE_BYTES = 40 * 1024 * 1024;

const SHA256 = /^[0-9a-f]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

export type SavedDocumentKind = "invoice" | "release" | "schedule";

const SAVED_DOCUMENTS: Record<SavedDocumentKind, { type: string; folder: string; name: string }> = {
  invoice: { type: "INVOICE", folder: "invoice", name: "invoice" },
  release: { type: "RELEASE", folder: "release", name: "Release" },
  schedule: { type: "PAYMENT_SCHEDULE", folder: "payment_schedule", name: "Payment Schedule" },
};

/** What goes into the PDF: the fingerprint of each saved document (null leaves it out) and the Purchase Orders. */
export interface PackageSelection {
  invoice: string | null;
  release: string | null;
  schedule: string | null;
  /** Job documents (Purchase Orders behind the options). */
  purchaseOrders: string[];
  /** Builder POs behind the lines of an Extra / CO. */
  changeOrderPos: number[];
}

export interface PackageToSend {
  id: number;
  jobId: number;
  packageType: string;
  changeOrderId: number | null;
}

export interface StoredPdf {
  bucket: string;
  path: string;
  fileName: string;
}

export interface SavedPackageDocument extends StoredPdf {
  type: string;
  completedAt: string | null;
}

export interface ChangeOrderPoPdf extends StoredPdf {
  poId: number;
  /** The pages of the PDF the order is printed on, from 1; empty when they were not read. */
  pages: number[];
}

/** Where the documents are looked up (packageSubmissionStore.ts reads them with the person's own permissions). */
export interface PackageDocumentStore {
  savedDocuments(packageId: number): Promise<SavedPackageDocument[]>;
  jobPurchaseOrders(jobId: number, ids: string[]): Promise<(StoredPdf & { id: string })[]>;
  changeOrderPos(changeOrderId: number, poIds: number[]): Promise<ChangeOrderPoPdf[]>;
  download(file: StoredPdf): Promise<Uint8Array>;
}

export interface PackagePart {
  kind: SavedDocumentKind | "purchase_order";
  fileName: string;
  sha256: string;
  bytes: Uint8Array;
}

export class PackageDocumentsError extends Error {
  readonly code: "INVALID" | "CHANGED";

  constructor(message: string, code: "INVALID" | "CHANGED" = "INVALID") {
    super(message);
    this.name = "PackageDocumentsError";
    this.code = code;
  }
}

export async function sha256Hex(bytes: Uint8Array) {
  // slice() gives an ArrayBuffer-backed copy, which is what digest() accepts.
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function fingerprint(value: unknown, name: string) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && SHA256.test(value)) return value;
  throw new PackageDocumentsError(`The ${name} could not be identified. Generate the Package again.`);
}

function idList<T>(value: unknown, read: (item: unknown) => T | null): T[] {
  if (value === null || value === undefined) return [];
  const items = Array.isArray(value) ? value.map(read) : [null];
  if (items.includes(null)) {
    throw new PackageDocumentsError("A Purchase Order could not be identified. Generate the Package again.");
  }
  const ids = [...new Set(items as T[])];
  if (ids.length > MAX_PURCHASE_ORDERS) {
    throw new PackageDocumentsError(`A Package can join up to ${MAX_PURCHASE_ORDERS} Purchase Orders.`);
  }
  return ids;
}

/** The documents the browser asks for, checked in shape only. */
export function parsePackageSelection(value: unknown): PackageSelection {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    // A page opened before this version still sends the PDF itself, which is not taken any more.
    throw new PackageDocumentsError("The app was updated. Reload the page and generate the Package again.");
  }
  const body = value as Record<string, unknown>;
  const selection: PackageSelection = {
    invoice: fingerprint(body.invoice, "invoice"),
    release: fingerprint(body.release, "Release"),
    schedule: fingerprint(body.schedule, "Payment Schedule"),
    purchaseOrders: idList(
      body.purchaseOrders,
      (item) => typeof item === "string" && UUID.test(item.toLowerCase()) ? item.toLowerCase() : null,
    ),
    changeOrderPos: idList(
      body.changeOrderPos,
      (item) => Number.isSafeInteger(Number(item)) && Number(item) > 0 ? Number(item) : null,
    ),
  };
  if (
    !selection.invoice && !selection.release && !selection.schedule
    && selection.purchaseOrders.length === 0 && selection.changeOrderPos.length === 0
  ) {
    throw new PackageDocumentsError("The Package has no documents to send. Generate it again.");
  }
  return selection;
}

/** The 0-based pages to keep of an order printed on `pages`; all of them when they were not read. */
export function pageIndexesToKeep(pages: number[], pageCount: number) {
  const kept = [...new Set(pages.map(Number))]
    .filter((page) => Number.isInteger(page) && page >= 1 && page <= pageCount)
    .sort((left, right) => left - right)
    .map((page) => page - 1);
  return kept.length > 0 ? kept : Array.from({ length: pageCount }, (_, index) => index);
}

async function onlyPages(bytes: Uint8Array, pages: number[]) {
  const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const keep = pageIndexesToKeep(pages, source.getPageCount());
  if (keep.length === source.getPageCount()) return bytes;

  const output = await PDFDocument.create();
  for (const page of await output.copyPages(source, keep)) output.addPage(page);
  return await output.save();
}

/** The documents of the selection, in the order they are joined, each one checked to be of this Package. */
export async function collectPackageParts(
  store: PackageDocumentStore,
  record: PackageToSend,
  selection: PackageSelection,
): Promise<PackagePart[]> {
  let total = 0;
  const download = async (file: StoredPdf) => {
    const bytes = await store.download(file);
    if (new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") {
      throw new PackageDocumentsError(`${file.fileName} is not a PDF.`);
    }
    total += bytes.length;
    if (total > MAX_SOURCE_BYTES) {
      throw new PackageDocumentsError("The documents are too large to email together. Leave one out and generate the Package again.");
    }
    return bytes;
  };

  const saved = selection.invoice || selection.release || selection.schedule
    ? await store.savedDocuments(record.id)
    : [];
  const savedPart = async (kind: SavedDocumentKind): Promise<PackagePart | null> => {
    const expected = selection[kind];
    if (!expected) return null;
    const { type, folder, name } = SAVED_DOCUMENTS[kind];
    const [file] = saved
      .filter((document) => document.type === type)
      .sort((left, right) => String(right.completedAt ?? "").localeCompare(String(left.completedAt ?? "")));
    const changed = () =>
      new PackageDocumentsError(
        `The ${name} of this Package changed since it was generated. Generate it again to see what is sent.`,
        "CHANGED",
      );
    if (!file) throw changed();
    if (file.bucket !== "package-documents" || !file.path.startsWith(`${record.id}/${folder}/`)) {
      throw new PackageDocumentsError(`The ${name} is not one of this Package.`);
    }
    const bytes = await download(file);
    const sha256 = await sha256Hex(bytes);
    if (sha256 !== expected) throw changed();
    return { kind, fileName: file.fileName, sha256, bytes };
  };

  const isChangeOrder = record.packageType === "CHANGE_ORDER";
  const order: SavedDocumentKind[] = isChangeOrder
    ? ["release", "invoice", "schedule"]
    : ["invoice", "release", "schedule"];
  const parts: PackagePart[] = [];
  for (const kind of order) {
    const part = await savedPart(kind);
    if (part) parts.push(part);
  }

  const missingOrder = () =>
    new PackageDocumentsError("A Purchase Order is not one of this Package's. Generate the Package again.");

  if (selection.purchaseOrders.length > 0) {
    if (isChangeOrder) throw missingOrder();
    const files = new Map(
      (await store.jobPurchaseOrders(record.jobId, selection.purchaseOrders)).map((file) => [file.id, file]),
    );
    for (const id of selection.purchaseOrders) {
      const file = files.get(id);
      if (!file) throw missingOrder();
      const bytes = await download(file);
      parts.push({ kind: "purchase_order", fileName: file.fileName, sha256: await sha256Hex(bytes), bytes });
    }
  }

  if (selection.changeOrderPos.length > 0) {
    if (!isChangeOrder || !record.changeOrderId) throw missingOrder();
    const files = new Map(
      (await store.changeOrderPos(record.changeOrderId, selection.changeOrderPos)).map((file) => [file.poId, file]),
    );
    for (const poId of selection.changeOrderPos) {
      const file = files.get(poId);
      if (!file) throw missingOrder();
      const original = await download(file);
      parts.push({
        kind: "purchase_order",
        fileName: file.fileName,
        // Of the PDF that was uploaded: only the pages of the order go into the Package.
        sha256: await sha256Hex(original),
        bytes: await onlyPages(original, file.pages),
      });
    }
  }
  return parts;
}

/** The parts one after the other, as one PDF. */
export async function mergePackageParts(parts: PackagePart[]): Promise<Uint8Array> {
  const output = await PDFDocument.create();
  for (const part of parts) {
    const source = await PDFDocument.load(part.bytes, { ignoreEncryption: true });
    for (const page of await output.copyPages(source, source.getPageIndices())) output.addPage(page);
  }
  return await output.save();
}

/** What is kept of each document with the record of the email. */
export function describePackageParts(parts: PackagePart[]) {
  return parts.map(({ kind, fileName, sha256, bytes }) => ({
    kind,
    file_name: fileName,
    sha256,
    bytes: bytes.length,
  }));
}
