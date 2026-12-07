// Cooperative continuation is not an analysis failure. It must escape source
// error handlers so the next invocation can resume the retained source results.
export class EmailImportContinuation extends Error {
  constructor(readonly retryAfterSeconds = 0) {
    super("Email analysis continuation required");
  }
}

export class EmailImportSourceFailure extends Error {
  constructor(
    readonly retryable: boolean,
    readonly code: string,
    readonly retryAfterSeconds = 0,
    // M6: the short cause kept with the import's error (emailImportSourceDetail).
    readonly detail = "",
  ) {
    super("Source analysis failed");
  }
}

// M6 (7 Dec 2026): the cause is kept after the import's error message, where the
// coordinator reads it. Short text only: control characters become spaces, data URIs and
// long runs of letters and digits (file content, tokens) are cut out, and it stops at 300
// characters.
const CAUSE_LIMIT = 300;
export function shortEmailImportCause(text: string): string {
  const clean = text
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/data:[^,\s]*;base64,\S*/gi, "[data]")
    .replace(/[A-Za-z0-9+/=_-]{40,}/g, "[...]")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > CAUSE_LIMIT ? `${clean.slice(0, CAUSE_LIMIT - 1)}…` : clean;
}

// The cause of an unexpected worker error, e.g. "23514: new row violates check constraint"
// or "Mistral request failed (HTTP 503)".
export function emailImportFailureDetail(error: unknown): string {
  if (error == null) return "";
  const value = (typeof error === "object" ? error : {}) as Record<string, unknown>;
  const message = typeof error === "string"
    ? error
    : typeof value.message === "string" && value.message.trim()
    ? value.message
    : error instanceof Error
    ? error.name
    : "Unknown error.";
  const code = typeof value.code === "string" && value.code && !message.includes(value.code)
    ? `${value.code}: `
    : "";
  const status = Number(value.providerStatus ?? value.status ?? value.statusCode);
  const http = Number.isInteger(status) && status >= 100 && status <= 599 ? ` (HTTP ${status})` : "";
  return shortEmailImportCause(`${code}${message}${http}`);
}

// The cause of a source that failed, e.g. "order.pdf: The complete PDF could not be read
// (…). (HTTP 500)".
export function emailImportSourceDetail(source: {
  filename?: string | null;
  kind?: string;
  error?: { code?: string; message?: string; providerStatus?: number; diagnosticCode?: string } | null;
}): string {
  const error = source.error;
  if (!error) return "";
  const where = source.filename ?? (source.kind === "EMAIL" ? "Email text" : "Source");
  const http = error.providerStatus ? ` (HTTP ${error.providerStatus})` : "";
  const diagnostic = error.diagnosticCode ? ` [${error.diagnosticCode}]` : "";
  return shortEmailImportCause(`${where}: ${error.message || error.code || "Failed"}${http}${diagnostic}`);
}

export function isTransientEmailImportError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as Record<string, unknown>;
  const status = Number(
    value.providerStatus ?? value.status ?? value.statusCode,
  );
  return [408, 425, 429].includes(status) || status >= 500 && status <= 599 ||
    ["AbortError", "TimeoutError"].includes(String(value.name)) ||
    ["40001", "40P01", "08000", "08003", "08006", "57014", "NETWORK_ERROR"]
      .includes(String(value.code)) ||
    ["GRAPH_THROTTLED", "GRAPH_UNAVAILABLE"].includes(String(value.code)) ||
    error instanceof TypeError &&
      /fetch|network|connection/i.test(error.message);
}

// Bound BOTH headers and body. Cleanup requests retain a short independent
// allowance so an elapsed inference budget does not skip provider-file deletion.
export function emailWorkerFetch(
  deadline: number,
  fetcher: typeof fetch = fetch,
  now = () => performance.now(),
  maxRequestMs = 45_000,
): typeof fetch {
  return async (input, init) => {
    const cleanup = init?.method === "DELETE" &&
      String(input).startsWith("https://api.mistral.ai/v1/files/");
    const remaining = cleanup
      ? 8_000
      : Math.min(maxRequestMs, deadline - now());
    if (remaining <= 0) {
      throw new DOMException("Worker deadline reached", "TimeoutError");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    const signals = [controller.signal, ...(init?.signal ? [init.signal] : [])];
    try {
      const response = await fetcher(input, {
        ...init,
        signal: AbortSignal.any(signals),
      });
      const bytes = await response.arrayBuffer();
      return new Response(
        [204, 205, 304].includes(response.status) ? null : bytes,
        {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        },
      );
    } finally {
      clearTimeout(timer);
    }
  };
}
