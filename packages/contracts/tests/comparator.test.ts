import { describe, expect, it } from "vitest";
import {
  EXCEL_ERROR_CODES,
  FINANCE_TOLERANCE,
  STANDARD_TOLERANCE,
  TOLERANCE_PRESETS,
  cellValuesMatch,
  collectBaselineNameErrors,
  compareCellValues,
  hasBaselineUnsupportedNameError,
  numbersWithinTolerance,
  type CellValue,
  type ToleranceConfig,
} from "../src/index.js";
import { bool, empty, err, num, str } from "./fixtures.js";

const STD = STANDARD_TOLERANCE;

describe("tolerance presets", () => {
  it("STANDARD_TOLERANCE is 1e-9 abs/rel", () => {
    expect(STANDARD_TOLERANCE).toEqual({ mode: "standard", absTol: 1e-9, relTol: 1e-9 });
  });

  it("FINANCE_TOLERANCE is 1e-6 abs/rel", () => {
    expect(FINANCE_TOLERANCE).toEqual({ mode: "finance", absTol: 1e-6, relTol: 1e-6 });
  });

  it("presets are frozen and indexed by mode", () => {
    expect(Object.isFrozen(STANDARD_TOLERANCE)).toBe(true);
    expect(Object.isFrozen(FINANCE_TOLERANCE)).toBe(true);
    expect(TOLERANCE_PRESETS.standard).toBe(STANDARD_TOLERANCE);
    expect(TOLERANCE_PRESETS.finance).toBe(FINANCE_TOLERANCE);
  });
});

describe("Rule 1: kind mismatch is always a divergence", () => {
  const values: CellValue[] = [num(0), str(""), bool(false), empty(), err("#N/A")];

  for (const expected of values) {
    for (const actual of values) {
      if (expected.kind === actual.kind) continue;
      it(`${expected.kind} vs ${actual.kind} diverges`, () => {
        expect(compareCellValues(expected, actual, STD)).toEqual({ match: false, reason: "kind_mismatch" });
      });
    }
  }

  it("empty never equals 0", () => {
    expect(cellValuesMatch(empty(), num(0), STD)).toBe(false);
    expect(cellValuesMatch(num(0), empty(), STD)).toBe(false);
  });

  it('empty never equals ""', () => {
    expect(cellValuesMatch(empty(), str(""), STD)).toBe(false);
    expect(cellValuesMatch(str(""), empty(), STD)).toBe(false);
  });

  it('"1" (string) never equals 1 (number) and TRUE never equals 1', () => {
    expect(cellValuesMatch(num(1), str("1"), STD)).toBe(false);
    expect(cellValuesMatch(bool(true), num(1), STD)).toBe(false);
  });
});

describe("Rule 2: string and boolean use strict equality", () => {
  it("identical strings match", () => {
    expect(compareCellValues(str("Gloss"), str("Gloss"), STD)).toEqual({ match: true });
  });

  it("strings are case-, whitespace- and unicode-sensitive", () => {
    expect(compareCellValues(str("Gloss"), str("gloss"), STD)).toEqual({ match: false, reason: "value_mismatch" });
    expect(cellValuesMatch(str("Gloss"), str("Gloss "), STD)).toBe(false);
    expect(cellValuesMatch(str("é"), str("é"), STD)).toBe(false);
  });

  it("empty strings match each other", () => {
    expect(cellValuesMatch(str(""), str(""), STD)).toBe(true);
  });

  it("booleans match only when equal", () => {
    expect(cellValuesMatch(bool(true), bool(true), STD)).toBe(true);
    expect(cellValuesMatch(bool(false), bool(false), STD)).toBe(true);
    expect(compareCellValues(bool(true), bool(false), STD)).toEqual({ match: false, reason: "value_mismatch" });
  });

  it("string comparison ignores tolerance", () => {
    expect(cellValuesMatch(str("1.0000000001"), str("1"), FINANCE_TOLERANCE)).toBe(false);
  });
});

describe("Rule 3: empty always matches empty", () => {
  it("empty vs empty matches", () => {
    expect(compareCellValues(empty(), empty(), STD)).toEqual({ match: true });
  });
});

describe("Rule 4: error codes use strict equality", () => {
  for (const code of EXCEL_ERROR_CODES) {
    it(`${code} matches ${code}`, () => {
      expect(cellValuesMatch(err(code), err(code), STD)).toBe(true);
    });
  }

  it("different error codes diverge", () => {
    expect(compareCellValues(err("#DIV/0!"), err("#VALUE!"), STD)).toEqual({
      match: false,
      reason: "error_code_mismatch",
    });
    expect(cellValuesMatch(err("#N/A"), err("#NAME?"), STD)).toBe(false);
  });

  it("an error never matches a number (e.g. #NUM! vs 0)", () => {
    expect(cellValuesMatch(err("#NUM!"), num(0), STD)).toBe(false);
  });
});

