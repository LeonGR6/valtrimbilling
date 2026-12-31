import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { cleanupFiles, cleanUpCustomerServiceFiles } from "./customerServiceFileCleanup.ts";

type Admin = Parameters<typeof cleanUpCustomerServiceFiles>[0];
type Listed = { bucketId: string; objectPath: string; sizeBytes?: number };

// A database that lists the given files, and a Storage that removes what it is asked to,
// except the buckets told to fail and the paths told to be already gone.
function fakeAdmin(
  listed: Listed[],
  { recordsForgotten = 0, failBuckets = [] as string[], gone = [] as string[], rpcError = null as unknown } = {},
) {
  const rpcCalls: { name: string; args: unknown }[] = [];
  const removeCalls: { bucket: string; paths: string[] }[] = [];
  const admin = {
    rpc: (name: string, args: unknown) => {
      rpcCalls.push({ name, args });
      return Promise.resolve(rpcError ? { data: null, error: rpcError } : { data: { recordsForgotten, files: listed }, error: null });
    },
    storage: {
      from: (bucket: string) => ({
        remove: (paths: string[]) => {
          removeCalls.push({ bucket, paths });
          if (failBuckets.includes(bucket)) {
            return Promise.resolve({ data: null, error: { message: "Storage is unavailable." } });
          }
          return Promise.resolve({
            data: paths.filter((path) => !gone.includes(path)).map((name) => ({ name })),
            error: null,
          });
        },
      }),
    },
  } as unknown as Admin;
  return { admin, rpcCalls, removeCalls };
}

const photo = (index: number) => ({
  bucketId: "customer-service-photos",
  objectPath: `requests/7/photo-${index}.webp`,
  sizeBytes: 10,
});

Deno.test("the night's files are removed bucket by bucket, at most 100 per Storage call", async () => {
  const listed = [
    ...Array.from({ length: 150 }, (_, index) => photo(index)),
    { bucketId: "customer-service-imports", objectPath: "imports/a/email.pdf", sizeBytes: 3000 },
  ];
  const { admin, rpcCalls, removeCalls } = fakeAdmin(listed, { recordsForgotten: 1 });
  const errors: unknown[] = [];

  const result = await cleanUpCustomerServiceFiles(admin, (error) => errors.push(error));

  assertEquals(rpcCalls, [{ name: "prepare_customer_service_file_cleanup", args: { p_limit: 500 } }]);
  assertEquals(removeCalls.map((call) => [call.bucket, call.paths.length]), [
    ["customer-service-photos", 100],
    ["customer-service-photos", 50],
    ["customer-service-imports", 1],
  ]);
  assertEquals(result, {
    status: "CLEANED",
    removed: 151,
    removedBytes: 4500,
    notRemoved: 0,
    recordsForgotten: 1,
    more: false,
  });
  assertEquals(errors, []);
});

Deno.test("a file outside the three Customer Service buckets, or a folder, is never removed", async () => {
  const { admin, removeCalls } = fakeAdmin([
    { bucketId: "valtrim-documents", objectPath: "draws/invoice.pdf" },
    { bucketId: "customer-service-sources", objectPath: "requests/9/" },
    { bucketId: "customer-service-sources", objectPath: "  " },
    { bucketId: "customer-service-sources", objectPath: "requests/9/source.pdf", sizeBytes: 20 },
  ]);

  const result = await cleanUpCustomerServiceFiles(admin, () => {});

  assertEquals(removeCalls, [{ bucket: "customer-service-sources", paths: ["requests/9/source.pdf"] }]);
  assertEquals(result.removed, 1);
});

Deno.test("a Storage error is reported and the other buckets are still cleaned", async () => {
  const { admin, removeCalls } = fakeAdmin([
    photo(1),
    { bucketId: "customer-service-sources", objectPath: "requests/9/source.pdf", sizeBytes: 20 },
  ], { failBuckets: ["customer-service-photos"] });
  const errors: unknown[] = [];

  const result = await cleanUpCustomerServiceFiles(admin, (error) => errors.push(error));

  assertEquals(removeCalls.map((call) => call.bucket), ["customer-service-photos", "customer-service-sources"]);
  assertEquals(errors, [{ message: "Storage is unavailable." }]);
  assertEquals([result.removed, result.notRemoved], [1, 1]);
});

Deno.test("a file already gone is counted apart and is not an error", async () => {
  const { admin } = fakeAdmin([photo(1), photo(2)], { gone: ["requests/7/photo-2.webp"] });
  const errors: unknown[] = [];

  const result = await cleanUpCustomerServiceFiles(admin, (error) => errors.push(error));

  assertEquals([result.removed, result.removedBytes, result.notRemoved], [1, 10, 1]);
  assertEquals(errors, []);
});

Deno.test("a night with nothing to remove calls no Storage at all", async () => {
  const { admin, removeCalls } = fakeAdmin([]);
  const result = await cleanUpCustomerServiceFiles(admin, () => {});
  assertEquals(removeCalls, []);
  assertEquals(result.status, "NOTHING_TO_REMOVE");
});

Deno.test("reaching the night's limit says that more files remain for the next night", async () => {
  const { admin } = fakeAdmin([photo(1), photo(2)]);
  const result = await cleanUpCustomerServiceFiles(admin, () => {}, 2);
  assertEquals(result.more, true);
});

Deno.test("a database error stops the run before any file is removed", async () => {
  const { admin, removeCalls } = fakeAdmin([photo(1)], { rpcError: { message: "permission denied" } });
  await assertRejects(() => cleanUpCustomerServiceFiles(admin, () => {}));
  assertEquals(removeCalls, []);
});

Deno.test("a list that cannot be read removes nothing", () => {
  assertThrows(() => cleanupFiles(null), Error, "could not be read");
  assertThrows(() => cleanupFiles({ files: "everything" }), Error, "could not be read");
});
