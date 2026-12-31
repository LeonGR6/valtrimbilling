import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { PDFDocument } from "npm:@cantoo/pdf-lib@2.11.1";
import {
  collectPackageParts,
  describePackageParts,
  mergePackageParts,
  type PackageDocumentStore,
  PackageDocumentsError,
  type PackageSelection,
  pageIndexesToKeep,
  parsePackageSelection,
  type SavedPackageDocument,
  sha256Hex,
  type StoredPdf,
} from "./packageSubmissionDocuments.ts";

const PO_A = "11111111-1111-4111-8111-111111111111";
const PO_B = "22222222-2222-4222-8222-222222222222";

// Each document has its own page width, so the order of the joined PDF can be read back.
async function pdf(...widths: number[]) {
  const document = await PDFDocument.create();
  for (const width of widths) document.addPage([width, 500]);
  return await document.save();
}

async function widths(bytes: Uint8Array) {
  return (await PDFDocument.load(bytes)).getPages().map((page) => page.getWidth());
}

const files: Record<string, Uint8Array> = {
  "7/invoice/a.pdf": await pdf(101),
  "7/release/old.pdf": await pdf(200),
  "7/release/b.pdf": await pdf(201, 202),
  "7/payment_schedule/c.pdf": await pdf(301),
  "3/purchase_order/a.pdf": await pdf(401),
  "3/purchase_order/b.pdf": await pdf(402),
  "3/co.pdf": await pdf(501, 502, 503),
};
const hash = (path: string) => sha256Hex(files[path]);

function saved(type: string, path: string, completedAt = "2026-12-01"): SavedPackageDocument {
  return { type, path, completedAt, bucket: "package-documents", fileName: path.split("/").pop()! };
}

function store(overrides: Partial<PackageDocumentStore> = {}): PackageDocumentStore {
  return {
    savedDocuments: () =>
      Promise.resolve([
        saved("PAYMENT_SCHEDULE", "7/payment_schedule/c.pdf"),
        saved("RELEASE", "7/release/old.pdf", "2026-11-01"),
        saved("RELEASE", "7/release/b.pdf"),
        saved("INVOICE", "7/invoice/a.pdf"),
      ]),
    jobPurchaseOrders: (jobId, ids) =>
      Promise.resolve(
        [{ id: PO_A, path: "3/purchase_order/a.pdf" }, { id: PO_B, path: "3/purchase_order/b.pdf" }]
          .filter((file) => jobId === 3 && ids.includes(file.id))
          .map((file) => ({ ...file, bucket: "job-documents", fileName: "po.pdf" })),
      ),
    changeOrderPos: (changeOrderId, ids) =>
      Promise.resolve(
        changeOrderId === 5 && ids.includes(9)
          ? [{ poId: 9, bucket: "change-order-pos", path: "3/co.pdf", fileName: "co.pdf", pages: [3, 1] }]
          : [],
      ),
    download: (file: StoredPdf) => Promise.resolve(files[file.path]),
    ...overrides,
  };
}

const draw = { id: 7, jobId: 3, packageType: "DRAW", changeOrderId: null };
const changeOrder = { id: 7, jobId: 3, packageType: "CHANGE_ORDER", changeOrderId: 5 };
const nothing: PackageSelection = { invoice: null, release: null, schedule: null, purchaseOrders: [], changeOrderPos: [] };

Deno.test("the PDF is joined from the saved documents: invoice, newest Release, schedule, then the POs", async () => {
  const selection = {
    invoice: await hash("7/invoice/a.pdf"),
    release: await hash("7/release/b.pdf"),
    schedule: await hash("7/payment_schedule/c.pdf"),
    purchaseOrders: [PO_B, PO_A],
    changeOrderPos: [],
  };
  const parts = await collectPackageParts(store(), draw, selection);
  assertEquals(await widths(await mergePackageParts(parts)), [101, 201, 202, 301, 402, 401]);
  assertEquals(describePackageParts(parts).map(({ kind, sha256 }) => [kind, sha256])[0], ["invoice", selection.invoice]);
});

