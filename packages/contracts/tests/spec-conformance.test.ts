/**
 * Compile-time conformance: the Zod-inferred types must be identical to the interfaces
 * written in specs/02_CONTRACTS.md. These assertions are enforced by `pnpm typecheck`.
 */
import { describe, expectTypeOf, it } from "vitest";
import type * as C from "../src/index.js";

type CellRef = `${string}!${string}`;
type ExcelErrorCode = "#DIV/0!" | "#N/A" | "#VALUE!" | "#REF!" | "#NAME?" | "#NUM!" | "#NULL!";
type CellValue =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "empty" }
  | { kind: "error"; code: ExcelErrorCode };
type InputValueType = "number" | "string" | "boolean" | "enum";
type TestCaseCategory = "normal" | "boundary" | "fuzz" | "invalid";
type CandidateStrategy = "cell_faithful" | "semantic_clean" | "excel_defensive";

interface ToleranceConfig {
  mode: "standard" | "finance";
  absTol: number;
  relTol: number;
}

interface InputFieldSpec {
  id: string;
  cellRef: CellRef;
  label: string;
  valueType: InputValueType;
  defaultValue: CellValue;
  min?: number;
  max?: number;
  enumOptions?: string[];
  allowEmpty: boolean;
  allowInvalid: boolean;
}

interface OutputFieldSpec {
  id: string;
  cellRef: CellRef;
  label: string;
  valueType: "number" | "string" | "boolean" | "mixed";
  numberFormat?: string;
  formula?: string;
  dependencyRefs: CellRef[];
}

interface EvaluateBatchRequest {
  workbookHash: string;
  workbookBase64?: string;
  inputMapping: Record<string, CellRef>;
  outputRefs: Record<string, CellRef>;
  intermediateRefs?: CellRef[];
  captureIntermediatesForCaseIds?: string[];
  cases: Array<{ caseId: string; category: TestCaseCategory; inputs: Record<string, CellValue> }>;
  enginePreference?: "pyuno" | "soffice";
}

interface EvaluateBatchResponse {
  engineUsed: "pyuno" | "soffice";
  libreofficeVersion: string;
  fallbackReason?: string;
  cacheHit: boolean;
  totalLatencyMs: number;
  perCaseAvgMs: number;
  results: Array<{ caseId: string; outputs: Record<string, CellValue>; error?: string }>;
  intermediatesByCaseId?: Record<string, Record<CellRef, CellValue>>;
}

interface NexusCallTelemetry {
  callId: string;
  role: "semantic_naming" | "candidate_gen" | "fuzz_gen" | "repair" | "single_shot";
  requestedModel: "auto";
  servedModel: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  ttftMs: number | null;
  latencyMs: number;
  decodeTokPerSec: number | null;
  measuredTokPerSec: number | null;
  costUsd: number | null;
  rawModelFieldPresent: boolean;
  streamUsed: boolean;
}

interface VerificationCertificate {
  status: "verified" | "unverified";
  workbookHash: string;
  oracleVersion: string;
  seed: number;
  casesExecuted: number;
  trainCases: number;
  heldOutCases: number;
  casesByCategory: Record<TestCaseCategory, number>;
  divergencesCount: number;
  trainDivergences: number;
  heldOutDivergences: number;
  tolerance: ToleranceConfig;
  testedDomainSummary: Array<{
    inputId: string;
    cellRef: CellRef;
    valueType: InputValueType;
    testedRangeOrValues: string;
  }>;
  outOfScopeWarnings: string[];
  generatedAt: string;
  honestStatement: string;
}

describe("spec conformance (type-level)", () => {
  it("primitives match the spec", () => {
    expectTypeOf<C.CellRef>().toEqualTypeOf<CellRef>();
    expectTypeOf<C.ExcelErrorCode>().toEqualTypeOf<ExcelErrorCode>();
    expectTypeOf<C.CellValue>().toEqualTypeOf<CellValue>();
    expectTypeOf<C.InputValueType>().toEqualTypeOf<InputValueType>();
    expectTypeOf<C.ToleranceConfig>().toEqualTypeOf<ToleranceConfig>();
    expectTypeOf<C.InputFieldSpec>().toEqualTypeOf<InputFieldSpec>();
    expectTypeOf<C.OutputFieldSpec>().toEqualTypeOf<OutputFieldSpec>();
    expectTypeOf<C.FormulaSupportTier>().toEqualTypeOf<"whitelisted" | "best_effort" | "volatile" | "blocked">();
  });

  it("oracle contract matches the spec", () => {
    expectTypeOf<C.TestCaseCategory>().toEqualTypeOf<TestCaseCategory>();
    expectTypeOf<C.EvaluateBatchRequest>().toEqualTypeOf<EvaluateBatchRequest>();
    expectTypeOf<C.EvaluateBatchResponse>().toEqualTypeOf<EvaluateBatchResponse>();
    expectTypeOf<C.InspectResponse["dependencyGraph"]>().toEqualTypeOf<Record<CellRef, CellRef[]>>();
  });

  it("candidate & certificate contracts match the spec", () => {
    expectTypeOf<C.CandidateStrategy>().toEqualTypeOf<CandidateStrategy>();
    expectTypeOf<C.VerificationCertificate>().toEqualTypeOf<VerificationCertificate>();
    expectTypeOf<C.CandidateCalculateFn>().toEqualTypeOf<
      (inputs: Record<string, CellValue>) => C.CalculateResult
    >();
  });

  it("engine SSE contract matches the spec", () => {
    expectTypeOf<C.RunSseEventType>().toEqualTypeOf<
      | "run_started"
      | "oracle_cases_generated"
      | "nexus_telemetry"
      | "node_spawned"
      | "node_evaluated"
      | "node_pruned"
      | "run_completed"
      | "run_error"
    >();
    expectTypeOf<C.RunSseEventOf<"node_spawned">["round"]>().toEqualTypeOf<0 | 1 | 2>();
    expectTypeOf<C.RunSseEventOf<"node_spawned">["strategy"]>().toEqualTypeOf<
      CandidateStrategy | "single_shot_baseline"
    >();
    expectTypeOf<C.RunSseEventOf<"node_evaluated">["status"]>().toEqualTypeOf<
      "verified" | "failed" | "overfit_held_out" | "sandbox_error"
    >();
    expectTypeOf<C.RunSseEventOf<"node_evaluated">["headlineCounterexample"]>().toEqualTypeOf<
      string | undefined
    >();
    expectTypeOf<C.RunSseEventOf<"run_started">["isRecordedReplay"]>().toEqualTypeOf<boolean>();
    expectTypeOf<C.RunSseEventOf<"oracle_cases_generated">["baselineIntermediates"]>().toEqualTypeOf<
      Record<CellRef, CellValue>
    >();
    expectTypeOf<C.VerifyLiveResponse["oracleIntermediates"]>().toEqualTypeOf<Record<CellRef, CellValue>>();
  });

  it("telemetry contract matches the spec", () => {
    expectTypeOf<C.NexusCallTelemetry>().toEqualTypeOf<NexusCallTelemetry>();
    expectTypeOf<C.BenchmarkWorkbookResult["origin"]>().toEqualTypeOf<
      "external_third_party" | "authored_in_buildathon"
    >();
  });
});
