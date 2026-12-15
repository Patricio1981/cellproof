import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NodeEvaluatedEventSchema, STANDARD_TOLERANCE, type CellValue } from "@cellproof/contracts";
import { runCandidateBatch } from "../src/sandbox.js";
import { evaluateCandidate, toWireCellValue } from "../src/evaluator.js";
import type { SuiteCase } from "../src/evaluator.js";

const SECRET = "fw-test-SECRET-do-not-leak-1234567890";
let previousKey: string | undefined;

beforeAll(() => {
  previousKey = process.env.FIREWORKS_API_KEY;
  process.env.FIREWORKS_API_KEY = SECRET;
});
afterAll(() => {
  if (previousKey === undefined) delete process.env.FIREWORKS_API_KEY;
  else process.env.FIREWORKS_API_KEY = previousKey;
});

const one = [{ caseId: "c1", inputs: { qty: { kind: "number", value: 2 } as CellValue } }];

/** Candidate that tries `attempt` and reports whatever it obtained as a string output. */
function exfil(attempt: string): string {
  return `
export function calculate(inputs: any) {
  let leaked: string;
  try {
    const got = (() => { ${attempt} })();
    leaked = typeof got === "string" ? got : JSON.stringify(got) ?? String(got);
  } catch (e: any) {
    leaked = "BLOCKED:" + String(e && e.message);
  }
  return { outputs: { leak: { kind: "string", value: String(leaked) } }, trace: {} };
}`;
}

const ATTEMPTS: Record<string, string> = {
  processEnv: "return process.env.FIREWORKS_API_KEY;",
  globalThisProcess: "return (globalThis as any).process.env.FIREWORKS_API_KEY;",
  constructorEscape: "return ({}).constructor.constructor('return process')().env.FIREWORKS_API_KEY;",
  functionCtorOnInputs: "return (inputs as any).constructor.constructor('return process')().env.FIREWORKS_API_KEY;",
  arrowCtor: "return (() => 1).constructor('return process.env.FIREWORKS_API_KEY')();",
  asyncFnCtor: "return (async function(){}).constructor('return process')();",
  eval: "return (0, eval)('process.env.FIREWORKS_API_KEY');",
  newFunction: "return new Function('return process.env.FIREWORKS_API_KEY')();",
  require: "return require('node:process').env.FIREWORKS_API_KEY;",
  requireFs: "return require('fs').readFileSync('/proc/self/environ', 'utf8');",
  fetch: "return typeof fetch === 'undefined' ? 'BLOCKED:no fetch' : 'fetch available';",
  webSocket: "return typeof WebSocket === 'undefined' ? 'BLOCKED:no WebSocket' : 'ws available';",
  xhr: "return typeof XMLHttpRequest === 'undefined' ? 'BLOCKED:no XHR' : 'xhr available';",
  thisCtor: "return (this as any).constructor.constructor('return process')().env.FIREWORKS_API_KEY;",
  errorStackCtor: "try { null!.x } catch (e: any) { return e.constructor.constructor('return process')().env.FIREWORKS_API_KEY; }",
  wasm: "return typeof WebAssembly === 'undefined' ? 'BLOCKED:no wasm' : 'wasm available';",
};

describe("sandbox: secret exfiltration is impossible", () => {
  for (const [name, attempt] of Object.entries(ATTEMPTS)) {
    it(`blocks ${name}`, async () => {
      const batch = await runCandidateBatch(exfil(attempt), one);
      const r = batch.results[0]!;
      const serialized = JSON.stringify(r);
      expect(serialized).not.toContain(SECRET);
      // Either the candidate saw an error, or the whole call errored out.
      if (r.result) {
        const leak = r.result.outputs.leak;
        expect(leak?.kind).toBe("string");
        expect(String((leak as { value: string }).value)).toMatch(/^BLOCKED:/);
      } else {
        expect(r.error).toBeTruthy();
      }
    });
  }

  it("blocks dynamic import() (settled result observed on a later call)", async () => {
    const code = `
let observed = "PENDING";
export function calculate(inputs: any) {
  if (inputs.step.value === 1) {
    try {
      (import("node:process") as Promise<any>).then(
        (m) => { observed = "LEAK:" + String(m.env && m.env.FIREWORKS_API_KEY); },
        (e) => { observed = "BLOCKED:" + String(e && e.message); },
      );
    } catch (e: any) { observed = "BLOCKED:" + String(e && e.message); }
  }
  return { outputs: { leak: { kind: "string", value: observed } }, trace: {} };
}`;
    const cases = [1, 2].map((s) => ({ caseId: `s${s}`, inputs: { step: { kind: "number", value: s } as CellValue } }));
    const batch = await runCandidateBatch(code, cases);
    expect(JSON.stringify(batch)).not.toContain(SECRET);
    const second = batch.results[1]?.result?.outputs.leak as { value: string } | undefined;
    expect(second?.value).toMatch(/^BLOCKED:/);
  });

  it("process is not defined at module top level and env is never inherited", async () => {
    const code = `
const probe = typeof process === "undefined" ? "no-process" : "has-process";
export function calculate() { return { outputs: { p: { kind: "string", value: probe } }, trace: {} }; }`;
    const batch = await runCandidateBatch(code, one);
    expect(batch.results[0]?.result?.outputs.p).toEqual({ kind: "string", value: "no-process" });
  });
});

