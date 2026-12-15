#!/usr/bin/env tsx
/**
 * CellProof benchmark runner.
 *
 * For every manifest entry it:
 *   1. verifies the file SHA-256 against the audited manifest value;
 *   2. asks `nexus-swarm-engine` to `/api/workbooks/inspect` the workbook;
 *   3. starts one run with `raceVsSingleShot: true` so single-shot and the
 *      speculative tournament execute the exact same oracle case suite;
 *   4. captures the SSE stream and writes `BenchmarkReport` to results.json.
 *
 * Usage:
 *   pnpm --filter benchmark-workbooks bench
 *   pnpm --filter benchmark-workbooks bench -- --only b2b-print-quote-hero
 *   pnpm --filter benchmark-workbooks bench -- --inspect-only
 *   pnpm --filter benchmark-workbooks bench:markdown
 *
 * Environment:
 *   CELLPROOF_ENGINE_URL    engine base URL (default http://127.0.0.1:8787)
 *   FIREWORKS_API_KEY       optional BYOK key, sent as X-Fireworks-Api-Key
 *   CELLPROOF_NEXUS_ENDPOINT recorded in the report (default Fireworks endpoint)
 *
 * No LLM is called by this runner directly: the engine owns all Nexus calls.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BenchmarkReportSchema,
  FINANCE_TOLERANCE,
  STANDARD_TOLERANCE,
  type BenchmarkReport,
  type BenchmarkWorkbookResult,
  type InspectResponse,
  type ToleranceConfig,
} from "@cellproof/contracts";
import { assembleWorkbookResult, createCapturedRun, failedWorkbookResult, recordRunEvent } from "./src/assemble.js";
import {
  inspectWorkbook,
  openRunEventStream,
  parseRunEvent,
  startRun,
} from "./src/client.js";
import { resolveRunFields } from "./src/fields.js";
import { normalizeCellRef, parseManifest, type BenchmarkManifest, type ManifestEntry } from "./src/manifest.js";
import { renderMarkdown } from "./src/markdown.js";
import { consumeSse } from "./src/sse.js";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ENGINE_URL = "http://127.0.0.1:8787";
const DEFAULT_NEXUS_ENDPOINT = "https://api.fireworks.ai/inference/v1/chat/completions";
const DEFAULT_RUN_TIMEOUT_MS = 20 * 60 * 1000;

interface CliOptions {
  engineUrl: string;
  nexusEndpoint: string;
  outPath: string;
  only: Set<string>;
  tolerance: ToleranceConfig;
  markdown: boolean;
  fromResults: boolean;
  inspectOnly: boolean;
  timeoutMs: number;
  delayMs: number;
  failFast: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    engineUrl: process.env.CELLPROOF_ENGINE_URL ?? DEFAULT_ENGINE_URL,
    nexusEndpoint: process.env.CELLPROOF_NEXUS_ENDPOINT ?? DEFAULT_NEXUS_ENDPOINT,
    outPath: join(here, "results.json"),
    only: new Set(),
    tolerance: STANDARD_TOLERANCE,
    markdown: false,
    fromResults: false,
    inspectOnly: false,
    timeoutMs: DEFAULT_RUN_TIMEOUT_MS,
    delayMs: 0,
    failFast: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) break;
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      index += 1;
      return value;
    };
    switch (arg) {
      case "--engine-url":
        options.engineUrl = next();
        break;
      case "--nexus-endpoint":
        options.nexusEndpoint = next();
        break;
      case "--out":
        options.outPath = resolve(next());
        break;
      case "--only":
        for (const id of next().split(",").map((value) => value.trim()).filter(Boolean)) options.only.add(id);
        break;
      case "--tolerance": {
        const mode = next();
        if (mode === "standard") options.tolerance = STANDARD_TOLERANCE;
        else if (mode === "finance") options.tolerance = FINANCE_TOLERANCE;
        else throw new Error(`--tolerance must be "standard" or "finance", got ${mode}`);
        break;
      }
      case "--markdown":
        options.markdown = true;
        break;
      case "--from-results":
        options.fromResults = true;
        break;
      case "--inspect-only":
        options.inspectOnly = true;
        break;
      case "--timeout-ms":
        options.timeoutMs = Number.parseInt(next(), 10);
        if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
          throw new Error("--timeout-ms must be a positive integer");
        }
        break;
      case "--delay-ms":
        options.delayMs = Number.parseInt(next(), 10);
        if (!Number.isFinite(options.delayMs) || options.delayMs < 0) {
          throw new Error("--delay-ms must be a non-negative integer");
        }
        break;
      case "--fail-fast":
        options.failFast = true;
        break;
      case "--":
        // pnpm forwards the separator; ignore it.
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument ${arg} (use --help)`);
    }
  }
  return options;
}

function printHelp(): void {
  console.log(`CellProof benchmark runner

  --engine-url <url>       nexus-swarm-engine base URL (default ${DEFAULT_ENGINE_URL})
  --nexus-endpoint <url>   recorded in results.json (default Fireworks chat/completions)
  --out <path>             output path (default benchmarks/results.json)
  --only <id,id>           run only the given manifest ids
  --tolerance <mode>       standard (1e-9) | finance (1e-6)
  --timeout-ms <ms>        per-workbook run timeout (default ${DEFAULT_RUN_TIMEOUT_MS})
  --delay-ms <ms>          pause between workbooks (server rate limits apply)
  --fail-fast              stop after the first workbook-level error
  --markdown               print the README-ready table after running
  --from-results           do not run; render the table from the existing results.json
  --inspect-only           only run /inspect over the manifest and write inspect-audit.json

BYOK: set FIREWORKS_API_KEY in the environment. Without it the engine applies its
5-runs/IP/hour and MAX_DAILY_SERVER_RUNS limits, and 429 responses are recorded
honestly as failures.`);
}

async function sha256File(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

function failFastCheck(options: CliOptions, error: unknown): void {
  if (options.failFast) throw error;
}

async function readManifest(): Promise<BenchmarkManifest> {
  const raw = JSON.parse(await readFile(join(here, "manifest.json"), "utf8")) as unknown;
  return parseManifest(raw);
}

function selectedEntries(manifest: BenchmarkManifest, options: CliOptions): ManifestEntry[] {
  if (options.only.size === 0) return manifest.entries;
  const known = new Set(manifest.entries.map((entry) => entry.id));
  for (const id of options.only) {
    if (!known.has(id)) throw new Error(`--only id ${id} is not in manifest.json`);
  }
  return manifest.entries.filter((entry) => options.only.has(entry.id));
}

async function runInspectOnly(
  manifest: BenchmarkManifest,
  options: CliOptions,
  hashes: Map<string, string>,
): Promise<void> {
  const entries = [];
  let failures = 0;
  for (const entry of selectedEntries(manifest, options)) {
    const path = join(here, manifest.workbooksDir, entry.filename);
    const inspectedAt = new Date().toISOString();
    try {
      const bytes = await readFile(path);
      const actual = createHash("sha256").update(bytes).digest("hex");
      if (actual !== hashes.get(entry.id)) {
        throw new Error(`sha256 mismatch: manifest ${hashes.get(entry.id)}, file ${actual}`);
      }
      const inspect = await inspectWorkbook(options.engineUrl, entry.filename, bytes);
      const inputRefs = new Set(inspect.suggestedInputs.map((field) => normalizeCellRef(field.cellRef)));
      const outputRefs = new Set(inspect.suggestedOutputs.map((field) => normalizeCellRef(field.cellRef)));
      entries.push({
        workbookId: entry.id,
        filename: entry.filename,
        sha256: actual,
        status: "ok",
        inspectedAt,
        workbookHash: inspect.workbookHash,
        inspectLatencyMs: inspect.inspectLatencyMs,
        sheets: inspect.sheets.map((sheet) => ({
          name: sheet.name,
          maxRow: sheet.maxRow,
          maxCol: sheet.maxCol,
          cells: sheet.cells.length,
        })),
        formulaAudit: inspect.formulaAudit,
        suggestedInputCount: inspect.suggestedInputs.length,
        suggestedOutputCount: inspect.suggestedOutputs.length,
        manifestInputRefsSuggested: entry.input_refs.filter((ref) => inputRefs.has(normalizeCellRef(ref))),
        manifestOutputRefsSuggested: entry.output_refs.filter((ref) => outputRefs.has(normalizeCellRef(ref))),
      });
      console.error(`OK   ${entry.id}: ${inspect.suggestedInputs.length} inputs, ${inspect.suggestedOutputs.length} outputs, ${inspect.inspectLatencyMs.toFixed(0)} ms`);
    } catch (error) {
      failures += 1;
      entries.push({
        workbookId: entry.id,
        filename: entry.filename,
        sha256: hashes.get(entry.id) ?? null,
        status: "error",
        inspectedAt,
        error: String(error),
      });
      console.error(`FAIL ${entry.id}: ${String(error)}`);
    }
  }
  const report = {
    generatedAt: new Date().toISOString(),
    engineUrl: options.engineUrl,
    note: "Live /inspect output (oracle-modal via nexus-swarm-engine). This file is not a BenchmarkReport.",
    entries,
  };
  const outPath = join(here, "inspect-audit.json");
  await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.error(`\nWrote ${outPath} (${entries.length - failures}/${entries.length} inspected)`);
  if (failures > 0) process.exitCode = 1;
}

interface RunOneResult {
  result: BenchmarkWorkbookResult;
  inspect?: InspectResponse;
}

async function runOne(
  entry: ManifestEntry,
  options: CliOptions,
  manifestHash: string,
  workbooksDir: string,
): Promise<RunOneResult> {
  const path = join(here, workbooksDir, entry.filename);
  const bytes = await readFile(path);
  const actualHash = createHash("sha256").update(bytes).digest("hex");
  if (actualHash !== manifestHash) {
    return {
      result: failedWorkbookResult(
        entry,
        `sha256 mismatch: manifest ${manifestHash}, file ${actualHash}; workbook was not run`,
      ),
    };
  }

  const apiKey = process.env.FIREWORKS_API_KEY || undefined;
  const inspect = await inspectWorkbook(options.engineUrl, entry.filename, bytes);
  if (inspect.workbookHash.toLowerCase() !== actualHash.toLowerCase()) {
    return {
      result: failedWorkbookResult(
        entry,
        `oracle workbookHash ${inspect.workbookHash} does not match file sha256 ${actualHash}; workbook was not run`,
        inspect,
      ),
      inspect,
    };
  }

  const fields = resolveRunFields(entry, inspect);
  const capture = createCapturedRun(Date.now());
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);

  try {
    const started = await startRun(
      options.engineUrl,
      {
        workbookHash: inspect.workbookHash,
        inputs: fields.inputs,
        outputs: fields.outputs,
        tolerance: options.tolerance,
        raceVsSingleShot: true,
      },
      { apiKey, signal: controller.signal },
    );
    const MAX_STREAM_RECONNECTS = 5;
    const STREAM_RECONNECT_BACKOFF_MS = 2_000;
    let sawTerminalEvent = false;
    let lastEventId: string | undefined;
    let streamError: unknown = null;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await openRunEventStream(options.engineUrl, started.streamUrl, controller.signal, lastEventId);
        await consumeSse(
          response,
          (message) => {
            if (message.id !== undefined) lastEventId = message.id;
            const event = parseRunEvent(message.data, capture.contractDrift);
            if (!event) return;
            recordRunEvent(capture, event, Date.now());
            if (event.type === "run_completed" || event.type === "run_error") {
              sawTerminalEvent = true;
              controller.abort();
            }
          },
          controller.signal,
        );
        streamError = null;
      } catch (error) {
        if (!controller.signal.aborted) streamError = error;
      }
      if (sawTerminalEvent || timedOut || controller.signal.aborted) break;
      // A stream error or EOF before a terminal event may be a transient drop:
      // reconnect with Last-Event-ID so already-processed events are not replayed.
      if (attempt >= MAX_STREAM_RECONNECTS) break;
      await new Promise((resolveBackoff) => setTimeout(resolveBackoff, STREAM_RECONNECT_BACKOFF_MS));
      if (controller.signal.aborted) break;
    }
    if (timedOut) capture.streamError = `run timed out after ${options.timeoutMs} ms`;
    else if (controller.signal.aborted && !sawTerminalEvent) {
      capture.streamError = "event stream aborted before a terminal run event";
    } else if (!sawTerminalEvent) {
      capture.streamError = streamError
        ? String(streamError)
        : "event stream ended before a terminal run event";
    }
  } catch (error) {
    capture.streamError = timedOut
      ? `run timed out after ${options.timeoutMs} ms`
      : String(error);
  } finally {
    clearTimeout(timer);
  }

  return {
    result: assembleWorkbookResult({
      entry,
      inspect,
      capture,
      fieldNotes: fields.notes,
      ...(inspect.workbookHash.toLowerCase() !== actualHash.toLowerCase()
        ? { hashMismatch: "oracle workbookHash differs from file sha256" }
        : {}),
    }),
    inspect,
  };
}

async function renderFromResults(outPath: string): Promise<void> {
  const raw = JSON.parse(await readFile(outPath, "utf8")) as unknown;
  const parsed = BenchmarkReportSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`results.json does not match BenchmarkReport: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  console.log(renderMarkdown(parsed.data));
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.fromResults) {
    await renderFromResults(options.outPath);
    return;
  }

  const manifest = await readManifest();
  const hashes = new Map<string, string>();
  for (const entry of manifest.entries) {
    const path = join(here, manifest.workbooksDir, entry.filename);
    try {
      hashes.set(entry.id, await sha256File(path));
    } catch (error) {
      hashes.set(entry.id, "");
      console.error(`WARN ${entry.id}: cannot read ${path}: ${String(error)}`);
    }
  }

  if (options.inspectOnly) {
    await runInspectOnly(manifest, options, hashes);
    return;
  }

  const results: BenchmarkWorkbookResult[] = [];
  const entries = selectedEntries(manifest, options);
  for (const [index, entry] of entries.entries()) {
    const manifestHash = hashes.get(entry.id) ?? "";
    console.error(`[${index + 1}/${entries.length}] ${entry.id} …`);
    if (!manifestHash) {
      const failure = failedWorkbookResult(
        entry,
        `cannot read ${entry.filename} or hash it; workbook was not run`,
      );
      results.push(failure);
      console.error("  FAILED: workbook file is missing or unreadable");
      failFastCheck(options, new Error(`cannot read ${entry.filename}`));
      continue;
    }
    try {
      const { result } = await runOne(entry, options, manifestHash, manifest.workbooksDir);
      results.push(result);
      const status = result.tournament.verified ? "verified" : "unverified";
      const note = result.failureNotes ? ` — ${result.failureNotes.slice(0, 160)}` : "";
      console.error(
        `  ${status}: single-shot ${result.singleShot.verified ? "verified" : "unverified"} ` +
          `(${result.singleShot.passedCases} passed, ${result.singleShot.residualDivergences} div), ` +
          `tournament ${result.tournament.passedCases} passed, ${result.tournament.residualDivergences} div${note}`,
      );
    } catch (error) {
      const failure = failedWorkbookResult(
        entry,
        `runner error: ${String(error)} (engine ${options.engineUrl}); workbook was not measured`,
      );
      results.push(failure);
      console.error(`  FAILED: ${String(error)}`);
      failFastCheck(options, error);
    }
    if (options.delayMs > 0 && index < entries.length - 1) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, options.delayMs));
    }
  }

  const report: BenchmarkReport = {
    generatedAt: new Date().toISOString(),
    nexusEndpoint: options.nexusEndpoint,
    results,
  };
  const validated = BenchmarkReportSchema.safeParse(report);
  if (!validated.success) {
    throw new Error(
      `generated report does not match BenchmarkReport: ${validated.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  await writeFile(options.outPath, `${JSON.stringify(validated.data, null, 2)}\n`);
  console.error(`\nWrote ${options.outPath} (${results.length} workbook result(s))`);
  if (options.markdown) console.log(renderMarkdown(validated.data));
}

main().catch((error: unknown) => {
  console.error(`FATAL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
