import type {
  CellValue,
  NexusCallTelemetry,
  RunSseEvent,
  RunSseEventOf,
  RunTelemetrySummary,
} from "@cellproof/contracts";

export type NodeSpawned = RunSseEventOf<"node_spawned">;
export type NodeEvaluated = RunSseEventOf<"node_evaluated">;
export type OracleCasesGenerated = RunSseEventOf<"oracle_cases_generated">;
export type RunCompleted = RunSseEventOf<"run_completed">;
export type RunStarted = RunSseEventOf<"run_started">;

export interface TreeNode {
  nodeId: string;
  parentNodeId: string | null;
  round: 0 | 1 | 2;
  track: "tournament" | "single_shot";
  strategy: NodeSpawned["strategy"];
  evaluation: NodeEvaluated | null;
  prunedReason: string | null;
}

export type RunPhase = "idle" | "running" | "completed" | "error";

export interface RunState {
  phase: RunPhase;
  runId: string | null;
  isRecordedReplay: boolean;
  raceVsSingleShot: boolean;
  seed: number | null;
  startedAt: string | null;
  /** Client clock (ms) when run_started / run_completed were received. */
  clientStartedAtMs: number | null;
  clientCompletedAtMs: number | null;
  oracle: OracleCasesGenerated | null;
  calls: NexusCallTelemetry[];
  cumulative: RunTelemetrySummary | null;
  nodes: Record<string, TreeNode>;
  nodeOrder: string[];
  completed: RunCompleted | null;
  error: { message: string; recoverable: boolean } | null;
  schemaWarnings: string[];
}

export const initialRunState: RunState = {
  phase: "idle",
  runId: null,
  isRecordedReplay: false,
  raceVsSingleShot: false,
  seed: null,
  startedAt: null,
  clientStartedAtMs: null,
  clientCompletedAtMs: null,
  oracle: null,
  calls: [],
  cumulative: null,
  nodes: {},
  nodeOrder: [],
  completed: null,
  error: null,
  schemaWarnings: [],
};

export type RunAction =
  | { type: "reset" }
  | { type: "connecting"; isRecordedReplay: boolean; raceVsSingleShot: boolean }
  | { type: "event"; event: RunSseEvent; schemaWarning?: string; nowMs?: number }
  | { type: "client_error"; message: string; recoverable: boolean }
  /** Re-attach to a dropped live stream: keep everything received so far, clear the error. */
  | { type: "resume" };

export function runReducer(state: RunState, action: RunAction): RunState {
  switch (action.type) {
    case "reset":
      return initialRunState;
    case "connecting":
      return {
        ...initialRunState,
        phase: "running",
        isRecordedReplay: action.isRecordedReplay,
        raceVsSingleShot: action.raceVsSingleShot,
      };
    case "client_error":
      return { ...state, phase: "error", error: { message: action.message, recoverable: action.recoverable } };
    case "resume":
      return { ...state, phase: state.completed ? "completed" : "running", error: null };
    case "event": {
      const next = applyEvent(state, action.event, action.nowMs ?? Date.now());
      return action.schemaWarning ? { ...next, schemaWarnings: [...next.schemaWarnings, action.schemaWarning] } : next;
    }
  }
}

function applyEvent(state: RunState, ev: RunSseEvent, nowMs: number): RunState {
  switch (ev.type) {
    case "run_started":
      return {
        ...state,
        phase: "running",
        runId: ev.runId,
        isRecordedReplay: ev.isRecordedReplay,
        raceVsSingleShot: ev.raceVsSingleShot,
        seed: ev.seed,
        startedAt: ev.startedAt,
        clientStartedAtMs: nowMs,
      };
    case "oracle_cases_generated":
      return { ...state, oracle: ev };
    case "nexus_telemetry":
      return { ...state, calls: [...state.calls, ev.call], cumulative: ev.cumulative };
    case "node_spawned": {
      const existing = state.nodes[ev.nodeId];
      const node: TreeNode = {
        nodeId: ev.nodeId,
        parentNodeId: ev.parentNodeId,
        round: ev.round,
        track: ev.track,
        strategy: ev.strategy,
        evaluation: existing?.evaluation ?? null,
        prunedReason: existing?.prunedReason ?? null,
      };
      return {
        ...state,
        nodes: { ...state.nodes, [ev.nodeId]: node },
        nodeOrder: existing ? state.nodeOrder : [...state.nodeOrder, ev.nodeId],
      };
    }
    case "node_evaluated": {
      const node = state.nodes[ev.nodeId] ?? placeholderNode(ev.nodeId, ev.track);
      return {
        ...state,
        nodes: { ...state.nodes, [ev.nodeId]: { ...node, evaluation: ev } },
        nodeOrder: state.nodes[ev.nodeId] ? state.nodeOrder : [...state.nodeOrder, ev.nodeId],
      };
    }
    case "node_pruned": {
      const node = state.nodes[ev.nodeId] ?? placeholderNode(ev.nodeId, "tournament");
      return {
        ...state,
        nodes: { ...state.nodes, [ev.nodeId]: { ...node, prunedReason: ev.reason } },
        nodeOrder: state.nodes[ev.nodeId] ? state.nodeOrder : [...state.nodeOrder, ev.nodeId],
      };
    }
    case "run_completed":
      return {
        ...state,
        phase: "completed",
        runId: ev.runId,
        completed: ev,
        cumulative: ev.telemetry.summary,
        calls: ev.telemetry.calls.length >= state.calls.length ? ev.telemetry.calls : state.calls,
        clientCompletedAtMs: nowMs,
      };
    case "run_error":
      return {
        ...state,
        phase: ev.recoverable && state.completed ? "completed" : "error",
        error: { message: ev.message, recoverable: ev.recoverable },
      };
  }
}

