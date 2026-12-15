import type {
  BenchmarkReport,
  CellValue,
  InspectResponse,
  NexusCallTelemetry,
  RunTelemetrySummary,
  VerificationCertificate,
  VerifyLiveResponse,
} from "@cellproof/contracts";
import { initialRunState, runReducer, type RunState } from "../lib/runState";
import type { RunSseEvent } from "@cellproof/contracts";
import { configFromInspect } from "../lib/studioConfig";

export const HASH = "a".repeat(64);
export const num = (value: number): CellValue => ({ kind: "number", value });

export const inspectFixture: InspectResponse = {
  workbookHash: HASH,
  filename: "b2b-print-quote.xlsx",
  sheets: [
    {
      name: "Quote",
      maxRow: 18,
      maxCol: 3,
      cells: [
        { ref: "Quote!A2", row: 2, col: 1, cachedValue: { kind: "string", value: "Quantity" }, formattedValue: "Quantity" },
        { ref: "Quote!B2", row: 2, col: 2, cachedValue: num(10), formattedValue: "10" },
        {
          ref: "Quote!B3",
          row: 3,
          col: 2,
          rawFormula: "=VLOOKUP(B2,'Tiered Rates'!A2:C4,3,TRUE)",
          cachedValue: num(1.25),
          formattedValue: "1.25",
        },
        { ref: "Quote!A18", row: 18, col: 1, cachedValue: { kind: "string", value: "Total" }, formattedValue: "Total" },
        {
          ref: "Quote!B18",
          row: 18,
          col: 2,
          rawFormula: "=ROUND(B2*B3,2)",
          cachedValue: num(12.5),
          formattedValue: "$12.50",
        },
      ],
    },
    {
      name: "Tiered Rates",
      maxRow: 6,
      maxCol: 4,
      cells: [
        { ref: "'Tiered Rates'!A2", row: 2, col: 1, cachedValue: num(0), formattedValue: "0" },
        { ref: "'Tiered Rates'!C2", row: 2, col: 3, cachedValue: num(1.25), formattedValue: "1.25" },
        { ref: "'Tiered Rates'!A3", row: 3, col: 1, cachedValue: num(100), formattedValue: "100" },
        { ref: "'Tiered Rates'!C3", row: 3, col: 3, cachedValue: num(0.5), formattedValue: "0.5" },
      ],
    },
  ],
  dependencyGraph: {
    "Quote!B18": ["Quote!B2", "Quote!B3"],
    "Quote!B3": ["Quote!B2", "'Tiered Rates'!A2:C4"],
  },
  formulaAudit: {
    whitelistedFunctions: ["ROUND", "VLOOKUP"],
    bestEffortFunctions: [],
    volatileFunctions: [],
    blockedFunctions: [],
    hasMacros: false,
    hasExternalLinks: false,
    blockingReasons: [],
    warnings: [],
  },
  suggestedInputs: [
    {
      id: "qty",
      cellRef: "Quote!B2",
      label: "Quantity",
      valueType: "number",
      defaultValue: num(10),
      min: 1,
      max: 10000,
      allowEmpty: false,
      allowInvalid: false,
    },
  ],
  suggestedOutputs: [
    {
      id: "total",
      cellRef: "Quote!B18",
      label: "Total",
      valueType: "number",
      formula: "=ROUND(B2*B3,2)",
      dependencyRefs: ["Quote!B2", "Quote!B3"],
    },
  ],
  inspectLatencyMs: 812,
};

export const configFixture = configFromInspect(inspectFixture);

export const CANDIDATE_CODE_TS = `
type CellValue =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "empty" }
  | { kind: "error"; code: string };

interface TraceNode { cellRef: string; label: string; formula?: string; value: CellValue; dependsOn: string[] }

function toNumber(v: CellValue | undefined): number {
  return v !== undefined && v.kind === "number" ? v.value : 0;
}

export function calculate(inputs: Record<string, CellValue>): { outputs: Record<string, CellValue>; trace: Record<string, TraceNode[]> } {
  const qty: number = toNumber(inputs["qty"]);
  const rate = qty >= 100 ? 0.5 : 1.25;
  const total = Math.round(qty * rate * 100) / 100;
  const value: CellValue = { kind: "number", value: total };
  return {
    outputs: { total: value },
    trace: { total: [{ cellRef: "Quote!B18", label: "LLM self-reported total step", value, dependsOn: [] }] },
  };
}
`;

