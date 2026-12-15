/**
 * Thin HTTP client for `nexus-swarm-engine` (specs/02_CONTRACTS.md §4).
 *
 * Every response is validated against the frozen `@cellproof/contracts`
 * schemas. A shape mismatch is reported as `ContractDriftError` instead of
 * being coerced into a benchmark number.
 */
import {
  InspectResponseSchema,
  RunSseEventSchema,
  StartRunResponseSchema,
  type InspectResponse,
  type RunSseEvent,
  type StartRunRequest,
  type StartRunResponse,
} from "@cellproof/contracts";

export const BYOK_HEADER = "X-Fireworks-Api-Key";

export class ContractDriftError extends Error {
  readonly issues: string[];

  constructor(what: string, issues: string[]) {
    super(`${what} does not match @cellproof/contracts: ${issues.join("; ")}`);
    this.name = "ContractDriftError";
    this.issues = issues;
  }
}

async function readErrorBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  } catch {
    return "<unreadable body>";
  }
}

function issueList(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string[] {
  return error.issues.map((issue) => `${issue.path.map(String).join(".") || "<root>"}: ${issue.message}`);
}

export async function inspectWorkbook(
  baseUrl: string,
  filename: string,
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<InspectResponse> {
  const form = new FormData();
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  form.append(
    "file",
    new Blob([body], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    filename,
  );
  const response = await fetch(new URL("/api/workbooks/inspect", baseUrl), { method: "POST", body: form, signal });
  if (!response.ok) {
    throw new Error(`POST /api/workbooks/inspect failed (${response.status}): ${await readErrorBody(response)}`);
  }
  const raw: unknown = await response.json();
  const parsed = InspectResponseSchema.safeParse(raw);
  if (!parsed.success) throw new ContractDriftError("InspectResponse", issueList(parsed.error));
  return parsed.data;
}

export async function startRun(
  baseUrl: string,
  request: StartRunRequest,
  options: { apiKey?: string; signal?: AbortSignal } = {},
): Promise<StartRunResponse> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.apiKey) headers[BYOK_HEADER] = options.apiKey;
  const response = await fetch(new URL("/api/runs", baseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify(request),
    signal: options.signal,
  });
  if (!response.ok) {
    throw new Error(`POST /api/runs failed (${response.status}): ${await readErrorBody(response)}`);
  }
  const raw: unknown = await response.json();
  const parsed = StartRunResponseSchema.safeParse(raw);
  if (!parsed.success) throw new ContractDriftError("StartRunResponse", issueList(parsed.error));
  return parsed.data;
}

/** Open the SSE stream. The caller owns `consumeSse` and the abort signal. */
export async function openRunEventStream(
  baseUrl: string,
  streamUrl: string,
  signal?: AbortSignal,
  lastEventId?: string,
): Promise<Response> {
  const url = new URL(streamUrl, baseUrl);
  const headers: Record<string, string> = { accept: "text/event-stream" };
  if (lastEventId !== undefined) headers["last-event-id"] = lastEventId;
  const response = await fetch(url, { headers, signal });
  if (!response.ok) {
    throw new Error(`GET ${url.pathname} failed (${response.status}): ${await readErrorBody(response)}`);
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    throw new ContractDriftError("run event stream", [
      `expected content-type text/event-stream, received ${contentType || "<missing>"}`,
    ]);
  }
  return response;
}

/**
 * Parse one SSE payload. Returns `undefined` and records a drift string when the
 * event is valid JSON but violates the frozen union.
 */
export function parseRunEvent(
  data: string,
  drift: string[],
): RunSseEvent | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch (error) {
    drift.push(`SSE payload is not JSON: ${String(error)}; payload=${data.slice(0, 200)}`);
    return undefined;
  }
  const parsed = RunSseEventSchema.safeParse(raw);
  if (!parsed.success) {
    drift.push(`SSE event does not match RunSseEvent: ${issueList(parsed.error).join("; ")}`);
    return undefined;
  }
  return parsed.data;
}
