import type {
  CandidateArtifact,
  CellValue,
  InputFieldSpec,
  NexusCallTelemetry,
  OutputFieldSpec,
  RunTelemetryLog,
  RunTelemetrySummary,
  VerificationCertificate,
} from "../src/index.js";
import { STANDARD_TOLERANCE } from "../src/index.js";

export const HASH = "a".repeat(64);

export const num = (value: number): CellValue => ({ kind: "number", value });
export const str = (value: string): CellValue => ({ kind: "string", value });
export const bool = (value: boolean): CellValue => ({ kind: "boolean", value });
export const empty = (): CellValue => ({ kind: "empty" });
export const err = (code: Extract<CellValue, { kind: "error" }>["code"]): CellValue => ({
  kind: "error",
  code,
});

export const inputSpec: InputFieldSpec = {
  id: "quantity",
  cellRef: "Quote!B3",
  label: "Quantity",
  valueType: "number",
  defaultValue: num(500),
  min: 1,
  max: 100000,
  allowEmpty: false,
  allowInvalid: true,
};

export const enumInputSpec: InputFieldSpec = {
  id: "paper",
  cellRef: "'Price List'!C4",
  label: "Paper stock",
  valueType: "enum",
  defaultValue: str("Matte"),
  enumOptions: ["Matte", "Gloss"],
  allowEmpty: false,
  allowInvalid: false,
};

export const outputSpec: OutputFieldSpec = {
  id: "total",
  cellRef: "Quote!B18",
  label: "Total price",
  valueType: "number",
  numberFormat: "$#,##0.00",
  formula: "=ROUND(B16*(1+B17),2)",
  dependencyRefs: ["Quote!B16", "Quote!B17"],
};

export const artifact: CandidateArtifact = {
  codeTs: "export function calculate(inputs) { return { outputs: {}, trace: {} }; }",
  strategy: "cell_faithful",
  uiConfig: {
    title: "Print Quote",
    description: "B2B print-shop quoter",
    inputGroups: [{ groupName: "Order", fieldIds: ["quantity", "paper"] }],
    outputCards: [{ outputId: "total", cellRef: "Quote!B18", label: "Total", highlightPrimary: true }],
    formatting: { total: { displayStyle: "currency", currencySymbol: "$", decimals: 2 } },
  },
};

export const verifiedCertificate: VerificationCertificate = {
  status: "verified",
  workbookHash: HASH,
  oracleVersion: "LibreOffice Calc 24.2.7.2",
  seed: 20261214,
  casesExecuted: 96,
  trainCases: 68,
  heldOutCases: 28,
  casesByCategory: { normal: 40, boundary: 24, fuzz: 20, invalid: 12 },
  divergencesCount: 0,
  trainDivergences: 0,
  heldOutDivergences: 0,
  tolerance: { ...STANDARD_TOLERANCE },
  testedDomainSummary: [
    { inputId: "quantity", cellRef: "Quote!B3", valueType: "number", testedRangeOrValues: "1..100000" },
  ],
  outOfScopeWarnings: [],
  generatedAt: "2026-12-14T18:00:00.000Z",
  honestStatement:
    "Zero divergences across 68 train and 28 unseen held-out cases (seed 20261214), matching LibreOffice Calc 24.2.7.2 within the declared input domain.",
};

export const streamCall: NexusCallTelemetry = {
  callId: "call-1",
  role: "candidate_gen",
  requestedModel: "auto",
  servedModel: "accounts/fireworks/models/some-model",
  promptTokens: 1200,
  completionTokens: 800,
  ttftMs: 350,
  latencyMs: 4350,
  decodeTokPerSec: 200,
  measuredTokPerSec: 800 / 4.35,
  costUsd: null,
  rawModelFieldPresent: true,
  streamUsed: true,
};

export const summary: RunTelemetrySummary = {
  totalCalls: 1,
  totalPromptTokens: 1200,
  totalCompletionTokens: 800,
  totalNexusLatencyMs: 4350,
  totalOracleLatencyMs: 900,
  servedModelsHistogram: { "accounts/fireworks/models/some-model": 1 },
};

export const telemetryLog: RunTelemetryLog = {
  runId: "run-1",
  calls: [streamCall],
  summary,
};