export const verifiedCertificate: VerificationCertificate = {
  status: "verified",
  workbookHash: HASH,
  oracleVersion: "LibreOffice 24.2.7.2",
  seed: 20261214,
  casesExecuted: 96,
  trainCases: 68,
  heldOutCases: 28,
  casesByCategory: { normal: 40, boundary: 30, fuzz: 16, invalid: 10 },
  divergencesCount: 0,
  trainDivergences: 0,
  heldOutDivergences: 0,
  tolerance: { mode: "standard", absTol: 1e-9, relTol: 1e-9 },
  testedDomainSummary: [{ inputId: "qty", cellRef: "Quote!B2", valueType: "number", testedRangeOrValues: "-1 … 10001" }],
  outOfScopeWarnings: ["Dates before 1900 are not tested."],
  generatedAt: "2026-12-15T10:00:00Z",
  honestStatement:
    "Zero divergences across 68 train and 28 unseen held-out cases (seed 20261214), matching LibreOffice Calc 24.2.7.2 within the declared input domain.",
};

export const unverifiedCertificate: VerificationCertificate = {
  ...verifiedCertificate,
  status: "unverified",
  divergencesCount: 2,
  trainDivergences: 0,
  heldOutDivergences: 2,
  honestStatement: "No verified implementation found: best candidate had 2 held-out divergences across 96 executed cases.",
};

export function call(partial: Partial<NexusCallTelemetry> = {}): NexusCallTelemetry {
  return {
    callId: "c1",
    role: "candidate_gen",
    requestedModel: "auto",
    servedModel: null,
    promptTokens: 1000,
    completionTokens: 500,
    ttftMs: null,
    latencyMs: 2000,
    decodeTokPerSec: null,
    measuredTokPerSec: null,
    costUsd: null,
    rawModelFieldPresent: false,
    streamUsed: false,
    ...partial,
  };
}

export const summary: RunTelemetrySummary = {
  totalCalls: 9,
  totalPromptTokens: 9000,
  totalCompletionTokens: 4500,
  totalNexusLatencyMs: 18000,
  totalOracleLatencyMs: 2400,
  servedModelsHistogram: { "glm-5p3-fast": 7, unknown: 2 },
};

const startedEvents = (isRecordedReplay: boolean): RunSseEvent[] => [
  {
    type: "run_started",
    runId: "run-1",
    workbookHash: HASH,
    raceVsSingleShot: true,
    isRecordedReplay,
    seed: 20261214,
    startedAt: "2026-12-15T10:00:00Z",
  },
  {
    type: "oracle_cases_generated",
    totalCases: 96,
    trainCases: 68,
    heldOutCases: 28,
    casesByCategory: { normal: 40, boundary: 30, fuzz: 16, invalid: 10 },
    oracleVersion: "LibreOffice 24.2.7.2",
    oracleEngineUsed: "pyuno",
    oracleLatencyMs: 1200,
    baselineIntermediates: { "Quote!B18": num(12.5), "Quote!B3": num(1.25) },
  },
];

const evaluated = (
  nodeId: string,
  trainFail: number,
  heldFail: number,
  status: "verified" | "failed" | "overfit_held_out" | "sandbox_error",
  headline?: string,
): RunSseEvent => ({
  type: "node_evaluated",
  nodeId,
  track: "tournament",
  passedCases: 96 - trainFail - heldFail,
  totalCases: 96,
  trainPassedCases: 68 - trainFail,
  trainTotalCases: 68,
  heldOutPassedCases: 28 - heldFail,
  heldOutTotalCases: 28,
  divergencesCount: trainFail + heldFail,
  runtimeErrorsCount: 0,
  sandboxLatencyMs: 40,
  headlineCounterexample: headline,
  sampleDivergences:
    trainFail > 0
      ? [
          {
            caseId: "boundary-07",
            category: "boundary",
            inputs: { qty: num(-2.5) },
            outputId: "total",
            expectedExcel: num(-3),
            actualCandidate: num(-2),
          },
        ]
      : [],
  status,
});

