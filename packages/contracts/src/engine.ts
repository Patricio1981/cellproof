/**
 * Section 4 — `nexus-swarm-engine` REST + SSE contract (specs/02_CONTRACTS.md §4).
 */
import { z } from "zod";
import {
  CellValueSchema,
  InputFieldSpecSchema,
  OutputFieldSpecSchema,
  ToleranceConfigSchema,
} from "./primitives.js";
import {
  CasesByCategorySchema,
  CellValueMapSchema,
  OracleEngineSchema,
  TestCaseCategorySchema,
  WorkbookHashSchema,
} from "./oracle.js";
import {
  CandidateArtifactSchema,
  CandidateStrategySchema,
  TraceMapSchema,
  VerificationCertificateSchema,
  VerificationStatusSchema,
} from "./candidate.js";
import {
  NexusCallTelemetrySchema,
  RunTelemetryLogSchema,
  RunTelemetrySummarySchema,
} from "./telemetry.js";

export const API_ROUTES = Object.freeze({
  inspectWorkbook: "/api/workbooks/inspect",
  startRun: "/api/runs",
  runEvents: "/api/runs/:runId/events",
  verifyLive: "/api/runs/:runId/verify-live",
  exportRun: "/api/runs/:runId/export",
  benchmarks: "/api/benchmarks",
  replay: "/api/replays/:demoWorkbookId",
} as const);

/** Optional BYOK header; when absent the server rate limit applies. */
export const BYOK_HEADER = "X-Fireworks-Api-Key";

const isoDateTime = z.iso.datetime({ offset: true, local: true });
const nonNegInt = z.number().int().nonnegative();

// 1. POST /api/workbooks/inspect (JSON variant; multipart/form-data with `file` is also accepted)
export const InspectWorkbookRequestSchema = z.object({
  demoWorkbookId: z.string().min(1),
});
export type InspectWorkbookRequest = z.infer<typeof InspectWorkbookRequestSchema>;

// 2. POST /api/runs
export const StartRunRequestSchema = z.object({
  workbookHash: WorkbookHashSchema,
  inputs: z.array(InputFieldSpecSchema),
  outputs: z.array(OutputFieldSpecSchema),
  tolerance: ToleranceConfigSchema,
  raceVsSingleShot: z.boolean(),
});
export type StartRunRequest = z.infer<typeof StartRunRequestSchema>;

/** `202 Accepted` body. */
export const StartRunResponseSchema = z.object({
  runId: z.string().min(1),
  streamUrl: z.string().min(1),
});
export type StartRunResponse = z.infer<typeof StartRunResponseSchema>;

// 4. POST /api/runs/:runId/verify-live
export const VerifyLiveRequestSchema = z.object({
  inputs: z.record(z.string(), CellValueSchema),
});
export type VerifyLiveRequest = z.infer<typeof VerifyLiveRequestSchema>;

export const OutputDiffSchema = z.object({
  outputId: z.string(),
  expected: CellValueSchema,
  actual: CellValueSchema,
});
export type OutputDiff = z.infer<typeof OutputDiffSchema>;

export const VerifyLiveResponseSchema = z.object({
  candidateOutputs: z.record(z.string(), CellValueSchema),
  candidateTrace: TraceMapSchema, // secondary debug data only
  oracleOutputs: z.record(z.string(), CellValueSchema),
  oracleIntermediates: CellValueMapSchema, // deterministic upstream cell values from LibreOffice
  oracleVersion: z.string(),
  oracleEngineUsed: OracleEngineSchema,
  oracleLatencyMs: z.number().nonnegative(),
  allMatch: z.boolean(),
  diffs: z.array(OutputDiffSchema),
});
export type VerifyLiveResponse = z.infer<typeof VerifyLiveResponseSchema>;

// SSE events (GET /api/runs/:runId/events and GET /api/replays/:demoWorkbookId)
export const DivergenceExampleSchema = z.object({
  caseId: z.string(),
  category: TestCaseCategorySchema,
  inputs: z.record(z.string(), CellValueSchema),
  outputId: z.string(),
  expectedExcel: CellValueSchema,
  actualCandidate: CellValueSchema,
  runtimeError: z.string().optional(),
});
export type DivergenceExample = z.infer<typeof DivergenceExampleSchema>;

export const RunTrackSchema = z.enum(["tournament", "single_shot"]);
export type RunTrack = z.infer<typeof RunTrackSchema>;

export const TournamentRoundSchema = z.union([z.literal(0), z.literal(1), z.literal(2)]);
export type TournamentRound = z.infer<typeof TournamentRoundSchema>;

