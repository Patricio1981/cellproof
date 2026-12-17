/**
 * Fireworks Nexus Auto client (`model: "auto"`).
 *
 * Honesty rule (specs/02_CONTRACTS.md §5): only real fields returned by Fireworks are
 * recorded. Missing `model` → `servedModel: null` + `rawModelFieldPresent: false`; missing
 * usage/cost → `null`. Nothing is estimated or invented.
 */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  NexusCallTelemetrySchema,
  computeDecodeTokPerSec,
  computeMeasuredTokPerSec,
  isFirstTokenDelta,
  type NexusCallRole,
  type NexusCallTelemetry,
} from "@cellproof/contracts";
import { NEXUS_ENDPOINT, NEXUS_MODEL } from "./config.js";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  role: NexusCallRole;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Optional reasoning effort hint sent as `reasoning_effort` (defaults to "low"). */
  reasoningEffort?: "low" | "medium" | "high" | "none";
  /** Optional external cancellation (e.g. a time-boxed fuzz call). */
  signal?: AbortSignal;
  /**
   * Optional node id to link this call to a tournament node. When provided, `callId` is
   * formatted as `${callIdPrefix}:${randomUUID()}` (still a plain string, compatible with the
   * frozen `NexusCallTelemetrySchema`).
   */
  callIdPrefix?: string;
}

export interface ChatResult {
  content: string;
  /** Telemetry for the call whose content is returned. */
  telemetry: NexusCallTelemetry;
  /** All real calls made (a stream attempt that fell back to non-stream yields 2 entries). */
  calls: NexusCallTelemetry[];
  /** Provider finish reason (`"stop"`, `"length"`, …) when returned, else `null`. */
  finishReason?: string | null;
}

/** Minimal LLM interface used by the tournament (mockable in tests). */
export interface LlmClient {
  chat(request: ChatRequest, onCall?: (call: NexusCallTelemetry) => void): Promise<ChatResult>;
}

export interface NexusClientOptions {
  apiKey: string;
  endpoint?: string;
  fetchImpl?: typeof fetch;
  /** Use `stream: true` + `stream_options.include_usage` first (default true). */
  preferStream?: boolean;
  timeoutMs?: number;
  now?: () => number;
}

export class NexusHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "NexusHttpError";
  }
}

interface RawUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  cost?: unknown;
}

interface RawExtract {
  model: string | null;
  usage: RawUsage | null;
}

function countOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
}

function costOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

function modelOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

export function buildTelemetry(args: {
  role: NexusCallRole;
  raw: RawExtract;
  latencyMs: number;
  ttftMs: number | null;
  streamUsed: boolean;
  /** Optional node id prefix; when provided `callId` becomes `${callIdPrefix}:${randomUUID()}`. */
  callIdPrefix?: string;
}): NexusCallTelemetry {
  const promptTokens = countOrNull(args.raw.usage?.prompt_tokens);
  const completionTokens = countOrNull(args.raw.usage?.completion_tokens);
  const latencyMs = Math.max(0, args.latencyMs);
  const ttftMs = args.streamUsed && args.ttftMs !== null ? Math.max(0, args.ttftMs) : null;
  const telemetry: NexusCallTelemetry = {
    callId: args.callIdPrefix ? `${args.callIdPrefix}:${randomUUID()}` : randomUUID(),
    role: args.role,
    requestedModel: NEXUS_MODEL,
    servedModel: args.raw.model,
    promptTokens,
    completionTokens,
    ttftMs,
    latencyMs,
    decodeTokPerSec: computeDecodeTokPerSec(completionTokens, latencyMs, ttftMs),
    measuredTokPerSec: computeMeasuredTokPerSec(completionTokens, latencyMs),
    costUsd: costOrNull(args.raw.usage?.cost),
    rawModelFieldPresent: args.raw.model !== null,
    streamUsed: args.streamUsed,
  };
  return NexusCallTelemetrySchema.parse(telemetry);
}

/** Parses an SSE byte stream into `data:` payload strings. */
async function* sseDataLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let buffer = "";
  const reader = body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, "");
        buffer = buffer.slice(idx + 1);
        if (line.startsWith("data:")) yield line.slice(5).trim();
      }
    }
    buffer += decoder.decode();
    for (const line of buffer.split("\n")) {
      const l = line.replace(/\r$/, "");
      if (l.startsWith("data:")) yield l.slice(5).trim();
    }
  } finally {
    reader.releaseLock();
  }
}

export class NexusClient implements LlmClient {
  private readonly endpoint: string;
  private readonly fetchImpl: typeof fetch;
  private readonly preferStream: boolean;
  private readonly timeoutMs: number;
  private readonly now: () => number;

  constructor(private readonly options: NexusClientOptions) {
    if (!options.apiKey) throw new Error("NexusClient requires an API key");
    this.endpoint = options.endpoint ?? NEXUS_ENDPOINT;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.preferStream = options.preferStream ?? true;
    this.timeoutMs = options.timeoutMs ?? 180_000;
    this.now = options.now ?? (() => performance.now());
  }

