/**
 * In-memory run registry + SSE pub/sub. Every event is validated with `RunSseEventSchema`
 * before it is stored or streamed (Fly keeps one always-on machine so runs survive judging).
 */
import {
  RunSseEventSchema,
  type CandidateArtifact,
  type CellRef,
  type CellValue,
  type InputFieldSpec,
  type InspectResponse,
  type OutputFieldSpec,
  type RunSseEvent,
  type ToleranceConfig,
  type VerificationCertificate,
} from "@cellproof/contracts";
import type { SuiteCase } from "./evaluator.js";

export interface RunRecord {
  runId: string;
  createdAt: string;
  isRecordedReplay: boolean;
  demoWorkbookId: string | null;
  workbookHash: string;
  workbookFilename: string;
  inputs: InputFieldSpec[];
  outputs: OutputFieldSpec[];
  tolerance: ToleranceConfig;
  seed: number;
  inspect: InspectResponse | null;
  events: RunSseEvent[];
  /** Milliseconds since run creation at which each event was emitted (for replay capture). */
  eventAtMs: number[];
  done: boolean;
  artifact: CandidateArtifact | null;
  certificate: VerificationCertificate | null;
  /** Oracle-evaluated suite (train + held-out) used for the exported Vitest suite. */
  suite: SuiteCase[];
  intermediateRefs: CellRef[];
  baselineIntermediates: Record<CellRef, CellValue>;
  unsupportedOutputIds: string[];
}

type Listener = (event: RunSseEvent) => void;

export class RunStore {
  private readonly runs = new Map<string, RunRecord>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly completionHooks: Array<(run: RunRecord) => void> = [];

  constructor(private readonly maxRuns = 500) {}

  onRunFinished(hook: (run: RunRecord) => void): void {
    this.completionHooks.push(hook);
  }

  private readonly createdAtMs = new Map<string, number>();

  create(record: Omit<RunRecord, "events" | "eventAtMs" | "done">): RunRecord {
    const run: RunRecord = { ...record, events: [], eventAtMs: [], done: false };
    this.createdAtMs.set(run.runId, Date.now());
    this.runs.set(run.runId, run);
    // Evict the oldest finished runs beyond the cap.
    if (this.runs.size > this.maxRuns) {
      for (const [id, r] of this.runs) {
        if (this.runs.size <= this.maxRuns) break;
        if (r.done) {
          this.runs.delete(id);
          this.listeners.delete(id);
          this.createdAtMs.delete(id);
        }
      }
    }
    return run;
  }

  get(runId: string): RunRecord | undefined {
    return this.runs.get(runId);
  }

  /** Validates and appends an event. Invalid events are replaced by a `run_error`. */
  emit(runId: string, event: RunSseEvent): RunSseEvent {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`Unknown run ${runId}`);
    if (run.done) return event;
    const parsed = RunSseEventSchema.safeParse(event);
    const final: RunSseEvent = parsed.success
      ? parsed.data
      : {
          type: "run_error",
          runId,
          message: `Internal error: invalid ${event.type} event (${parsed.error.issues
            .slice(0, 2)
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ")})`,
          recoverable: false,
        };
    run.events.push(final);
    run.eventAtMs.push(Date.now() - (this.createdAtMs.get(runId) ?? Date.now()));
    if (final.type === "run_completed") {
      run.artifact = final.artifact;
      run.certificate = final.certificate;
    }
    if (final.type === "run_completed" || final.type === "run_error") run.done = true;
    for (const l of this.listeners.get(runId) ?? []) {
      try {
        l(final);
      } catch {
        /* a broken subscriber must not break the run */
      }
    }
    if (run.done) {
      for (const hook of this.completionHooks) {
        try {
          hook(run);
        } catch {
          /* ignore */
        }
      }
    }
    return final;
  }

  /** Subscribes to future events; returns an unsubscribe function. */
  subscribe(runId: string, listener: Listener): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(listener);
    return () => set!.delete(listener);
  }
}

export interface StoredWorkbook {
  workbookHash: string;
  filename: string;
  bytes: Uint8Array | null;
  inspect: InspectResponse | null;
  demoWorkbookId: string | null;
}

/** Workbooks seen via `/api/workbooks/inspect`, keyed by SHA-256 hash. */
export class WorkbookStore {
  private readonly byHash = new Map<string, StoredWorkbook>();
  constructor(private readonly maxEntries = 200) {}

  put(entry: StoredWorkbook): void {
    this.byHash.delete(entry.workbookHash.toLowerCase());
    this.byHash.set(entry.workbookHash.toLowerCase(), entry);
    while (this.byHash.size > this.maxEntries) {
      const oldest = this.byHash.keys().next().value;
      if (oldest === undefined) break;
      this.byHash.delete(oldest);
    }
  }

  get(hash: string): StoredWorkbook | undefined {
    return this.byHash.get(hash.toLowerCase());
  }
}
