import { transform } from "sucrase";
import type { CalculateResult, CellValue } from "@cellproof/contracts";

/**
 * In-browser execution of the verified candidate's `calculate(inputs)`.
 *
 * `artifact.codeTs` is transpiled with sucrase (`typescript` + `imports` → CommonJS),
 * then evaluated with a CommonJS shim. Imports are refused (generated code must be pure).
 *
 * In real browsers the code runs inside a dedicated Web Worker created from a Blob:
 * it cannot reach `localStorage`/`sessionStorage` (where the BYOK key lives) or the DOM,
 * and a hung calculation is terminated after {@link CALC_TIMEOUT_MS}.
 * Environments without Workers (tests / jsdom) fall back to in-thread evaluation.
 */

export const CALC_TIMEOUT_MS = 2000;

export function transpileCandidate(codeTs: string): string {
  return transform(codeTs, { transforms: ["typescript", "imports"], production: true }).code;
}

const SHADOWED_GLOBALS = [
  "window",
  "self",
  "document",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "navigator",
  "importScripts",
] as const;

/** Evaluate transpiled CommonJS and return its `calculate` export. */
export function loadCalculateFromJs(jsCode: string): (inputs: Record<string, CellValue>) => CalculateResult {
  const module: { exports: Record<string, unknown> } = { exports: {} };
  const requireShim = (name: string) => {
    throw new Error(`Generated code must not import modules (attempted to import "${name}")`);
  };
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const factory = new Function(
    "module",
    "exports",
    "require",
    ...SHADOWED_GLOBALS,
    `"use strict";\n${jsCode}\n;return module.exports;`,
  ) as (...args: unknown[]) => Record<string, unknown>;
  const exportsObj = factory(module, module.exports, requireShim, ...SHADOWED_GLOBALS.map(() => undefined));
  const direct = exportsObj.calculate;
  const viaDefault = (exportsObj.default as { calculate?: unknown } | undefined)?.calculate;
  const calc = typeof direct === "function" ? direct : typeof viaDefault === "function" ? viaDefault : null;
  if (!calc) throw new Error("Generated code does not export a `calculate` function");
  return calc as (inputs: Record<string, CellValue>) => CalculateResult;
}

/** Transpile `codeTs` with sucrase and return the candidate's `calculate` (in-thread). */
export function compileCalculate(codeTs: string): (inputs: Record<string, CellValue>) => CalculateResult {
  return loadCalculateFromJs(transpileCandidate(codeTs));
}

export function validateCalculateResult(value: unknown): CalculateResult {
  if (!value || typeof value !== "object") throw new Error("calculate() must return { outputs, trace }");
  const v = value as { outputs?: unknown; trace?: unknown };
  if (!v.outputs || typeof v.outputs !== "object") throw new Error("calculate() result is missing `outputs`");
  return { outputs: v.outputs as CalculateResult["outputs"], trace: (v.trace ?? {}) as CalculateResult["trace"] };
}

export interface Calculator {
  run(inputs: Record<string, CellValue>): Promise<CalculateResult>;
  dispose(): void;
  readonly mode: "worker" | "in-thread";
}

const WORKER_SOURCE = `
"use strict";
let calc = null;
const SHADOW = ${JSON.stringify(SHADOWED_GLOBALS)};
self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === "init") {
    try {
      const module = { exports: {} };
      const req = (n) => { throw new Error('Generated code must not import modules (attempted to import "' + n + '")'); };
      const factory = new Function("module", "exports", "require", ...SHADOW, '"use strict";\\n' + msg.code + '\\n;return module.exports;');
      const ex = factory(module, module.exports, req, ...SHADOW.map(() => undefined));
      calc = typeof ex.calculate === "function" ? ex.calculate : (ex.default && typeof ex.default.calculate === "function" ? ex.default.calculate : null);
      if (!calc) throw new Error("Generated code does not export a \`calculate\` function");
      self.postMessage({ type: "ready" });
    } catch (err) {
      self.postMessage({ type: "init_error", message: String(err && err.message || err) });
    }
    return;
  }
  if (msg.type === "run") {
    try {
      const result = calc(msg.inputs);
      self.postMessage({ type: "result", id: msg.id, result: JSON.parse(JSON.stringify(result, (k, v) => typeof v === "number" && !Number.isFinite(v) ? { __nonFinite: String(v) } : v)) });
    } catch (err) {
      self.postMessage({ type: "error", id: msg.id, message: String(err && err.message || err) });
    }
  }
};
`;

function reviveNonFinite<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (_k, v: unknown) => {
    if (v && typeof v === "object" && "__nonFinite" in v) {
      return Number((v as { __nonFinite: string }).__nonFinite);
    }
    return v;
  }) as T;
}

function createInThreadCalculator(codeTs: string): Calculator {
  const calc = compileCalculate(codeTs);
  return {
    mode: "in-thread",
    run: async (inputs) => validateCalculateResult(calc(structuredCloneSafe(inputs))),
    dispose: () => {},
  };
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function createWorkerCalculator(codeTs: string): Calculator {
  const js = transpileCandidate(codeTs);
  const blobUrl = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
  let worker: Worker | null = null;
  let ready: Promise<void> | null = null;
  let seq = 0;
  const pending = new Map<number, { resolve: (r: CalculateResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

  const boot = () => {
    const w = new Worker(blobUrl);
    worker = w;
    ready = new Promise<void>((resolve, reject) => {
      w.onmessage = (e: MessageEvent) => {
        const msg = e.data as
          | { type: "ready" }
          | { type: "init_error"; message: string }
          | { type: "result"; id: number; result: unknown }
          | { type: "error"; id: number; message: string };
        if (msg.type === "ready") return resolve();
        if (msg.type === "init_error") return reject(new Error(msg.message));
        const p = pending.get(msg.id);
        if (!p) return;
        clearTimeout(p.timer);
        pending.delete(msg.id);
        if (msg.type === "result") {
          try {
            p.resolve(validateCalculateResult(reviveNonFinite(msg.result)));
          } catch (err) {
            p.reject(err as Error);
          }
        } else p.reject(new Error(msg.message));
      };
      w.onerror = (e) => reject(new Error(e.message || "Worker failed to start"));
    });
    // Init failures surface through run(); avoid an unhandled-rejection warning meanwhile.
    ready.catch(() => {});
    w.postMessage({ type: "init", code: js });
  };
  boot();

  return {
    mode: "worker",
    async run(inputs) {
      if (!worker || !ready) boot();
      await ready;
      const id = ++seq;
      return new Promise<CalculateResult>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          worker?.terminate();
          worker = null;
          ready = null;
          reject(new Error(`calculate() timed out after ${CALC_TIMEOUT_MS} ms`));
        }, CALC_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        worker?.postMessage({ type: "run", id, inputs });
      });
    },
    dispose() {
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
      worker?.terminate();
      worker = null;
      URL.revokeObjectURL(blobUrl);
    },
  };
}

export function createCalculator(codeTs: string): Calculator {
  const canUseWorker =
    typeof Worker !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
  return canUseWorker ? createWorkerCalculator(codeTs) : createInThreadCalculator(codeTs);
}
