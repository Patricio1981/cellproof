/**
 * Equivalence Comparator (specs/02_CONTRACTS.md §1, "Reglas del Comparador de Equivalencia").
 *
 * `expected` is always the LibreOffice Calc oracle value; `actual` is the candidate value.
 * The LLM never decides correctness: only these rules do.
 */
import type { CellRef, CellValue, ToleranceConfig } from "./primitives.js";

export type DivergenceReason =
  | "kind_mismatch"
  | "value_mismatch"
  | "error_code_mismatch"
  | "non_finite_number"
  | "outside_tolerance";

export type CellComparison =
  | { match: true }
  | { match: false; reason: DivergenceReason };

const MATCH: CellComparison = Object.freeze({ match: true });

function diverge(reason: DivergenceReason): CellComparison {
  return { match: false, reason };
}

function assertValidTolerance(tolerance: ToleranceConfig): void {
  const { absTol, relTol } = tolerance;
  if (!Number.isFinite(absTol) || absTol < 0 || !Number.isFinite(relTol) || relTol < 0) {
    throw new RangeError(
      `Invalid tolerance: absTol and relTol must be finite and >= 0 (got absTol=${absTol}, relTol=${relTol}).`,
    );
  }
}

/**
 * Finite numbers match iff
 * `Math.abs(a - b) <= Math.max(absTol, relTol * Math.max(Math.abs(a), Math.abs(b)))`.
 * `NaN`, `Infinity` and `-Infinity` never match anything (not even themselves).
 */
export function numbersWithinTolerance(a: number, b: number, tolerance: ToleranceConfig): boolean {
  assertValidTolerance(tolerance);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const bound = Math.max(tolerance.absTol, tolerance.relTol * Math.max(Math.abs(a), Math.abs(b)));
  return Math.abs(a - b) <= bound;
}

/**
 * Compares an oracle value (`expected`) with a candidate value (`actual`).
 *
 * 1. Different kinds → divergence (`empty` never equals `0` or `""`).
 * 2. `string` / `boolean` → strict equality.
 * 3. `empty` → always match.
 * 4. `error` → strict error-code equality. NOTE: a `#NAME?` produced by the oracle on the
 *    baseline case marks that output as unsupported; use {@link hasBaselineUnsupportedNameError}
 *    / {@link collectBaselineNameErrors} so `#NAME? === #NAME?` never counts towards "verified".
 * 5. `number` → non-finite values never match; finite values use the tolerance formula.
 */
export function compareCellValues(
  expected: CellValue,
  actual: CellValue,
  tolerance: ToleranceConfig,
): CellComparison {
  assertValidTolerance(tolerance);

  switch (expected.kind) {
    case "number": {
      if (actual.kind !== "number") return diverge("kind_mismatch");
      if (!Number.isFinite(expected.value) || !Number.isFinite(actual.value)) {
        return diverge("non_finite_number");
      }
      return numbersWithinTolerance(expected.value, actual.value, tolerance)
        ? MATCH
        : diverge("outside_tolerance");
    }
    case "string": {
      if (actual.kind !== "string") return diverge("kind_mismatch");
      return expected.value === actual.value ? MATCH : diverge("value_mismatch");
    }
    case "boolean": {
      if (actual.kind !== "boolean") return diverge("kind_mismatch");
      return expected.value === actual.value ? MATCH : diverge("value_mismatch");
    }
    case "empty": {
      return actual.kind === "empty" ? MATCH : diverge("kind_mismatch");
    }
    case "error": {
      if (actual.kind !== "error") return diverge("kind_mismatch");
      return expected.code === actual.code ? MATCH : diverge("error_code_mismatch");
    }
    default: {
      const exhaustive: never = expected;
      throw new TypeError(`Unknown CellValue kind: ${JSON.stringify(exhaustive)}`);
    }
  }
}

/** Boolean convenience wrapper around {@link compareCellValues}. */
export function cellValuesMatch(
  expected: CellValue,
  actual: CellValue,
  tolerance: ToleranceConfig,
): boolean {
  return compareCellValues(expected, actual, tolerance).match;
}

export function isNameError(value: CellValue): boolean {
  return value.kind === "error" && value.code === "#NAME?";
}

export interface BaselineNameErrors {
  /** Output ids whose baseline oracle value is `#NAME?` (unsupported by the oracle). */
  outputIds: string[];
  /** Intermediate cell refs whose baseline oracle value is `#NAME?`. */
  intermediateRefs: CellRef[];
}

/**
 * `#NAME?` baseline guard: collects every baseline oracle output / intermediate that
 * evaluated to `#NAME?`. Results are sorted for deterministic reporting.
 */
export function collectBaselineNameErrors(
  outputs: Record<string, CellValue>,
  intermediates?: Record<CellRef, CellValue>,
): BaselineNameErrors {
  const outputIds = Object.entries(outputs)
    .filter(([, value]) => isNameError(value))
    .map(([id]) => id)
    .sort();
  const intermediateRefs = Object.entries(intermediates ?? {})
    .filter(([, value]) => isNameError(value))
    .map(([ref]) => ref as CellRef)
    .sort();
  return { outputIds, intermediateRefs };
}

/**
 * Returns `true` when any baseline oracle output or intermediate is `#NAME?`.
 * Such outputs are unsupported by the oracle (report them in `blockingReasons` /
 * `outOfScopeWarnings`) and can never count as a verified match.
 */
export function hasBaselineUnsupportedNameError(
  outputs: Record<string, CellValue>,
  intermediates?: Record<CellRef, CellValue>,
): boolean {
  const { outputIds, intermediateRefs } = collectBaselineNameErrors(outputs, intermediates);
  return outputIds.length > 0 || intermediateRefs.length > 0;
}
