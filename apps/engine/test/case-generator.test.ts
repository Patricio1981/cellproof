import { describe, expect, it } from "vitest";
import { TEST_CASE_CATEGORIES, type CellValue } from "@cellproof/contracts";
import {
  BASELINE_CASE_ID,
  applyBaselineNameGuard,
  generateDeterministicCases,
  isInDomain,
  parseFuzzCases,
  splitCases,
} from "../src/case-generator.js";
import { compareWithGuard } from "../src/evaluator.js";
import { intermediateRefsFor } from "../src/workbook-graph.js";
import { STANDARD_TOLERANCE } from "@cellproof/contracts";
import { INPUTS, INSPECT, OUTPUTS } from "./fixtures.js";

describe("deterministic case generator", () => {
  const cases = generateDeterministicCases(INPUTS, 20261214);

  it("produces ~50–80 unique cases with baseline = default inputs", () => {
    expect(cases.length).toBeGreaterThanOrEqual(50);
    expect(cases.length).toBeLessThanOrEqual(80);
    expect(new Set(cases.map((c) => c.caseId)).size).toBe(cases.length);
    const baseline = cases.find((c) => c.caseId === BASELINE_CASE_ID)!;
    expect(baseline.inputs).toEqual({
      qty: { kind: "number", value: 10 },
      unitPrice: { kind: "number", value: 2.5 },
      tier: { kind: "string", value: "Standard" },
    });
  });

  it("covers the Excel traps: 0, -1, min, max, min-1, max+1, .5, .005, large/small, empty, enum case variants, \"\", __NON_EXISTENT__, pairs", () => {
    const ids = cases.map((c) => c.caseId);
    for (const id of [
      "qty:0", "qty:-1", "qty:min", "qty:max", "qty:min-1", "qty:max+1", "qty:default+0.5", "qty:default+0.005",
      "qty:large", "qty:small", "qty:empty", "tier:opt:Rush", "tier:lower:Standard", "tier:lower:Rush", "tier:upper:Rush",
      "tier:empty-string", "tier:non-existent",
    ]) {
      expect(ids).toContain(id);
    }
    expect(ids.some((id) => id.startsWith("pair:"))).toBe(true);
    // unitPrice disallows invalid/empty values → none generated.
    expect(ids).not.toContain("unitPrice:min-1");
    expect(ids).not.toContain("unitPrice:empty");
    const minMinus1 = cases.find((c) => c.caseId === "qty:min-1")!;
    expect(minMinus1.category).toBe("invalid");
    expect(minMinus1.inputs.qty).toEqual({ kind: "number", value: -11 });
  });

  it("is fully deterministic for a seed", () => {
    expect(generateDeterministicCases(INPUTS, 20261214)).toEqual(cases);
  });
});

describe("stratified 70/30 split", () => {
  const cases = generateDeterministicCases(INPUTS, 20261214);

  it("puts ~30% of every category in held-out, deterministically", () => {
    const split = splitCases(cases, 20261214);
    expect(splitCases(cases, 20261214)).toEqual(split);
    for (const cat of TEST_CASE_CATEGORIES) {
      const inCat = cases.filter((c) => c.category === cat);
      const held = inCat.filter((c) => split.get(c.caseId) === "heldOut").length;
      expect(held).toBe(Math.min(inCat.filter((c) => c.caseId !== BASELINE_CASE_ID).length, Math.round(inCat.length * 0.3)));
    }
    const heldTotal = [...split.values()].filter((s) => s === "heldOut").length;
    expect(heldTotal / cases.length).toBeGreaterThan(0.25);
    expect(heldTotal / cases.length).toBeLessThan(0.35);
  });

  it("always keeps baseline in train, for any seed", () => {
    for (let seed = 0; seed < 300; seed++) {
      expect(splitCases(cases, seed).get(BASELINE_CASE_ID)).toBe("train");
    }
  });

  it("different seeds give different held-out sets", () => {
    const a = splitCases(cases, 1);
    const b = splitCases(cases, 2);
    expect([...a.entries()]).not.toEqual([...b.entries()]);
  });
});

describe("fuzz parsing", () => {
  it("accepts fenced JSON, fills defaults, enforces domains and dedupes", () => {
    const text = '```json\n{"cases":[{"inputs":{"qty":-2.5}},{"inputs":{"qty":-2.5}},{"inputs":{"unitPrice":-5}},{"inputs":{"tier":"EXPRESS"}},{"inputs":{"qty":"12"}}]}\n```';
    const fuzz = parseFuzzCases(text, INPUTS, []);
    expect(fuzz.map((c) => c.inputs.qty)).toEqual([
      { kind: "number", value: -2.5 },
      { kind: "number", value: 10 },
      { kind: "number", value: 12 },
    ]);
    expect(fuzz[1]!.inputs.tier).toEqual({ kind: "string", value: "EXPRESS" }); // tier allows invalid
    expect(fuzz.every((c) => c.category === "fuzz")).toBe(true);
    expect(parseFuzzCases("not json", INPUTS, [])).toEqual([]);
  });

  it("isInDomain treats enum case variants as in-domain", () => {
    expect(isInDomain(INPUTS[2]!, { kind: "string", value: "rush" })).toBe(true);
    expect(isInDomain(INPUTS[2]!, { kind: "string", value: "__NON_EXISTENT__" })).toBe(false);
  });
});

describe("#NAME? baseline guard", () => {
  it("flags outputs whose baseline is #NAME? as unsupported (blockingReasons + outOfScopeWarnings)", () => {
    const name: CellValue = { kind: "error", code: "#NAME?" };
    const guard = applyBaselineNameGuard({ subtotal: { kind: "number", value: 25 }, total: name }, { "Quote!B6": name }, OUTPUTS);
    expect(guard.unsupportedOutputIds).toEqual(["total"]);
    expect(guard.unsupportedIntermediateRefs).toEqual(["Quote!B6"]);
    expect(guard.blockingReasons[0]).toContain("total");
    expect(guard.outOfScopeWarnings.length).toBe(2);
  });

  it("never treats #NAME? === #NAME? as a match", () => {
    const name: CellValue = { kind: "error", code: "#NAME?" };
    expect(compareWithGuard(name, name, STANDARD_TOLERANCE)).toEqual({ match: false, reason: "oracle_name_error" });
    const na: CellValue = { kind: "error", code: "#N/A" };
    expect(compareWithGuard(na, na, STANDARD_TOLERANCE)).toEqual({ match: true });
  });
});

describe("intermediateRefs", () => {
  it("contains only formula cells of the upstream closure (no constants, no ranges)", () => {
    expect(intermediateRefsFor(INSPECT, OUTPUTS.map((o) => o.cellRef))).toEqual(["Quote!B6", "Quote!B7"]);
    expect(intermediateRefsFor(INSPECT, ["Quote!B6"])).toEqual(["Quote!B6"]);
  });
});