function placeholderNode(nodeId: string, track: TreeNode["track"]): TreeNode {
  return {
    nodeId,
    parentNodeId: null,
    round: 0,
    track,
    strategy: track === "single_shot" ? "single_shot_baseline" : "cell_faithful",
    evaluation: null,
    prunedReason: null,
  };
}

// ---------------------------------------------------------------------------
// HUD derivations (never fabricate: null stays null and is rendered as "N/A")
// ---------------------------------------------------------------------------

export type HudStatus = "Idle" | "Running" | "Verified" | "Unverified" | "Error";

export function hudStatus(state: RunState): HudStatus {
  if (state.phase === "completed" && state.completed) {
    return state.completed.status === "verified" ? "Verified" : "Unverified";
  }
  if (state.phase === "running") return "Running";
  if (state.phase === "error") return "Error";
  return "Idle";
}

export const HIDDEN_MODEL_LABEL = "auto (model hidden by gateway)";

export function servedModelLabel(model: string | null | undefined): string {
  if (model === null || model === undefined) return HIDDEN_MODEL_LABEL;
  const trimmed = model.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "unknown" || trimmed.toLowerCase() === "null") {
    return HIDDEN_MODEL_LABEL;
  }
  return trimmed;
}

/** Merge histogram keys that all mean "model not disclosed" into one honest label. */
export function normalizeHistogram(histogram: Record<string, number>): Array<[string, number]> {
  const merged = new Map<string, number>();
  for (const [model, count] of Object.entries(histogram)) {
    const label = servedModelLabel(model);
    merged.set(label, (merged.get(label) ?? 0) + count);
  }
  return [...merged.entries()].sort((a, b) => b[1] - a[1]);
}

export interface HudMetrics {
  totalCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Mean TTFT over calls that actually measured it; null when none did. */
  ttftMs: number | null;
  ttftSamples: number;
  /** Mean decode tok/s over calls that reported it; null when none did. */
  decodeTokPerSec: number | null;
  decodeSamples: number;
  /** Sum of reported costs; null when no call reported a cost. */
  costUsd: number | null;
  costSamples: number;
  nexusTimeMs: number;
  oracleTimeMs: number;
  histogram: Array<[string, number]>;
}

function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, b) => a + b, 0) / values.length;
}

export function computeHudMetrics(calls: NexusCallTelemetry[], cumulative: RunTelemetrySummary | null): HudMetrics {
  const ttfts = calls.map((c) => c.ttftMs).filter((v): v is number => typeof v === "number");
  const decodes = calls.map((c) => c.decodeTokPerSec).filter((v): v is number => typeof v === "number");
  const costs = calls.map((c) => c.costUsd).filter((v): v is number => typeof v === "number");

  let histogramSource: Record<string, number>;
  if (cumulative) {
    histogramSource = cumulative.servedModelsHistogram;
  } else {
    histogramSource = {};
    for (const c of calls) {
      const k = c.servedModel ?? "unknown";
      histogramSource[k] = (histogramSource[k] ?? 0) + 1;
    }
  }

  const promptTokens =
    cumulative?.totalPromptTokens ?? calls.reduce((a, c) => a + (c.promptTokens ?? 0), 0);
  const completionTokens =
    cumulative?.totalCompletionTokens ?? calls.reduce((a, c) => a + (c.completionTokens ?? 0), 0);

  return {
    totalCalls: cumulative?.totalCalls ?? calls.length,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    ttftMs: mean(ttfts),
    ttftSamples: ttfts.length,
    decodeTokPerSec: mean(decodes),
    decodeSamples: decodes.length,
    costUsd: costs.length > 0 ? costs.reduce((a, b) => a + b, 0) : null,
    costSamples: costs.length,
    nexusTimeMs: cumulative?.totalNexusLatencyMs ?? calls.reduce((a, c) => a + c.latencyMs, 0),
    oracleTimeMs: cumulative?.totalOracleLatencyMs ?? 0,
    histogram: normalizeHistogram(histogramSource),
  };
}

// ---------------------------------------------------------------------------
// Tree helpers
// ---------------------------------------------------------------------------

export function trainDivergentCases(ev: NodeEvaluated): number {
  return Math.max(0, ev.trainTotalCases - ev.trainPassedCases);
}

export function heldOutDivergentCases(ev: NodeEvaluated): number {
  return Math.max(0, ev.heldOutTotalCases - ev.heldOutPassedCases);
}

/** Telemetry calls that the engine linked to this node via `callId` (exact match or `nodeId:` prefix). */
export function callsForNode(calls: NexusCallTelemetry[], nodeId: string): NexusCallTelemetry[] {
  return calls.filter((c) => c.callId === nodeId || c.callId.startsWith(`${nodeId}:`) || c.callId.startsWith(`${nodeId}/`));
}

/** LibreOffice intermediates to use for lineage: live ones win once Compare Live has run. */
export function pickIntermediates(
  baseline: Record<string, CellValue> | null | undefined,
  live: Record<string, CellValue> | null | undefined,
): { values: Record<string, CellValue> | null; source: "baseline" | "live" } {
  if (live) return { values: live, source: "live" };
  return { values: baseline ?? null, source: "baseline" };
}
