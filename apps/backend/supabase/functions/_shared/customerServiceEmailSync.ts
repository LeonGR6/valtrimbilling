import {
  EmailAttachmentValidationError,
  type EmailImportAttachment,
  type ImportSourceResult,
} from "./customerServiceEmailAttachments.ts";
import {
  type createCustomerServiceEmailConnectionRepository,
  type EmailConnectionIdentity,
  type EmailConnectionState,
} from "./customerServiceEmailConnection.ts";
import {
  addSkippedAttachments,
  type createCustomerServiceMicrosoftGraph,
  type GraphAttachmentMetadata,
  type SkippedAttachment,
  graphEmailSource,
  type GraphMessage,
  graphMessageHeader,
  graphWebLink,
  mayBePdf,
  MicrosoftGraphSyncError,
} from "./customerServiceMicrosoftGraph.ts";
import { sha256Hex } from "./customerServiceSourcePdf.ts";
import type { EmailSourceRecoveryInput } from "./customerServiceEmailSourceRecovery.ts";
import { type GraphSourceResult, SourceStorageError } from "./customerServiceGraphSourceStorage.ts";

export type EmailSyncReceipt = {
  importId: string;
  sourceStatus: string;
  status: string;
  requestId: number | null;
  source: Record<string, unknown>;
  manifest: Record<string, unknown>[] | null;
  sourceContractVersion: 1 | 2;
  sourceConnectionId: string | null;
};
export type EmailSyncSourcePort = {
  register: (
    target: EmailConnectionIdentity,
    message: GraphMessage,
  ) => Promise<EmailSyncReceipt>;
  retain: (
    importId: string,
    source: Record<string, unknown>,
    files: EmailImportAttachment[],
    connection: EmailConnectionState,
    contractVersion: 1 | 2,
  ) => Promise<ImportSourceResult | GraphSourceResult>;
  reject: (
    importId: string,
    code: string,
    message: string,
  ) => Promise<ImportSourceResult>;
  failPinned: (
    importId: string,
    reason?: "LEGACY_IMAGES",
  ) => Promise<ImportSourceResult>;
};
type Connections = ReturnType<
  typeof createCustomerServiceEmailConnectionRepository
>;
type Graph = Omit<
  ReturnType<typeof createCustomerServiceMicrosoftGraph>,
  "folderMessageIds"
>;
export type EmailSyncResult = {
  status:
    | "IDLE"
    | "NEEDS_RECONCILIATION"
    | "PAGE_RETAINED"
    | "ROUND_COMPLETE"
    | "FAILED"
    | "LEASE_LOST"
    | "UNCONFIRMED"
    | "SOURCE_RECOVERED"
    | "RECOVERY_REJECTED"
    | "RECOVERY_CONFLICT";
  connectionId: string;
  retained: number;
  replayed: number;
  removed: number;
  baselineSkipped: number;
  resolvedSkipped?: number;
  // New replies linked to the single open request of their conversation, not imported (M5).
  linkedReplies?: number;
  // Emails set aside for a person after failing MAX_MESSAGE_FAILURES times in a row, or after
  // Microsoft did not let the app read them for UNREADABLE_MESSAGE_MINUTES.
  setAside?: number;
  importIds: string[];
  errorCode?: string;
  retryAfterSeconds?: number;
};

function durable(result: Pick<ImportSourceResult, "sourceStatus" | "status">) {
  return ["AVAILABLE", "REJECTED", "LEGACY"].includes(result.sourceStatus) ||
    result.status === "NEEDS_ATTENTION";
}

// One email that keeps failing must not stop the whole folder. After this many
// failures in a row, its next failure sets it aside for a person and the cursor
// moves on. Provider, lease and outage errors never count (see messageFault). A brief failure
// saving its PDFs counts, so it is tried again on its own before anyone is asked (finding 13).
export const MAX_MESSAGE_FAILURES = 3;
const SET_ASIDE_REASON =
  `The sync could not save this email after ${MAX_MESSAGE_FAILURES} attempts. Manual recovery is required; its body and files were not saved.`;

// Finding 8 (22 Dec 2026): Microsoft refuses one email (403), or fails or does not answer for it
// (5xx), while its folder can be read. Only time tells that from an outage: it is set aside once
// every sync has failed on it for this long.
export const UNREADABLE_MESSAGE_MINUTES = 60;
const UNREADABLE_REASON =
  `Microsoft 365 did not let the app read this email for ${UNREADABLE_MESSAGE_MINUTES} minutes. Manual recovery is required; its body and files were not saved.`;