Deno.test("an Extra / CO starts with its Release and takes only the pages of each order", async () => {
  const parts = await collectPackageParts(store(), changeOrder, {
    ...nothing,
    invoice: await hash("7/invoice/a.pdf"),
    release: await hash("7/release/b.pdf"),
    changeOrderPos: [9],
  });
  assertEquals(await widths(await mergePackageParts(parts)), [201, 202, 101, 501, 503]);
  // The fingerprint kept is the one of the PDF that was uploaded.
  assertEquals(parts.at(-1)?.sha256, await hash("3/co.pdf"));
});

Deno.test("a document left out does not go in", async () => {
  const parts = await collectPackageParts(store(), draw, { ...nothing, invoice: await hash("7/invoice/a.pdf") });
  assertEquals(parts.map(({ kind }) => kind), ["invoice"]);
});

Deno.test("a document that is not the one saved is refused", async () => {
  const forged = await sha256Hex(await pdf(999));
  for (const kind of ["invoice", "release", "schedule"] as const) {
    const error = await assertRejects(
      () => collectPackageParts(store(), draw, { ...nothing, [kind]: forged }),
      PackageDocumentsError,
      "changed since it was generated",
    );
    assertEquals(error.code, "CHANGED");
  }
  // Nor one that is not saved any more.
  await assertRejects(
    () => collectPackageParts(store({ savedDocuments: () => Promise.resolve([]) }), draw, { ...nothing, invoice: forged }),
    PackageDocumentsError,
  );
});

Deno.test("an invoice outside the folder only the server writes is refused", async () => {
  for (const path of ["7/release/b.pdf", "8/invoice/a.pdf"]) {
    files["8/invoice/a.pdf"] = files["7/invoice/a.pdf"];
    await assertRejects(
      async () =>
        await collectPackageParts(
          store({ savedDocuments: () => Promise.resolve([saved("INVOICE", path)]) }),
          draw,
          { ...nothing, invoice: await hash(path) },
        ),
      PackageDocumentsError,
      "not one of this Package",
    );
  }
});

Deno.test("Purchase Orders of another Job or Extra / CO are refused", async () => {
  const cases: [typeof draw | typeof changeOrder, Partial<PackageSelection>][] = [
    [{ ...draw, jobId: 4 }, { purchaseOrders: [PO_A] }],
    [draw, { changeOrderPos: [9] }],
    [changeOrder, { purchaseOrders: [PO_A] }],
    [{ ...changeOrder, changeOrderId: 6 }, { changeOrderPos: [9] }],
  ];
  for (const [record, selection] of cases) {
    await assertRejects(
      () => collectPackageParts(store(), record, { ...nothing, ...selection }),
      PackageDocumentsError,
      "not one of this Package's",
    );
  }
});

Deno.test("the selection is checked in shape; a PDF sent by an old page is not taken", () => {
  const sha = "a".repeat(64);
  assertEquals(parsePackageSelection({ invoice: sha, purchaseOrders: [PO_A, PO_A], changeOrderPos: ["9"] }), {
    invoice: sha,
    release: null,
    schedule: null,
    purchaseOrders: [PO_A],
    changeOrderPos: [9],
  });
  assertThrows(() => parsePackageSelection(undefined), PackageDocumentsError, "Reload the page");
  for (
    const value of [
      {},
      { invoice: "x" },
      { purchaseOrders: ["../a"] },
      { purchaseOrders: "all" },
      { changeOrderPos: [0] },
      { changeOrderPos: Array.from({ length: 61 }, (_, index) => index + 1) },
    ]
  ) assertThrows(() => parsePackageSelection(value), PackageDocumentsError);
});

Deno.test("all the pages are kept when the ones of an order were not read", () => {
  assertEquals(pageIndexesToKeep([], 2), [0, 1]);
  assertEquals(pageIndexesToKeep([9], 2), [0, 1]);
  assertEquals(pageIndexesToKeep([2, 2, 1], 3), [0, 1]);
});
