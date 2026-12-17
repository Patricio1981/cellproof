/**
 * HTTP/SSE API of nexus-swarm-engine (specs/02_CONTRACTS.md §4, `API_ROUTES`).
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { getConnInfo } from "@hono/node-server/conninfo";
import {
  API_ROUTES,
  BYOK_HEADER,
  BenchmarkReportSchema,
  InspectResponseSchema,
  InspectWorkbookRequestSchema,
  StartRunRequestSchema,
  StartRunResponseSchema,
  VerifyLiveRequestSchema,
  VerifyLiveResponseSchema,
  type BenchmarkReport,
  type CellValue,
  type InspectResponse,
  type RunSseEvent,
  type VerifyLiveResponse,
} from "@cellproof/contracts";
import { DEFAULT_SEED, NEXUS_ENDPOINT, type EngineConfig } from "./config.js";
import { resolveDemoWorkbook } from "./demo-workbooks.js";
import { MISSING_OUTPUT_PLACEHOLDER, RUNTIME_ERROR_PLACEHOLDER, compareWithGuard, toWireCellValue } from "./evaluator.js";
import { buildExportZip } from "./exporter.js";
import { curateInspectRefs, enrichInspectResponse } from "./inspect-enrich.js";
import type { LlmClient } from "./nexus-client.js";
import { OracleError, type OracleClient } from "./oracle-client.js";
import { ServerKeyRateLimiter } from "./rate-limit.js";
import { loadReplay, recordRun, retargetEvent } from "./replays.js";
import { RunStore, WorkbookStore, type RunRecord } from "./run-store.js";
import { runCandidateBatch, type SandboxBatchResult, type SandboxCase } from "./sandbox.js";
import { runTournament } from "./tournament.js";
import { intermediateRefsFor } from "./workbook-graph.js";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface RunExecutionContext {
  run: RunRecord;
  apiKey: string;
  usingServerKey: boolean;
  workbookBytes: Uint8Array | null;
}

export interface AppDeps {
  config: EngineConfig;
  oracle: OracleClient;
  llmFactory: (apiKey: string) => LlmClient;
  runs?: RunStore;
  workbooks?: WorkbookStore;
  rateLimiter?: ServerKeyRateLimiter;
  sandbox?: (codeTs: string, cases: SandboxCase[]) => Promise<SandboxBatchResult>;
  /** Overrides how an accepted run is executed (tests). Defaults to the speculative tournament. */
  executeRun?: (ctx: RunExecutionContext) => Promise<void>;
  /** Fuzz call toggle / timeout for live runs. */
  fuzz?: boolean;
}

export interface EngineApp {
  app: Hono;
  runs: RunStore;
  workbooks: WorkbookStore;
  rateLimiter: ServerKeyRateLimiter;
}

const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function clientIp(c: Context): string {
  // `fly-client-ip` is only set by the Fly.io proxy; everywhere else (e.g. Modal)
  // it is a client-controlled header, so trusting it would let anyone dodge the
  // per-IP limit. Only honor it when we know we run on Fly.
  if (process.env.FLY_APP_NAME) {
    const fly = c.req.header("fly-client-ip")?.trim();
    if (fly) return fly;
  }
  const forwarded = c.req.header("x-forwarded-for");
  const firstForwarded = forwarded?.split(",").map((s) => s.trim()).find((s) => s !== "");
  if (firstForwarded) return firstForwarded;
  const real = c.req.header("x-real-ip")?.trim();
  if (real) return real;
  try {
    const addr = getConnInfo(c).remote.address;
    if (addr) return addr;
  } catch {
    /* no Node bindings (e.g. app.request in tests) */
  }
  return "unknown";
}

function jsonError(c: Context, status: 400 | 404 | 409 | 422 | 429 | 500 | 502 | 503, error: string, extra: Record<string, unknown> = {}) {
  return c.json({ error, ...extra }, status);
}

function oracleStatus(err: unknown): 422 | 502 | 503 {
  if (err instanceof OracleError && (err.status === 400 || err.status === 422)) return 422;
  if (err instanceof OracleError && err.status === 503) return 503;
  return 502;
}

/**
 * Human-safe message for an oracle failure: the oracle surfaces FastAPI
 * `{"detail": "..."}` bodies, which must never leak to the client verbatim.
 * 4xx rejections get a clean message (the `detail` string when extractable,
 * otherwise `fallback`); everything else keeps the error's own text.
 */
