import {
  API_ROUTES,
  BYOK_HEADER,
  type BenchmarkReport,
  type CellValue,
  type InspectResponse,
  type StartRunRequest,
  type StartRunResponse,
  type VerifyLiveResponse,
} from "@cellproof/contracts";
import { consumeRunEventStream, type DecodedEvent } from "./sse";

export const API_BASE: string = (import.meta.env?.VITE_API_BASE as string | undefined) ?? "";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `${API_BASE}${path}`;
}

function route(template: string, params: Record<string, string>): string {
  return template.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ""));
}

async function readError(res: Response): Promise<ApiError> {
  let detail = "";
  try {
    const text = await res.text();
    try {
      const json = JSON.parse(text) as { message?: string; error?: string };
      detail = json.message ?? json.error ?? text;
    } catch {
      detail = text;
    }
  } catch {
    /* ignore */
  }
  const base =
    res.status === 429
      ? "Server quota exhausted (HTTP 429). Add your own Fireworks API key (BYOK) or replay a recorded live run."
      : `Request failed with HTTP ${res.status}`;
  return new ApiError(res.status, detail ? `${base} — ${detail.slice(0, 300)}` : base);
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export async function inspectDemoWorkbook(demoWorkbookId: string, signal?: AbortSignal): Promise<InspectResponse> {
  const res = await fetch(apiUrl(API_ROUTES.inspectWorkbook), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ demoWorkbookId }),
    signal,
  });
  return json<InspectResponse>(res);
}

export async function inspectWorkbookFile(file: File, signal?: AbortSignal): Promise<InspectResponse> {
  const form = new FormData();
  form.append("file", file, file.name);
  const res = await fetch(apiUrl(API_ROUTES.inspectWorkbook), { method: "POST", body: form, signal });
  return json<InspectResponse>(res);
}

export async function startRun(
  body: StartRunRequest,
  apiKey: string | null,
  signal?: AbortSignal,
): Promise<StartRunResponse> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers[BYOK_HEADER] = apiKey;
  const res = await fetch(apiUrl(API_ROUTES.startRun), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });
  return json<StartRunResponse>(res);
}

async function streamFrom(
  url: string,
  onEvent: (e: DecodedEvent) => void,
  signal?: AbortSignal,
  afterId?: string,
): Promise<void> {
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  let target = url;
  if (afterId !== undefined) {
    headers["Last-Event-ID"] = afterId;
    target = `${url}${url.includes("?") ? "&" : "?"}after=${encodeURIComponent(afterId)}`;
  }
  const res = await fetch(apiUrl(target), { headers, signal });
  if (!res.ok) throw await readError(res);
  if (!res.body) throw new ApiError(res.status, "Event stream has no body");
  await consumeRunEventStream(res.body, onEvent);
}

/** Delay before reconnect attempt N (1-based → index N-1; the last value repeats). */
export const RECONNECT_BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000, 8000];
export const DEFAULT_MAX_RECONNECTS = 5;

export interface StreamRunEventsOptions {
  /** Resume after this SSE event id (sent as `Last-Event-ID` and `?after=`). */
  afterId?: string;
  /** Reconnect attempts after a dropped stream or transient error (default 5). */
  maxRetries?: number;
  /** Called right before reconnect attempt `attempt` (1-based) is made. */
  onReconnect?: (attempt: number) => void;
  /** Called with the SSE id of every newly dispatched event. */
  onEventId?: (id: string) => void;
  /** Override the backoff schedule (tests). Defaults to {@link RECONNECT_BACKOFF_MS}. */
  backoffMs?: readonly number[];
}

function isAbortError(err: unknown): boolean {
  return (err as { name?: unknown } | null)?.name === "AbortError";
}

/** Network failures (fetch/body read reject with TypeError) and HTTP 5xx are retried; 4xx and aborts never are. */
export function isTransientStreamError(err: unknown): boolean {
  if (isAbortError(err)) return false;
  if (err instanceof ApiError) return err.status >= 500 && err.status <= 599;
  return err instanceof TypeError;
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortReason(signal));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal!));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function numericEventId(id: string | undefined): number | null {
  return id !== undefined && /^\d+$/.test(id.trim()) ? Number(id.trim()) : null;
}

/**
 * Stream a live run's SSE events, transparently reconnecting (with `Last-Event-ID` + `?after=`)
 * when the stream ends before `run_completed` / `run_error` or fails transiently. Events whose
 * numeric id was already dispatched are dropped, so `onEvent` never sees an event twice.
 *
 * Resolves when a terminal event arrives, or when the stream ends early and retries are
 * exhausted (the caller decides how to report that). Rejects on non-transient errors, on a
 * transient error once retries are exhausted, and on abort.
 */
export async function streamRunEvents(
  runIdOrStreamUrl: { runId: string; streamUrl?: string },
  onEvent: (e: DecodedEvent) => void,
  signal?: AbortSignal,
  options: StreamRunEventsOptions = {},
): Promise<void> {
  const url = runIdOrStreamUrl.streamUrl || route(API_ROUTES.runEvents, { runId: runIdOrStreamUrl.runId });
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RECONNECTS);
  const backoff = options.backoffMs && options.backoffMs.length > 0 ? options.backoffMs : RECONNECT_BACKOFF_MS;

  let lastEventId = options.afterId;
  let highestSeen = numericEventId(lastEventId) ?? -1;
  let terminal = false;
  let attempt = 0;

  const handle = (decoded: DecodedEvent) => {
    if (terminal) return;
    const n = numericEventId(decoded.eventId);
    if (n !== null) {
      if (n <= highestSeen) return; // replayed by the server after a reconnect
      highestSeen = n;
    }
    if (decoded.eventId !== undefined) {
      lastEventId = decoded.eventId;
      options.onEventId?.(decoded.eventId);
    }
    attempt = 0; // progress was made: the retry budget applies to consecutive failures
    if (decoded.event.type === "run_completed" || decoded.event.type === "run_error") terminal = true;
    onEvent(decoded);
  };

  for (;;) {
    let failure: unknown = null;
    try {
      await streamFrom(url, handle, signal, lastEventId);
      if (terminal) return;
    } catch (err) {
      if (signal?.aborted || !isTransientStreamError(err)) throw err;
      if (terminal) return; // the run already finished; a late transport error is irrelevant
      failure = err;
    }
    if (signal?.aborted) throw abortReason(signal);
    if (attempt >= maxRetries) {
      if (failure !== null) throw failure;
      return;
    }
    await sleep(backoff[Math.min(attempt, backoff.length - 1)] ?? 0, signal);
    attempt += 1;
    options.onReconnect?.(attempt);
  }
}

export function streamReplay(
  demoWorkbookId: string,
  onEvent: (e: DecodedEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return streamFrom(route(API_ROUTES.replay, { demoWorkbookId }), onEvent, signal);
}

export async function verifyLive(
  runId: string,
  inputs: Record<string, CellValue>,
  signal?: AbortSignal,
): Promise<VerifyLiveResponse> {
  const res = await fetch(apiUrl(route(API_ROUTES.verifyLive, { runId })), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ inputs }),
    signal,
  });
  return json<VerifyLiveResponse>(res);
}

export function exportUrl(runId: string): string {
  return apiUrl(route(API_ROUTES.exportRun, { runId }));
}

export async function fetchBenchmarks(signal?: AbortSignal): Promise<BenchmarkReport> {
  const res = await fetch(apiUrl(API_ROUTES.benchmarks), { signal });
  return json<BenchmarkReport>(res);
}
