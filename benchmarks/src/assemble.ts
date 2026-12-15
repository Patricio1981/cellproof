/**
 * Turn one captured SSE run into a `BenchmarkWorkbookResult`.
 *
 * Honesty rules enforced here (specs/02_CONTRACTS.md §5, GEMINI.md #8):
 *  - every number is measured from a real event; missing values stay null/zero
 *    and are explained in `failureNotes` rather than estimated;
 *  - `tournament.verified` requires a real certificate with 0 train AND 0
 *    held-out divergences, at least one held-out case, and no `#NAME?` baseline;
 *  - single-shot and tournament telemetry are separated by call role;
 *  - a run that failed still produces a result with the failure recorded.
 */
import type {
  BenchmarkWorkbookResult,
  CellRef,
  InspectResponse,
  NexusCallTelemetry,
  RunSseEvent,
  RunSseEventOf,
} from "@cellproof/contracts";
import type { ManifestEntry } from "./manifest.js";

export interface CapturedEvent {
  event: RunSseEvent;
  receivedAt: number;
}

export interface CapturedRun {
  /** Wall-clock time (ms) immediately before `POST /api/runs`. */
  startedAt: number;
  events: CapturedEvent[];
  contractDrift: string[];
  streamError?: string;
}

export function createCapturedRun(startedAt: number): CapturedRun {
  return { startedAt, events: [], contractDrift: [] };
}

export function recordRunEvent(capture: CapturedRun, event: RunSseEvent, receivedAt = Date.now()): void {
  capture.events.push({ event, receivedAt });
}

function eventsOf<T extends RunSseEvent["type"]>(
  capture: CapturedRun,
  type: T,
): Array<{ event: RunSseEventOf<T>; receivedAt: number }> {
  return capture.events.filter(
    (entry): entry is { event: RunSseEventOf<T>; receivedAt: number } => entry.event.type === type,
  );
}

function last<T>(items: T[]): T | undefined {
  return items.length === 0 ? undefined : items[items.length - 1];
}

function clampMs(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function collectCalls(capture: CapturedRun): NexusCallTelemetry[] {
  const completed = last(eventsOf(capture, "run_completed"));
  if (completed) return completed.event.telemetry.calls;
  const byId = new Map<string, NexusCallTelemetry>();
  for (const { event } of eventsOf(capture, "nexus_telemetry")) byId.set(event.call.callId, event.call);
  return [...byId.values()];
}

function isTournamentCall(call: NexusCallTelemetry): boolean {
  return call.role !== "single_shot";
}

function sumTokens(calls: NexusCallTelemetry[]): number | null {
  if (calls.length === 0) return null;
  let total = 0;
  for (const call of calls) {
    if (call.promptTokens === null || call.completionTokens === null) return null;
    total += call.promptTokens + call.completionTokens;
  }
  return total;
}

function servedModelsHistogram(calls: NexusCallTelemetry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const call of calls) {
    const key = call.servedModel ?? "unknown";
    counts[key] = (counts[key] ?? 0) + 1;
  }
  const sorted: Record<string, number> = {};
  for (const key of Object.keys(counts).sort()) sorted[key] = counts[key] ?? 0;
  return sorted;
}

function baselineNameErrors(capture: CapturedRun): CellRef[] {
  const generated = last(eventsOf(capture, "oracle_cases_generated"));
  if (!generated) return [];
  return Object.entries(generated.event.baselineIntermediates)
    .filter(([, value]) => value.kind === "error" && value.code === "#NAME?")
    .map(([ref]) => ref as CellRef);
}

export interface AssembleParams {
  entry: ManifestEntry;
  inspect: InspectResponse;
  capture: CapturedRun;
  /** Notes from field resolution (synthesized specs, ref drift). */
  fieldNotes?: string[];
  /** Set when the file on disk no longer matches the manifest SHA-256. */
  hashMismatch?: string;
}

