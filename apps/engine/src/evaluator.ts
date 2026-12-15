/**
 * Candidate evaluation against the LibreOffice oracle: equivalence comparator, train vs
 * held-out metrics, node status, and wire-safe `DivergenceExample`s.
 */
import {
  compareCellValues,
  isNameError,
  type CellValue,
  type DivergenceExample,
  type DivergenceReason,
  type NodeEvaluationStatus,
  type RuntimeCellValue,
  type TestCaseCategory,
  type ToleranceConfig,
} from "@cellproof/contracts";
import type { SandboxBatchResult } from "./sandbox.js";

export type CaseSplit = "train" | "heldOut";

/** An oracle-evaluated test case (expected values from LibreOffice). */
export interface SuiteCase {
  caseId: string;
  category: TestCaseCategory;
  split: CaseSplit;
  inputs: Record<string, CellValue>;
  expected: Record<string, CellValue>;
}

export type EngineDivergenceReason =
  | DivergenceReason
  | "runtime_error"
  | "missing_output"
  /** `#NAME?` from the oracle is never a valid match (baseline guard). */
  | "oracle_name_error";

export interface CaseDivergence {
  caseId: string;
  split: CaseSplit;
  outputId: string;
  reason: EngineDivergenceReason;
  /** Wire-safe example (non-finite numbers serialized as strings). */
  example: DivergenceExample;
}

export interface CandidateEvaluation {
  passedCases: number;
  totalCases: number;
  trainPassedCases: number;
  trainTotalCases: number;
  heldOutPassedCases: number;
  heldOutTotalCases: number;
  /** Number of failing cases (train + held-out). */
  divergencesCount: number;
  trainDivergencesCount: number;
  heldOutDivergencesCount: number;
  runtimeErrorsCount: number;
  sandboxLatencyMs: number;
  /** Every train divergence (per output). Safe to show / send to repair prompts. */
  trainDivergences: CaseDivergence[];
  /** Held-out divergences: internal only, NEVER sent to prompts or `sampleDivergences`. */
  heldOutDivergences: CaseDivergence[];
  compileError: string | null;
  batchTimedOut: boolean;
  status: NodeEvaluationStatus;
}

export const RUNTIME_ERROR_PLACEHOLDER = "<runtime error>";
export const MISSING_OUTPUT_PLACEHOLDER = "<missing output>";

/**
 * Converts an in-memory value to a wire-safe `CellValue`: `CellValueSchema` uses `z.number()`,
 * which rejects `NaN`/`±Infinity`, so non-finite numbers become `{ kind: "string", value: "NaN" }`.
 */
export function toWireCellValue(value: RuntimeCellValue): CellValue {
  if (value.kind === "number" && !Number.isFinite(value.value)) {
    return { kind: "string", value: String(value.value) };
  }
  return value as CellValue;
}

export function isNonFiniteNumber(value: RuntimeCellValue | undefined): boolean {
  return value !== undefined && value.kind === "number" && !Number.isFinite(value.value);
}

function makeExample(
  c: SuiteCase,
  outputId: string,
  actual: RuntimeCellValue | null,
  runtimeError: string | undefined,
  placeholder?: string,
): DivergenceExample {
  const expectedExcel = c.expected[outputId] ?? { kind: "empty" };
  let actualCandidate: CellValue;
  let err = runtimeError;
  if (actual === null) {
    actualCandidate = { kind: "string", value: placeholder ?? RUNTIME_ERROR_PLACEHOLDER };
  } else if (isNonFiniteNumber(actual)) {
    actualCandidate = toWireCellValue(actual);
    err = err ?? "Non-finite number returned";
  } else {
    actualCandidate = actual as CellValue;
  }
  return {
    caseId: c.caseId,
    category: c.category,
    inputs: c.inputs,
    outputId,
    expectedExcel,
    actualCandidate,
    ...(err !== undefined ? { runtimeError: err.slice(0, 500) } : {}),
  };
}

/** Compares one oracle value with one candidate value, applying the `#NAME?` guard. */
export function compareWithGuard(
  expected: CellValue,
  actual: RuntimeCellValue,
  tolerance: ToleranceConfig,
): { match: true } | { match: false; reason: EngineDivergenceReason } {
  if (isNameError(expected)) return { match: false, reason: "oracle_name_error" };
  return compareCellValues(expected, actual as CellValue, tolerance);
}