export function buildRun(kind: "verified" | "unverified", isRecordedReplay = false): RunState {
  const events: RunSseEvent[] = [
    ...startedEvents(isRecordedReplay),
    { type: "node_spawned", nodeId: "n0-a", parentNodeId: null, round: 0, track: "tournament", strategy: "cell_faithful" },
    { type: "node_spawned", nodeId: "n0-b", parentNodeId: null, round: 0, track: "tournament", strategy: "excel_defensive" },
    evaluated("n0-a", 3, 1, "failed", "ROUND(-2.5,0) · LibreOffice -3 · candidate -2"),
    { type: "node_pruned", nodeId: "n0-a", reason: "Outside top-2 after round 0" },
  ];
  if (kind === "verified") {
    events.push(evaluated("n0-b", 0, 0, "verified"));
    events.push({
      type: "run_completed",
      runId: "run-1",
      status: "verified",
      winningNodeId: "n0-b",
      bestCandidateNodeId: "n0-b",
      artifact: {
        codeTs: CANDIDATE_CODE_TS,
        strategy: "excel_defensive",
        uiConfig: {
          title: "B2B Print Quote",
          description: "Quote calculator verified against LibreOffice Calc.",
          inputGroups: [{ groupName: "Order", fieldIds: ["qty"] }],
          outputCards: [{ outputId: "total", cellRef: "Quote!B18", label: "Total", highlightPrimary: true }],
          formatting: { total: { displayStyle: "currency", currencySymbol: "$", decimals: 2 } },
        },
      },
      certificate: verifiedCertificate,
      telemetry: { runId: "run-1", calls: [], summary },
    });
  } else {
    events.push(evaluated("n0-b", 2, 2, "failed", "SUM(empty) · LibreOffice 0 · candidate #VALUE!"));
    events.push({
      type: "run_completed",
      runId: "run-1",
      status: "unverified",
      winningNodeId: null,
      bestCandidateNodeId: "n0-b",
      artifact: null,
      certificate: unverifiedCertificate,
      telemetry: { runId: "run-1", calls: [], summary },
    });
  }
  return events.reduce((s, event) => runReducer(s, { type: "event", event, nowMs: 0 }), initialRunState);
}

export const liveResponse: VerifyLiveResponse = {
  candidateOutputs: { total: num(100) },
  candidateTrace: {},
  oracleOutputs: { total: num(100) },
  oracleIntermediates: { "Quote!B18": num(100), "Quote!B3": num(0.5) },
  oracleVersion: "LibreOffice 24.2.7.2",
  oracleEngineUsed: "pyuno",
  oracleLatencyMs: 640,
  allMatch: true,
  diffs: [],
};

export const benchmarkReport: BenchmarkReport = {
  generatedAt: "2026-12-15T12:00:00Z",
  nexusEndpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
  results: [
    {
      workbookId: "ironcalc_invoice",
      filename: "ironcalc_invoice.xlsx",
      domain: "Invoicing",
      license: "MIT",
      origin: "external_third_party",
      casesExecuted: 88,
      formulaCoverage: { whitelistedCount: 12, bestEffortCount: 0, volatileCount: 0 },
      singleShot: {
        verified: false,
        passedCases: 80,
        residualDivergences: 8,
        timeToFinishMs: 9100,
        totalTokens: 4200,
        turns: 1,
        servedModelsHistogram: { "glm-5p3-fast": 1 },
      },
      tournament: {
        verified: true,
        passedCases: 88,
        residualDivergences: 0,
        timeToVerifiedMs: 41000,
        oracleLatencyMs: 3000,
        nexusLatencyMs: 36000,
        totalTokens: null,
        turns: 9,
        candidatesSpawned: 8,
        candidatesRepaired: 2,
        servedModelsHistogram: { "glm-5p3-fast": 9 },
      },
      failureNotes: "Single-shot mis-rounded half-cent tax lines.",
    },
    {
      workbookId: "loan-amortization-schedule",
      filename: "loan-amortization-schedule.xlsx",
      domain: "Finance",
      license: "MIT",
      origin: "authored_in_buildathon",
      casesExecuted: 72,
      formulaCoverage: { whitelistedCount: 6, bestEffortCount: 0, volatileCount: 0 },
      singleShot: {
        verified: false,
        passedCases: 60,
        residualDivergences: 12,
        timeToFinishMs: 7000,
        totalTokens: 3900,
        turns: 1,
        servedModelsHistogram: {},
      },
      tournament: {
        verified: false,
        passedCases: 70,
        residualDivergences: 2,
        timeToVerifiedMs: 0,
        oracleLatencyMs: 2500,
        nexusLatencyMs: 50000,
        totalTokens: 52000,
        turns: 14,
        candidatesSpawned: 10,
        candidatesRepaired: 4,
        servedModelsHistogram: {},
      },
    },
  ],
};
