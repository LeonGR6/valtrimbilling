import { chatEvent, report, type TokenUsage, type UsageSink } from "./aiUsage.ts";
import { PRICE_LIST_PROMPT } from "./priceListPrompt.ts";
import type { PriceListSettings } from "./priceListTypes.ts";

// Reading a Job's pricing documents with Gemini, for the files no code reader knows.
//
// The model gets the original files, not extracted text: PDFs and scans as documents and images, so
// it sees tables and handwriting, and Excel sheet by sheet with values and formulas (as text, the
// way the code reads them). Small files go inside the request; larger ones are uploaded to the
// Gemini Files API for this one call and deleted after it.
//
// The answer is never trusted: priceListCheck.ts and priceListSources.ts check every row before
// anyone sees it, and a person applies it. Nothing from the documents is logged here.

export const GEMINI_API = "https://generativelanguage.googleapis.com";
export const PRICE_LIST_DEFAULT_MODEL = "gemini-pro-latest";
export const PRICE_LIST_TIMEOUT_MS = 330_000;
const MAX_ANSWER_TOKENS = 65_536;
// The request may carry about 20 MB; base64 makes files a third larger.
const MAX_INLINE_TOTAL_BYTES = 12 * 1024 * 1024;
const MAX_INLINE_FILE_BYTES = 6 * 1024 * 1024;
const FILE_READY_WAIT_MS = 90_000;

export class PriceListAiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PriceListAiError";
  }
}

export type AiFile =
  | { name: string; kind: "document"; mimeType: string; bytes: Uint8Array }
  | { name: string; kind: "sheet"; text: string };

export interface AiJob {
  code: string;
  name: string;
  builder: string;
  /** The codes of the Plans the Job already has. */
  plans?: string[];
}

export interface ReadOptions {
  apiKey: string;
  model?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  onUsage?: UsageSink;
  now?: () => number;
}

export function base64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let at = 0; at < bytes.length; at += chunk) {
    binary += String.fromCharCode(...bytes.subarray(at, at + chunk));
  }
  return btoa(binary);
}

/** The Job's decisions, as the model reads them. */
export function settingsText(settings: PriceListSettings): string {
  const lines = ["JOB SETTINGS"];
  if (settings.plan_renames.length > 0) {
    lines.push(`Plan renames: ${settings.plan_renames.map((rename) => `${rename.from} is now ${rename.to}`).join("; ")}.`);
  }
  lines.push('$0 options: rows with price "0.00". The code keeps them or leaves them out.');
  if (settings.notes) lines.push(`Notes from Valtrim:\n${settings.notes}`);
  if (lines.length === 2 && !settings.notes && settings.plan_renames.length === 0) lines.push("(No other settings.)");
  return lines.join("\n");
}

function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface UploadedFile {
  name: string;
  uri: string;
}

async function uploadFile(file: Extract<AiFile, { kind: "document" }>, options: ReadOptions, signal: AbortSignal) {
  const fetcher = options.fetcher ?? fetch;
  const start = await fetcher(`${GEMINI_API}/upload/v1beta/files`, {
    method: "POST",
    signal,
    headers: {
      "x-goog-api-key": options.apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(file.bytes.length),
      "X-Goog-Upload-Header-Content-Type": file.mimeType,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: { display_name: "price-list-document" } }),
  });
  const uploadUrl = start.headers.get("x-goog-upload-url");
  await start.body?.cancel();
  if (!start.ok || !uploadUrl) throw new PriceListAiError(`A file could not be sent to the AI (${start.status}).`);

  const sent = await fetcher(uploadUrl, {
    method: "POST",
    signal,
    headers: { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" },
    body: new Uint8Array(file.bytes),
  });
  const payload = await sent.json().catch(() => null) as { file?: { name?: string; uri?: string; state?: string } } | null;
  if (!sent.ok || !payload?.file?.name || !payload.file.uri) {
    throw new PriceListAiError(`A file could not be sent to the AI (${sent.status}).`);
  }

  // A PDF is processed before it can be read.
  const startedAt = Date.now();
  let state = payload.file.state;
  while (state === "PROCESSING") {
    if (Date.now() - startedAt > FILE_READY_WAIT_MS) throw new PriceListAiError("The AI took too long to open a file.");
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const check = await fetcher(`${GEMINI_API}/v1beta/${payload.file.name}`, {
      signal,
      headers: { "x-goog-api-key": options.apiKey },
    });
    const status = await check.json().catch(() => null) as { state?: string } | null;
    state = status?.state;
  }
  if (state === "FAILED") throw new PriceListAiError("The AI could not open one of the files.");
  return { name: payload.file.name, uri: payload.file.uri } satisfies UploadedFile;
}

