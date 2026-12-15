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

async function streamFrom(url: string, onEvent: (e: DecodedEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(apiUrl(url), { headers: { Accept: "text/event-stream" }, signal });
  if (!res.ok) throw await readError(res);
  if (!res.body) throw new ApiError(res.status, "Event stream has no body");
  await consumeRunEventStream(res.body, onEvent);
}

export function streamRunEvents(
  runIdOrStreamUrl: { runId: string; streamUrl?: string },
  onEvent: (e: DecodedEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const url = runIdOrStreamUrl.streamUrl || route(API_ROUTES.runEvents, { runId: runIdOrStreamUrl.runId });
  return streamFrom(url, onEvent, signal);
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
