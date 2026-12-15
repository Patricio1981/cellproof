/**
 * Minimal, dependency-free Server-Sent Events parser.
 *
 * `ReadableStream` chunks can split an event at any byte, so the parser keeps a
 * text buffer and only emits complete blocks (separated by a blank line).
 * Multi-line `data:` fields are joined with newlines per the SSE spec.
 */
export interface SseMessage {
  id?: string;
  event: string | undefined;
  data: string;
}

export class SseParser {
  private buffer = "";

  push(chunk: string): SseMessage[] {
    this.buffer += chunk;
    const messages: SseMessage[] = [];
    // Normalize CRLF without losing a possible trailing CR that belongs to the
    // next chunk's CRLF pair.
    this.buffer = this.buffer.replace(/\r\n/g, "\n");
    let separator = this.buffer.indexOf("\n\n");
    while (separator !== -1) {
      const block = this.buffer.slice(0, separator);
      this.buffer = this.buffer.slice(separator + 2);
      const message = parseBlock(block);
      if (message) messages.push(message);
      separator = this.buffer.indexOf("\n\n");
    }
    return messages;
  }

  flush(): SseMessage[] {
    const block = this.buffer.trim();
    this.buffer = "";
    const message = parseBlock(block);
    return message ? [message] : [];
  }
}

function parseBlock(block: string): SseMessage | undefined {
  if (!block.trim()) return undefined;
  let id: string | undefined;
  let event: string | undefined;
  const data: string[] = [];
  for (const rawLine of block.split("\n")) {
    if (!rawLine || rawLine.startsWith(":")) continue;
    const colon = rawLine.indexOf(":");
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
    let value = colon === -1 ? "" : rawLine.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "id") id = value;
    else if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  if (data.length === 0) return undefined;
  return { ...(id !== undefined ? { id } : {}), event, data: data.join("\n") };
}

/** Read an SSE `Response` body to completion, invoking `onMessage` per event. */
export async function consumeSse(
  response: Response,
  onMessage: (message: SseMessage) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    throw new Error("SSE response has no body");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  try {
    while (true) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      for (const message of parser.push(text)) onMessage(message);
    }
    for (const message of parser.flush()) onMessage(message);
  } finally {
    reader.releaseLock();
  }
}