async function deleteFiles(files: UploadedFile[], options: ReadOptions) {
  const fetcher = options.fetcher ?? fetch;
  await Promise.all(files.map(async (file) => {
    try {
      const response = await fetcher(`${GEMINI_API}/v1beta/${file.name}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": options.apiKey },
      });
      await response.body?.cancel();
    } catch {
      // The Files API deletes them on its own after 48 hours.
    }
  }));
}

// Asked only when the Job does not exist yet: its form is filled with these.
const JOB_FACTS_TEXT = `NEW JOB
Valtrim has not created this Job yet. Add one more key to the JSON, "job_facts": what the documents
say about the Job itself, as a list of {"key": "", "value": "", "source": ""}. Keys:
builder (the home builder's company, never Valtrim), community (the community or project name,
without its number), project_number, contract_number (one entry per contract or subcontract),
effective_date, expiry_date, address (the jobsite), superintendent (the builder's jobsite
superintendent), superintendent_phone, superintendent_email.
Copy each value exactly as it is printed, with its source. Leave a key out when the documents do not
print it: never infer the builder from the layout, the codes or what you know.`;

/** The request: the instructions, the Job, every file in order, then the Job's settings. */
export function buildParts(
  job: AiJob | null,
  files: AiFile[],
  settings: PriceListSettings,
  uploaded: Map<number, UploadedFile>,
  readByCode: string[] = [],
): unknown[] {
  const parts: unknown[] = [{
    text: `${
      job ? `Job ${job.code}${job.name ? ` - ${job.name}` : ""}${job.builder ? `, builder ${job.builder}` : ""}` : "A new Job"
    }. ${files.length} ${files.length === 1 ? "file" : "files"} follow.\n` +
      'In "source", write the file name exactly as given below, then the sheet name and cell or row ' +
      '("<file name>, <sheet>!H21") or the page ("<file name>, page 3"). The code looks for every price there. ' +
      'When a price adds amounts from several places, list each place separated by " + ".\n' +
      'A Plan code is the plan number and its elevation letter ("1A"), never the builder\'s model code ("01ABC A").' +
      (job?.plans?.length ? `\nPlans the Job has today: ${job.plans.join(", ")}.` : "") +
      (readByCode.length > 0
        ? `\nThe code already read every option of ${readByCode.map((name) => `"${name}"`).join(", ")}, which is not attached. ` +
          "Do not list those options, do not report them as missing."
        : ""),
  }];
  files.forEach((file, index) => {
    const label = `File ${index + 1} of ${files.length}: "${file.name}"`;
    if (file.kind === "sheet") {
      parts.push({ text: `${label} (Excel, sheet by sheet: cell, value, [=formula])\n${file.text}` });
      return;
    }
    parts.push({ text: `${label} (${file.mimeType}, ${sizeText(file.bytes.length)})` });
    const upload = uploaded.get(index);
    parts.push(
      upload
        ? { file_data: { mime_type: file.mimeType, file_uri: upload.uri } }
        : { inline_data: { mime_type: file.mimeType, data: base64(file.bytes) } },
    );
  });
  parts.push({ text: settingsText(settings) });
  if (!job) parts.push({ text: JOB_FACTS_TEXT });
  return parts;
}

function usageOf(payload: unknown): TokenUsage | null {
  const usage = (payload as { usageMetadata?: Record<string, unknown> } | null)?.usageMetadata;
  if (!usage) return null;
  const count = (value: unknown) => (typeof value === "number" && value >= 0 ? Math.round(value) : null);
  return {
    promptTokens: count(usage.promptTokenCount),
    completionTokens: count(usage.candidatesTokenCount),
    reasoningTokens: count(usage.thoughtsTokenCount),
    totalTokens: count(usage.totalTokenCount),
  };
}

/** The text of the answer, without the model's thinking. */
export function answerText(payload: unknown): string {
  const candidate = (payload as { candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[] })
    ?.candidates?.[0];
  if (!candidate) {
    const blocked = (payload as { promptFeedback?: { blockReason?: string } })?.promptFeedback?.blockReason;
    throw new PriceListAiError(blocked ? `The AI refused the documents (${blocked}).` : "The AI gave no answer.");
  }
  if (candidate.finishReason === "MAX_TOKENS") {
    throw new PriceListAiError(
      "These documents have more prices than the AI can return in one read. Read them one at a time, or, if it is only one, " +
        "split it or save its list as Excel with the columns Plan, OPT #, Description and Price: the code reads those of any length.",
    );
  }
  if (candidate.finishReason && !["STOP", "FINISH_REASON_UNSPECIFIED"].includes(candidate.finishReason)) {
    throw new PriceListAiError(`The AI stopped before finishing (${candidate.finishReason}).`);
  }
  const text = (candidate.content?.parts ?? []).filter((part) => !part.thought).map((part) => part.text ?? "").join("");
  if (!text.trim()) throw new PriceListAiError("The AI gave an empty answer.");
  return text;
}

/** Reads the files with Gemini and returns the raw answer (JSON text) and the model used. */
export async function readPriceListWithAi(
  job: AiJob | null,
  files: AiFile[],
  settings: PriceListSettings,
  options: ReadOptions,
  readByCode: string[] = [],
): Promise<{ answer: string; model: string }> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) throw new PriceListAiError("Reading documents with AI is not set up (GEMINI_API_KEY is missing).");
  const model = options.model?.trim() || PRICE_LIST_DEFAULT_MODEL;
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? PRICE_LIST_TIMEOUT_MS);
  const uploaded = new Map<number, UploadedFile>();
  const startedAt = now();
  let usage: TokenUsage | null = null;
  let succeeded = false;

  try {
    // The largest documents go through the Files API until the rest fits in the request.
    const documents = files
      .map((file, index) => ({ file, index }))
      .filter((entry): entry is { file: Extract<AiFile, { kind: "document" }>; index: number } => entry.file.kind === "document")
      .sort((a, b) => b.file.bytes.length - a.file.bytes.length);
    let inline = documents.reduce((total, entry) => total + entry.file.bytes.length, 0);
    for (const entry of documents) {
      if (inline <= MAX_INLINE_TOTAL_BYTES && entry.file.bytes.length <= MAX_INLINE_FILE_BYTES) continue;
      uploaded.set(entry.index, await uploadFile(entry.file, { ...options, apiKey }, controller.signal));
      inline -= entry.file.bytes.length;
    }

    const body = JSON.stringify({
      system_instruction: { parts: [{ text: PRICE_LIST_PROMPT }] },
      contents: [{ role: "user", parts: buildParts(job, files, settings, uploaded, readByCode) }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0,
        maxOutputTokens: MAX_ANSWER_TOKENS,
      },
    });

    let response: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      response = await fetcher(`${GEMINI_API}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        signal: controller.signal,
        headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
        body,
      });
      if (response.status !== 429 && response.status < 500) break;
      if (attempt === 0) {
        await response.body?.cancel();
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    }
    const payload = await response!.json().catch(() => null);
    usage = usageOf(payload);
    if (!response!.ok) {
      const message = (payload as { error?: { message?: string } } | null)?.error?.message;
      throw new PriceListAiError(
        response!.status === 400 && message ? `The AI could not read the documents: ${message.slice(0, 200)}` : `The AI is not available right now (${response!.status}). Try again.`,
      );
    }
    const answer = answerText(payload);
    succeeded = true;
    return { answer, model };
  } catch (error) {
    if (error instanceof PriceListAiError) throw error;
    if ((error as Error)?.name === "AbortError") {
      throw new PriceListAiError("The AI took too long. Read fewer documents at a time.");
    }
    throw new PriceListAiError("The AI could not be reached. Try again.");
  } finally {
    clearTimeout(timer);
    report(options.onUsage, chatEvent("gemini", model, startedAt, usage, succeeded, now));
    if (uploaded.size > 0) await deleteFiles([...uploaded.values()], { ...options, apiKey });
  }
}
