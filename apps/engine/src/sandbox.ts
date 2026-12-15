/**
 * Hermetic sandbox (specs/03_MODULES_SPEC.md §2.3).
 *
 * - Transpiles candidate `codeTs` in memory with `esbuild.transform` (CJS, node20).
 * - Runs it in a `worker_threads` Worker created with `env: {}` (never inherits
 *   `process.env`, so `FIREWORKS_API_KEY` is unreachable) and V8 resource limits.
 * - Inside the worker, code runs in a clean `vm` context (see `sandbox-worker.mjs`).
 * - 100 ms per case (`vm` timeout) and 2000 ms per batch (`worker.terminate()`).
 * - Results are validated in memory with `RuntimeCalculateResultSchema`, so `NaN`/`±Infinity`
 *   survive validation and reach `compareCellValues` as `non_finite_number` divergences.
 */
import { Worker } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import { transform } from "esbuild";
import {
  RuntimeCalculateResultSchema,
  type CellValue,
  type RuntimeCalculateResult,
} from "@cellproof/contracts";
import { SANDBOX_PER_BATCH_TIMEOUT_MS, SANDBOX_PER_CASE_TIMEOUT_MS } from "./config.js";

const WORKER_URL = new URL("./sandbox-worker.mjs", import.meta.url);

export interface SandboxCase {
  caseId: string;
  inputs: Record<string, CellValue>;
}

export interface SandboxCaseResult {
  caseId: string;
  /** Validated in-memory result (may contain non-finite numbers). */
  result: RuntimeCalculateResult | null;
  /** Runtime / validation / timeout error, if any. */
  error: string | null;
  latencyMs: number;
}

export interface SandboxBatchResult {
  results: SandboxCaseResult[];
  /** Transpile or module-initialisation failure (no case could run). */
  compileError: string | null;
  batchTimedOut: boolean;
  /** Wall-clock latency of the whole sandbox batch. */
  totalLatencyMs: number;
}

export interface SandboxOptions {
  perCaseTimeoutMs?: number;
  batchTimeoutMs?: number;
}

export async function transpileCandidate(codeTs: string): Promise<{ code: string } | { error: string }> {
  try {
    const out = await transform(codeTs, {
      loader: "ts",
      format: "cjs",
      target: "node20",
      platform: "neutral",
      sourcemap: false,
    });
    return { code: out.code };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: `TypeScript transpile failed: ${msg.split("\n").slice(0, 4).join(" ")}` };
  }
}

function summarizeIssues(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey>; message: string }>): string {
  return issues
    .slice(0, 3)
    .map((i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

/** Validates a raw candidate result. A malformed (secondary, debug-only) trace is replaced by `{}`. */
export function validateCandidateResult(raw: unknown): { result: RuntimeCalculateResult } | { error: string } {
  const full = RuntimeCalculateResultSchema.safeParse(raw);
  if (full.success) return { result: full.data };
  if (raw && typeof raw === "object" && "outputs" in raw) {
    const outputsOnly = RuntimeCalculateResultSchema.safeParse({ outputs: (raw as { outputs: unknown }).outputs, trace: {} });
    if (outputsOnly.success) return { result: outputsOnly.data };
  }
  return { error: `Invalid calculate() result: ${summarizeIssues(full.error.issues)}` };
}

export async function runCandidateBatch(
  codeTs: string,
  cases: SandboxCase[],
  options: SandboxOptions = {},
): Promise<SandboxBatchResult> {
  const perCaseTimeoutMs = options.perCaseTimeoutMs ?? SANDBOX_PER_CASE_TIMEOUT_MS;
  const batchTimeoutMs = options.batchTimeoutMs ?? SANDBOX_PER_BATCH_TIMEOUT_MS;
  const t0 = performance.now();

  const transpiled = await transpileCandidate(codeTs);
  if ("error" in transpiled) {
    return {
      results: cases.map((c) => ({ caseId: c.caseId, result: null, error: transpiled.error, latencyMs: 0 })),
      compileError: transpiled.error,
      batchTimedOut: false,
      totalLatencyMs: performance.now() - t0,
    };
  }

  const byId = new Map<string, SandboxCaseResult>();
  let compileError: string | null = null;
  let batchTimedOut = false;
  let workerFailure: string | null = null;

  await new Promise<void>((resolve) => {
    const worker = new Worker(WORKER_URL, {
      env: {},
      execArgv: [],
      argv: [],
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 },
      workerData: {
        code: transpiled.code,
        cases: cases.map((c) => ({ caseId: c.caseId, inputsJson: JSON.stringify(c.inputs) })),
        perCaseTimeoutMs,
        initTimeoutMs: Math.max(perCaseTimeoutMs * 5, 250),
      },
    });
    // Drain the worker's stdio so candidate console output never reaches the server logs.
    worker.stdout.resume();
    worker.stderr.resume();

    let settled = false;
    let batchTimer: NodeJS.Timeout | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (batchTimer) clearTimeout(batchTimer);
      clearTimeout(hardTimer);
      void worker.terminate().finally(() => resolve());
    };
    const onTimeout = () => {
      batchTimedOut = true;
      finish();
    };
    // The batch budget starts once the thread is online (excludes worker boot), with a hard
    // guard from creation in case the thread never comes up.
    const hardTimer = setTimeout(onTimeout, batchTimeoutMs + 3000);
    worker.once("online", () => {
      batchTimer = setTimeout(onTimeout, batchTimeoutMs);
    });
    worker.on("message", (msg: { type: string; caseId?: string; ok?: boolean; result?: unknown; error?: string; latencyMs?: number }) => {
      if (msg.type === "init_error") {
        compileError = `Candidate module failed to initialise: ${msg.error ?? "unknown error"}`;
      } else if (msg.type === "case" && typeof msg.caseId === "string") {
        const latencyMs = msg.latencyMs ?? 0;
        if (msg.ok) {
          const v = validateCandidateResult(msg.result);
          byId.set(
            msg.caseId,
            "result" in v
              ? { caseId: msg.caseId, result: v.result, error: null, latencyMs }
              : { caseId: msg.caseId, result: null, error: v.error, latencyMs },
          );
        } else {
          byId.set(msg.caseId, { caseId: msg.caseId, result: null, error: msg.error ?? "Runtime error", latencyMs });
        }
      } else if (msg.type === "done") {
        finish();
      }
    });
    worker.on("error", (err) => {
      workerFailure = `Sandbox worker crashed: ${err.message}`;
      finish();
    });
    worker.on("exit", () => finish());
  });

  const results = cases.map<SandboxCaseResult>((c) => {
    const r = byId.get(c.caseId);
    if (r) return r;
    const error =
      compileError ??
      workerFailure ??
      (batchTimedOut
        ? `Sandbox batch timeout: exceeded ${batchTimeoutMs} ms, worker terminated`
        : "Sandbox produced no result for this case");
    return { caseId: c.caseId, result: null, error, latencyMs: 0 };
  });

  return { results, compileError, batchTimedOut, totalLatencyMs: performance.now() - t0 };
}
