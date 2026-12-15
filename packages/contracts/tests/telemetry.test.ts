import { describe, expect, it } from "vitest";
import {
  BenchmarkReportSchema,
  NexusCallTelemetrySchema,
  RunTelemetryLogSchema,
  RunTelemetrySummarySchema,
  computeDecodeTokPerSec,
  computeMeasuredTokPerSec,
  isFirstTokenDelta,
  type BenchmarkReport,
} from "../src/index.js";
import { streamCall, summary, telemetryLog } from "./fixtures.js";

describe("computeDecodeTokPerSec", () => {
  it("computes completionTokens / ((latencyMs - ttftMs) / 1000)", () => {
    expect(computeDecodeTokPerSec(800, 4350, 350)).toBe(200);
    expect(computeDecodeTokPerSec(0, 1000, 100)).toBe(0);
  });

  it("returns null when completionTokens is null", () => {
    expect(computeDecodeTokPerSec(null, 4350, 350)).toBeNull();
  });

  it("returns null when ttftMs is null (non-stream call)", () => {
    expect(computeDecodeTokPerSec(800, 4350, null)).toBeNull();
  });

  it("returns null when the decode window is <= 50 ms", () => {
    expect(computeDecodeTokPerSec(100, 400, 350)).toBeNull(); // exactly 50
    expect(computeDecodeTokPerSec(100, 360, 350)).toBeNull();
    expect(computeDecodeTokPerSec(100, 300, 350)).toBeNull(); // negative window
    expect(computeDecodeTokPerSec(100, 401, 350)).toBeCloseTo(100 / 0.051, 9);
  });

  it("returns null on non-finite inputs instead of NaN/Infinity", () => {
    expect(computeDecodeTokPerSec(Number.NaN, 1000, 100)).toBeNull();
    expect(computeDecodeTokPerSec(100, Number.POSITIVE_INFINITY, 100)).toBeNull();
    expect(computeDecodeTokPerSec(100, 1000, Number.NaN)).toBeNull();
  });

  it("is deterministic", () => {
    const a = computeDecodeTokPerSec(1234, 9876, 543);
    const b = computeDecodeTokPerSec(1234, 9876, 543);
    expect(a).toBe(b);
  });
});

describe("computeMeasuredTokPerSec", () => {
  it("computes end-to-end throughput", () => {
    expect(computeMeasuredTokPerSec(800, 4000)).toBe(200);
  });

  it("returns null when tokens are missing or latency is not positive", () => {
    expect(computeMeasuredTokPerSec(null, 4000)).toBeNull();
    expect(computeMeasuredTokPerSec(800, 0)).toBeNull();
    expect(computeMeasuredTokPerSec(800, -5)).toBeNull();
    expect(computeMeasuredTokPerSec(800, Number.NaN)).toBeNull();
  });
});

describe("isFirstTokenDelta (TTFT rule)", () => {
  it("accepts the first non-empty content delta", () => {
    expect(isFirstTokenDelta({ content: "H" })).toBe(true);
  });

  it("accepts the first non-empty reasoning_content delta", () => {
    expect(isFirstTokenDelta({ reasoning_content: "Let me think" })).toBe(true);
    expect(isFirstTokenDelta({ content: "", reasoning_content: "x" })).toBe(true);
  });

  it("ignores role-only, empty or null deltas", () => {
    expect(isFirstTokenDelta({})).toBe(false);
    expect(isFirstTokenDelta({ content: "" })).toBe(false);
    expect(isFirstTokenDelta({ content: null, reasoning_content: null })).toBe(false);
    expect(isFirstTokenDelta(null)).toBe(false);
    expect(isFirstTokenDelta(undefined)).toBe(false);
  });
});