describe("Rule 4: #NAME? baseline guard", () => {
  it("flags #NAME? in baseline outputs", () => {
    const outputs = { total: err("#NAME?"), subtotal: num(10) };
    expect(hasBaselineUnsupportedNameError(outputs)).toBe(true);
    expect(collectBaselineNameErrors(outputs)).toEqual({ outputIds: ["total"], intermediateRefs: [] });
  });

  it("flags #NAME? in baseline intermediates even when outputs look fine", () => {
    const outputs = { total: num(42) };
    const intermediates = { "Calc!C9": err("#NAME?"), "Calc!C3": err("#NAME?"), "Calc!C4": num(1) } as const;
    expect(hasBaselineUnsupportedNameError(outputs, intermediates)).toBe(true);
    expect(collectBaselineNameErrors(outputs, intermediates)).toEqual({
      outputIds: [],
      intermediateRefs: ["Calc!C3", "Calc!C9"],
    });
  });

  it("does not flag other error codes or clean baselines", () => {
    const outputs = { a: err("#DIV/0!"), b: err("#N/A"), c: num(1), d: empty() };
    expect(hasBaselineUnsupportedNameError(outputs)).toBe(false);
    expect(hasBaselineUnsupportedNameError(outputs, { "Calc!A1": err("#VALUE!") })).toBe(false);
    expect(hasBaselineUnsupportedNameError({})).toBe(false);
  });

  it("returns output ids sorted for deterministic reporting", () => {
    const outputs = { zeta: err("#NAME?"), alpha: err("#NAME?") };
    expect(collectBaselineNameErrors(outputs).outputIds).toEqual(["alpha", "zeta"]);
  });
});

describe("Rule 5: numbers", () => {
  it("identical finite numbers match", () => {
    expect(compareCellValues(num(1234.5), num(1234.5), STD)).toEqual({ match: true });
    expect(cellValuesMatch(num(0), num(-0), STD)).toBe(true);
  });

  it("NaN, Infinity and -Infinity never match anything, including themselves", () => {
    const nonFinite = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const bad of nonFinite) {
      expect(compareCellValues(num(1), num(bad), STD)).toEqual({ match: false, reason: "non_finite_number" });
      expect(compareCellValues(num(bad), num(1), STD)).toEqual({ match: false, reason: "non_finite_number" });
      expect(cellValuesMatch(num(bad), num(bad), STD)).toBe(false);
      expect(cellValuesMatch(num(bad), num(bad), { mode: "finance", absTol: 1e300, relTol: 1 })).toBe(false);
    }
  });

  it("NaN in the candidate never matches an oracle error", () => {
    expect(cellValuesMatch(err("#DIV/0!"), num(Number.NaN), STD)).toBe(false);
    expect(cellValuesMatch(err("#NUM!"), num(Number.POSITIVE_INFINITY), STD)).toBe(false);
  });

  it("absolute tolerance governs values near zero", () => {
    expect(cellValuesMatch(num(0), num(1e-9), STD)).toBe(true);
    expect(cellValuesMatch(num(0), num(2e-9), STD)).toBe(false);
    expect(cellValuesMatch(num(0), num(1e-6), FINANCE_TOLERANCE)).toBe(true);
    expect(cellValuesMatch(num(0), num(1.5e-6), FINANCE_TOLERANCE)).toBe(false);
  });

  it("relative tolerance governs large magnitudes", () => {
    // bound = max(1e-9, 1e-9 * 1e6) = 1e-3
    expect(cellValuesMatch(num(1e6), num(1e6 + 5e-4), STD)).toBe(true);
    expect(compareCellValues(num(1e6), num(1e6 + 2e-3), STD)).toEqual({
      match: false,
      reason: "outside_tolerance",
    });
  });

  it("uses max(|a|, |b|) for the relative bound (symmetric)", () => {
    const tol: ToleranceConfig = { mode: "standard", absTol: 0, relTol: 0.1 };
    // |a-b| = 10, max(|a|,|b|) = 100 → bound 10 → match in both directions
    expect(cellValuesMatch(num(90), num(100), tol)).toBe(true);
    expect(cellValuesMatch(num(100), num(90), tol)).toBe(true);
    expect(cellValuesMatch(num(89.9), num(100), tol)).toBe(false);
  });

  it("matches the exact formula boundary (<=)", () => {
    const tol: ToleranceConfig = { mode: "standard", absTol: 0.5, relTol: 0 };
    expect(cellValuesMatch(num(1), num(1.5), tol)).toBe(true);
    expect(cellValuesMatch(num(1), num(1.5000001), tol)).toBe(false);
  });

  it("catches the ROUND(-2.5,0) trap (LibreOffice -3 vs candidate -2)", () => {
    expect(cellValuesMatch(num(-3), num(-2), FINANCE_TOLERANCE)).toBe(false);
  });

  it("tolerates floating-point noise such as 0.1 + 0.2", () => {
    expect(cellValuesMatch(num(0.3), num(0.1 + 0.2), STD)).toBe(true);
  });

  it("sign differences beyond tolerance diverge", () => {
    expect(cellValuesMatch(num(5), num(-5), FINANCE_TOLERANCE)).toBe(false);
  });

  it("numbersWithinTolerance mirrors the number rule", () => {
    expect(numbersWithinTolerance(1, 1 + 1e-10, STD)).toBe(true);
    expect(numbersWithinTolerance(Number.NaN, Number.NaN, STD)).toBe(false);
  });
});

describe("invalid tolerance", () => {
  it("throws RangeError for negative or non-finite tolerances", () => {
    const bad: ToleranceConfig[] = [
      { mode: "standard", absTol: -1, relTol: 0 },
      { mode: "standard", absTol: 0, relTol: -1e-9 },
      { mode: "standard", absTol: Number.NaN, relTol: 0 },
      { mode: "finance", absTol: 0, relTol: Number.POSITIVE_INFINITY },
    ];
    for (const tol of bad) {
      expect(() => compareCellValues(num(1), num(1), tol)).toThrow(RangeError);
    }
  });
});