function oracleErrorMessage(err: unknown, fallback = "Invalid or unreadable .xlsx workbook"): string {
  if (!(err instanceof OracleError) || (err.status !== 400 && err.status !== 422)) {
    return err instanceof Error ? err.message : "Oracle request failed";
  }
  const blob = /\{[\s\S]*\}\s*$/.exec(err.message);
  if (blob) {
    try {
      const detail = (JSON.parse(blob[0]) as { detail?: unknown }).detail;
      if (typeof detail === "string" && detail.trim() !== "") return detail;
    } catch {
      /* not JSON — fall through to the clean fallback */
    }
  }
  return fallback;
}

/** Streams a run's events (history first, then live) as SSE `data:` JSON lines. */
function streamRun(c: Context, run: RunRecord, runs: RunStore) {
  c.header("X-Accel-Buffering", "no");
  c.header("Cache-Control", "no-cache, no-transform");
  c.header("X-CellProof-Run-Id", run.runId);
  const lastEventIdHeader = c.req.header("last-event-id") ?? c.req.query("after");
  const startIdx =
    lastEventIdHeader !== undefined && /^\d+$/.test(lastEventIdHeader.trim())
      ? Number(lastEventIdHeader.trim()) + 1
      : 0;
  return streamSSE(c, async (stream) => {
    const queue: RunSseEvent[] = [];
    let wake: (() => void) | null = null;
    let aborted = false;
    // Snapshot + subscribe synchronously so no event can fall in between.
    const history = [...run.events];
    const unsubscribe = runs.subscribe(run.runId, (e) => {
      queue.push(e);
      wake?.();
    });
    stream.onAbort(() => {
      aborted = true;
      wake?.();
    });
    let id = startIdx;
    const write = (e: RunSseEvent) => stream.writeSSE({ id: String(id++), data: JSON.stringify(e) });
    const terminal = (e: RunSseEvent) => e.type === "run_completed" || e.type === "run_error";
    try {
      // A reconnecting client that already consumed past the terminal event
      // has nothing left to receive; return instead of waiting forever.
      const terminalIdx = history.findIndex(terminal);
      if (terminalIdx !== -1 && startIdx > terminalIdx) return;
      for (const e of history.slice(startIdx)) {
        await write(e);
        if (terminal(e)) return;
      }
      while (!aborted) {
        const next = queue.shift();
        if (next) {
          await write(next);
          if (terminal(next)) return;
          continue;
        }
        const timedOut = await new Promise<boolean>((resolveWait) => {
          const timer = setTimeout(() => resolveWait(true), 10_000);
          wake = () => {
            clearTimeout(timer);
            resolveWait(false);
          };
        });
        wake = null;
        if (timedOut && !aborted) await stream.write(": keep-alive\n\n");
      }
    } finally {
      unsubscribe();
    }
  });
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export function createApp(deps: AppDeps): EngineApp {
  const { config, oracle } = deps;
  const runs = deps.runs ?? new RunStore();
  const workbooks = deps.workbooks ?? new WorkbookStore();
  const rateLimiter = deps.rateLimiter ?? new ServerKeyRateLimiter(config.runsPerIpPerHour, config.maxDailyServerRuns);
  const sandbox = deps.sandbox ?? ((code: string, cases: SandboxCase[]) => runCandidateBatch(code, cases));
  const app = new Hono();

  if (config.recordReplaysDir) {
    const dir = config.recordReplaysDir;
    runs.onRunFinished((run) => {
      void recordRun(dir, run).catch((err) => console.error("[engine] replay recording failed:", err));
    });
  }

  app.use(
    "/api/*",
    cors({
      origin: config.corsOrigin,
      allowHeaders: ["Content-Type", BYOK_HEADER, "Last-Event-ID"],
      exposeHeaders: ["Content-Disposition", "X-CellProof-Run-Id", "Retry-After"],
      allowMethods: ["GET", "POST", "OPTIONS"],
    }),
  );

  // ------------------------------------------------------------------ health
  app.get("/health", (c) =>
    c.json({
      ok: true,
      service: "nexus-swarm-engine",
      oracleConfigured: config.oracleUrl !== null,
      serverKeyConfigured: config.serverApiKey !== null,
      uiServed: config.uiDistDir !== null,
      dailyServerRunsUsed: rateLimiter.dailyUsed,
      maxDailyServerRuns: config.maxDailyServerRuns,
    }),
  );

  // ------------------------------------------------------------------ inspect
  app.post(
    API_ROUTES.inspectWorkbook,
    bodyLimit({ maxSize: MAX_UPLOAD_BYTES, onError: (c) => jsonError(c, 422, "Workbook exceeds the 25 MB upload limit") }),
    async (c) => {
      let filename: string;
      let bytes: Uint8Array;
      let demoWorkbookId: string | null = null;
      let demoRefs: { inputRefs: string[]; outputRefs: string[] } | null = null;
      const contentType = c.req.header("content-type") ?? "";
      if (contentType.includes("multipart/form-data")) {
        const body = await c.req.parseBody();
        const file = body["file"];
        if (!(file instanceof File)) return jsonError(c, 400, "multipart/form-data must include a `file` field");
        filename = file.name || "workbook.xlsx";
        bytes = new Uint8Array(await file.arrayBuffer());
      } else {
        let json: unknown;
        try {
          json = await c.req.json();
        } catch {
          return jsonError(c, 400, "Expected multipart/form-data (file) or JSON { demoWorkbookId }");
        }
        const parsed = InspectWorkbookRequestSchema.safeParse(json);
        if (!parsed.success) return jsonError(c, 400, "Expected JSON { demoWorkbookId: string }");
        const demo = await resolveDemoWorkbook(config.benchmarksDir, parsed.data.demoWorkbookId).catch(() => null);
        if (!demo) return jsonError(c, 404, `Unknown demo workbook: ${parsed.data.demoWorkbookId}`);
        demoWorkbookId = demo.id;
        filename = demo.filename;
        bytes = new Uint8Array(await readFile(demo.path));
        // Demo workbooks whose benchmark-manifest entry pins I/O refs get the curated fields
        // (same clean app as Replay/Benchmark) instead of the full /inspect heuristic.
        if (demo.inputRefs && demo.outputRefs) demoRefs = { inputRefs: demo.inputRefs, outputRefs: demo.outputRefs };
      }
      if (bytes.byteLength === 0) return jsonError(c, 400, "Empty workbook file");

      let inspect: InspectResponse;
      try {
        // Curate to the manifest-pinned refs first (demo workbooks only), then enrich:
        // globally unique field ids (inputs + outputs) and enum options inferred from lookup
        // tables. The result still satisfies the schema.
        let raw = InspectResponseSchema.parse(await oracle.inspect(filename, bytes));
        if (demoRefs) raw = curateInspectRefs(raw, demoRefs.inputRefs, demoRefs.outputRefs);
        inspect = InspectResponseSchema.parse(enrichInspectResponse(raw));
      } catch (err) {
        return jsonError(c, oracleStatus(err), oracleErrorMessage(err));
      }
      const localHash = sha256Hex(bytes);
      for (const hash of new Set([inspect.workbookHash.toLowerCase(), localHash])) {
        workbooks.put({ workbookHash: hash, filename, bytes, inspect, demoWorkbookId });
      }
      return c.json(inspect);
    },
  );

  // ------------------------------------------------------------------ start run
  app.post(API_ROUTES.startRun, async (c) => {
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return jsonError(c, 400, "Body must be JSON StartRunRequest");
    }
    const parsed = StartRunRequestSchema.safeParse(json);
    if (!parsed.success) {
      return jsonError(c, 400, "Invalid StartRunRequest", {
        issues: parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message })),
      });
    }
    const req = parsed.data;
    if (req.outputs.length === 0) return jsonError(c, 400, "At least one output is required");
    const ids = [...req.inputs.map((i) => i.id), ...req.outputs.map((o) => o.id)];
    if (new Set(ids).size !== ids.length) return jsonError(c, 400, "Input and output ids must be unique");

    const workbook = workbooks.get(req.workbookHash);
    if (!workbook) return jsonError(c, 409, "Unknown workbookHash: inspect the workbook first (POST /api/workbooks/inspect)");
    const blocking = workbook.inspect?.formulaAudit.blockingReasons ?? [];
    if (blocking.length > 0) return jsonError(c, 422, "Workbook is blocked by the formula audit", { blockingReasons: blocking });

    const byok = c.req.header(BYOK_HEADER)?.trim();
    let apiKey: string;
    let usingServerKey = false;
    if (byok) {
      apiKey = byok; // BYOK: no server-side limits.
    } else {
      if (!config.serverApiKey) {
        return jsonError(c, 503, `No server key configured: provide your own key in ${BYOK_HEADER} or use the recorded replay`, {
          replayAvailable: true,
        });
      }
      const decision = rateLimiter.tryConsume(clientIp(c));
      if (!decision.allowed) {
        c.header("Retry-After", String(decision.retryAfterSeconds));
        return jsonError(c, 429, decision.message, {
          scope: decision.scope,
          retryAfterSeconds: decision.retryAfterSeconds,
          replayAvailable: true,
        });
      }
      apiKey = config.serverApiKey;
      usingServerKey = true;
    }

    const runId = randomUUID();
    const run = runs.create({
      runId,
      createdAt: new Date().toISOString(),
      isRecordedReplay: false,
      demoWorkbookId: workbook.demoWorkbookId,
      workbookHash: req.workbookHash.toLowerCase(),
      workbookFilename: workbook.filename,
      inputs: req.inputs,
      outputs: req.outputs,
      tolerance: req.tolerance,
      seed: DEFAULT_SEED,
      inspect: workbook.inspect,
      artifact: null,
      certificate: null,
      suite: [],
      intermediateRefs: [],
      baselineIntermediates: {},
      unsupportedOutputIds: [],
    });

    const execute =
      deps.executeRun ??
      (async (ctx: RunExecutionContext) => {
        await runTournament(
          {
            runId: ctx.run.runId,
            workbookHash: ctx.run.workbookHash,
            workbookBytes: ctx.workbookBytes,
            inspect: ctx.run.inspect,
            inputs: ctx.run.inputs,
            outputs: ctx.run.outputs,
            tolerance: ctx.run.tolerance,
            raceVsSingleShot: req.raceVsSingleShot,
            seed: ctx.run.seed,
            fuzz: deps.fuzz ?? true,
          },
          {
            llm: deps.llmFactory(ctx.apiKey),
            oracle,
            sandbox,
            emit: (e) => runs.emit(ctx.run.runId, e),
            onOracleSuite: (info) => {
              ctx.run.suite = info.suite;
              ctx.run.intermediateRefs = info.intermediateRefs;
              ctx.run.baselineIntermediates = info.baselineIntermediates;
              ctx.run.unsupportedOutputIds = info.unsupportedOutputIds;
            },
          },
        );
      });

    // Fire and forget: the client follows progress over SSE.
    void Promise.resolve()
      .then(() => execute({ run, apiKey, usingServerKey, workbookBytes: workbook.bytes }))
      .catch((err: unknown) => {
        if (run.done) return;
        runs.emit(runId, {
          type: "run_error",
          runId,
          message: err instanceof Error ? err.message.slice(0, 500) : "Run failed",
          recoverable: true,
        });
      });

    const body = StartRunResponseSchema.parse({ runId, streamUrl: API_ROUTES.runEvents.replace(":runId", runId) });
    return c.json(body, 202);
  });

  // ------------------------------------------------------------------ events
  app.get(API_ROUTES.runEvents, (c) => {
    const run = runs.get(c.req.param("runId") ?? "");
    if (!run) return jsonError(c, 404, "Unknown runId");
    return streamRun(c, run, runs);
  });

  // ------------------------------------------------------------------ verify-live
  app.post(API_ROUTES.verifyLive, async (c) => {
    const run = runs.get(c.req.param("runId") ?? "");
    if (!run) return jsonError(c, 404, "Unknown runId");
    if (!run.artifact) return jsonError(c, 409, "Run has no candidate artifact (not finished or no candidate produced code)");
    let json: unknown;
    try {
      json = await c.req.json();
    } catch {
      return jsonError(c, 400, "Body must be JSON { inputs }");
    }
    const parsed = VerifyLiveRequestSchema.safeParse(json);
    if (!parsed.success) return jsonError(c, 400, "Invalid VerifyLiveRequest");

    const inputs: Record<string, CellValue> = {};
    for (const spec of run.inputs) inputs[spec.id] = parsed.data.inputs[spec.id] ?? spec.defaultValue;

    // Workbook bytes for the oracle (cache miss / cold start): uploaded copy or demo file.
    let bytes = workbooks.get(run.workbookHash)?.bytes ?? null;
    if (!bytes && run.demoWorkbookId) {
      const demo = await resolveDemoWorkbook(config.benchmarksDir, run.demoWorkbookId).catch(() => null);
      if (demo) bytes = new Uint8Array(await readFile(demo.path));
    }
    const oracleHash = bytes ? sha256Hex(bytes) : run.workbookHash;
    const intermediateRefs =
      run.intermediateRefs.length > 0 ? run.intermediateRefs : intermediateRefsFor(run.inspect, run.outputs.map((o) => o.cellRef));

    const [candidate, oracleResult] = await Promise.all([
      sandbox(run.artifact.codeTs, [{ caseId: "live", inputs }]),
      oracle
        .evaluateBatch(
          {
            workbookHash: oracleHash,
            inputMapping: Object.fromEntries(run.inputs.map((i) => [i.id, i.cellRef])),
            outputRefs: Object.fromEntries(run.outputs.map((o) => [o.id, o.cellRef])),
            ...(intermediateRefs.length > 0 ? { intermediateRefs } : {}),
            captureIntermediatesForCaseIds: ["live"],
            cases: [{ caseId: "live", category: "normal", inputs }],
          },
          bytes,
        )
        .then((r) => ({ ok: true as const, r }))
        .catch((err: unknown) => ({ ok: false as const, err })),
    ]);
    if (!oracleResult.ok) {
      const err = oracleResult.err;
      return jsonError(c, oracleStatus(err), oracleErrorMessage(err, "Oracle could not evaluate this workbook"));
    }
    const oracleRes = oracleResult.r;
    const item = oracleRes.results.find((r) => r.caseId === "live");
    if (!item || item.error) return jsonError(c, 502, `LibreOffice could not evaluate these inputs${item?.error ? `: ${item.error}` : ""}`);

    const caseResult = candidate.results[0];
    const runtimeError = caseResult?.error ?? null;
    const candidateOutputs: Record<string, CellValue> = {};
    const diffs: VerifyLiveResponse["diffs"] = [];
    for (const o of run.outputs) {
      const expected = item.outputs[o.id] ?? { kind: "empty" };
      const actual = caseResult?.result?.outputs[o.id];
      if (actual === undefined) {
        const placeholder: CellValue = {
          kind: "string",
          value: runtimeError ? `${RUNTIME_ERROR_PLACEHOLDER} ${runtimeError}`.slice(0, 300) : MISSING_OUTPUT_PLACEHOLDER,
        };
        diffs.push({ outputId: o.id, expected, actual: placeholder });
        continue;
      }
      const wire = toWireCellValue(actual);
      candidateOutputs[o.id] = wire;
      if (!compareWithGuard(expected, actual, run.tolerance).match) diffs.push({ outputId: o.id, expected, actual: wire });
    }
    const candidateTrace: VerifyLiveResponse["candidateTrace"] = {};
    for (const [k, chain] of Object.entries(caseResult?.result?.trace ?? {})) {
      candidateTrace[k] = chain.map((n) => ({ ...n, value: toWireCellValue(n.value) }));
    }
    const response = VerifyLiveResponseSchema.parse({
      candidateOutputs,
      candidateTrace,
      oracleOutputs: item.outputs,
      oracleIntermediates: oracleRes.intermediatesByCaseId?.["live"] ?? {},
      oracleVersion: oracleRes.libreofficeVersion,
      oracleEngineUsed: oracleRes.engineUsed,
      oracleLatencyMs: oracleRes.totalLatencyMs,
      allMatch: diffs.length === 0,
      diffs,
    } satisfies VerifyLiveResponse);
    return c.json(response);
  });

  // ------------------------------------------------------------------ export
  app.get(API_ROUTES.exportRun, (c) => {
    const run = runs.get(c.req.param("runId") ?? "");
    if (!run) return jsonError(c, 404, "Unknown runId");
    if (!run.artifact || !run.certificate) return jsonError(c, 409, "Run has no exportable artifact yet");
    const { filename, bytes } = buildExportZip({
      workbookFilename: run.workbookFilename,
      artifact: run.artifact,
      certificate: run.certificate,
      suite: run.suite,
      tolerance: run.tolerance,
      isRecordedReplay: run.isRecordedReplay,
      inputs: run.inputs,
      sheets: run.inspect?.sheets ?? [],
    });
    return c.body(new Uint8Array(bytes), 200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Length": String(bytes.byteLength),
    });
  });

  // ------------------------------------------------------------------ benchmarks
  app.get(API_ROUTES.benchmarks, async (c) => {
    const path = join(config.benchmarksDir, "results.json");
    if (!existsSync(path)) {
      const empty: BenchmarkReport = { generatedAt: new Date().toISOString(), nexusEndpoint: NEXUS_ENDPOINT, results: [] };
      return c.json(BenchmarkReportSchema.parse(empty));
    }
    try {
      const report = BenchmarkReportSchema.parse(JSON.parse(await readFile(path, "utf8")));
      return c.json(report);
    } catch (err) {
      return jsonError(c, 500, `benchmarks/results.json is not a valid BenchmarkReport: ${err instanceof Error ? err.message.slice(0, 300) : ""}`);
    }
  });

  // ------------------------------------------------------------------ replays
  app.get(API_ROUTES.replay, async (c) => {
    const demoWorkbookId = c.req.param("demoWorkbookId") ?? "";
    let loaded;
    try {
      loaded = await loadReplay(config.replaysDir, demoWorkbookId);
    } catch (err) {
      return jsonError(c, 500, `Replay ${demoWorkbookId} is corrupt: ${err instanceof Error ? err.message.slice(0, 300) : ""}`);
    }
    if (!loaded) return jsonError(c, 404, `No recorded replay for ${demoWorkbookId}`);
    const { meta, frames } = loaded;
    const completed = frames.find((f) => f.event.type === "run_completed")!.event as Extract<RunSseEvent, { type: "run_completed" }>;
    const speedParam = Number(c.req.query("speed") ?? "1");
    const speed = Number.isFinite(speedParam) && speedParam >= 0 ? speedParam : 1;

    const runId = `replay-${randomUUID()}`;
    const workbookHash = completed.certificate.workbookHash.toLowerCase();
    const run = runs.create({
      runId,
      createdAt: new Date().toISOString(),
      isRecordedReplay: true,
      demoWorkbookId: meta.demoWorkbookId,
      workbookHash,
      workbookFilename: meta.workbookFilename,
      inputs: meta.inputs,
      outputs: meta.outputs,
      tolerance: meta.tolerance,
      seed: meta.seed,
      inspect: meta.inspect,
      // Registered up-front so Stage 3 (verify-live / export) works even mid-playback.
      artifact: completed.artifact,
      certificate: completed.certificate,
      suite: meta.suite,
      intermediateRefs: meta.intermediateRefs,
      baselineIntermediates: {},
      unsupportedOutputIds: [],
    });
    if (meta.inspect && !workbooks.get(workbookHash)) {
      workbooks.put({ workbookHash, filename: meta.workbookFilename, bytes: null, inspect: meta.inspect, demoWorkbookId: meta.demoWorkbookId });
    }

    void (async () => {
      let prev = 0;
      for (const frame of frames) {
        if (run.done) break;
        const gap = speed === 0 ? 0 : Math.min(2000, Math.max(0, frame.atMs - prev) / speed);
        prev = frame.atMs;
        if (gap > 0) await new Promise((r) => setTimeout(r, gap));
        runs.emit(runId, retargetEvent(frame.event, runId));
      }
    })();

    return streamRun(c, run, runs);
  });

  app.all("/api/*", (c) => jsonError(c, 404, "Not found"));

  // ------------------------------------------------------------------ robots.txt
  app.get("/robots.txt", (c) =>
    c.text("User-agent: *\nAllow: /\n", 200, {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    }),
  );

  // ------------------------------------------------------------------ static UI (optional)
  if (config.uiDistDir) {
    const root = resolve(config.uiDistDir);
    const index = join(root, "index.html");
    app.get("*", async (c) => {
      let urlPath: string;
      try {
        urlPath = decodeURIComponent(new URL(c.req.url).pathname);
      } catch {
        // Malformed percent-escapes (e.g. `/%E0%A4%A`) throw URIError.
        return c.text("Bad Request", 400);
      }
      let file = resolve(root, `.${urlPath}`);
      const rel = relative(root, file);
      if (rel.startsWith("..") || isAbsolute(rel)) return c.notFound();
      const isFile = await stat(file).then((s) => s.isFile()).catch(() => false);
      if (!isFile) {
        // A path that looks like a file (has an extension or lives under /assets/)
        // is a real 404 — only extensionless SPA routes fall back to index.html.
        if (extname(urlPath) !== "" || urlPath.startsWith("/assets/")) return c.notFound();
        file = index;
      }
      const body = await readFile(file);
      const type = CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
      const headers: Record<string, string> = { "Content-Type": type, "X-Content-Type-Options": "nosniff" };
      if (urlPath.startsWith("/assets/")) headers["Cache-Control"] = "public, max-age=31536000, immutable";
      else if (file === index) headers["Cache-Control"] = "no-cache";
      return c.body(new Uint8Array(body), 200, headers);
    });
  }

  return { app, runs, workbooks, rateLimiter };
}
