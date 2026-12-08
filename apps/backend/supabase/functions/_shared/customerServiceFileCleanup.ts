// Nightly cleanup of Customer Service files without an owner (finding 4, decided 8 Dec 2026).
// A request or an email import deleted by hand in SQL leaves its files in Storage, because
// SQL cannot delete a Storage file. The database lists the files of the three Customer
// Service buckets that nothing refers to and are more than a day old
// (prepare_customer_service_file_cleanup); this removes them through the Storage API. A file
// that could not be removed has no record left, so the next night lists it again.
import type { AdminClient } from "./customerServiceCoordinator.ts";

export const CLEANUP_BUCKETS = [
  "customer-service-photos",
  "customer-service-sources",
  "customer-service-imports",
] as const;
// Files per night, and per Storage call.
export const CLEANUP_LIMIT = 500;
const BATCH = 100;

export type CleanupFile = { bucketId: string; objectPath: string; sizeBytes: number };
type CleanupClient = Pick<AdminClient, "rpc" | "storage">;

// The files the database listed. A file outside the three buckets, or a path Storage would
// read as a folder, is never removed, whatever the list says.
export function cleanupFiles(value: unknown): CleanupFile[] {
  const files = (value as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) throw new Error("The list of files to clean up could not be read.");
  return files.flatMap((file) => {
    const { bucketId, objectPath, sizeBytes } = (file ?? {}) as Record<string, unknown>;
    if (
      !(CLEANUP_BUCKETS as readonly unknown[]).includes(bucketId) || typeof objectPath !== "string" ||
      !objectPath.trim() || objectPath.endsWith("/")
    ) return [];
    return [{
      bucketId: bucketId as string,
      objectPath,
      sizeBytes: Number.isSafeInteger(sizeBytes) && (sizeBytes as number) > 0 ? sizeBytes as number : 0,
    }];
  });
}

// Removes the night's files, bucket by bucket. A Storage error is reported through failed
// (the run shows as an error in System status) and the other files are still removed.
export async function cleanUpCustomerServiceFiles(
  admin: CleanupClient,
  failed: (error: unknown) => void,
  limit = CLEANUP_LIMIT,
) {
  const { data, error } = await admin.rpc("prepare_customer_service_file_cleanup", { p_limit: limit });
  if (error) throw error;
  const files = cleanupFiles(data);
  const recordsForgotten = Number((data as { recordsForgotten?: unknown }).recordsForgotten) || 0;

  let removed = 0;
  let removedBytes = 0;
  let notRemoved = 0;
  for (const bucket of CLEANUP_BUCKETS) {
    const inBucket = files.filter((file) => file.bucketId === bucket);
    for (let start = 0; start < inBucket.length; start += BATCH) {
      const batch = inBucket.slice(start, start + BATCH);
      const result = await admin.storage.from(bucket).remove(batch.map((file) => file.objectPath));
      if (result.error) {
        notRemoved += batch.length;
        failed(result.error);
        continue;
      }
      // Storage answers the files it removed; one already gone is simply not there.
      const gone = new Set((result.data ?? []).map((object) => object.name));
      for (const file of batch) {
        if (gone.has(file.objectPath)) {
          removed += 1;
          removedBytes += file.sizeBytes;
        } else notRemoved += 1;
      }
    }
  }

  return {
    status: files.length || recordsForgotten ? "CLEANED" : "NOTHING_TO_REMOVE",
    removed,
    removedBytes,
    notRemoved,
    recordsForgotten,
    // The night's limit was reached: the rest go the next night.
    more: files.length >= limit,
  };
}