function unreadable(error: unknown) {
  return error instanceof MicrosoftGraphSyncError && ["FORBIDDEN", "GRAPH_UNAVAILABLE"].includes(error.code);
}

// True when the failure belongs to the message being processed: the database
// rejecting its data, an unexpected response about it, or its own slowness.
// Throttling, outages, credentials and a lost lease are not about one message.
function messageFault(error: unknown) {
  if (error instanceof MicrosoftGraphSyncError) {
    return error.code === "SYNC_ERROR" || error.code === "SYNC_INTERRUPTED";
  }
  const code = (error as { code?: unknown })?.code;
  return code !== "55000" && code !== "40001";
}

// True when an email brings a PDF its conversation does not have yet: another order, such as
// "also lot 15" in the conversation of lot 12. The same order forwarded again is not new. A PDF
// that could not be read, or that is only a link, counts as new, so a person looks at it.
async function bringsNewPdf(
  graph: Graph,
  target: EmailConnectionIdentity,
  messageId: string,
  knownPdfs: string[],
) {
  const { files, skipped } = await graph.attachments(target, messageId);
  if (skipped.some((file) => /\.pdf$/i.test(file.name))) return true;
  const candidates = files.filter(mayBePdf);
  if (!candidates.length) return false;
  const unread: SkippedAttachment[] = [];
  for (const { file } of await graph.files(target, messageId, candidates, unread)) {
    if (file.type === "application/pdf" && !knownPdfs.includes(await sha256Hex(await file.arrayBuffer()))) return true;
  }
  return unread.some((file) => /\.pdf$/i.test(file.name));
}

// Logs only the kind of failure, never the message, its content or a provider body.
function logMessageFailure(
  event: "EMAIL_SYNC_MESSAGE_FAILED" | "EMAIL_SYNC_MESSAGE_SET_ASIDE",
  connectionId: string,
  error: unknown,
  details: { attempt?: number; importId?: string },
) {
  const code = (error as { code?: unknown })?.code;
  console.warn(JSON.stringify({
    event,
    connectionId,
    ...details,
    error: error instanceof Error ? error.constructor.name : typeof error,
    code: typeof code === "string" && /^[A-Z0-9_]{1,40}$/.test(code)
      ? code
      : undefined,
  }));
}

