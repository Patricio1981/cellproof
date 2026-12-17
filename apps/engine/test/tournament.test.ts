import { describe, expect, it } from "vitest";
import { RunSseEventSchema, STANDARD_TOLERANCE, type CellValue, type RunSseEvent } from "@cellproof/contracts";
import { MAX_FUZZ_CASES, defaultInputs, generateDeterministicCases, splitCases } from "../src/case-generator.js";
import type { CandidateEvaluation } from "../src/evaluator.js";
import { runTournament, selectTopK, type TournamentNode } from "../src/tournament.js";
import {
  BROKEN_CODE,
  CORRECT_CODE,
  FakeOracle,
  INPUTS,
  INSPECT,
  NAIVE_CODE,
  OUTPUTS,
  ROUND_BUG_CODE,
  ScriptedLlm,
  WORKBOOK_HASH,
  fenced,
  overfitCode,
  referenceOracle,
  strategyOf,
} from "./fixtures.js";

const SEED = 20261214;

async function run(llm: ScriptedLlm, oracle = new FakeOracle(), opts: { raceVsSingleShot?: boolean; fuzz?: boolean } = {}) {
  const events: RunSseEvent[] = [];
  const outcome = await runTournament(
    {
      runId: "run-test",
      workbookHash: WORKBOOK_HASH,
      workbookBytes: null,
      inspect: INSPECT,
      inputs: INPUTS,
      outputs: OUTPUTS,
      tolerance: STANDARD_TOLERANCE,
      raceVsSingleShot: opts.raceVsSingleShot ?? false,
      seed: SEED,
      fuzz: opts.fuzz ?? false,
    },
    {
      llm,
      oracle,
      emit: (e) => {
        // Every emitted event must be a valid wire event.
        events.push(RunSseEventSchema.parse(JSON.parse(JSON.stringify(e))));
      },
    },
  );
  return { outcome, events };
}

const of = <T extends RunSseEvent["type"]>(events: RunSseEvent[], type: T) =>
  events.filter((e): e is Extract<RunSseEvent, { type: T }> => e.type === type);

function heldOutIds(outcome: Awaited<ReturnType<typeof run>>["outcome"]) {
  return new Set(outcome.suite.filter((c) => c.split === "heldOut").map((c) => c.caseId));
}

function assertNoHeldOutLeak(llm: ScriptedLlm, events: RunSseEvent[], heldOut: Set<string>) {
  expect(heldOut.size).toBeGreaterThan(0);
  for (const e of of(events, "node_evaluated")) {
    for (const d of e.sampleDivergences) expect(heldOut.has(d.caseId)).toBe(false);
  }
  for (const req of llm.requests.filter((r) => r.role === "repair")) {
    const text = req.messages.map((m) => m.content).join("\n");
    for (const id of heldOut) expect(text).not.toContain(`"caseId": ${JSON.stringify(id)}`);
  }
}

