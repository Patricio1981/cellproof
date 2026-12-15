import { afterEach, describe, expect, it, vi } from "vitest";
import type { RunSseEvent } from "@cellproof/contracts";
import { ApiError, streamRunEvents } from "./api";
import { createSseParser, type DecodedEvent, type ParsedSseMessage } from "./sse";
import { buildRun } from "../test/fixtures";

describe("createSseParser — id field", () => {
  it("parses id: lines and resets the id after every dispatched message", () => {
    const got: ParsedSseMessage[] = [];
    const p = createSseParser((m) => got.push(m));
    p.push("id: 7\r\ndata: a\r\n\r\n");
    p.push("data: b\n\n");
    p.push("id:9\nevent: x\ndata: c\n\n");
    p.push("id: bad\u0000id\ndata: d\n\n");
    p.end();
    expect(got).toEqual([
      { event: null, data: "a", id: "7" },
      { event: null, data: "b", id: null },
      { event: "x", data: "c", id: "9" },
      { event: null, data: "d", id: null },
    ]);
  });
});

// ---------------------------------------------------------------------------
// streamRunEvents reconnection
// ---------------------------------------------------------------------------

const pruned = (nodeId: string): RunSseEvent => ({ type: "node_pruned", nodeId, reason: "test" });
const completed = buildRun("verified").completed as RunSseEvent;

function sseBody(frames: Array<[id: number, event: RunSseEvent]>): ReadableStream<Uint8Array> {
  const text = frames.map(([id, e]) => `id: ${id}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function okResponse(frames: Array<[number, RunSseEvent]>): Response {
  return { ok: true, status: 200, body: sseBody(frames) } as unknown as Response;
}

function errorResponse(status: number): Response {
  return { ok: false, status, body: null, text: async () => "boom" } as unknown as Response;
}

function headerOf(init: RequestInit | undefined, name: string): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.[name];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamRunEvents — reconnect with Last-Event-ID", () => {
  it("resumes after a mid-stream drop with Last-Event-ID + ?after= and never dispatches an event twice", async () => {
    const fetchMock = vi
      .fn<(url: string, init?: RequestInit) => Promise<Response>>()
      // 1st connection drops after id 2 (no terminal event).
      .mockResolvedValueOnce(okResponse([[0, pruned("a")], [1, pruned("b")], [2, pruned("c")]]))
      // 2nd connection: the server replays id 2 once more, then finishes.
      .mockResolvedValueOnce(okResponse([[2, pruned("c")], [3, pruned("d")], [4, completed]]));
    vi.stubGlobal("fetch", fetchMock);

    const events: DecodedEvent[] = [];
    const ids: string[] = [];
    const onReconnect = vi.fn();
    await streamRunEvents({ runId: "run-1", streamUrl: "/api/runs/run-1/events" }, (e) => events.push(e), undefined, {
      backoffMs: [0],
      onReconnect,
      onEventId: (id) => ids.push(id),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [firstUrl, firstInit] = fetchMock.mock.calls[0]!;
    expect(firstUrl).toBe("/api/runs/run-1/events");
    expect(headerOf(firstInit, "Last-Event-ID")).toBeUndefined();
    const [secondUrl, secondInit] = fetchMock.mock.calls[1]!;
    expect(secondUrl).toBe("/api/runs/run-1/events?after=2");
    expect(headerOf(secondInit, "Last-Event-ID")).toBe("2");

    expect(onReconnect).toHaveBeenCalledTimes(1);
    expect(onReconnect).toHaveBeenCalledWith(1);
    expect(events.map((e) => e.eventId)).toEqual(["0", "1", "2", "3", "4"]);
    expect(events.map((e) => e.event.type)).toEqual([
      "node_pruned",
      "node_pruned",
      "node_pruned",
      "node_pruned",
      "run_completed",
    ]);
    expect(ids).toEqual(["0", "1", "2", "3", "4"]);
  });

  it("sends afterId on the very first request and skips already-seen ids", async () => {
    const fetchMock = vi
      .fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(okResponse([[5, pruned("old")], [6, completed]]));
    vi.stubGlobal("fetch", fetchMock);
    const events: DecodedEvent[] = [];
    await streamRunEvents({ runId: "run-1" }, (e) => events.push(e), undefined, { afterId: "5" });
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/runs/run-1/events?after=5");
    expect(headerOf(fetchMock.mock.calls[0]![1], "Last-Event-ID")).toBe("5");
    expect(events.map((e) => e.eventId)).toEqual(["6"]);
  });

  it("retries HTTP 5xx and network errors but never 4xx", async () => {
    const fetchMock = vi
      .fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(errorResponse(503))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(okResponse([[0, completed]]));
    vi.stubGlobal("fetch", fetchMock);
    const events: DecodedEvent[] = [];
    await streamRunEvents({ runId: "run-1" }, (e) => events.push(e), undefined, { backoffMs: [0] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(events).toHaveLength(1);

    const notFound = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockResolvedValue(errorResponse(404));
    vi.stubGlobal("fetch", notFound);
    await expect(streamRunEvents({ runId: "run-1" }, () => {}, undefined, { backoffMs: [0] })).rejects.toBeInstanceOf(
      ApiError,
    );
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it("gives up after maxRetries when the stream keeps ending early", async () => {
    const fetchMock = vi
      .fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockImplementation(async () => okResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    const onReconnect = vi.fn();
    await streamRunEvents({ runId: "run-1" }, () => {}, undefined, { backoffMs: [0], maxRetries: 2, onReconnect });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onReconnect.mock.calls).toEqual([[1], [2]]);
  });

  it("does not retry once aborted", async () => {
    const ctrl = new AbortController();
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>().mockImplementation(async () => {
      ctrl.abort();
      throw new DOMException("aborted", "AbortError");
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(streamRunEvents({ runId: "run-1" }, () => {}, ctrl.signal, { backoffMs: [0] })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