// One complete Graph page per invocation. No cursor moves for a partially
// delivered page. A replay reads an existing immutable source/problem instead of
// re-reading edits in Outlook or changing a request reviewed by a person.
export async function syncCustomerServiceEmailPage(options: {
  connectionId: string;
  connections: Connections;
  graph: Graph;
  sources: EmailSyncSourcePort;
  now?: () => number;
  deadline?: number;
}): Promise<EmailSyncResult> {
  const { connectionId, connections, graph, sources } = options;
  const now = options.now ?? Date.now;
  const result: EmailSyncResult = {
    status: "IDLE",
    connectionId,
    retained: 0,
    replayed: 0,
    removed: 0,
    baselineSkipped: 0,
    importIds: [],
  };
  const configured = await connections.read(connectionId);
  if (configured.tenant_id.toLowerCase() !== graph.tenantId) {
    throw new MicrosoftGraphSyncError("AUTH_FAILED");
  }
  if (!configured.enabled) return result;
  if (configured.last_error_code === "CURSOR_EXPIRED") {
    return {
      ...result,
      status: "NEEDS_RECONCILIATION",
      errorCode: "CURSOR_EXPIRED",
    };
  }
  if (
    configured.retry_not_before &&
    Date.parse(configured.retry_not_before) > now()
  ) {
    return {
      ...result,
      retryAfterSeconds: Math.ceil(
        (Date.parse(configured.retry_not_before) - now()) / 1000,
      ),
    };
  }
  let claimed = await connections.claim(connectionId);
  if (!claimed) return result;
  const target: EmailConnectionIdentity = {
    tenantId: claimed.tenant_id,
    mailboxId: claimed.mailbox_id,
    folderId: claimed.folder_id,
  };
  let checkpointAttempted = false;
  // The message being processed, so a failure can be counted against it.
  let failing: string | null = null;
  try {
    const page = await graph.page(
      target,
      claimed.cursor_kind
        ? { kind: claimed.cursor_kind, url: claimed.cursor_url! }
        : null,
    );
    const baseline = claimed.initial_sync_mode === "BASELINE_ONLY" &&
      claimed.initialized_at === null;
    const messages = new Map<string, GraphMessage>();
    const removedIds = new Set<string>();
    for (const message of page.messages) {
      if (message["@removed"]) {
        result.removed++;
        removedIds.add(message.id);
      } else messages.set(message.id, message);
    }
    const historical = new Set(
      !baseline && messages.size
        ? await connections.baselineMatches(claimed, [...messages.keys()])
        : [],
    );
    const resolved = new Set(
      !baseline && messages.size
        ? await connections.resolvedMatches(claimed, [...messages.keys()])
        : [],
    );
    for (const message of messages.values()) {
      failing = null;
      // Unlike baseline exclusions, a human-confirmed link survives removal
      // and re-entry of this same immutable message. SQL verifies its target.
      if (resolved.has(message.id)) {
        result.resolvedSkipped = (result.resolvedSkipped ?? 0) + 1;
        continue;
      }
      if (
        baseline || historical.has(message.id) && !removedIds.has(message.id)
      ) {
        result.baselineSkipped++;
        continue;
      }
      if (now() >= (options.deadline ?? Infinity)) {
        throw new MicrosoftGraphSyncError("SYNC_INTERRUPTED");
      }
      // Its last allowed try: a message-level failure now sets it aside.
      const lastTry = claimed.failing_message_id === message.id &&
        (claimed.failing_message_attempts ?? 0) >= MAX_MESSAGE_FAILURES - 1;
      // A completed round clears the last error, and with it an old wait.
      const unreadableForLong = claimed.unreadable_message_id === message.id && claimed.last_error_code !== null &&
        now() - Date.parse(claimed.unreadable_message_since ?? "") >= UNREADABLE_MESSAGE_MINUTES * 60_000;
      failing = message.id;
      let receipt: EmailSyncReceipt;
      try {
        // A reply of a case still open is linked to its request: nothing is analyzed, and no
        // second request is created (M5). Unless it brings a PDF of its own: then it is
        // imported, and a person decides whether it is another request (finding 9, decided 23
        // Dec 2026).
        const header = graphMessageHeader(message);
        if (header.conversationId) {
          const reply = {
            messageId: message.id,
            conversationId: header.conversationId,
            webLink: graphWebLink(message),
            subject: header.subject,
            sender: header.sender,
            receivedAt: header.receivedAt,
          };
          let linked = await connections.linkReply(claimed, reply, true);
          if (linked?.knownPdfs) {
            let newPdf: boolean;
            try {
              newPdf = await bringsNewPdf(graph, target, message.id, linked.knownPdfs);
            } catch (error) {
              // Its files could not be read for good: the import below keeps it for a person.
              if (
                !(error instanceof EmailAttachmentValidationError) &&
                !(unreadable(error) ? unreadableForLong : lastTry && messageFault(error))
              ) throw error;
              newPdf = true;
            }
            linked = newPdf ? null : await connections.linkReply(claimed, reply);
          }
          if (linked) {
            if (linked.linked) result.linkedReplies = (result.linkedReplies ?? 0) + 1;
            else result.resolvedSkipped = (result.resolvedSkipped ?? 0) + 1;
            continue;
          }
        }
        receipt = await sources.register(target, message);
      } catch (error) {
        if (!lastTry || !messageFault(error)) throw error;
        // No receipt can hold the problem. The folder scan lists this message
        // as missing, where a person links it to a request or dismisses it.
        logMessageFailure("EMAIL_SYNC_MESSAGE_SET_ASIDE", connectionId, error, {});
        result.setAside = (result.setAside ?? 0) + 1;
        continue;
      }
      if (
        ["AVAILABLE", "REJECTED", "LEGACY"].includes(receipt.sourceStatus) ||
        receipt.requestId !== null || receipt.status === "NEEDS_ATTENTION"
      ) {
        result.replayed++;
        result.importIds.push(receipt.importId);
        continue;
      }
      let retained: ImportSourceResult | GraphSourceResult;
      try {
        if (
          receipt.manifest !== null && receipt.sourceContractVersion === 1 &&
          receipt.manifest.some((file) => file.mimeType !== "application/pdf")
        ) {
          // Never create new image objects/links as a compatibility fallback.
          retained = await sources.failPinned(
            receipt.importId,
            "LEGACY_IMAGES",
          );
          if (retained.importId !== receipt.importId || !durable(retained)) {
            throw new Error("Historical source problem was not confirmed.");
          }
          result.retained++;
          result.importIds.push(receipt.importId);
          continue;
        }
        if (
          receipt.sourceContractVersion === 2 &&
          receipt.sourceConnectionId !== claimed.id
        ) {
          throw new EmailAttachmentValidationError(
            "SOURCE_METADATA",
            "The source belongs to another email connection and requires review.",
          );
        }
        let source: Record<string, unknown>;
        let metadata: GraphAttachmentMetadata[];
        // M7: files left out of a fresh read, kept in the email for the review. A pinned
        // snapshot already holds its own list in its source.
        let skipped: SkippedAttachment[] | undefined;
        if (receipt.manifest !== null) {
          // Resume an interrupted, already pinned snapshot. Never replace it
          // with a newer body/filename/list read from the provider.
          source = { ...receipt.source };
          delete source.attachments;
          metadata = receipt.manifest.map((file) => ({
            id: file.attachmentId as string,
            name: file.originalFilename as string,
            contentType: file.mimeType as string,
            size: file.sizeBytes as number,
            isInline: file.isInline as boolean,
            contentId: file.contentId as string | null,
            "@odata.type": "#microsoft.graph.fileAttachment",
          }));
        } else {
          const fullMessage = await graph.message(target, message.id);
          source = graphEmailSource(fullMessage);
          ({ files: metadata, skipped } = await graph.attachments(target, message.id));
        }
        const files = await graph.files(target, message.id, metadata, skipped);
        addSkippedAttachments(source, skipped);
        retained = await sources.retain(
          receipt.importId,
          source,
          files,
          claimed,
          receipt.manifest === null ? 2 : receipt.sourceContractVersion,
        );
      } catch (error) {
        let problem: EmailAttachmentValidationError;
        if (error instanceof EmailAttachmentValidationError) problem = error;
        else {
          if (!(unreadable(error) ? unreadableForLong : lastTry && messageFault(error))) throw error;
          logMessageFailure("EMAIL_SYNC_MESSAGE_SET_ASIDE", connectionId, error, {
            importId: receipt.importId,
          });
          result.setAside = (result.setAside ?? 0) + 1;
          problem = new EmailAttachmentValidationError(
            "SOURCE_METADATA",
            unreadable(error) ? UNREADABLE_REASON : SET_ASIDE_REASON,
          );
        }
        // A snapshot pinned in this same try is kept too, so Retry can finish it.
        retained = receipt.manifest === null && !(error instanceof SourceStorageError)
          ? await sources.reject(receipt.importId, problem.code, problem.message)
          : await sources.failPinned(receipt.importId);
      }
      if (retained.importId !== receipt.importId || !durable(retained)) {
        throw new MicrosoftGraphSyncError("SYNC_ERROR");
      }
      result.retained++;
      result.importIds.push(receipt.importId);
    }
    failing = null;
    checkpointAttempted = true;
    claimed = await connections.checkpoint(
      claimed,
      page.cursor,
      result.importIds,
      baseline ? [...messages.keys()] : [],
      [...removedIds],
    );
    // A NEXT checkpoint retains the cursor; release its lease for the next
    // explicit invocation. A DELTA checkpoint already releases/completes it.
    if (page.cursor.kind === "NEXT") await connections.finish(claimed);
    return {
      ...result,
      status: page.cursor.kind === "DELTA" ? "ROUND_COMPLETE" : "PAGE_RETAINED",
    };
  } catch (error) {
    const sqlCode = (error as { code?: string })?.code;
    if (sqlCode === "55000" || sqlCode === "40001") {
      return { ...result, status: "LEASE_LOST" };
    }
    // A lost checkpoint/finish response may hide committed progress. Reconcile
    // by reading on the next call; never repeat a mutation with a guessed version.
    if (checkpointAttempted) return { ...result, status: "UNCONFIRMED" };
    const failure = error instanceof MicrosoftGraphSyncError
      ? error
      : new MicrosoftGraphSyncError("SYNC_ERROR");
    const failedMessage = failing && (messageFault(error) || unreadable(error)) ? failing : null;
    if (failedMessage && !unreadable(error)) {
      logMessageFailure("EMAIL_SYNC_MESSAGE_FAILED", connectionId, error, {
        attempt: claimed.failing_message_id === failedMessage
          ? (claimed.failing_message_attempts ?? 0) + 1
          : 1,
      });
    }
    try {
      await connections.defer(
        claimed,
        failure.code,
        failure.retryAfterSeconds,
        failedMessage,
      );
    } catch (finishError) {
      if (
        ["55000", "40001"].includes(
          String((finishError as { code?: string })?.code),
        )
      ) return { ...result, status: "LEASE_LOST" };
      return { ...result, status: "UNCONFIRMED" };
    }
    return {
      ...result,
      status: failure.code === "CURSOR_EXPIRED"
        ? "NEEDS_RECONCILIATION"
        : "FAILED",
      errorCode: failure.code,
      retryAfterSeconds: failure.retryAfterSeconds,
    };
  }
}