export function assembleWorkbookResult({
  entry,
  inspect,
  capture,
  fieldNotes = [],
  hashMismatch,
}: AssembleParams): BenchmarkWorkbookResult {
  const notes: string[] = [...fieldNotes, ...capture.contractDrift];
  if (capture.streamError) notes.push(`event stream error: ${capture.streamError}`);
  if (hashMismatch) notes.push(hashMismatch);

  const oracleCases = last(eventsOf(capture, "oracle_cases_generated"));
  const completed = last(eventsOf(capture, "run_completed"));
  const completedAt = completed?.receivedAt;

  for (const { event } of eventsOf(capture, "run_error")) {
    notes.push(`run_error: ${event.message}${event.recoverable ? "" : " (unrecoverable)"}`);
  }
  if (!oracleCases) {
    notes.push("oracle_cases_generated event is missing; oracle case counts and latency are unavailable");
  }
  if (!completed) {
    notes.push("run_completed event is missing; the run did not finish and no verification is claimed");
  }

  const calls = collectCalls(capture);
  const tournamentCalls = calls.filter(isTournamentCall);
  const singleShotCalls = calls.filter((call) => !isTournamentCall(call));

  const evaluations = eventsOf(capture, "node_evaluated");
  const tournamentEvaluations = evaluations.filter(({ event }) => event.track === "tournament");
  const singleShotEvaluation = last(evaluations.filter(({ event }) => event.track === "single_shot"));

  const byNode = new Map<string, { event: RunSseEventOf<"node_evaluated">; receivedAt: number }>();
  for (const evaluation of tournamentEvaluations) byNode.set(evaluation.event.nodeId, evaluation);
  const preferredNodeId = completed?.event.winningNodeId ?? completed?.event.bestCandidateNodeId ?? null;
  const bestEvaluation =
    (preferredNodeId ? byNode.get(preferredNodeId) : undefined) ??
    [...tournamentEvaluations].sort(
      (a, b) => b.event.passedCases - a.event.passedCases || a.receivedAt - b.receivedAt,
    )[0];

  const spawned = eventsOf(capture, "node_spawned").filter(({ event }) => event.track === "tournament");
  const certificate = completed?.event.certificate;
  const nameErrors = baselineNameErrors(capture);

  const tournamentVerified = Boolean(
    completed &&
      completed.event.status === "verified" &&
      completed.event.artifact &&
      certificate &&
      certificate.trainDivergences === 0 &&
      certificate.heldOutDivergences === 0 &&
      certificate.heldOutCases > 0 &&
      nameErrors.length === 0 &&
      (!bestEvaluation || bestEvaluation.event.status === "verified"),
  );

  if (completed?.event.status === "verified") {
    if (!certificate) notes.push("engine reported verified without a verification certificate; verified is recorded as false");
    if (certificate && (certificate.trainDivergences !== 0 || certificate.heldOutDivergences !== 0)) {
      notes.push("contract violation: engine reported verified with nonzero train/held-out divergences; verified is recorded as false");
    }
    if (certificate && certificate.heldOutCases === 0) {
      notes.push("contract violation: engine reported verified with zero held-out cases; verified is recorded as false");
    }
    if (bestEvaluation && bestEvaluation.event.status !== "verified") {
      notes.push(
        `contract violation: winning node ${bestEvaluation.event.nodeId} has status ${bestEvaluation.event.status}; verified is recorded as false`,
      );
    }
  }
  if (nameErrors.length > 0) {
    notes.push(
      `baseline #NAME? guard: ${nameErrors.length} intermediate cell(s) returned #NAME? at baseline; verified is recorded as false (a #NAME? baseline never counts as a match)`,
    );
  }
  if (completed && !completed.event.singleShotResult) {
    notes.push(
      "raceVsSingleShot was requested but run_completed.singleShotResult is missing; single-shot metrics are recorded as zero, not measured",
    );
  }
  if (tournamentCalls.length === 0) {
    notes.push("no tournament Nexus telemetry calls were recorded; Nexus latency/tokens are zero, not measured");
  }

  const singleShotResult = completed?.event.singleShotResult;
  const singleShotVerified = Boolean(
    singleShotResult &&
      singleShotResult.totalCases > 0 &&
      singleShotResult.divergencesCount === 0 &&
      singleShotResult.passedCases === singleShotResult.totalCases,
  );

  const singleShotTime = singleShotEvaluation
    ? singleShotEvaluation.receivedAt - capture.startedAt
    : completedAt
      ? completedAt - capture.startedAt
      : 0;
  const tournamentTime = bestEvaluation
    ? bestEvaluation.receivedAt - capture.startedAt
    : completedAt
      ? completedAt - capture.startedAt
      : 0;

  const casesExecuted = certificate?.casesExecuted ?? oracleCases?.event.totalCases ?? 0;
  if (casesExecuted === 0) notes.push("no oracle cases were executed");

  const result: BenchmarkWorkbookResult = {
    workbookId: entry.id,
    filename: entry.filename,
    domain: entry.domain,
    license: entry.license,
    origin: entry.origin,
    casesExecuted,
    formulaCoverage: {
      whitelistedCount: inspect.formulaAudit.whitelistedFunctions.length,
      bestEffortCount: inspect.formulaAudit.bestEffortFunctions.length,
      volatileCount: inspect.formulaAudit.volatileFunctions.length,
    },
    singleShot: {
      verified: singleShotVerified,
      passedCases: singleShotResult?.passedCases ?? singleShotEvaluation?.event.passedCases ?? 0,
      residualDivergences:
        singleShotResult?.divergencesCount ?? singleShotEvaluation?.event.divergencesCount ?? 0,
      timeToFinishMs: clampMs(singleShotTime),
      totalTokens: sumTokens(singleShotCalls),
      turns: singleShotCalls.length,
      servedModelsHistogram: servedModelsHistogram(singleShotCalls),
    },
    tournament: {
      verified: tournamentVerified,
      passedCases: bestEvaluation?.event.passedCases ?? (tournamentVerified ? casesExecuted : 0),
      residualDivergences: certificate?.divergencesCount ?? bestEvaluation?.event.divergencesCount ?? 0,
      timeToVerifiedMs: clampMs(tournamentTime),
      oracleLatencyMs: oracleCases?.event.oracleLatencyMs ?? 0,
      nexusLatencyMs: tournamentCalls.reduce((sum, call) => sum + call.latencyMs, 0),
      totalTokens: sumTokens(tournamentCalls),
      turns: tournamentCalls.length,
      candidatesSpawned: spawned.length,
      candidatesRepaired: spawned.filter(({ event }) => event.round > 0).length,
      servedModelsHistogram: servedModelsHistogram(tournamentCalls),
    },
    ...(notes.length > 0 ? { failureNotes: notes.join(" | ") } : {}),
  };

  // Keep the compiler honest: never allow a "verified" claim without evidence.
  if (result.tournament.verified && !tournamentVerified) result.tournament.verified = false;
  return result;
}

export function failedWorkbookResult(
  entry: ManifestEntry,
  message: string,
  inspect?: InspectResponse,
): BenchmarkWorkbookResult {
  return {
    workbookId: entry.id,
    filename: entry.filename,
    domain: entry.domain,
    license: entry.license,
    origin: entry.origin,
    casesExecuted: 0,
    formulaCoverage: {
      whitelistedCount: inspect?.formulaAudit.whitelistedFunctions.length ?? 0,
      bestEffortCount: inspect?.formulaAudit.bestEffortFunctions.length ?? 0,
      volatileCount: inspect?.formulaAudit.volatileFunctions.length ?? 0,
    },
    singleShot: {
      verified: false,
      passedCases: 0,
      residualDivergences: 0,
      timeToFinishMs: 0,
      totalTokens: null,
      turns: 0,
      servedModelsHistogram: {},
    },
    tournament: {
      verified: false,
      passedCases: 0,
      residualDivergences: 0,
      timeToVerifiedMs: 0,
      oracleLatencyMs: 0,
      nexusLatencyMs: 0,
      totalTokens: null,
      turns: 0,
      candidatesSpawned: 0,
      candidatesRepaired: 0,
      servedModelsHistogram: {},
    },
    failureNotes: message,
  };
}
