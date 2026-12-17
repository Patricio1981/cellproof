import { describe, expect, it } from "vitest";
import { NEXUS_ENDPOINT } from "../src/config.js";
import { NexusClient, NexusHttpError } from "../src/nexus-client.js";

interface Captured {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

function sseResponse(chunks: unknown[], delayMs = 0): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const c of chunks) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        controller.enqueue(enc.encode(`data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function fakeFetch(handler: (body: Record<string, unknown>) => Response) {
  const calls: Captured[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ url: String(url), body, headers: init?.headers as Record<string, string> });
    return handler(body);
  }) as typeof fetch;
  return { impl, calls };
}

/** Deterministic clock: each call advances by `step` ms. */
function clock(step: number) {
  let t = 0;
  return () => (t += step);
}

describe("NexusClient", () => {
  it("streams with include_usage and records only real fields (model, usage, cost, TTFT, tok/s)", async () => {
    const { impl, calls } = fakeFetch(() =>
      sseResponse([
        { model: "accounts/fireworks/models/glm-5p3-fast", choices: [{ delta: { role: "assistant" } }] },
        { model: "accounts/fireworks/models/glm-5p3-fast", choices: [{ delta: { reasoning_content: "thinking" } }] },
        { model: "accounts/fireworks/models/glm-5p3-fast", choices: [{ delta: { content: "hello " } }] },
        { model: "accounts/fireworks/models/glm-5p3-fast", choices: [{ delta: { content: "world" } }] },
        { model: "accounts/fireworks/models/glm-5p3-fast", choices: [], usage: { prompt_tokens: 120, completion_tokens: 400, cost: 0.0012 } },
        "[DONE]",
      ]),
    );
    const client = new NexusClient({ apiKey: "k", fetchImpl: impl, now: clock(100) });
    const res = await client.chat({ role: "candidate_gen", messages: [{ role: "user", content: "hi" }] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(NEXUS_ENDPOINT);
    expect(calls[0]!.body.model).toBe("auto");
    expect(calls[0]!.body.stream).toBe(true);
    expect(calls[0]!.body.stream_options).toEqual({ include_usage: true });
    expect(calls[0]!.body.max_tokens).toBe(16384);
    expect(calls[0]!.body.reasoning_effort).toBe("low");
    expect(calls[0]!.headers.authorization).toBe("Bearer k");
    expect(res.content).toBe("hello world");
    const t = res.telemetry;
    expect(t.requestedModel).toBe("auto");
    expect(t.servedModel).toBe("accounts/fireworks/models/glm-5p3-fast");
    expect(t.rawModelFieldPresent).toBe(true);
    expect(t.promptTokens).toBe(120);
    expect(t.completionTokens).toBe(400);
    expect(t.costUsd).toBe(0.0012);
    expect(t.streamUsed).toBe(true);
    // clock: start=100, first token (reasoning) at 200 → ttft 100; end at 300 → latency 200.
    expect(t.ttftMs).toBe(100);
    expect(t.latencyMs).toBe(200);
    expect(t.decodeTokPerSec).toBe(4000); // 400 / ((200-100)/1000)
    expect(t.measuredTokPerSec).toBe(2000); // 400 / (200/1000)
  });

  it("falls back to non-stream when the stream lacks usage, and records both real calls", async () => {
    const { impl, calls } = fakeFetch((body) =>
      body.stream
        ? sseResponse([{ model: "m-stream", choices: [{ delta: { content: "partial" } }] }, "[DONE]"])
        : new Response(
            JSON.stringify({ model: "m-final", choices: [{ message: { content: "full answer" } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }),
            { status: 200 },
          ),
    );
    const seen: string[] = [];
    const client = new NexusClient({ apiKey: "k", fetchImpl: impl, now: clock(10) });
    const res = await client.chat({ role: "repair", messages: [{ role: "user", content: "x" }] }, (c) => seen.push(c.callId));
    expect(calls.map((c) => c.body.stream)).toEqual([true, false]);
    expect(res.content).toBe("full answer");
    expect(res.calls).toHaveLength(2);
    expect(seen).toHaveLength(2);
    const [streamCall, finalCall] = res.calls;
    expect(streamCall!.streamUsed).toBe(true);
    expect(streamCall!.promptTokens).toBeNull();
    expect(streamCall!.completionTokens).toBeNull();
    expect(streamCall!.costUsd).toBeNull();
    expect(finalCall!.streamUsed).toBe(false);
    expect(finalCall!.ttftMs).toBeNull();
    expect(finalCall!.decodeTokPerSec).toBeNull();
    expect(finalCall!.servedModel).toBe("m-final");
    expect(finalCall!.costUsd).toBeNull(); // not returned → null, never estimated
    expect(res.telemetry).toBe(finalCall);
  });

  it("never invents the model: absent model → servedModel null, rawModelFieldPresent false", async () => {
    const { impl } = fakeFetch(() =>
      new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 }),
    );
    const client = new NexusClient({ apiKey: "k", fetchImpl: impl, preferStream: false, now: clock(5) });
    const res = await client.chat({ role: "fuzz_gen", messages: [{ role: "user", content: "x" }] });
    expect(res.telemetry.servedModel).toBeNull();
    expect(res.telemetry.rawModelFieldPresent).toBe(false);
    expect(res.telemetry.promptTokens).toBeNull();
    expect(res.telemetry.completionTokens).toBeNull();
    expect(res.telemetry.measuredTokPerSec).toBeNull();
    expect(res.telemetry.ttftMs).toBeNull();
  });

  it("honours explicit maxTokens and reasoningEffort", async () => {
    const { impl, calls } = fakeFetch(() =>
      sseResponse([
        { model: "m", choices: [{ delta: { content: "ok" } }] },
        { model: "m", choices: [], usage: { prompt_tokens: 1, completion_tokens: 2 } },
        "[DONE]",
      ]),
    );
    const client = new NexusClient({ apiKey: "k", fetchImpl: impl, now: clock(10) });
    await client.chat({ role: "candidate_gen", messages: [], maxTokens: 256, reasoningEffort: "high" });
    expect(calls[0]!.body.max_tokens).toBe(256);
    expect(calls[0]!.body.reasoning_effort).toBe("high");
  });

  it("does not duplicate a truncated reasoning call (usage + model + empty content + finish_reason length)", async () => {
    const { impl, calls } = fakeFetch(() =>
      sseResponse([
        { model: "accounts/fireworks/models/glm-5p3-fast", choices: [{ delta: { reasoning_content: "thinking..." } }] },
        {
          model: "accounts/fireworks/models/glm-5p3-fast",
          choices: [{ delta: {}, finish_reason: "length" }],
          usage: { prompt_tokens: 50, completion_tokens: 16384 },
        },
        "[DONE]",
      ]),
    );
    const client = new NexusClient({ apiKey: "k", fetchImpl: impl, now: clock(10) });
    const res = await client.chat({ role: "candidate_gen", messages: [{ role: "user", content: "x" }] });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.stream).toBe(true);
    expect(res.content).toBe("");
    expect(res.calls).toHaveLength(1);
    expect(res.telemetry.streamUsed).toBe(true);
    expect(res.telemetry.completionTokens).toBe(16384);
  });

  it("still falls back when empty content has no finish_reason length", async () => {
    const { impl, calls } = fakeFetch((body) =>
      body.stream
        ? sseResponse([
            { model: "m-stream", choices: [{ delta: {} }], usage: { prompt_tokens: 5, completion_tokens: 0 } },
            "[DONE]",
          ])
        : new Response(
            JSON.stringify({ model: "m-final", choices: [{ message: { content: "full answer" } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }),
            { status: 200 },
          ),
    );
    const client = new NexusClient({ apiKey: "k", fetchImpl: impl, now: clock(10) });
    const res = await client.chat({ role: "repair", messages: [{ role: "user", content: "x" }] });
    expect(calls.map((c) => c.body.stream)).toEqual([true, false]);
    expect(res.content).toBe("full answer");
    expect(res.calls).toHaveLength(2);
  });

  it("populates finishReason from stream and non-stream responses", async () => {
    const stream = fakeFetch(() =>
      sseResponse([
        { model: "m", choices: [{ delta: { content: "ok" } }] },
        { model: "m", choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 2 } },
        "[DONE]",
      ]),
    );
    const streamClient = new NexusClient({ apiKey: "k", fetchImpl: stream.impl, now: clock(10) });
    const streamRes = await streamClient.chat({ role: "candidate_gen", messages: [] });
    expect(streamRes.finishReason).toBe("stop");

    const nonStream = fakeFetch(
      () =>
        new Response(
          JSON.stringify({
            model: "m",
            choices: [{ message: { content: "ok" }, finish_reason: "length" }],
            usage: { prompt_tokens: 1, completion_tokens: 2 },
          }),
          { status: 200 },
        ),
    );
    const nonStreamClient = new NexusClient({ apiKey: "k", fetchImpl: nonStream.impl, preferStream: false, now: clock(10) });
    const nonStreamRes = await nonStreamClient.chat({ role: "candidate_gen", messages: [] });
    expect(nonStreamRes.finishReason).toBe("length");

    const absent = fakeFetch(
      () => new Response(JSON.stringify({ model: "m", choices: [{ message: { content: "ok" } }] }), { status: 200 }),
    );
    const absentClient = new NexusClient({ apiKey: "k", fetchImpl: absent.impl, preferStream: false, now: clock(10) });
    const absentRes = await absentClient.chat({ role: "candidate_gen", messages: [] });
    expect(absentRes.finishReason).toBeNull();
  });

  it("does not retry auth / rate-limit errors as non-stream", async () => {
    const { impl, calls } = fakeFetch(() => new Response("unauthorized", { status: 401 }));
    const client = new NexusClient({ apiKey: "bad", fetchImpl: impl });
    await expect(client.chat({ role: "candidate_gen", messages: [] })).rejects.toBeInstanceOf(NexusHttpError);
    expect(calls).toHaveLength(1);
  });
});