  private body(request: ChatRequest, stream: boolean): string {
    return JSON.stringify({
      model: NEXUS_MODEL,
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
      max_tokens: request.maxTokens ?? 16384,
      reasoning_effort: request.reasoningEffort ?? "low",
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    });
  }

  private async post(request: ChatRequest, stream: boolean, signal: AbortSignal): Promise<Response> {
    const res = await this.fetchImpl(this.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: stream ? "text/event-stream" : "application/json",
        authorization: `Bearer ${this.options.apiKey}`,
      },
      body: this.body(request, stream),
      signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new NexusHttpError(res.status, `Nexus HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    return res;
  }

  private async runStream(request: ChatRequest, signal: AbortSignal) {
    const start = this.now();
    const res = await this.post(request, true, signal);
    if (!res.body) throw new Error("Nexus stream response has no body");
    let content = "";
    let ttftMs: number | null = null;
    let model: string | null = null;
    let usage: RawUsage | null = null;
    let finishReason: string | null = null;
    for await (const data of sseDataLines(res.body)) {
      if (data === "" || data === "[DONE]") continue;
      let chunk: {
        model?: unknown;
        usage?: RawUsage | null;
        choices?: Array<{
          delta?: { content?: string | null; reasoning_content?: string | null };
          finish_reason?: unknown;
        }>;
      };
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      const m = modelOrNull(chunk.model);
      if (m !== null) model = m;
      if (chunk.usage && typeof chunk.usage === "object") usage = chunk.usage;
      for (const choice of chunk.choices ?? []) {
        const delta = choice.delta;
        if (ttftMs === null && isFirstTokenDelta(delta)) ttftMs = this.now() - start;
        if (typeof delta?.content === "string") content += delta.content;
        if (typeof choice.finish_reason === "string" && choice.finish_reason !== "") {
          finishReason = choice.finish_reason;
        }
      }
    }
    const latencyMs = this.now() - start;
    return { content, raw: { model, usage } satisfies RawExtract, latencyMs, ttftMs, finishReason };
  }

  private async runNonStream(request: ChatRequest, signal: AbortSignal) {
    const start = this.now();
    const res = await this.post(request, false, signal);
    const json = (await res.json()) as {
      model?: unknown;
      usage?: RawUsage | null;
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: unknown }>;
    };
    const latencyMs = this.now() - start;
    const content = json.choices?.[0]?.message?.content ?? "";
    const usage = json.usage && typeof json.usage === "object" ? json.usage : null;
    const rawFinishReason = json.choices?.[0]?.finish_reason;
    const finishReason = typeof rawFinishReason === "string" && rawFinishReason !== "" ? rawFinishReason : null;
    return { content, raw: { model: modelOrNull(json.model), usage } satisfies RawExtract, latencyMs, finishReason };
  }

  async chat(request: ChatRequest, onCall?: (call: NexusCallTelemetry) => void): Promise<ChatResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onExternalAbort = () => controller.abort();
    if (request.signal?.aborted) controller.abort();
    request.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const calls: NexusCallTelemetry[] = [];
    const record = (t: NexusCallTelemetry) => {
      calls.push(t);
      onCall?.(t);
      return t;
    };
    try {
      if (this.preferStream) {
        try {
          const s = await this.runStream(request, controller.signal);
          const telemetry = record(
            buildTelemetry({
              role: request.role,
              raw: s.raw,
              latencyMs: s.latencyMs,
              ttftMs: s.ttftMs,
              streamUsed: true,
              ...(request.callIdPrefix ? { callIdPrefix: request.callIdPrefix } : {}),
            }),
          );
          // Automatic fallback: the stream must carry usage AND model (and content) to be trusted.
          if (s.raw.usage !== null && s.raw.model !== null) {
            if (s.content !== "") return { content: s.content, telemetry, calls, finishReason: s.finishReason };
            // A truncated reasoning call (finish_reason "length", no visible content) is a real,
            // billed call — do not duplicate it with a non-stream retry.
            if (s.finishReason === "length") return { content: "", telemetry, calls, finishReason: s.finishReason };
          }
        } catch (err) {
          if (err instanceof NexusHttpError && (err.status === 401 || err.status === 403 || err.status === 429)) {
            throw err;
          }
          if (controller.signal.aborted) throw err;
          // Any other stream failure (transport/parse) → fall through to non-stream.
        }
      }
      const n = await this.runNonStream(request, controller.signal);
      const telemetry = record(
        buildTelemetry({
          role: request.role,
          raw: n.raw,
          latencyMs: n.latencyMs,
          ttftMs: null,
          streamUsed: false,
          ...(request.callIdPrefix ? { callIdPrefix: request.callIdPrefix } : {}),
        }),
      );
      return { content: n.content, telemetry, calls, finishReason: n.finishReason };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onExternalAbort);
    }
  }
}
