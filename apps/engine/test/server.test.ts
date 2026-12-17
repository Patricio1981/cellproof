import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import {
  BYOK_HEADER,
  BenchmarkReportSchema,
  InspectResponseSchema,
  RunSseEventSchema,
  STANDARD_TOLERANCE,
  StartRunResponseSchema,
  VerifyLiveResponseSchema,
  type RunSseEvent,
} from "@cellproof/contracts";
import { createApp, type AppDeps, type RunExecutionContext } from "../src/app.js";
import { ENGINE_ROOT, loadConfig, type EngineConfig } from "../src/config.js";
import {
  CORRECT_CODE,
  FakeOracle,
  INPUTS,
  INSPECT,
  OUTPUTS,
  ScriptedLlm,
  WORKBOOK_HASH,
  fenced,
} from "./fixtures.js";

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

function tempBenchmarksDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cp-bench-"));
  tmpDirs.push(dir);
  return dir;
}

function makeApp(over: Partial<EngineConfig> = {}, deps: Partial<AppDeps> = {}) {
  const config: EngineConfig = {
    ...loadConfig({}),
    serverApiKey: "server-key",
    benchmarksDir: tempBenchmarksDir(),
    replaysDir: join(ENGINE_ROOT, "replays"),
    recordReplaysDir: null,
    uiDistDir: null,
    ...over,
  };
  const executed: RunExecutionContext[] = [];
  const engine = createApp({
    config,
    oracle: new FakeOracle(),
    llmFactory: () => new ScriptedLlm(() => fenced(CORRECT_CODE)),
    executeRun: async (ctx) => {
      executed.push(ctx);
    },
    fuzz: false,
    ...deps,
  });
  engine.workbooks.put({ workbookHash: WORKBOOK_HASH, filename: "toy-quote.xlsx", bytes: null, inspect: INSPECT, demoWorkbookId: null });
  return { ...engine, executed, config };
}

const runBody = JSON.stringify({
  workbookHash: WORKBOOK_HASH,
  inputs: INPUTS,
  outputs: OUTPUTS,
  tolerance: STANDARD_TOLERANCE,
  raceVsSingleShot: false,
});

function startRun(app: ReturnType<typeof makeApp>["app"], ip: string, byok?: string) {
  return app.request("/api/runs", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip, ...(byok ? { [BYOK_HEADER]: byok } : {}) },
    body: runBody,
  });
}

async function readSse(res: Response): Promise<RunSseEvent[]> {
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => RunSseEventSchema.parse(JSON.parse(l.slice(5).trim())));
}

describe("rate limiting & BYOK", () => {
  it("allows 5 server-key runs per IP per hour, then 429; other IPs unaffected", async () => {
    const { app } = makeApp();
    for (let i = 0; i < 5; i++) {
      const res = await startRun(app, "1.1.1.1");
      expect(res.status).toBe(202);
      StartRunResponseSchema.parse(await res.json());
    }
    const limited = await startRun(app, "1.1.1.1");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await limited.json()) as { scope: string; replayAvailable: boolean };
    expect(body.scope).toBe("ip");
    expect(body.replayAvailable).toBe(true);
    expect((await startRun(app, "2.2.2.2")).status).toBe(202);
  });

  it("BYOK bypasses the per-IP limit and uses the caller's key (never consumes server quota)", async () => {
    const { app, executed, rateLimiter } = makeApp();
    for (let i = 0; i < 5; i++) expect((await startRun(app, "3.3.3.3")).status).toBe(202);
    expect((await startRun(app, "3.3.3.3")).status).toBe(429);
    const used = rateLimiter.dailyUsed;
    for (let i = 0; i < 3; i++) expect((await startRun(app, "3.3.3.3", "fw-user-key")).status).toBe(202);
    expect(rateLimiter.dailyUsed).toBe(used);
    await new Promise((r) => setTimeout(r, 10));
    const byokRuns = executed.filter((e) => !e.usingServerKey);
    expect(byokRuns).toHaveLength(3);
    expect(byokRuns.every((e) => e.apiKey === "fw-user-key")).toBe(true);
    expect(executed.filter((e) => e.usingServerKey).every((e) => e.apiKey === "server-key")).toBe(true);
  });

  it("enforces the global daily cap of 80 server-key runs (BYOK still allowed)", async () => {
    const { app } = makeApp();
    for (let ip = 0; ip < 16; ip++) {
      for (let i = 0; i < 5; i++) expect((await startRun(app, `10.0.0.${ip}`)).status).toBe(202);
    }
    const res = await startRun(app, "10.0.1.1");
    expect(res.status).toBe(429);
    expect(((await res.json()) as { scope: string }).scope).toBe("global");
    expect((await startRun(app, "10.0.1.1", "fw-user-key")).status).toBe(202);
  });

  it("returns 503 without server key or BYOK, 400 on invalid body, 409 on unknown workbook", async () => {
    const { app } = makeApp({ serverApiKey: null });
    expect((await startRun(app, "4.4.4.4")).status).toBe(503);
    expect((await startRun(app, "4.4.4.4", "byok")).status).toBe(202);
    const bad = await app.request("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(bad.status).toBe(400);
    const unknown = await app.request("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json", [BYOK_HEADER]: "k" },
      body: runBody.replace(WORKBOOK_HASH, "b".repeat(64)),
    });
    expect(unknown.status).toBe(409);
  });
});

