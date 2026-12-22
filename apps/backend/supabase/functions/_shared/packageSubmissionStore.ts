// Where the documents of a Package email and its known recipients are read. Everything about the documents is read
// with the person's own permissions; the service role only lists the company's users (a user may read only their own).

import type { PackageDocumentStore } from "./packageSubmissionDocuments.ts";
import type { serviceClient, userClient } from "./supabase.ts";

type Caller = ReturnType<typeof userClient>;
type Admin = ReturnType<typeof serviceClient>;

export function packageDocumentStore(caller: Caller): PackageDocumentStore {
  return {
    savedDocuments: async (packageId) => {
      const { data: documents, error } = await caller
        .from("package_documents")
        .select("document_type, file_id, completed_at")
        .eq("package_id", packageId)
        .eq("status", "COMPLETE")
        .not("file_id", "is", null);
      if (error) throw error;
      const ids = (documents ?? []).map((document) => document.file_id);
      if (ids.length === 0) return [];

      const { data: files, error: filesError } = await caller
        .from("stored_files")
        .select("id, bucket_id, object_path, original_filename")
        .in("id", ids);
      if (filesError) throw filesError;
      const byId = new Map((files ?? []).map((file) => [String(file.id), file]));
      return (documents ?? []).flatMap((document) => {
        const file = byId.get(String(document.file_id));
        return file
          ? [{
            type: String(document.document_type),
            completedAt: document.completed_at,
            bucket: String(file.bucket_id),
            path: String(file.object_path),
            fileName: String(file.original_filename),
          }]
          : [];
      });
    },

    jobPurchaseOrders: async (jobId, ids) => {
      const { data, error } = await caller
        .from("job_documents")
        .select("id, storage_bucket, storage_path, original_name")
        .eq("job_id", jobId)
        .eq("document_type", "PURCHASE_ORDER")
        .in("id", ids);
      if (error) throw error;
      return (data ?? []).map((row) => ({
        id: String(row.id).toLowerCase(),
        bucket: String(row.storage_bucket),
        path: String(row.storage_path),
        fileName: String(row.original_name),
      }));
    },

    changeOrderPos: async (changeOrderId, poIds) => {
      const { data: matches, error } = await caller
        .from("change_order_line_po_matches")
        .select("po_id, storage_bucket, storage_path, file_name")
        .eq("change_order_id", changeOrderId)
        .eq("is_best", true)
        .in("po_id", poIds);
      if (error) throw error;
      const { data: orders, error: ordersError } = await caller
        .from("change_order_pos")
        .select("id, pages")
        .in("id", poIds);
      if (ordersError) throw ordersError;
      const pages = new Map((orders ?? []).map((row) => [Number(row.id), (row.pages ?? []) as number[]]));
      return (matches ?? []).map((row) => ({
        poId: Number(row.po_id),
        bucket: String(row.storage_bucket),
        path: String(row.storage_path),
        fileName: String(row.file_name),
        pages: pages.get(Number(row.po_id)) ?? [],
      }));
    },

    download: async ({ bucket, path, fileName }) => {
      const { data, error } = await caller.storage.from(bucket).download(path);
      if (error || !data) throw new Error(`${fileName} could not be read from private Storage. Try again.`);
      return new Uint8Array(await data.arrayBuffer());
    },
  };
}

/**
 * The text the addresses this Package may go to are found in: the Builder's setup (the one of the Package and the
 * active one), its record and its active contacts, and the company's own active contacts and users.
 */
export async function knownRecipientTexts(
  caller: Caller,
  admin: Admin,
  { builderId, setupVersionId }: { builderId: number; setupVersionId: number | null },
): Promise<string[]> {
  const { data: setups, error: setupsError } = await caller
    .from("billing_setups")
    .select("id")
    .eq("builder_id", builderId);
  if (setupsError) throw setupsError;

  const [active, used, builder, contacts, people, users] = await Promise.all([
    caller
      .from("billing_setup_versions")
      .select("submission_destination")
      .eq("status", "ACTIVE")
      .in("setup_id", (setups ?? []).map((setup) => setup.id)),
    caller.from("billing_setup_versions").select("submission_destination").eq("id", setupVersionId ?? 0),
    caller.from("builders").select("contact_email").eq("id", builderId),
    caller.from("builder_contacts").select("email").eq("builder_id", builderId).eq("is_active", true),
    caller.from("people").select("email").eq("is_active", true),
    admin.from("app_users").select("email").eq("is_active", true),
  ]);
  for (const result of [active, used, builder, contacts, people, users]) {
    if (result.error) throw result.error;
  }
  return [
    ...[...(active.data ?? []), ...(used.data ?? [])].map((row) => row.submission_destination),
    ...(builder.data ?? []).map((row) => row.contact_email),
    ...[...(contacts.data ?? []), ...(people.data ?? []), ...(users.data ?? [])].map((row) => row.email),
  ].map((text) => String(text ?? ""));
}

/** The active Admins, who are told when a Package goes to an address that is not known. */
export async function adminEmails(admin: Admin): Promise<string[]> {
  const { data, error } = await admin.from("app_users").select("email").eq("role", "ADMIN").eq("is_active", true);
  if (error) throw error;
  return (data ?? []).map((row) => String(row.email ?? "").trim().toLowerCase()).filter(Boolean);
}
