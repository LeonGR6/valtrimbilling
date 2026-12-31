import { assertEquals } from "@std/assert";
import {
  type AiUsageEvent,
  chatEvent,
  ocrEvent,
  ocrPagesOf,
  report,
  saveAiUsage,
  tokenUsageOf,
  toUsageRow,
  usageCollector,
} from "./aiUsage.ts";
import { mistralTiebreak } from "./releaseLlm.ts";

Deno.test("the tokens of an OpenAI-style answer are read, thinking included", () => {
  assertEquals(
    tokenUsageOf({
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 300,
        total_tokens: 2500,
        completion_tokens_details: { reasoning_tokens: 1000 },
      },
    }),
    { promptTokens: 1200, completionTokens: 300, reasoningTokens: 1000, totalTokens: 2500 },
  );
  // Gemini without the details: the thinking is what the total has beyond prompt + answer.
  assertEquals(
    tokenUsageOf({ usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 170 } }),
    { promptTokens: 100, completionTokens: 20, reasoningTokens: 50, totalTokens: 170 },
  );
  // Mistral: no thinking.
  assertEquals(
    tokenUsageOf({ usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }),
    { promptTokens: 100, completionTokens: 20, reasoningTokens: null, totalTokens: 120 },
  );
});

Deno.test("an answer without usage, or with nonsense in it, gives no tokens", () => {
  assertEquals(tokenUsageOf(null), null);
  assertEquals(tokenUsageOf({ choices: [] }), null);
  assertEquals(tokenUsageOf({ usage: { prompt_tokens: -1, completion_tokens: "x" } }), null);
});

Deno.test("OCR pages come from usage_info, else from the pages sent back", () => {
  assertEquals(ocrPagesOf({ usage_info: { pages_processed: 7 }, pages: [{}, {}] }), 7);
  assertEquals(ocrPagesOf({ pages: [{}, {}, {}] }), 3);
  assertEquals(ocrPagesOf(null), null);
});

Deno.test("an event is measured from its start and becomes the row the database expects", () => {
  const event = chatEvent("gemini", "gemini-pro-latest", 1_000, {
    promptTokens: 10,
    completionTokens: 5,
    reasoningTokens: null,
    totalTokens: 15,
  }, true, () => 1_250.4);
  assertEquals(toUsageRow(event), {
    provider: "gemini",
    model: "gemini-pro-latest",
    kind: "chat",
    prompt_tokens: 10,
    completion_tokens: 5,
    reasoning_tokens: null,
    total_tokens: 15,
    pages: null,
    succeeded: true,
    duration_ms: 250,
  });
  assertEquals(toUsageRow(ocrEvent("mistral-ocr-latest", 0, 4, false, () => 10)), {
    provider: "mistral",
    model: "mistral-ocr-latest",
    kind: "ocr",
    prompt_tokens: null,
    completion_tokens: null,
    reasoning_tokens: null,
    total_tokens: null,
    pages: 4,
    succeeded: false,
    duration_ms: 10,
  });
});

Deno.test("a sink that throws never breaks the AI call", () => {
  report(() => {
    throw new Error("boom");
  }, ocrEvent("m", 0, 1, true));
  report(undefined, ocrEvent("m", 0, 1, true));
});

Deno.test("the events of a request are saved once, with the caller's client", async () => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve({ error: null });
    },
  };
  const { sink, events } = usageCollector();
  sink(ocrEvent("mistral-ocr-latest", 0, 2, true, () => 5));
  await saveAiUsage(client, "po_read", events);
  assertEquals(calls.length, 1);
  assertEquals(calls[0].fn, "record_ai_usage");
  assertEquals(calls[0].args.p_feature, "po_read");
  assertEquals((calls[0].args.p_events as unknown[]).length, 1);

  // Nothing to save: no call.
  await saveAiUsage(client, "po_read", []);
  assertEquals(calls.length, 1);
});

Deno.test("saving the usage never fails the request", async () => {
  const errors: unknown[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);
  try {
    const event = ocrEvent("m", 0, 1, true);
    await saveAiUsage({ rpc: () => Promise.resolve({ error: { code: "42501" } }) }, "po_read", [event]);
    await saveAiUsage({ rpc: () => Promise.reject(new TypeError("network")) }, "po_read", [event]);
  } finally {
    console.error = original;
  }
  assertEquals(errors, [["ai usage not saved:", "42501"], ["ai usage not saved:", "TypeError"]]);
});

Deno.test("the Release tiebreak reports its tokens, and a failed call is counted too", async () => {
  const events: AiUsageEvent[] = [];
  const ok = mistralTiebreak({
    apiKey: "key",
    onUsage: (event) => void events.push(event),
    fetcher: (() =>
      Promise.resolve(
        new Response(JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ release_type: "ConditionalWaiverAndReleaseOnProgressPayment", confidence: 0.9 }) } }],
          usage: { prompt_tokens: 80, completion_tokens: 12, total_tokens: 92 },
        })),
      )) as typeof fetch,
  });
  assertEquals((await ok({ lines: ["x"], candidates: [] }))?.confidence, 0.9);
  const failing = mistralTiebreak({
    apiKey: "key",
    onUsage: (event) => void events.push(event),
    fetcher: (() => Promise.resolve(new Response("{}", { status: 500 }))) as typeof fetch,
  });
  assertEquals(await failing({ lines: ["x"], candidates: [] }), null);

  assertEquals(events.map((event) => [event.provider, event.kind, event.totalTokens, event.succeeded]), [
    ["mistral", "chat", 92, true],
    ["mistral", "chat", null, false],
  ]);
});