describe("REST endpoints", () => {
  it("GET /health", async () => {
    const { app } = makeApp();
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(JSON.stringify(body)).not.toContain("server-key");
  });

  it("GET /api/benchmarks returns an empty valid report until results.json exists, then the real one", async () => {
    const { app, config } = makeApp();
    const empty = BenchmarkReportSchema.parse(await (await app.request("/api/benchmarks")).json());
    expect(empty.results).toEqual([]);
    const report = {
      generatedAt: "2026-12-16T10:00:00.000Z",
      nexusEndpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
      results: [],
    };
    writeFileSync(join(config.benchmarksDir, "results.json"), JSON.stringify(report));
    expect(await (await app.request("/api/benchmarks")).json()).toEqual(report);
    writeFileSync(join(config.benchmarksDir, "results.json"), JSON.stringify({ nope: true }));
    expect((await app.request("/api/benchmarks")).status).toBe(500);
  });

  it("POST /api/workbooks/inspect resolves demo workbooks via the manifest and accepts multipart uploads", async () => {
    const { app, config, workbooks } = makeApp();
    mkdirSync(join(config.benchmarksDir, "workbooks"));
    writeFileSync(join(config.benchmarksDir, "workbooks", "toy-quote.xlsx"), Buffer.from("fake-xlsx-bytes"));
    writeFileSync(
      join(config.benchmarksDir, "manifest.json"),
      JSON.stringify({ workbooks: [{ id: "toy", filename: "toy-quote.xlsx" }, { id: "evil", filename: "../../etc/passwd" }] }),
    );
    const demo = await app.request("/api/workbooks/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ demoWorkbookId: "toy" }),
    });
    expect(demo.status).toBe(200);
    InspectResponseSchema.parse(await demo.json());
    expect(workbooks.get(WORKBOOK_HASH)?.demoWorkbookId).toBe("toy");

    const missing = await app.request("/api/workbooks/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ demoWorkbookId: "evil" }),
    });
    expect(missing.status).toBe(404);

    const form = new FormData();
    form.append("file", new File([Buffer.from("other-bytes")], "upload.xlsx"));
    const upload = await app.request("/api/workbooks/inspect", { method: "POST", body: form });
    expect(upload.status).toBe(200);
  });

  it("unknown API routes and runs → 404", async () => {
    const { app } = makeApp();
    expect((await app.request("/api/runs/nope/events")).status).toBe(404);
    expect((await app.request("/api/runs/nope/export")).status).toBe(404);
    expect((await app.request("/api/whatever")).status).toBe(404);
  });
});

describe("live run end-to-end (fake Nexus + fake oracle, real sandbox)", () => {
  it("streams valid SSE events, then verify-live and export work", async () => {
    const oracle = new FakeOracle();
    const { app } = makeApp({}, { executeRun: undefined, oracle, llmFactory: () => new ScriptedLlm(() => fenced(CORRECT_CODE)) });
    const started = await startRun(app, "5.5.5.5", "byok");
    expect(started.status).toBe(202);
    const { runId, streamUrl } = StartRunResponseSchema.parse(await started.json());
    expect(streamUrl).toBe(`/api/runs/${runId}/events`);

    const sse = await app.request(streamUrl);
    expect(sse.headers.get("content-type")).toContain("text/event-stream");
    const events = await readSse(sse);
    expect(events[0]?.type).toBe("run_started");
    const completed = events.at(-1)!;
    expect(completed.type).toBe("run_completed");
    if (completed.type !== "run_completed") throw new Error("unreachable");
    expect(completed.status).toBe("verified");

    // Replaying the stream after completion yields the same history.
    expect((await readSse(await app.request(streamUrl))).length).toBe(events.length);

    const live = await app.request(`/api/runs/${runId}/verify-live`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inputs: { qty: { kind: "number", value: -1 }, tier: { kind: "string", value: "rush" } } }),
    });
    expect(live.status).toBe(200);
    const body = VerifyLiveResponseSchema.parse(await live.json());
    expect(body.allMatch).toBe(true);
    expect(body.diffs).toEqual([]);
    expect(body.oracleVersion).toBe("LibreOffice 25.2.3.2");
    expect(body.candidateOutputs.subtotal).toEqual({ kind: "number", value: -3 });
    expect(Object.keys(body.oracleIntermediates)).toEqual(["Quote!B6", "Quote!B7"]);
    const liveReq = oracle.requests.at(-1)!;
    expect(liveReq.captureIntermediatesForCaseIds).toEqual(["live"]);
    expect(liveReq.intermediateRefs).toEqual(["Quote!B6", "Quote!B7"]);

    const zip = await app.request(`/api/runs/${runId}/export`);
    expect(zip.status).toBe(200);
    expect(zip.headers.get("content-type")).toBe("application/zip");
    expect(zip.headers.get("content-disposition")).toContain("cellproof-toy-quote.zip");
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files).sort()).toEqual(
      ["README.md", "app.html", "package.json", "src/calculate.ts", "src/ui-config.json", "tests/calculate.test.ts", "tsconfig.json", "verification-certificate.json"],
    );
  });
});