describe("NexusCallTelemetrySchema", () => {
  it("accepts a streaming call with measured TTFT", () => {
    expect(NexusCallTelemetrySchema.parse(streamCall)).toEqual(streamCall);
  });

  it("accepts a non-stream call with honest nulls", () => {
    const call = {
      ...streamCall,
      callId: "call-2",
      role: "single_shot" as const,
      servedModel: null,
      promptTokens: null,
      completionTokens: null,
      ttftMs: null,
      decodeTokPerSec: null,
      measuredTokPerSec: null,
      costUsd: null,
      rawModelFieldPresent: false,
      streamUsed: false,
    };
    expect(NexusCallTelemetrySchema.safeParse(call).success).toBe(true);
  });

  it('requires requestedModel to be exactly "auto"', () => {
    expect(NexusCallTelemetrySchema.safeParse({ ...streamCall, requestedModel: "gpt-x" }).success).toBe(false);
  });

  it("rejects a ttftMs on non-stream calls", () => {
    expect(NexusCallTelemetrySchema.safeParse({ ...streamCall, streamUsed: false }).success).toBe(false);
  });

  it("rejects a servedModel when the raw model field was absent (no invented values)", () => {
    expect(NexusCallTelemetrySchema.safeParse({ ...streamCall, rawModelFieldPresent: false }).success).toBe(false);
  });

  it("requires nullable fields to be present (null, not omitted)", () => {
    const { costUsd: _omit, ...withoutCost } = streamCall;
    expect(NexusCallTelemetrySchema.safeParse(withoutCost).success).toBe(false);
  });

  it("rejects unknown roles and negative token counts", () => {
    expect(NexusCallTelemetrySchema.safeParse({ ...streamCall, role: "judge" }).success).toBe(false);
    expect(NexusCallTelemetrySchema.safeParse({ ...streamCall, promptTokens: -1 }).success).toBe(false);
    expect(NexusCallTelemetrySchema.safeParse({ ...streamCall, completionTokens: 1.5 }).success).toBe(false);
  });

  it("accepts every NexusCallRole", () => {
    for (const role of ["semantic_naming", "candidate_gen", "fuzz_gen", "repair", "single_shot"] as const) {
      expect(NexusCallTelemetrySchema.safeParse({ ...streamCall, role }).success).toBe(true);
    }
  });
});

describe("RunTelemetrySummary / RunTelemetryLog", () => {
  it("accepts a valid summary and log", () => {
    expect(RunTelemetrySummarySchema.safeParse(summary).success).toBe(true);
    expect(RunTelemetryLogSchema.safeParse(telemetryLog).success).toBe(true);
  });

  it("rejects non-integer histogram counts", () => {
    expect(
      RunTelemetrySummarySchema.safeParse({ ...summary, servedModelsHistogram: { m: 0.5 } }).success,
    ).toBe(false);
  });
});

describe("BenchmarkReportSchema", () => {
  const report: BenchmarkReport = {
    generatedAt: "2026-12-18T12:00:00Z",
    nexusEndpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
    results: [
      {
        workbookId: "print-quote",
        filename: "b2b-print-quote-hero.xlsx",
        domain: "pricing",
        license: "MIT",
        origin: "authored_in_buildathon",
        casesExecuted: 96,
        formulaCoverage: { whitelistedCount: 30, bestEffortCount: 2, volatileCount: 0 },
        singleShot: {
          verified: false,
          passedCases: 80,
          residualDivergences: 16,
          timeToFinishMs: 9000,
          totalTokens: null,
          turns: 1,
          servedModelsHistogram: {},
        },
        tournament: {
          verified: true,
          passedCases: 96,
          residualDivergences: 0,
          timeToVerifiedMs: 32000,
          oracleLatencyMs: 4000,
          nexusLatencyMs: 25000,
          totalTokens: 42000,
          turns: 3,
          candidatesSpawned: 8,
          candidatesRepaired: 2,
          servedModelsHistogram: { "model-a": 6, "model-b": 2 },
        },
        failureNotes: "Single-shot missed ROUND half-away-from-zero.",
      },
    ],
  };

  it("accepts a valid report", () => {
    expect(BenchmarkReportSchema.parse(report)).toEqual(report);
  });

  it("rejects an unknown origin", () => {
    const bad = structuredClone(report) as unknown as { results: Array<{ origin: string }> };
    bad.results[0]!.origin = "scraped";
    expect(BenchmarkReportSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects a non-ISO generatedAt", () => {
    expect(BenchmarkReportSchema.safeParse({ ...report, generatedAt: "yesterday" }).success).toBe(false);
  });
});