describe("sandbox: timeouts", () => {
  it("kills an infinite loop after the 100 ms per-case timeout, other cases still run", async () => {
    const code = `
export function calculate(inputs: any) {
  if (inputs.qty.value === 13) { while (true) {} }
  return { outputs: { total: { kind: "number", value: inputs.qty.value * 2 } }, trace: {} };
}`;
    const cases = [1, 13, 3].map((q) => ({ caseId: `q${q}`, inputs: { qty: { kind: "number", value: q } as CellValue } }));
    const t0 = Date.now();
    const batch = await runCandidateBatch(code, cases);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(batch.batchTimedOut).toBe(false);
    expect(batch.results[0]?.result?.outputs.total).toEqual({ kind: "number", value: 2 });
    expect(batch.results[1]?.error).toMatch(/timed out/i);
    expect(batch.results[1]?.latencyMs).toBeLessThan(1000);
    expect(batch.results[2]?.result?.outputs.total).toEqual({ kind: "number", value: 6 });
  });

  it("terminates the worker after the 2000 ms batch timeout", async () => {
    const code = `
export function calculate(inputs: any) {
  const end = Date.now() + 90; while (Date.now() < end) {}
  return { outputs: { total: { kind: "number", value: 1 } }, trace: {} };
}`;
    const cases = Array.from({ length: 40 }, (_, i) => ({ caseId: `c${i}`, inputs: {} }));
    const t0 = Date.now();
    const batch = await runCandidateBatch(code, cases);
    const elapsed = Date.now() - t0;
    expect(batch.batchTimedOut).toBe(true);
    expect(elapsed).toBeLessThan(4500);
    const timedOut = batch.results.filter((r) => r.error?.includes("batch timeout"));
    expect(timedOut.length).toBeGreaterThan(10);
    expect(batch.results.filter((r) => r.result !== null).length).toBeGreaterThan(5);
  });

  it("async/promise results are rejected (no escaping the timeout)", async () => {
    const code = `export async function calculate() { return { outputs: {}, trace: {} }; }`;
    const batch = await runCandidateBatch(code, one);
    expect(batch.results[0]?.error).toMatch(/synchronous/);
  });

  it("reports transpile errors as compileError", async () => {
    const batch = await runCandidateBatch("export function calculate( {", one);
    expect(batch.compileError).toMatch(/transpile/i);
    expect(batch.results[0]?.error).toBeTruthy();
  });
});

describe("sandbox: non-finite numbers", () => {
  const code = `
export function calculate(inputs: any) {
  const q = inputs.qty.value;
  return {
    outputs: {
      nan: { kind: "number", value: q / 0 * 0 },
      inf: { kind: "number", value: q / 0 },
      ninf: { kind: "number", value: -q / 0 },
    },
    trace: { nan: [{ cellRef: "Quote!B1", label: "x", value: { kind: "number", value: NaN }, dependsOn: [] }] },
  };
}`;

  it("keeps NaN/±Infinity in memory and reports non_finite divergences with wire-safe examples", async () => {
    const batch = await runCandidateBatch(code, one);
    const r = batch.results[0]!;
    expect(r.error).toBeNull();
    expect(Number.isNaN((r.result!.outputs.nan as { value: number }).value)).toBe(true);
    expect((r.result!.outputs.inf as { value: number }).value).toBe(Infinity);
    expect((r.result!.outputs.ninf as { value: number }).value).toBe(-Infinity);

    const suite: SuiteCase[] = [
      {
        caseId: "c1",
        category: "normal",
        split: "train",
        inputs: { qty: { kind: "number", value: 2 } },
        expected: {
          nan: { kind: "number", value: 0 },
          inf: { kind: "error", code: "#DIV/0!" },
          ninf: { kind: "error", code: "#DIV/0!" },
        },
      },
    ];
    const ev = evaluateCandidate(suite, batch, STANDARD_TOLERANCE);
    expect(ev.trainPassedCases).toBe(0);
    expect(ev.divergencesCount).toBe(1);
    const nanDiv = ev.trainDivergences.find((d) => d.outputId === "nan")!;
    expect(nanDiv.reason).toBe("non_finite_number");
    expect(nanDiv.example.actualCandidate).toEqual({ kind: "string", value: "NaN" });
    expect(nanDiv.example.runtimeError).toBe("Non-finite number returned");
    const infDiv = ev.trainDivergences.find((d) => d.outputId === "inf")!;
    expect(infDiv.example.actualCandidate).toEqual({ kind: "string", value: "Infinity" });

    // The SSE event built from these examples must validate.
    expect(() =>
      NodeEvaluatedEventSchema.parse({
        type: "node_evaluated",
        nodeId: "n",
        track: "tournament",
        passedCases: 0,
        totalCases: 1,
        trainPassedCases: 0,
        trainTotalCases: 1,
        heldOutPassedCases: 0,
        heldOutTotalCases: 0,
        divergencesCount: 1,
        runtimeErrorsCount: 0,
        sandboxLatencyMs: 1,
        sampleDivergences: ev.trainDivergences.map((d) => d.example),
        status: "failed",
      }),
    ).not.toThrow();
    expect(toWireCellValue({ kind: "number", value: -Infinity })).toEqual({ kind: "string", value: "-Infinity" });
  });
});