export function evaluateCandidate(
  suite: SuiteCase[],
  batch: SandboxBatchResult,
  tolerance: ToleranceConfig,
): CandidateEvaluation {
  const resultById = new Map(batch.results.map((r) => [r.caseId, r]));
  let trainPassed = 0;
  let heldOutPassed = 0;
  let trainTotal = 0;
  let heldOutTotal = 0;
  let runtimeErrors = 0;
  const trainDivergences: CaseDivergence[] = [];
  const heldOutDivergences: CaseDivergence[] = [];

  for (const c of suite) {
    if (c.split === "train") trainTotal++;
    else heldOutTotal++;
    const sink = c.split === "train" ? trainDivergences : heldOutDivergences;
    const outputIds = Object.keys(c.expected);
    const r = resultById.get(c.caseId);
    if (!r || r.result === null) {
      runtimeErrors++;
      const firstOutput = outputIds[0] ?? "(none)";
      sink.push({
        caseId: c.caseId,
        split: c.split,
        outputId: firstOutput,
        reason: "runtime_error",
        example: makeExample(c, firstOutput, null, r?.error ?? "No result"),
      });
      continue;
    }
    let casePass = true;
    for (const outputId of outputIds) {
      const expected = c.expected[outputId]!;
      const actual = r.result.outputs[outputId];
      if (actual === undefined) {
        casePass = false;
        sink.push({
          caseId: c.caseId,
          split: c.split,
          outputId,
          reason: "missing_output",
          example: makeExample(c, outputId, null, "Output missing from calculate() result", MISSING_OUTPUT_PLACEHOLDER),
        });
        continue;
      }
      const cmp = compareWithGuard(expected, actual, tolerance);
      if (!cmp.match) {
        casePass = false;
        sink.push({
          caseId: c.caseId,
          split: c.split,
          outputId,
          reason: cmp.reason,
          example: makeExample(c, outputId, actual, undefined),
        });
      }
    }
    if (casePass) {
      if (c.split === "train") trainPassed++;
      else heldOutPassed++;
    }
  }

  const trainDivergencesCount = trainTotal - trainPassed;
  const heldOutDivergencesCount = heldOutTotal - heldOutPassed;
  const total = trainTotal + heldOutTotal;

  let status: NodeEvaluationStatus;
  const allErrored = total > 0 && runtimeErrors === total;
  if (batch.compileError !== null || allErrored) status = "sandbox_error";
  else if (trainDivergencesCount === 0 && heldOutDivergencesCount === 0 && runtimeErrors === 0 && total > 0)
    status = "verified";
  else if (trainDivergencesCount === 0 && heldOutDivergencesCount > 0) status = "overfit_held_out";
  else status = "failed";

  return {
    passedCases: trainPassed + heldOutPassed,
    totalCases: total,
    trainPassedCases: trainPassed,
    trainTotalCases: trainTotal,
    heldOutPassedCases: heldOutPassed,
    heldOutTotalCases: heldOutTotal,
    divergencesCount: trainDivergencesCount + heldOutDivergencesCount,
    trainDivergencesCount,
    heldOutDivergencesCount,
    runtimeErrorsCount: runtimeErrors,
    sandboxLatencyMs: Math.max(0, batch.totalLatencyMs),
    trainDivergences,
    heldOutDivergences,
    compileError: batch.compileError,
    batchTimedOut: batch.batchTimedOut,
    status,
  };
}

/** Short human-readable rendering of a cell value. */
export function formatCellValue(v: CellValue): string {
  switch (v.kind) {
    case "number":
      return String(Number(v.value.toPrecision(12)));
    case "string":
      return JSON.stringify(v.value);
    case "boolean":
      return v.value ? "TRUE" : "FALSE";
    case "empty":
      return "(empty)";
    case "error":
      return v.code;
  }
}

/**
 * Up to `max` train-only divergence examples, preferring distinct cases and outputs.
 * Held-out divergences are never accepted here by construction.
 */
export function sampleTrainDivergences(evaluation: CandidateEvaluation, max = 8): DivergenceExample[] {
  const picked: DivergenceExample[] = [];
  const seenCases = new Set<string>();
  const seenOutputs = new Set<string>();
  const pool = evaluation.trainDivergences.filter((d) => d.split === "train" && d.reason !== "oracle_name_error");
  // Pass 1: new output ids on new cases; pass 2: new cases; pass 3: anything.
  for (const pass of [0, 1, 2]) {
    for (const d of pool) {
      if (picked.length >= max) return picked;
      if (picked.includes(d.example)) continue;
      if (pass === 0 && (seenCases.has(d.caseId) || seenOutputs.has(d.outputId))) continue;
      if (pass === 1 && seenCases.has(d.caseId)) continue;
      picked.push(d.example);
      seenCases.add(d.caseId);
      seenOutputs.add(d.outputId);
    }
  }
  return picked;
}

/** One-line chip for the tree, from train divergences only. */
export function headlineCounterexample(evaluation: CandidateEvaluation): string | undefined {
  if (evaluation.compileError) return `Sandbox error · ${evaluation.compileError}`.slice(0, 140);
  const d = evaluation.trainDivergences.find((x) => x.split === "train");
  if (!d) return undefined;
  const ex = d.example;
  const inputs = Object.entries(ex.inputs)
    .slice(0, 3)
    .map(([k, v]) => `${k}=${formatCellValue(v)}`)
    .join(", ");
  const actual = ex.runtimeError && d.reason === "runtime_error" ? `error: ${ex.runtimeError}` : formatCellValue(ex.actualCandidate);
  return `${ex.outputId}(${inputs}) · LibreOffice ${formatCellValue(ex.expectedExcel)} · candidate ${actual}`.slice(0, 160);
}
