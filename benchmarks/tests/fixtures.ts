/**
 * Synthetic fixtures for runner unit tests. These are NOT benchmark results:
 * they only exercise the assembly/parsing logic with hand-built events.
 */
import type {
  BenchmarkWorkbookResult,
  InspectResponse,
  NexusCallTelemetry,
  RunSseEvent,
  VerificationCertificate,
} from "@cellproof/contracts";
import type { ManifestEntry } from "../src/manifest.js";

export const WORKBOOK_HASH = "a".repeat(64);

export const entryFixture: ManifestEntry = {
  id: "fixture_workbook",
  filename: "fixture.xlsx",
  domain: "Fixture domain",
  origin: "authored_in_buildathon",
  source_url: "https://example.com/fixture.xlsx",
  license: "MIT",
  attribution: "test fixture",
  sha256: WORKBOOK_HASH,
  input_refs: ["Sheet1!A1"],
  output_refs: ["Sheet1!B1"],
  traps_present: ["fixture trap"],
  is_hero_demo: false,
};

export const inspectFixture: InspectResponse = {
  workbookHash: WORKBOOK_HASH,
  filename: "fixture.xlsx",
  sheets: [],
  dependencyGraph: {},
  formulaAudit: {
    whitelistedFunctions: ["SUM", "ROUND"],
    bestEffortFunctions: ["VLOOKUP"],
    volatileFunctions: ["TODAY"],
    blockedFunctions: [],
    hasMacros: false,
    hasExternalLinks: false,
    blockingReasons: [],
    warnings: [],
  },
  suggestedInputs: [],
  suggestedOutputs: [],
  inspectLatencyMs: 12,
};

export function callFixture(overrides: Partial<NexusCallTelemetry> & Pick<NexusCallTelemetry, "callId" | "role">): NexusCallTelemetry {
  return {
    requestedModel: "auto",
    servedModel: "test-served-model",
    promptTokens: 100,
    completionTokens: 50,
    ttftMs: 120,
    latencyMs: 500,
    decodeTokPerSec: 131.58,
    measuredTokPerSec: 300,
    costUsd: null,
    rawModelFieldPresent: true,
    streamUsed: true,
    ...overrides,
  };
}

export function certificateFixture(overrides: Partial<VerificationCertificate> = {}): VerificationCertificate {
  return {
    status: "verified",
    workbookHash: WORKBOOK_HASH,
    oracleVersion: "LibreOffice Calc 25.2.0.0",
    seed: 20261215,
    casesExecuted: 20,
    trainCases: 14,
    heldOutCases: 6,
    casesByCategory: { normal: 10, boundary: 5, fuzz: 4, invalid: 1 },
    divergencesCount: 0,
    trainDivergences: 0,
    heldOutDivergences: 0,
    tolerance: { mode: "standard", absTol: 1e-9, relTol: 1e-9 },
    testedDomainSummary: [{ inputId: "in_Sheet1_A1", cellRef: "Sheet1!A1", valueType: "number", testedRangeOrValues: "0..100" }],
    outOfScopeWarnings: [],
    generatedAt: "2026-12-15T12:00:00Z",
    honestStatement: "Zero divergences across 14 train and 6 unseen held-out cases.",
    ...overrides,
  };
}

export const oracleCasesEvent: RunSseEvent = {
  type: "oracle_cases_generated",
  totalCases: 20,
  trainCases: 14,
  heldOutCases: 6,
  casesByCategory: { normal: 10, boundary: 5, fuzz: 4, invalid: 1 },
  oracleVersion: "LibreOffice Calc 25.2.0.0",
  oracleEngineUsed: "pyuno",
  oracleLatencyMs: 900,
  baselineIntermediates: {},
};

export function nodeEvaluatedEvent(
  overrides: Partial<Extract<RunSseEvent, { type: "node_evaluated" }>> = {},
): RunSseEvent {
  return {
    type: "node_evaluated",
    nodeId: "node-1",
    track: "tournament",
    passedCases: 20,
    totalCases: 20,
    trainPassedCases: 14,
    trainTotalCases: 14,
    heldOutPassedCases: 6,
    heldOutTotalCases: 6,
    divergencesCount: 0,
    runtimeErrorsCount: 0,
    sandboxLatencyMs: 40,
    sampleDivergences: [],
    status: "verified",
    ...overrides,
  };
}

export function completedEvent(
  overrides: Partial<Extract<RunSseEvent, { type: "run_completed" }>> = {},
): RunSseEvent {
  return {
    type: "run_completed",
    runId: "run-1",
    status: "verified",
    winningNodeId: "node-1",
    bestCandidateNodeId: "node-1",
    artifact: {
      codeTs: "export function calculate() { return { outputs: {}, trace: {} }; }",
      uiConfig: { title: "Fixture", description: "Fixture", inputGroups: [], outputCards: [], formatting: {} },
      strategy: "cell_faithful",
    },
    certificate: certificateFixture(),
    singleShotResult: {
      nodeId: "single-1",
      passedCases: 18,
      totalCases: 20,
      divergencesCount: 2,
      latencyMs: 1200,
      servedModel: "test-served-model",
    },
    telemetry: {
      runId: "run-1",
      calls: [
        callFixture({ callId: "t-1", role: "candidate_gen" }),
        callFixture({ callId: "t-2", role: "repair" }),
        callFixture({ callId: "s-1", role: "single_shot" }),
      ],
      summary: {
        totalCalls: 3,
        totalPromptTokens: 300,
        totalCompletionTokens: 150,
        totalNexusLatencyMs: 1500,
        totalOracleLatencyMs: 900,
        servedModelsHistogram: { "test-served-model": 3 },
      },
    },
    ...overrides,
  };
}

export function expectNoVerifiedClaim(result: BenchmarkWorkbookResult): void {
  if (result.tournament.verified) {
    throw new Error("expected tournament.verified to be false");
  }
}
