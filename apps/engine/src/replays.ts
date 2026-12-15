/**
 * Recorded-replay fallback (`GET /api/replays/:demoWorkbookId`).
 *
 * A replay is `<REPLAYS_DIR>/<id>.jsonl` (one SSE event per line, either a bare `RunSseEvent`
 * or `{ "atMs": number, "event": RunSseEvent }`) plus `<id>.meta.json` carrying what Stage 3
 * needs (inputs/outputs, inspect, oracle suite). Replays are ALWAYS labelled
 * `isRecordedReplay: true`; the recorder below writes real live captures in this format.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  CellRefSchema,
  CellValueSchema,
  InputFieldSpecSchema,
  InspectResponseSchema,
  OutputFieldSpecSchema,
  RunSseEventSchema,
  TestCaseCategorySchema,
  ToleranceConfigSchema,
  type RunSseEvent,
} from "@cellproof/contracts";
import type { RunRecord } from "./run-store.js";

export const REPLAY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const SuiteCaseSchema = z.object({
  caseId: z.string().min(1),
  category: TestCaseCategorySchema,
  split: z.enum(["train", "heldOut"]),
  inputs: z.record(z.string(), CellValueSchema),
  expected: z.record(z.string(), CellValueSchema),
});

export const ReplayMetaSchema = z.object({
  demoWorkbookId: z.string().min(1),
  workbookFilename: z.string().min(1),
  /** `live_capture` = recorded from a real live run; `placeholder_fixture` = hand-made fixture, NOT a capture. */
  source: z.enum(["live_capture", "placeholder_fixture"]),
  recordedAt: z.string(),
  note: z.string().optional(),
  inputs: z.array(InputFieldSpecSchema),
  outputs: z.array(OutputFieldSpecSchema),
  tolerance: ToleranceConfigSchema,
  seed: z.number().int(),
  inspect: InspectResponseSchema.nullable(),
  suite: z.array(SuiteCaseSchema),
  intermediateRefs: z.array(CellRefSchema),
});
export type ReplayMeta = z.infer<typeof ReplayMetaSchema>;

export interface ReplayFrame {
  atMs: number;
  event: RunSseEvent;
}

export interface LoadedReplay {
  meta: ReplayMeta;
  frames: ReplayFrame[];
}

export async function loadReplay(replaysDir: string, demoWorkbookId: string): Promise<LoadedReplay | null> {
  if (!REPLAY_ID_PATTERN.test(demoWorkbookId)) return null;
  const jsonlPath = join(replaysDir, `${demoWorkbookId}.jsonl`);
  const metaPath = join(replaysDir, `${demoWorkbookId}.meta.json`);
  if (!existsSync(jsonlPath) || !existsSync(metaPath)) return null;
  const meta = ReplayMetaSchema.parse(JSON.parse(await readFile(metaPath, "utf8")));
  const frames: ReplayFrame[] = [];
  const lines = (await readFile(jsonlPath, "utf8")).split("\n").filter((l) => l.trim() !== "");
  for (const line of lines) {
    const raw = JSON.parse(line) as unknown;
    const framed =
      raw && typeof raw === "object" && "event" in raw
        ? (raw as { atMs?: unknown; event: unknown })
        : { atMs: undefined, event: raw };
    const event = RunSseEventSchema.parse(framed.event);
    const atMs = typeof framed.atMs === "number" && Number.isFinite(framed.atMs) ? framed.atMs : 0;
    frames.push({ atMs, event });
  }
  if (!frames.some((f) => f.event.type === "run_completed")) {
    throw new Error(`Replay ${demoWorkbookId} has no run_completed event`);
  }
  return { meta, frames };
}

/** Re-targets a recorded event to the new in-memory run id and forces the replay label. */
export function retargetEvent(event: RunSseEvent, runId: string): RunSseEvent {
  switch (event.type) {
    case "run_started":
      return { ...event, runId, isRecordedReplay: true };
    case "run_completed":
      return { ...event, runId, telemetry: { ...event.telemetry, runId } };
    case "run_error":
      return { ...event, runId };
    default:
      return event;
  }
}

/** Writes a finished live run as a replay capture (enabled with `RECORD_REPLAYS_DIR`). */
export async function recordRun(dir: string, run: RunRecord): Promise<string | null> {
  if (run.isRecordedReplay || !run.events.some((e) => e.type === "run_completed")) return null;
  await mkdir(dir, { recursive: true });
  const id = `${run.demoWorkbookId ?? run.workbookHash.slice(0, 12)}-${run.runId.slice(0, 8)}`;
  const jsonl = run.events.map((event, i) => JSON.stringify({ atMs: Math.round(run.eventAtMs[i] ?? 0), event })).join("\n") + "\n";
  const meta: ReplayMeta = {
    demoWorkbookId: run.demoWorkbookId ?? id,
    workbookFilename: run.workbookFilename,
    source: "live_capture",
    recordedAt: new Date().toISOString(),
    inputs: run.inputs,
    outputs: run.outputs,
    tolerance: run.tolerance,
    seed: run.seed,
    inspect: run.inspect,
    suite: run.suite,
    intermediateRefs: run.intermediateRefs,
  };
  await writeFile(join(dir, `${id}.jsonl`), jsonl);
  await writeFile(join(dir, `${id}.meta.json`), JSON.stringify(ReplayMetaSchema.parse(meta), null, 2) + "\n");
  return id;
}