describe("tournament", () => {
  it("round 0 early win: verified with 0 train AND 0 held-out divergences, no repairs", async () => {
    const llm = new ScriptedLlm(() => fenced(CORRECT_CODE));
    const { outcome, events } = await run(llm);
    expect(outcome.status).toBe("verified");
    expect(outcome.certificate.status).toBe("verified");
    expect(outcome.certificate.divergencesCount).toBe(0);
    expect(outcome.certificate.heldOutCases).toBeGreaterThan(0);
    expect(outcome.certificate.honestStatement).toMatch(/^Zero divergences across \d+ train and \d+ unseen held-out cases \(seed 20261214\)/);
    expect(llm.requests.filter((r) => r.role === "candidate_gen")).toHaveLength(6);
    expect(llm.requests.filter((r) => r.role === "repair")).toHaveLength(0);
    expect(of(events, "node_pruned")).toHaveLength(0);
    const spawned = of(events, "node_spawned");
    expect(spawned.map((s) => s.strategy).sort()).toEqual(
      ["cell_faithful", "cell_faithful", "excel_defensive", "excel_defensive", "semantic_clean", "semantic_clean"],
    );
    const completed = of(events, "run_completed")[0]!;
    expect(completed.winningNodeId).not.toBeNull();
    expect(completed.artifact?.codeTs).toContain("calculate");
    expect(completed.telemetry.summary.totalCalls).toBe(6);
    expect(events[0]?.type).toBe("run_started");
    const oracleEvent = of(events, "oracle_cases_generated")[0]!;
    expect(oracleEvent.baselineIntermediates["Quote!B6"]).toEqual({ kind: "number", value: 25 });
    expect(of(events, "nexus_telemetry")).toHaveLength(6);
  });

  it("prunes to top-2 by train score, repairs with train-only counterexamples, then verifies", async () => {
    const llm = new ScriptedLlm((req) => {
      if (req.role === "repair") return fenced(CORRECT_CODE);
      const s = strategyOf(req);
      if (s === "cell_faithful") return fenced(NAIVE_CODE);
      if (s === "semantic_clean") return fenced(BROKEN_CODE);
      return fenced(ROUND_BUG_CODE);
    });
    const { outcome, events } = await run(llm);
    const heldOut = heldOutIds(outcome);

    // Round 0 evaluated 6 nodes, none verified.
    const evals = of(events, "node_evaluated");
    expect(evals.slice(0, 6).every((e) => e.status !== "verified")).toBe(true);
    expect(evals.filter((e) => e.status === "sandbox_error")).toHaveLength(2);

    // Top-2 = the two excel_defensive (round-bug only) nodes; 4 pruned with a reason.
    const pruned = of(events, "node_pruned");
    expect(pruned).toHaveLength(4);
    for (const p of pruned) expect(p.reason.length).toBeGreaterThan(0);
    const round1 = of(events, "node_spawned").filter((s) => s.round === 1);
    expect(round1).toHaveLength(2);
    expect(round1.every((s) => s.strategy === "excel_defensive")).toBe(true);
    expect(llm.requests.filter((r) => r.role === "repair")).toHaveLength(2);

    // Repair prompts contain up to 8 counterexamples, all from train.
    for (const req of llm.requests.filter((r) => r.role === "repair")) {
      const text = req.messages[1]!.content;
      const count = (text.match(/"caseId":/g) ?? []).length;
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(8);
    }
    assertNoHeldOutLeak(llm, events, heldOut);

    // Headline chips exist for failing nodes.
    expect(evals.filter((e) => e.status === "failed").every((e) => (e.headlineCounterexample ?? "").includes("LibreOffice"))).toBe(true);

    expect(outcome.status).toBe("verified");
    expect(of(events, "node_spawned").filter((s) => s.round === 2)).toHaveLength(0);
    const winner = outcome.nodes.find((n) => n.nodeId === outcome.winningNodeId)!;
    expect(winner.round).toBe(1);
  });

  it("marks train-perfect/held-out-failing repairs as terminal overfit_held_out and excludes them from top-2", async () => {
    // Pick a held-out case the overfit candidate will get wrong.
    const cases = generateDeterministicCases(INPUTS, SEED);
    const split = splitCases(cases, SEED);
    const victim = cases.find((c) => split.get(c.caseId) === "heldOut" && referenceOracle(c.inputs).subtotal!.kind === "number")!;
    expect(victim).toBeDefined();
    const OVERFIT = overfitCode(JSON.stringify(victim.inputs));

    let repairCount = 0;
    const llm = new ScriptedLlm((req) => {
      if (req.role === "repair") {
        repairCount++;
        // First repair overfits; every other repair stays buggy.
        return fenced(repairCount === 1 ? OVERFIT : ROUND_BUG_CODE);
      }
      const s = strategyOf(req);
      return fenced(s === "excel_defensive" ? ROUND_BUG_CODE : NAIVE_CODE);
    });
    const { outcome, events } = await run(llm);
    const heldOut = heldOutIds(outcome);
    expect(heldOut.has(victim.caseId)).toBe(true);

    const overfitEval = of(events, "node_evaluated").find((e) => e.status === "overfit_held_out");
    expect(overfitEval).toBeDefined();
    expect(overfitEval!.trainPassedCases).toBe(overfitEval!.trainTotalCases);
    expect(overfitEval!.heldOutPassedCases).toBeLessThan(overfitEval!.heldOutTotalCases);
    expect(overfitEval!.sampleDivergences).toHaveLength(0); // held-out never leaks into samples

    // Terminal: never a parent in round 2, and pruned with an overfit reason.
    const round2 = of(events, "node_spawned").filter((s) => s.round === 2);
    expect(round2).toHaveLength(2);
    for (const s of round2) expect(s.parentNodeId).not.toBe(overfitEval!.nodeId);
    const prunedOverfit = of(events, "node_pruned").find((p) => p.nodeId === overfitEval!.nodeId);
    expect(prunedOverfit?.reason).toMatch(/overfit_held_out/);

    assertNoHeldOutLeak(llm, events, heldOut);

    // Sacred rule: nobody reached 0/0 → unverified, honest statement.
    expect(outcome.status).toBe("unverified");
    const completed = of(events, "run_completed")[0]!;
    expect(completed.status).toBe("unverified");
    expect(completed.winningNodeId).toBeNull();
    expect(completed.bestCandidateNodeId).not.toBeNull();
    expect(completed.certificate.status).toBe("unverified");
    expect(completed.certificate.honestStatement).toContain("No verified implementation found");
    expect(completed.certificate.divergencesCount).toBeGreaterThan(0);
  });

  it("falls back to unverified with an honest certificate when every candidate fails", async () => {
    const llm = new ScriptedLlm(() => fenced(NAIVE_CODE));
    const { outcome, events } = await run(llm, new FakeOracle(), { raceVsSingleShot: true });
    expect(outcome.status).toBe("unverified");
    expect(outcome.certificate.honestStatement).toMatch(/^No verified implementation found/);
    // 6 round-0 + 2 + 2 repairs + 1 single-shot.
    expect(llm.requests.filter((r) => r.role === "repair")).toHaveLength(4);
    expect(llm.requests.filter((r) => r.role === "single_shot")).toHaveLength(1);
    const completed = of(events, "run_completed")[0]!;
    expect(completed.singleShotResult).toBeDefined();
    expect(completed.singleShotResult!.divergencesCount).toBeGreaterThan(0);
    expect(of(events, "node_spawned").filter((s) => s.track === "single_shot")).toHaveLength(1);
  });

  it("#NAME? baseline guard: #NAME? === #NAME? never verifies and the output is flagged unsupported", async () => {
    const oracle = new FakeOracle({ transform: (o) => ({ ...o, total: { kind: "error", code: "#NAME?" } }) });
    const NAME_CODE = CORRECT_CODE.replace(
      "return {\n    outputs: { subtotal, total },",
      'return {\n    outputs: { subtotal, total: { kind: "error", code: "#NAME?" } as CellValue },',
    );
    expect(NAME_CODE).not.toBe(CORRECT_CODE);
    const llm = new ScriptedLlm(() => fenced(NAME_CODE));
    const { outcome, events } = await run(llm, oracle);
    expect(outcome.unsupportedOutputIds).toEqual(["total"]);
    expect(outcome.status).toBe("unverified");
    expect(of(events, "node_evaluated").some((e) => e.status === "verified")).toBe(false);
    expect(outcome.certificate.status).toBe("unverified");
    expect(outcome.certificate.outOfScopeWarnings.join("\n")).toMatch(/#NAME\?/);
    expect(outcome.certificate.honestStatement).toContain("No verified implementation found");
    // #NAME? comparisons are not actionable → never sent to repair prompts.
    for (const req of llm.requests.filter((r) => r.role === "repair")) {
      expect(req.messages[1]!.content).not.toContain("#NAME?\"");
    }
  });

  it("uses Nexus fuzz cases as the `fuzz` category, topped up with deterministic multi-factor cases, and still splits 70/30", async () => {
    const llm = new ScriptedLlm((req) => {
      if (req.role === "fuzz_gen") {
        return JSON.stringify({
          cases: [
            { inputs: { qty: -3, tier: "RUSH" } },
            { inputs: { qty: 0.2, unitPrice: 2.5 } },
            { inputs: { qty: 7, tier: "rush" } },
            { inputs: { qty: null, tier: "Rush" } },
            { inputs: { qty: 333, unitPrice: 0.15 } },
            { inputs: { qty: 5, unitPrice: 999 } }, // out of domain (max 100, allowInvalid false) → dropped
          ],
        });
      }
      return fenced(CORRECT_CODE);
    });
    const { outcome, events } = await run(llm, new FakeOracle(), { fuzz: true });
    const oracleEvent = of(events, "oracle_cases_generated")[0]!;
    const fuzzSuite = outcome.suite.filter((c) => c.category === "fuzz");
    // All 5 accepted LLM cases are present (missing inputs filled with defaults).
    const defaults = defaultInputs(INPUTS);
    const llmFuzz: Array<Record<string, CellValue>> = [
      { qty: { kind: "number", value: -3 }, tier: { kind: "string", value: "RUSH" } },
      { qty: { kind: "number", value: 0.2 }, unitPrice: { kind: "number", value: 2.5 } },
      { qty: { kind: "number", value: 7 }, tier: { kind: "string", value: "rush" } },
      { qty: { kind: "empty" }, tier: { kind: "string", value: "Rush" } },
      { qty: { kind: "number", value: 333 }, unitPrice: { kind: "number", value: 0.15 } },
    ];
    for (const partial of llmFuzz) {
      const inputs = { ...defaults, ...partial };
      expect(fuzzSuite.some((c) => JSON.stringify(c.inputs) === JSON.stringify(inputs))).toBe(true);
    }
    // …topped up with deterministic multi-factor fuzz cases (≥2 inputs varied at once).
    const detFuzz = fuzzSuite.filter((c) => c.caseId.startsWith("fuzz-det:"));
    expect(detFuzz.length).toBeGreaterThan(0);
    const varied = (inputs: Record<string, CellValue>) =>
      Object.keys(defaults).filter((k) => JSON.stringify(inputs[k]) !== JSON.stringify(defaults[k])).length;
    expect(detFuzz.every((c) => varied(c.inputs) >= 2)).toBe(true);
    // Combined, de-duplicated and capped.
    expect(fuzzSuite.length).toBeLessThanOrEqual(MAX_FUZZ_CASES);
    const keys = fuzzSuite.map((c) => JSON.stringify(Object.keys(c.inputs).sort().map((k) => [k, c.inputs[k]])));
    expect(new Set(keys).size).toBe(keys.length);
    expect(oracleEvent.casesByCategory.fuzz).toBe(fuzzSuite.length);
    // Still a stratified 70/30 split within the category.
    expect(outcome.suite.filter((c) => c.category === "fuzz" && c.split === "heldOut")).toHaveLength(
      Math.round(fuzzSuite.length * 0.3),
    );
    expect(outcome.status).toBe("verified");
  });

  it("reports finishReason length truncation clearly instead of raw TypeScript transpile failed", async () => {
    const llm = new ScriptedLlm(
      () => fenced(BROKEN_CODE),
      () => ({ finishReason: "length", completionTokens: 16384 }),
    );
    const { outcome, events } = await run(llm);
    expect(outcome.status).toBe("unverified");
    expect(outcome.nodes.length).toBeGreaterThan(0);
    for (const n of outcome.nodes) {
      expect(n.error).toBe("Output truncated at 16,384 token limit");
      expect(n.error).not.toMatch(/TypeScript transpile failed/);
    }
    const evals = of(events, "node_evaluated");
    expect(evals.length).toBe(outcome.nodes.length);
    for (const e of evals) {
      expect(e.headlineCounterexample).toBe("Output truncated at 16,384 token limit");
    }
  });
});

describe("selectTopK", () => {
  const evalWith = (over: Partial<CandidateEvaluation>): CandidateEvaluation => ({
    passedCases: 0,
    totalCases: 10,
    trainPassedCases: 0,
    trainTotalCases: 7,
    heldOutPassedCases: 0,
    heldOutTotalCases: 3,
    divergencesCount: 0,
    trainDivergencesCount: 0,
    heldOutDivergencesCount: 0,
    runtimeErrorsCount: 0,
    sandboxLatencyMs: 10,
    trainDivergences: [],
    heldOutDivergences: [],
    compileError: null,
    batchTimedOut: false,
    status: "failed",
    ...over,
  });
  const node = (id: string, ev: CandidateEvaluation, samples = 1): TournamentNode => ({
    nodeId: id,
    parentNodeId: null,
    round: 0,
    track: "tournament",
    strategy: "cell_faithful",
    codeTs: "x",
    evaluation: ev,
    sampleDivergences: Array.from({ length: samples }, () => ({
      caseId: "c",
      category: "normal" as const,
      inputs: {},
      outputId: "o",
      expectedExcel: { kind: "empty" as const },
      actualCandidate: { kind: "empty" as const },
    })),
    servedModel: null,
    latencyMs: 0,
    pruned: false,
    error: null,
  });

  it("ranks by trainPassed DESC, runtimeErrors ASC, latency ASC and never by held-out", () => {
    const a = node("a", evalWith({ trainPassedCases: 5, heldOutPassedCases: 0, runtimeErrorsCount: 1 }));
    const b = node("b", evalWith({ trainPassedCases: 5, heldOutPassedCases: 3, runtimeErrorsCount: 0, sandboxLatencyMs: 50 }));
    const c = node("c", evalWith({ trainPassedCases: 5, heldOutPassedCases: 1, runtimeErrorsCount: 0, sandboxLatencyMs: 5 }));
    const d = node("d", evalWith({ trainPassedCases: 6, heldOutPassedCases: 0, runtimeErrorsCount: 3 }));
    expect(selectTopK([a, b, c, d]).map((n) => n.nodeId)).toEqual(["d", "c"]);
  });

  it("excludes overfit_held_out and sandbox_error without actionable train counterexamples", () => {
    const overfit = node("overfit", evalWith({ trainPassedCases: 7, status: "overfit_held_out" }), 0);
    const crashed = node("crashed", evalWith({ status: "sandbox_error", compileError: "boom" }), 0);
    const crashedActionable = node("crashed2", evalWith({ status: "sandbox_error", trainPassedCases: 0 }), 2);
    const weak = node("weak", evalWith({ trainPassedCases: 1 }));
    expect(selectTopK([overfit, crashed, crashedActionable, weak]).map((n) => n.nodeId)).toEqual(["weak", "crashed2"]);
  });
});