/** `overfit_held_out` is terminal and excluded from top-2 repair selection. */
export const NodeEvaluationStatusSchema = z.enum([
  "verified",
  "failed",
  "overfit_held_out",
  "sandbox_error",
]);
export type NodeEvaluationStatus = z.infer<typeof NodeEvaluationStatusSchema>;

export const RunStartedEventSchema = z.object({
  type: z.literal("run_started"),
  runId: z.string(),
  workbookHash: WorkbookHashSchema,
  raceVsSingleShot: z.boolean(),
  isRecordedReplay: z.boolean(), // true ONLY when replaying a recorded live capture
  seed: z.number().int(),
  startedAt: isoDateTime,
});

export const OracleCasesGeneratedEventSchema = z.object({
  type: z.literal("oracle_cases_generated"),
  totalCases: nonNegInt,
  trainCases: nonNegInt,
  heldOutCases: nonNegInt,
  casesByCategory: CasesByCategorySchema,
  oracleVersion: z.string(),
  oracleEngineUsed: OracleEngineSchema,
  oracleLatencyMs: z.number().nonnegative(),
  baselineIntermediates: CellValueMapSchema, // LibreOffice upstream values for defaultInputs
});

export const NexusTelemetryEventSchema = z.object({
  type: z.literal("nexus_telemetry"),
  call: NexusCallTelemetrySchema,
  cumulative: RunTelemetrySummarySchema,
});

export const NodeSpawnedEventSchema = z.object({
  type: z.literal("node_spawned"),
  nodeId: z.string(),
  parentNodeId: z.string().nullable(),
  round: TournamentRoundSchema,
  track: RunTrackSchema,
  strategy: z.union([CandidateStrategySchema, z.literal("single_shot_baseline")]),
});

export const NodeEvaluatedEventSchema = z.object({
  type: z.literal("node_evaluated"),
  nodeId: z.string(),
  track: RunTrackSchema,
  passedCases: nonNegInt,
  totalCases: nonNegInt,
  trainPassedCases: nonNegInt,
  trainTotalCases: nonNegInt,
  heldOutPassedCases: nonNegInt,
  heldOutTotalCases: nonNegInt,
  divergencesCount: nonNegInt,
  runtimeErrorsCount: nonNegInt,
  sandboxLatencyMs: z.number().nonnegative(),
  /** 1-line summary for the tree chip, e.g. "ROUND(-2.5,0) · LibreOffice -3 · candidate -2". */
  headlineCounterexample: z.string().optional(),
  /** STRICTLY sampled from the train set ONLY; never leaks held-out cases. */
  sampleDivergences: z.array(DivergenceExampleSchema),
  status: NodeEvaluationStatusSchema,
});

export const NodePrunedEventSchema = z.object({
  type: z.literal("node_pruned"),
  nodeId: z.string(),
  reason: z.string(),
});

export const SingleShotResultSchema = z.object({
  nodeId: z.string(),
  passedCases: nonNegInt,
  totalCases: nonNegInt,
  divergencesCount: nonNegInt,
  latencyMs: z.number().nonnegative(),
  servedModel: z.string().nullable(),
});
export type SingleShotResult = z.infer<typeof SingleShotResultSchema>;

export const RunCompletedEventSchema = z.object({
  type: z.literal("run_completed"),
  runId: z.string(),
  status: VerificationStatusSchema,
  winningNodeId: z.string().nullable(),
  bestCandidateNodeId: z.string().nullable(),
  artifact: CandidateArtifactSchema.nullable(),
  certificate: VerificationCertificateSchema,
  singleShotResult: SingleShotResultSchema.optional(),
  telemetry: RunTelemetryLogSchema,
});

export const RunErrorEventSchema = z.object({
  type: z.literal("run_error"),
  runId: z.string(),
  message: z.string(),
  recoverable: z.boolean(),
});

export const RunSseEventSchema = z.discriminatedUnion("type", [
  RunStartedEventSchema,
  OracleCasesGeneratedEventSchema,
  NexusTelemetryEventSchema,
  NodeSpawnedEventSchema,
  NodeEvaluatedEventSchema,
  NodePrunedEventSchema,
  RunCompletedEventSchema,
  RunErrorEventSchema,
]);
export type RunSseEvent = z.infer<typeof RunSseEventSchema>;
export type RunSseEventType = RunSseEvent["type"];
export type RunSseEventOf<T extends RunSseEventType> = Extract<RunSseEvent, { type: T }>;
