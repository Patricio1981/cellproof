/**
 * Section 5 — Real telemetry schema and paired metrics (specs/02_CONTRACTS.md §5).
 *
 * Honesty rule: when Fireworks Nexus does not return a field (e.g. `costUsd` or the
 * served model name), it MUST be `null` (and `rawModelFieldPresent: false`).
 * Never invent, estimate or hardcode values.
 */
import { z } from "zod";

const nullableCount = z.number().int().nonnegative().nullable();
const nullableRate = z.number().nonnegative().nullable();
const histogram = z.record(z.string(), z.number().int().nonnegative());

export const NexusCallRoleSchema = z.enum([
  "semantic_naming",
  "candidate_gen",
  "fuzz_gen",
  "repair",
  "single_shot",
]);
export type NexusCallRole = z.infer<typeof NexusCallRoleSchema>;

export const NexusCallTelemetrySchema = z
  .object({
    callId: z.string().min(1),
    role: NexusCallRoleSchema,
    requestedModel: z.literal("auto"),
    servedModel: z.string().nullable(),
    promptTokens: nullableCount,
    completionTokens: nullableCount,
    /**
     * Measured on the first non-empty SSE delta (`delta.content` OR
     * `delta.reasoning_content`) when `streamUsed` is true; `null` on non-stream calls.
     */
    ttftMs: z.number().nonnegative().nullable(),
    latencyMs: z.number().nonnegative(),
    /** completionTokens / ((latencyMs - ttftMs) / 1000) when ttftMs !== null && (latencyMs - ttftMs) > 50. */
    decodeTokPerSec: nullableRate,
    /** End-to-end completionTokens / (latencyMs / 1000) when both are present. */
    measuredTokPerSec: nullableRate,
    costUsd: z.number().nonnegative().nullable(),
    rawModelFieldPresent: z.boolean(),
    streamUsed: z.boolean(),
  })
  .superRefine((call, ctx) => {
    if (!call.streamUsed && call.ttftMs !== null) {
      ctx.addIssue({ code: "custom", path: ["ttftMs"], message: "ttftMs must be null on non-stream calls" });
    }
    if (!call.rawModelFieldPresent && call.servedModel !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["servedModel"],
        message: "servedModel must be null when the raw model field is absent",
      });
    }
  });
export type NexusCallTelemetry = z.infer<typeof NexusCallTelemetrySchema>;

export const RunTelemetrySummarySchema = z.object({
  totalCalls: z.number().int().nonnegative(),
  totalPromptTokens: z.number().int().nonnegative(),
  totalCompletionTokens: z.number().int().nonnegative(),
  totalNexusLatencyMs: z.number().nonnegative(),
  totalOracleLatencyMs: z.number().nonnegative(),
  servedModelsHistogram: histogram,
});
export type RunTelemetrySummary = z.infer<typeof RunTelemetrySummarySchema>;

export const RunTelemetryLogSchema = z.object({
  runId: z.string().min(1),
  calls: z.array(NexusCallTelemetrySchema),
  summary: RunTelemetrySummarySchema,
});
export type RunTelemetryLog = z.infer<typeof RunTelemetryLogSchema>;

export const WorkbookOriginSchema = z.enum(["external_third_party", "authored_in_buildathon"]);
export type WorkbookOrigin = z.infer<typeof WorkbookOriginSchema>;

export const BenchmarkWorkbookResultSchema = z.object({
  workbookId: z.string().min(1),
  filename: z.string(),
  domain: z.string(),
  license: z.string(),
  origin: WorkbookOriginSchema,
  casesExecuted: z.number().int().nonnegative(),
  formulaCoverage: z.object({
    whitelistedCount: z.number().int().nonnegative(),
    bestEffortCount: z.number().int().nonnegative(),
    volatileCount: z.number().int().nonnegative(),
  }),
  singleShot: z.object({
    verified: z.boolean(),
    passedCases: z.number().int().nonnegative(),
    residualDivergences: z.number().int().nonnegative(),
    timeToFinishMs: z.number().nonnegative(),
    totalTokens: nullableCount,
    turns: z.number().int().nonnegative(),
    servedModelsHistogram: histogram,
  }),
  tournament: z.object({
    verified: z.boolean(),
    passedCases: z.number().int().nonnegative(),
    residualDivergences: z.number().int().nonnegative(),
    timeToVerifiedMs: z.number().nonnegative(),
    oracleLatencyMs: z.number().nonnegative(),
    nexusLatencyMs: z.number().nonnegative(),
    totalTokens: nullableCount,
    turns: z.number().int().nonnegative(),
    candidatesSpawned: z.number().int().nonnegative(),
    candidatesRepaired: z.number().int().nonnegative(),
    servedModelsHistogram: histogram,
  }),
  failureNotes: z.string().optional(),
});
export type BenchmarkWorkbookResult = z.infer<typeof BenchmarkWorkbookResultSchema>;

export const BenchmarkReportSchema = z.object({
  generatedAt: z.iso.datetime({ offset: true, local: true }),
  nexusEndpoint: z.string(),
  results: z.array(BenchmarkWorkbookResultSchema),
});
export type BenchmarkReport = z.infer<typeof BenchmarkReportSchema>;

/**
 * Deterministic decode throughput (tokens/second after the first token).
 * Returns `null` when `completionTokens === null`, `ttftMs === null`, or
 * `latencyMs - ttftMs <= 50` (window too short to be meaningful), or on non-finite input.
 */
export function computeDecodeTokPerSec(
  completionTokens: number | null,
  latencyMs: number,
  ttftMs: number | null,
): number | null {
  if (completionTokens === null || ttftMs === null) return null;
  if (!Number.isFinite(completionTokens) || !Number.isFinite(latencyMs) || !Number.isFinite(ttftMs)) {
    return null;
  }
  const decodeWindowMs = latencyMs - ttftMs;
  if (decodeWindowMs <= 50) return null;
  return completionTokens / (decodeWindowMs / 1000);
}

/**
 * End-to-end throughput: completionTokens / (latencyMs / 1000).
 * Returns `null` when `completionTokens === null`, `latencyMs <= 0`, or on non-finite input.
 */
export function computeMeasuredTokPerSec(
  completionTokens: number | null,
  latencyMs: number,
): number | null {
  if (completionTokens === null) return null;
  if (!Number.isFinite(completionTokens) || !Number.isFinite(latencyMs) || latencyMs <= 0) return null;
  return completionTokens / (latencyMs / 1000);
}

/** Minimal shape of an OpenAI-compatible streaming `choices[].delta`. */
export interface StreamDeltaLike {
  content?: string | null;
  reasoning_content?: string | null;
}

/**
 * TTFT rule: the first token is the first SSE delta whose `content` OR
 * `reasoning_content` is a non-empty string.
 */
export function isFirstTokenDelta(delta: StreamDeltaLike | null | undefined): boolean {
  if (!delta) return false;
  const hasContent = typeof delta.content === "string" && delta.content.length > 0;
  const hasReasoning = typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0;
  return hasContent || hasReasoning;
}