export function createCustomerServiceEmailSyncHandler(options: {
  secret: string;
  enabled: boolean;
  credentialsConfigured: boolean;
  run: (connectionId: string) => Promise<EmailSyncResult>;
  recover?: (
    connectionId: string,
    input: EmailSourceRecoveryInput,
  ) => Promise<EmailSyncResult>;
}) {
  return async (request: Request): Promise<Response> => {
    const reply = (status: number, error: string) =>
      Response.json({ error }, { status });
    if (request.method !== "POST") return reply(405, "METHOD_NOT_ALLOWED");
    const secret = options.secret.trim();
    if (secret.length < 32) return reply(503, "SYNC_NOT_CONFIGURED");
    const supplied =
      request.headers.get("x-valtrim-email-sync-secret")?.trim() ?? "";
    if (!supplied || supplied.length > 512) return reply(401, "UNAUTHORIZED");
    const digests = await Promise.all(
      [secret, supplied].map((value) =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
      ),
    );
    const a = new Uint8Array(digests[0]);
    const b = new Uint8Array(digests[1]);
    let difference = 0;
    for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
    if (difference) return reply(401, "UNAUTHORIZED");
    if (!options.enabled) return reply(409, "SYNC_DISABLED");
    if (!options.credentialsConfigured) {
      return reply(503, "MICROSOFT_NOT_CONFIGURED");
    }
    let connectionId: string;
    let recovery: EmailSourceRecoveryInput | undefined;
    try {
      const reader = request.body?.getReader();
      if (!reader) return reply(400, "INVALID_INPUT");
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > 1024) {
            await reader.cancel();
            return reply(413, "BODY_TOO_LARGE");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      const body = JSON.parse(new TextDecoder().decode(bytes));
      if (
        !body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some((key) =>
          !["connectionId", "sourceRecovery"].includes(key)
        ) ||
        typeof body.connectionId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          body.connectionId,
        )
      ) return reply(400, "INVALID_INPUT");
      if ("sourceRecovery" in body) {
        const value = body.sourceRecovery;
        if (
          !options.recover || !value || typeof value !== "object" ||
          Array.isArray(value) ||
          Object.keys(value).length !== 2 ||
          typeof value.importId !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
            .test(value.importId) ||
          typeof value.expectedUpdatedAt !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/
            .test(value.expectedUpdatedAt) ||
          !Number.isFinite(Date.parse(value.expectedUpdatedAt))
        ) return reply(400, "INVALID_INPUT");
        recovery = {
          importId: value.importId,
          expectedUpdatedAt: value.expectedUpdatedAt,
        };
      }
      connectionId = body.connectionId;
    } catch {
      return reply(400, "INVALID_INPUT");
    }
    try {
      const result = recovery
        ? await options.recover!(connectionId, recovery)
        : await options.run(connectionId);
      const status = result.status === "FAILED"
        ? 503
        : ["NEEDS_RECONCILIATION", "RECOVERY_REJECTED", "RECOVERY_CONFLICT"]
            .includes(result.status)
        ? 409
        : result.status === "UNCONFIRMED"
        ? 503
        : 200;
      return Response.json(result, {
        status,
        headers: result.retryAfterSeconds
          ? { "Retry-After": String(result.retryAfterSeconds) }
          : undefined,
      });
    } catch {
      return reply(503, "SYNC_EXECUTION_NOT_CONFIRMED");
    }
  };
}
