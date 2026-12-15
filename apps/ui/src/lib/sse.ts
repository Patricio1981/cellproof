import type { RunSseEvent, RunSseEventType } from "@cellproof/contracts";
import { RunSseEventSchema } from "@cellproof/contracts";

const KNOWN_TYPES: ReadonlySet<RunSseEventType> = new Set<RunSseEventType>([
  "run_started",
  "oracle_cases_generated",
  "nexus_telemetry",
  "node_spawned",
  "node_evaluated",
  "node_pruned",
  "run_completed",
  "run_error",
]);

export interface ParsedSseMessage {
  event: string | null;
  data: string;
  /** Value of the last `id:` field seen in this message, or null when the message carried none. */
  id: string | null;
}

/**
 * Incremental `text/event-stream` parser (WHATWG semantics for `data:`/`event:`/`id:` fields,
 * comment lines and CRLF/LF line endings). Feed it decoded text chunks.
 *
 * `id` is tracked per message: it is reset after every dispatch so a message without an
 * `id:` line reports `null` (callers keep their own "last event id" across messages).
 * Per the spec, an `id:` value containing U+0000 is ignored.
 */
export function createSseParser(onMessage: (msg: ParsedSseMessage) => void) {
  let buffer = "";
  let dataLines: string[] = [];
  let eventName: string | null = null;
  let eventId: string | null = null;

  const dispatch = () => {
    if (dataLines.length > 0) onMessage({ event: eventName, data: dataLines.join("\n"), id: eventId });
    dataLines = [];
    eventName = null;
    eventId = null;
  };

  const processLine = (line: string) => {
    if (line === "") return dispatch();
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") dataLines.push(value);
    else if (field === "event") eventName = value;
    else if (field === "id" && !value.includes("\u0000")) eventId = value;
  };

  return {
    push(chunk: string) {
      buffer += chunk;
      let idx: number;
      while ((idx = buffer.search(/\r\n|\n|\r/)) !== -1) {
        const line = buffer.slice(0, idx);
        const sepLen = buffer.startsWith("\r\n", idx) ? 2 : 1;
        buffer = buffer.slice(idx + sepLen);
        processLine(line);
      }
    },
    end() {
      if (buffer.length > 0) processLine(buffer);
      buffer = "";
      dispatch();
    },
  };
}

export interface DecodedEvent {
  event: RunSseEvent;
  /** Present when the payload did not pass the frozen contract schema (still dispatched if `type` is known). */
  schemaWarning?: string;
  /** SSE `id:` of the message that carried this event (used for `Last-Event-ID` resumption). */
  eventId?: string;
}

/** Decode one SSE `data:` payload into a typed `RunSseEvent`. Returns null for unknown / non-JSON payloads. */
export function decodeRunEvent(data: string): DecodedEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return null;
  }
  if (!json || typeof json !== "object") return null;
  const type = (json as { type?: unknown }).type;
  if (typeof type !== "string" || !KNOWN_TYPES.has(type as RunSseEventType)) return null;
  const parsed = RunSseEventSchema.safeParse(json);
  if (parsed.success) return { event: parsed.data };
  const issue = parsed.error.issues[0];
  return {
    event: json as RunSseEvent,
    schemaWarning: `${type}: ${issue ? `${issue.path.join(".")} ${issue.message}` : "schema mismatch"}`,
  };
}

/** Read a fetch `Response` body as SSE and dispatch decoded run events until the stream ends. */
export async function consumeRunEventStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (decoded: DecodedEvent) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser((msg) => {
    const decoded = decodeRunEvent(msg.data);
    if (decoded) onEvent(msg.id !== null ? { ...decoded, eventId: msg.id } : decoded);
  });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } finally {
    reader.releaseLock();
  }
}