function parseSseFrames(text: string): Array<{ id: string | null; event: RunSseEvent }> {
  const frames: Array<{ id: string | null; event: RunSseEvent }> = [];
  for (const block of text.split("\n\n")) {
    const lines = block.split("\n");
    const idLine = lines.find((l) => l.startsWith("id:"));
    const dataLines = lines.filter((l) => l.startsWith("data:"));
    if (dataLines.length === 0) continue;
    const data = dataLines.map((l) => l.slice(5).trim()).join("\n");
    frames.push({
      id: idLine ? idLine.slice(3).trim() : null,
      event: RunSseEventSchema.parse(JSON.parse(data)),
    });
  }
  return frames;
}

describe("SSE resume with Last-Event-ID", () => {
  it("resumes from the next event index without duplicating earlier events", async () => {
    const oracle = new FakeOracle();
    const { app } = makeApp({}, { executeRun: undefined, oracle, llmFactory: () => new ScriptedLlm(() => fenced(CORRECT_CODE)) });
    const started = await startRun(app, "6.6.6.6", "byok");
    expect(started.status).toBe(202);
    const { streamUrl } = StartRunResponseSchema.parse(await started.json());

    const frames = parseSseFrames(await (await app.request(streamUrl)).text());
    expect(frames.length).toBeGreaterThan(2);
    expect(frames.map((f) => f.id)).toEqual(frames.map((_, i) => String(i)));
    expect(frames.at(-1)?.event.type).toBe("run_completed");

    const resumed = await app.request(streamUrl, { headers: { "last-event-id": "1" } });
    expect(resumed.status).toBe(200);
    const resumedFrames = parseSseFrames(await resumed.text());
    expect(resumedFrames.map((f) => f.id)).toEqual(frames.slice(2).map((f) => f.id));
    expect(resumedFrames.map((f) => f.event)).toEqual(frames.slice(2).map((f) => f.event));

    // The `after` query parameter is supported as an alternative.
    const resumedQuery = await app.request(`${streamUrl}?after=0`);
    expect(parseSseFrames(await resumedQuery.text()).map((f) => f.event)).toEqual(
      frames.slice(1).map((f) => f.event),
    );

    // Resuming past the terminal event returns cleanly instead of hanging.
    const afterTerminal = await app.request(streamUrl, {
      headers: { "last-event-id": String(frames.length - 1) },
    });
    expect(afterTerminal.status).toBe(200);
    expect(await afterTerminal.text()).toBe("");
  });
});

describe("recorded replay", () => {
  it("404 for unknown demo ids (including path traversal attempts)", async () => {
    const { app } = makeApp();
    expect((await app.request("/api/replays/does-not-exist")).status).toBe(404);
    expect((await app.request("/api/replays/..%2F..%2Fpackage")).status).toBe(404);
  });

  it("replays b2b-print-quote-hero labelled isRecordedReplay and registers the run for Stage 3", async () => {
    const { app, runs } = makeApp();
    const res = await app.request("/api/replays/b2b-print-quote-hero?speed=0");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const runId = res.headers.get("x-cellproof-run-id")!;
    expect(runId).toMatch(/^replay-/);
    const events = await readSse(res);
    const started = events.find((e) => e.type === "run_started");
    expect(started && started.type === "run_started" && started.isRecordedReplay).toBe(true);
    expect(started && started.type === "run_started" && started.runId).toBe(runId);
    const completed = events.find((e) => e.type === "run_completed");
    expect(completed && completed.type === "run_completed" && completed.runId).toBe(runId);

    const run = runs.get(runId)!;
    expect(run.isRecordedReplay).toBe(true);
    expect(run.artifact).not.toBeNull();
    expect(run.certificate).not.toBeNull();

    // Stage 3 keeps working on the replayed run.
    expect((await app.request(`/api/runs/${runId}/events`)).status).toBe(200);
    const zip = await app.request(`/api/runs/${runId}/export`);
    expect(zip.status).toBe(200);
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(new TextDecoder().decode(files["README.md"]!)).toContain("RECORDED REPLAY");
    const live = await app.request(`/api/runs/${runId}/verify-live`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inputs: { quantity: { kind: "number", value: 250 } } }),
    });
    expect(live.status).toBe(200);
    VerifyLiveResponseSchema.parse(await live.json());
  });
});
