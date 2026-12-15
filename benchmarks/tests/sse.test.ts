import { describe, expect, it } from "vitest";
import { consumeSse, SseParser } from "../src/sse.js";

describe("SseParser", () => {
  it("parses an event split across arbitrary chunks", () => {
    const parser = new SseParser();
    expect(parser.push('event: node_evaluated\ndata: {"type":"node_evalua')).toEqual([]);
    const messages = parser.push('ted","nodeId":"n1"}\n\n');
    expect(messages).toEqual([{ event: "node_evaluated", data: '{"type":"node_evaluated","nodeId":"n1"}' }]);
  });

  it("normalizes CRLF and ignores comments", () => {
    const parser = new SseParser();
    const messages = parser.push(": keep-alive\r\nevent: ping\r\ndata: {\"a\":1}\r\n\r\n");
    expect(messages).toEqual([{ event: "ping", data: '{"a":1}' }]);
  });

  it("joins multi-line data fields with newlines", () => {
    const parser = new SseParser();
    const messages = parser.push("data: line1\ndata: line2\n\n");
    expect(messages).toEqual([{ event: undefined, data: "line1\nline2" }]);
  });

  it("parses id fields and omits id when absent", () => {
    const parser = new SseParser();
    expect(parser.push("id: 7\nevent: run_completed\ndata: {\"type\":\"run_completed\"}\n\n")).toEqual([
      { id: "7", event: "run_completed", data: '{"type":"run_completed"}' },
    ]);
    expect(parser.push("data: plain\n\n")).toEqual([{ event: undefined, data: "plain" }]);
  });

  it("flushes a trailing block without a blank line", () => {
    const parser = new SseParser();
    expect(parser.push("data: tail")).toEqual([]);
    expect(parser.flush()).toEqual([{ event: undefined, data: "tail" }]);
  });
});

describe("consumeSse", () => {
  it("reads a stream to completion", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("data: one\n\n"));
        controller.enqueue(encoder.encode("data: two\n\n"));
        controller.close();
      },
    });
    const seen: string[] = [];
    await consumeSse(new Response(stream), (message) => seen.push(message.data));
    expect(seen).toEqual(["one", "two"]);
  });

  it("rejects a response without a body", async () => {
    await expect(consumeSse(new Response(null), () => {})).rejects.toThrow("no body");
  });
});
