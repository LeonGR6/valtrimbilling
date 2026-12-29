// What each AI provider call spends, as the provider reports it, so it can be counted per feature
// (valtrim.ai_usage). Only numbers leave this module: never a prompt, a document or an answer.
//
// The AI modules take an optional `onUsage` sink and report one event per call they make, failed
// ones included. The Edge Function collects the events of its request and saves them at the end
// with the caller's own session (saveAiUsage), which never fails the request.

export type AiUsageFeature = "po_read" | "billing_assistant" | "payment_schedule" | "release_template" | "price_list" | "kb_orders" | "ar_checks";
export type AiUsageProvider = "gemini" | "mistral";

export interface AiUsageEvent {
  provider: AiUsageProvider;
  model: string;
  kind: "chat" | "ocr";
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
  pages: number | null;
  succeeded: boolean;
  durationMs: number;
}

export type UsageSink = (event: AiUsageEvent) => void;

export interface TokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  totalTokens: number | null;
}

const EMPTY_USAGE: TokenUsage = {
  promptTokens: null,
  completionTokens: null,
  reasoningTokens: null,
  totalTokens: null,
};

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
}

/**
 * The tokens of an OpenAI-style answer (Gemini's compatible endpoint, Mistral): `usage` of the JSON
 * answer or of the last streamed piece. Gemini counts its thinking in the total and, when it says so,
 * in completion_tokens_details.reasoning_tokens; otherwise the thinking is what the total has beyond
 * prompt + answer.
 */
export function tokenUsageOf(payload: unknown): TokenUsage | null {
  const usage = (payload as { usage?: unknown } | null)?.usage as Record<string, unknown> | undefined;
  if (!usage || typeof usage !== "object") return null;
  const promptTokens = count(usage.prompt_tokens);
  const completionTokens = count(usage.completion_tokens);
  const totalTokens = count(usage.total_tokens);
  const details = usage.completion_tokens_details as Record<string, unknown> | undefined;
  let reasoningTokens = count(details?.reasoning_tokens);
  if (reasoningTokens === null && totalTokens !== null && promptTokens !== null && completionTokens !== null) {
    const rest = totalTokens - promptTokens - completionTokens;
    reasoningTokens = rest > 0 ? rest : null;
  }
  if (promptTokens === null && completionTokens === null && totalTokens === null) return null;
  return { promptTokens, completionTokens, reasoningTokens, totalTokens };
}

/** Pages Mistral OCR says it processed (`usage_info.pages_processed`), else the pages it gave back. */
export function ocrPagesOf(payload: unknown): number | null {
  const info = (payload as { usage_info?: { pages_processed?: unknown } } | null)?.usage_info;
  const processed = count(info?.pages_processed);
  if (processed !== null) return processed;
  const pages = (payload as { pages?: unknown } | null)?.pages;
  return Array.isArray(pages) ? pages.length : null;
}

/** One chat call, measured from `startedAt`, with the tokens the provider reported (null when none). */
export function chatEvent(
  provider: AiUsageProvider,
  model: string,
  startedAt: number,
  usage: TokenUsage | null,
  succeeded: boolean,
  now: () => number = Date.now,
): AiUsageEvent {
  return {
    provider,
    model,
    kind: "chat",
    ...(usage ?? EMPTY_USAGE),
    pages: null,
    succeeded,
    durationMs: Math.max(0, now() - startedAt),
  };
}

/** One OCR call, measured from `startedAt`. */
export function ocrEvent(
  model: string,
  startedAt: number,
  pages: number | null,
  succeeded: boolean,
  now: () => number = Date.now,
): AiUsageEvent {
  return {
    provider: "mistral",
    model,
    kind: "ocr",
    ...EMPTY_USAGE,
    pages,
    succeeded,
    durationMs: Math.max(0, now() - startedAt),
  };
}

/** Reports to a sink that may be missing or may throw, without ever breaking the AI call itself. */
export function report(sink: UsageSink | undefined, event: AiUsageEvent) {
  if (!sink) return;
  try {
    sink(event);
  } catch {
    // Counting must never cost the answer.
  }
}

/** A sink that keeps the events of one request, to save them at its end. */
export function usageCollector(): { sink: UsageSink; events: AiUsageEvent[] } {
  const events: AiUsageEvent[] = [];
  return { events, sink: (event) => void events.push(event) };
}

/** The row valtrim.record_ai_usage expects for an event. */
export function toUsageRow(event: AiUsageEvent) {
  return {
    provider: event.provider,
    model: event.model,
    kind: event.kind,
    prompt_tokens: event.promptTokens,
    completion_tokens: event.completionTokens,
    reasoning_tokens: event.reasoningTokens,
    total_tokens: event.totalTokens,
    pages: event.pages,
    succeeded: event.succeeded,
    duration_ms: Math.round(event.durationMs),
  };
}

type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: { code?: string } | null }>;
};

/**
 * Saves the events with the caller's own client (valtrim.record_ai_usage takes the user from the session).
 * Never throws: a failure is logged by its code only, and the request goes on.
 */
export async function saveAiUsage(client: RpcClient, feature: AiUsageFeature, events: AiUsageEvent[]) {
  if (events.length === 0) return;
  try {
    const { error } = await client.rpc("record_ai_usage", {
      p_feature: feature,
      p_events: events.slice(0, 20).map(toUsageRow),
    });
    if (error) console.error("ai usage not saved:", error.code ?? "unknown");
  } catch (error) {
    console.error("ai usage not saved:", (error as Error)?.name ?? "Error");
  }
}
