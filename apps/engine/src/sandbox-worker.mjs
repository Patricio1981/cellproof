// @ts-check
/**
 * Hermetic sandbox worker for candidate `calculate()` modules.
 *
 * Spawned by `sandbox.ts` with `new Worker(file, { env: {}, resourceLimits })`, so this
 * thread never sees the parent's `process.env`. Candidate code additionally runs inside a
 * fresh V8 context (`vm.createContext(Object.create(null))`) with string/wasm code
 * generation disabled: no `process`, `require`, `fetch`, `WebSocket`, `XMLHttpRequest`,
 * `eval` or `Function`. Inputs cross into the context as a JSON string (parsed by the
 * context's own `JSON`) and results leave it as a JSON string, so no host-realm object
 * (and therefore no host-realm `Function` constructor) is ever reachable from candidate code.
 */
import { parentPort, workerData } from "node:worker_threads";
import { performance } from "node:perf_hooks";
import vm from "node:vm";

const { code, cases, perCaseTimeoutMs, initTimeoutMs } = workerData;
if (!parentPort) throw new Error("sandbox-worker must run as a worker thread");
const port = parentPort;

const NON_FINITE_TAG = "__cp_nf";

/** @param {unknown} err */
function describe(err) {
  try {
    if (err && typeof err === "object" && "message" in err) return String(/** @type {any} */ (err).message);
    return String(err);
  } catch {
    return "Unknown error thrown by candidate";
  }
}

/** @param {string} _key @param {unknown} value */
function reviveNonFinite(_key, value) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === NON_FINITE_TAG) return Number(/** @type {any} */ (value)[NON_FINITE_TAG]);
  }
  return value;
}

const context = vm.createContext(Object.create(null), {
  name: "cellproof-candidate",
  codeGeneration: { strings: false, wasm: false },
  microtaskMode: "afterEvaluate",
});

// Runs first, inside the context: strip dynamic-code / shared-memory globals and poison the
// constructor back-doors (`({}).constructor.constructor`, async/generator function ctors).
const PRELUDE = `
(function () {
  "use strict";
  var g = globalThis;
  var blocked = function () { throw new EvalError("Dynamic code generation is disabled in the CellProof sandbox"); };
  var protos = [
    Object.getPrototypeOf(function () {}),
    Object.getPrototypeOf(async function () {}),
    Object.getPrototypeOf(function* () {}),
    Object.getPrototypeOf(async function* () {}),
  ];
  for (var i = 0; i < protos.length; i++) {
    try { Object.defineProperty(protos[i], "constructor", { value: blocked, writable: false, configurable: false }); } catch (e) {}
  }
  var names = ["eval", "Function", "WebAssembly", "SharedArrayBuffer", "Atomics", "FinalizationRegistry", "WeakRef"];
  for (var j = 0; j < names.length; j++) {
    try { delete g[names[j]]; } catch (e) {}
    try { if (names[j] in g) Object.defineProperty(g, names[j], { value: undefined, writable: false, configurable: false }); } catch (e) {}
  }
  var S = JSON.stringify, P = JSON.parse, isFin = Number.isFinite, Str = String;
  var TAG = ${JSON.stringify(NON_FINITE_TAG)};
  g.__cp_run = function (inputsJson) {
    var calc = g.__cp_calc;
    if (typeof calc !== "function") throw new TypeError("Candidate module does not export a calculate() function");
    var result = calc(P(inputsJson));
    if (result && typeof result.then === "function") throw new TypeError("calculate() must be synchronous (returned a Promise)");
    var out = S(result, function (k, v) {
      if (typeof v === "number" && !isFin(v)) { var o = {}; o[TAG] = Str(v); return o; }
      return v;
    });
    if (typeof out !== "string") throw new TypeError("calculate() returned a non-serializable value");
    return out;
  };
})();
`;

function post(msg) {
  port.postMessage(msg);
}

try {
  vm.runInContext(PRELUDE, context, { timeout: initTimeoutMs, filename: "cellproof-prelude.js" });
  const moduleScript =
    "(function () {\n" +
    "  var module = { exports: {} };\n" +
    "  var exports = module.exports;\n" +
    "  (function (module, exports) {\n" +
    code +
    "\n  })(module, exports);\n" +
    "  var calc = module.exports && module.exports.calculate;\n" +
    "  if (typeof calc !== 'function' && module.exports && module.exports.default && typeof module.exports.default.calculate === 'function') calc = module.exports.default.calculate;\n" +
    "  globalThis.__cp_calc = calc;\n" +
    "})();";
  vm.runInContext(moduleScript, context, { timeout: initTimeoutMs, filename: "candidate.js" });
} catch (err) {
  post({ type: "init_error", error: describe(err) });
  post({ type: "done" });
  process.exit(0);
}

for (const c of cases) {
  const t0 = performance.now();
  try {
    const out = vm.runInContext(`__cp_run(${JSON.stringify(c.inputsJson)})`, context, {
      timeout: perCaseTimeoutMs,
      filename: "candidate-call.js",
    });
    const latencyMs = performance.now() - t0;
    if (typeof out !== "string") throw new TypeError("calculate() returned a non-serializable value");
    post({ type: "case", caseId: c.caseId, ok: true, result: JSON.parse(out, reviveNonFinite), latencyMs });
  } catch (err) {
    post({ type: "case", caseId: c.caseId, ok: false, error: describe(err), latencyMs: performance.now() - t0 });
  }
}
post({ type: "done" });
