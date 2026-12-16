/**
 * Deterministic + Nexus-fuzzed oracle test cases and the stratified 70/30 train/held-out split.
 *
 * Held-out cases are evaluated by the oracle together with train cases, but are NEVER
 * included in `sampleDivergences` or repair prompts (enforced in `tournament.ts`).
 */
import {
  CellValueSchema,
  TEST_CASE_CATEGORIES,
  collectBaselineNameErrors,
  type CasesByCategory,
  type CellRef,
  type CellValue,
  type InputFieldSpec,
  type OracleTestCase,
  type OutputFieldSpec,
  type TestCaseCategory,
} from "@cellproof/contracts";
import type { CaseSplit, SuiteCase } from "./evaluator.js";

export const BASELINE_CASE_ID = "baseline";
export const HELD_OUT_FRACTION = 0.3;
export const MAX_DETERMINISTIC_CASES = 80;
export const MIN_DETERMINISTIC_CASES = 50;
export const MAX_FUZZ_CASES = 30;
export const NON_EXISTENT_STRING = "__NON_EXISTENT__";

// ---------------------------------------------------------------------------------------------
// Deterministic PRNG

export function hashString(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------------------------
// Domain helpers

const num = (value: number): CellValue => ({ kind: "number", value });
const str = (value: string): CellValue => ({ kind: "string", value });
const EMPTY: CellValue = { kind: "empty" };

function round(n: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

/** Whether a value lies inside the declared domain of an input (case-insensitive for enums). */
export function isInDomain(spec: InputFieldSpec, v: CellValue): boolean {
  if (v.kind === "empty") return spec.allowEmpty;
  if (v.kind === "error") return false;
  switch (spec.valueType) {
    case "number":
      if (v.kind !== "number" || !Number.isFinite(v.value)) return false;
      if (spec.min !== undefined && v.value < spec.min) return false;
      if (spec.max !== undefined && v.value > spec.max) return false;
      return true;
    case "boolean":
      return v.kind === "boolean";
    case "enum": {
      if (v.kind !== "string") return false;
      const opts = spec.enumOptions ?? [];
      return opts.some((o) => o.toLowerCase() === v.value.toLowerCase());
    }
    case "string":
      return v.kind === "string" && v.value !== "" && v.value !== NON_EXISTENT_STRING;
  }
}

interface Variant {
  label: string;
  value: CellValue;
  category: TestCaseCategory;
}

function defaultNumber(spec: InputFieldSpec): number {
  return spec.defaultValue.kind === "number" ? spec.defaultValue.value : (spec.min ?? 0);
}

function defaultString(spec: InputFieldSpec): string {
  if (spec.defaultValue.kind === "string") return spec.defaultValue.value;
  return spec.enumOptions?.[0] ?? "";
}

/** Single-input variants (other inputs stay at their default). */
function variantsFor(spec: InputFieldSpec): Variant[] {
  const out: Variant[] = [];
  const add = (label: string, value: CellValue, category: TestCaseCategory) => out.push({ label, value, category });
  switch (spec.valueType) {
    case "number": {
      const d = defaultNumber(spec);
      add("0", num(0), "boundary");
      add("-1", num(-1), "boundary");
      if (spec.min !== undefined) {
        add("min", num(spec.min), "boundary");
        add("min-1", num(spec.min - 1), "invalid");
      }
      if (spec.max !== undefined) {
        add("max", num(spec.max), "boundary");
        add("max+1", num(spec.max + 1), "invalid");
      }
      // Half / .005 values trigger Excel ROUND half-away-from-zero traps.
      add("default+0.5", num(round(Math.trunc(d) + 0.5, 6)), "normal");
      add("2.5", num(2.5), "normal");
      add("-2.5", num(-2.5), "normal");
      add("default+0.005", num(round(Math.trunc(d) + 0.005, 6)), "normal");
      add("1.005", num(1.005), "normal");
      add("-0.005", num(-0.005), "normal");
      // Large magnitude (just under max when bounded, so it does not duplicate `max`).
      add("large", num(spec.max !== undefined ? (spec.max >= 1 ? spec.max - 0.5 : spec.max / 2) : 1e9), "boundary");
      add("very-large", num(1e12), "boundary");
      add("small", num(1e-9), "boundary");
      add("2x-default", num(round(d * 2, 6)), "normal");
      if (spec.min !== undefined && spec.max !== undefined) {
        add("mid", num(round((spec.min + spec.max) / 2, 6)), "normal");
        add("mid+0.5", num(round(Math.trunc((spec.min + spec.max) / 2) + 0.5, 6)), "normal");
      }
      add("empty", EMPTY, "boundary");
      add("empty-string", str(""), "invalid");
      break;
    }
    case "enum": {
      const opts = spec.enumOptions ?? [];
      for (const o of opts) add(`opt:${o}`, str(o), "normal");
      for (const o of opts) {
        if (o.toLowerCase() !== o) add(`lower:${o}`, str(o.toLowerCase()), "boundary");
        if (o.toUpperCase() !== o) add(`upper:${o}`, str(o.toUpperCase()), "boundary");
      }
      add("empty-string", str(""), "invalid");
      add("non-existent", str(NON_EXISTENT_STRING), "invalid");
      add("empty", EMPTY, "boundary");
      break;
    }
    case "string": {
      const d = defaultString(spec);
      if (d !== "") {
        if (d.toLowerCase() !== d) add("lower", str(d.toLowerCase()), "boundary");
        if (d.toUpperCase() !== d) add("upper", str(d.toUpperCase()), "boundary");
        add("padded", str(` ${d} `), "boundary");
      }
      add("empty-string", str(""), "invalid");
      add("non-existent", str(NON_EXISTENT_STRING), "invalid");
      add("empty", EMPTY, "boundary");
      break;
    }
    case "boolean": {
      add("true", { kind: "boolean", value: true }, "normal");
      add("false", { kind: "boolean", value: false }, "normal");
      add("empty", EMPTY, "boundary");
      break;
    }
  }
  // Out-of-domain values become `invalid` and are only kept when the input allows them.
  return out
    .map((v) => (isInDomain(spec, v.value) ? v : { ...v, category: "invalid" as const }))
    .filter((v) => v.category !== "invalid" || spec.allowInvalid);
}

/** In-domain extreme values used for combinatorial boundary pairs. */
function extremes(spec: InputFieldSpec): { lo: CellValue; hi: CellValue } | null {
  if (spec.valueType === "number") {
    const d = defaultNumber(spec);
    const lo = spec.min ?? 0;
    const hi = spec.max ?? (d !== 0 ? Math.abs(d) * 10 : 1000);
    return { lo: num(lo), hi: num(hi) };
  }
  if (spec.valueType === "enum" && (spec.enumOptions?.length ?? 0) >= 2) {
    const opts = spec.enumOptions!;
    return { lo: str(opts[0]!), hi: str(opts[opts.length - 1]!) };
  }
  if (spec.valueType === "boolean") return { lo: { kind: "boolean", value: false }, hi: { kind: "boolean", value: true } };
  return null;
}

/** A random in-domain value for mixed "normal" cases. */
function randomInDomain(spec: InputFieldSpec, rng: () => number): CellValue {
  switch (spec.valueType) {
    case "number": {
      const d = defaultNumber(spec);
      const lo = spec.min ?? Math.min(0, d);
      const hi = spec.max ?? Math.max(lo + 10, Math.abs(d) * 3 + 10);
      const decimals = rng() < 0.5 ? 0 : 2;
      return num(round(lo + rng() * (hi - lo), decimals));
    }
    case "enum": {
      const opts = spec.enumOptions ?? [];
      return opts.length > 0 ? str(opts[Math.floor(rng() * opts.length)]!) : spec.defaultValue;
    }
    case "boolean":
      return { kind: "boolean", value: rng() < 0.5 };
    case "string":
      return spec.defaultValue;
  }
}

function inputsKey(inputs: Record<string, CellValue>): string {
  return JSON.stringify(Object.keys(inputs).sort().map((k) => [k, inputs[k]]));
}

export function defaultInputs(inputs: InputFieldSpec[]): Record<string, CellValue> {
  const out: Record<string, CellValue> = {};
  for (const i of inputs) out[i.id] = i.defaultValue;
  return out;
}

/** ~50–80 deterministic cases: baseline, per-input edges, boundary pairs and seeded mixes. */
export function generateDeterministicCases(inputs: InputFieldSpec[], seed: number): OracleTestCase[] {
  const base = defaultInputs(inputs);
  const seen = new Set<string>();
  const cases: OracleTestCase[] = [];
  const push = (caseId: string, category: TestCaseCategory, overrides: Record<string, CellValue>) => {
    const caseInputs = { ...base, ...overrides };
    const key = inputsKey(caseInputs);
    if (seen.has(key)) return false;
    seen.add(key);
    cases.push({ caseId, category, inputs: caseInputs });
    return true;
  };

  push(BASELINE_CASE_ID, "normal", {});

  // Per-input variants interleaved round-robin so trimming keeps every input covered.
  const perInput = inputs.map((spec) => variantsFor(spec).map((v) => ({ spec, v })));
  const singles: Array<{ caseId: string; category: TestCaseCategory; overrides: Record<string, CellValue> }> = [];
  for (let i = 0; perInput.some((l) => i < l.length); i++) {
    for (const list of perInput) {
      const item = list[i];
      if (item) singles.push({ caseId: `${item.spec.id}:${item.v.label}`, category: item.v.category, overrides: { [item.spec.id]: item.v.value } });
    }
  }
  for (const s of singles) {
    if (cases.length >= MAX_DETERMINISTIC_CASES) break;
    push(s.caseId, s.category, s.overrides);
  }

  // Combinatorial boundary pairs between principal inputs.
  const principal = inputs.filter((i) => extremes(i) !== null).slice(0, 4);
  for (let a = 0; a < principal.length; a++) {
    for (let b = a + 1; b < principal.length; b++) {
      if (cases.length >= MAX_DETERMINISTIC_CASES) break;
      const A = principal[a]!;
      const B = principal[b]!;
      const ea = extremes(A)!;
      const eb = extremes(B)!;
      push(`pair:${A.id}=lo,${B.id}=hi`, "boundary", { [A.id]: ea.lo, [B.id]: eb.hi });
      push(`pair:${A.id}=hi,${B.id}=lo`, "boundary", { [A.id]: ea.hi, [B.id]: eb.lo });
      push(`pair:${A.id}=hi,${B.id}=hi`, "boundary", { [A.id]: ea.hi, [B.id]: eb.hi });
    }
  }

  // Seeded in-domain mixes ("normal") until the minimum suite size is reached.
  const rng = mulberry32(seed ^ hashString("mix"));
  const target = Math.min(MAX_DETERMINISTIC_CASES, Math.max(MIN_DETERMINISTIC_CASES, cases.length + 8));
  let attempts = 0;
  let n = 1;
  while (cases.length < target && attempts < 500 && inputs.length > 0) {
    attempts++;
    const overrides: Record<string, CellValue> = {};
    for (const spec of inputs) overrides[spec.id] = randomInDomain(spec, rng);
    if (push(`mix:${String(n).padStart(2, "0")}`, "normal", overrides)) n++;
  }
  return cases.slice(0, MAX_DETERMINISTIC_CASES);
}

// ---------------------------------------------------------------------------------------------
// Nexus fuzz cases

function coerceFuzzValue(spec: InputFieldSpec, raw: unknown): CellValue | null {
  if (raw === null || raw === undefined) return EMPTY;
  if (typeof raw === "object") {
    const parsed = CellValueSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }
  if (typeof raw === "number") return Number.isFinite(raw) ? num(raw) : null;
  if (typeof raw === "boolean") return { kind: "boolean", value: raw };
  if (typeof raw === "string") {
    if (spec.valueType === "number" && raw.trim() !== "" && Number.isFinite(Number(raw))) return num(Number(raw));
    if (spec.valueType === "boolean" && /^(true|false)$/i.test(raw)) return { kind: "boolean", value: /^true$/i.test(raw) };
    return str(raw);
  }
  return null;
}

/** Extracts the first JSON object/array from an LLM response. */
export function extractJson(text: string): unknown {
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidates = [fence?.[1], text];
  for (const c of candidates) {
    if (!c) continue;
    const start = c.search(/[[{]/);
    if (start < 0) continue;
    const open = c[start]!;
    const close = open === "{" ? "}" : "]";
    const end = c.lastIndexOf(close);
    if (end <= start) continue;
    try {
      return JSON.parse(c.slice(start, end + 1));
    } catch {
      /* try next */
    }
  }
  return null;
}

/**
 * Converts the fuzzer's JSON into `fuzz` cases (max 30), filling missing inputs with defaults,
 * dropping out-of-domain values unless the input allows them, and de-duplicating.
 */
export function parseFuzzCases(
  llmText: string,
  inputs: InputFieldSpec[],
  existing: OracleTestCase[],
  max = MAX_FUZZ_CASES,
): OracleTestCase[] {
  const json = extractJson(llmText);
  const list: unknown[] = Array.isArray(json)
    ? json
    : json && typeof json === "object" && Array.isArray((json as { cases?: unknown }).cases)
      ? ((json as { cases: unknown[] }).cases)
      : [];
  const base = defaultInputs(inputs);
  const seen = new Set(existing.map((c) => inputsKey(c.inputs)));
  const out: OracleTestCase[] = [];
  for (const item of list) {
    if (out.length >= max) break;
    if (!item || typeof item !== "object") continue;
    const rawInputs = ((item as { inputs?: unknown }).inputs ?? item) as Record<string, unknown>;
    if (!rawInputs || typeof rawInputs !== "object") continue;
    const caseInputs: Record<string, CellValue> = { ...base };
    let ok = true;
    for (const spec of inputs) {
      if (!(spec.id in rawInputs)) continue;
      const v = coerceFuzzValue(spec, rawInputs[spec.id]);
      if (v === null || (!isInDomain(spec, v) && !spec.allowInvalid)) {
        ok = false;
        break;
      }
      caseInputs[spec.id] = v;
    }
    if (!ok) continue;
    const key = inputsKey(caseInputs);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ caseId: `fuzz:${String(out.length + 1).padStart(2, "0")}`, category: "fuzz", inputs: caseInputs });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Deterministic multi-factor fuzz cases

/** Default cap for `generateDeterministicFuzzCases` (the tournament tops up LLM fuzz to 30). */
export const MAX_DETERMINISTIC_FUZZ_CASES = 14;

const sameValue = (a: CellValue, b: CellValue): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Edge values for one input: numeric borders (`0`, `99`, `100`, negatives, `.5` decimals, large,
 * `empty`) and text variants (lowercase / UPPERCASE / padded `" Rush "` / unknown `"Express"`),
 * kept only when in-domain or explicitly allowed by `allowInvalid` / `allowEmpty`.
 */
function fuzzValuePool(spec: InputFieldSpec): CellValue[] {
  const out: CellValue[] = [];
  const add = (v: CellValue) => {
    if (sameValue(v, spec.defaultValue)) return;
    if (!isInDomain(spec, v) && !spec.allowInvalid) return;
    if (!out.some((o) => sameValue(o, v))) out.push(v);
  };
  switch (spec.valueType) {
    case "number": {
      for (const n of [0, 99, 100, -1, 0.5, 1_000_000]) add(num(n));
      if (spec.allowEmpty) add(EMPTY);
      break;
    }
    case "enum":
    case "string": {
      const d = defaultString(spec);
      if (d !== "") {
        add(str(d.toLowerCase()));
        add(str(d.toUpperCase()));
        add(str(` ${d.trim()} `));
      }
      if (spec.valueType === "enum") for (const o of spec.enumOptions ?? []) add(str(o));
      add(str("Express")); // unknown key: only kept when in-domain (free text) or allowInvalid
      if (spec.allowEmpty) add(EMPTY);
      break;
    }
    case "boolean":
      add({ kind: "boolean", value: true });
      add({ kind: "boolean", value: false });
      break;
  }
  return out;
}

/**
 * Deterministic `category: "fuzz"` cases that vary **2–3 inputs at once** (single-factor only as
 * a fallback when the workbook has a single input), so every live run has real multi-factor fuzz
 * coverage even when the LLM `fuzz_gen` call times out or returns a partial list. Deduplicated
 * against `existing` (typically the deterministic suite plus any LLM fuzz cases).
 */
export function generateDeterministicFuzzCases(
  inputs: InputFieldSpec[],
  seed: number,
  existing: OracleTestCase[] = [],
  max = MAX_DETERMINISTIC_FUZZ_CASES,
): OracleTestCase[] {
  if (inputs.length === 0 || max <= 0) return [];
  const base = defaultInputs(inputs);
  const seen = new Set(existing.map((c) => inputsKey(c.inputs)));
  seen.add(inputsKey(base));
  const pools = inputs
    .map((spec) => ({ spec, values: fuzzValuePool(spec) }))
    .filter((p) => p.values.length > 0);
  if (pools.length === 0) return [];

  const rng = mulberry32((seed ^ hashString("det-fuzz")) >>> 0);
  const pick = <T>(list: T[]): T => list[Math.floor(rng() * list.length)]!;
  const cases: OracleTestCase[] = [];
  let attempts = 0;
  while (cases.length < max && attempts < max * 40) {
    attempts++;
    // 2 factors by default, a third ~a third of the time (when there are ≥3 inputs).
    const k = Math.min(pools.length, pools.length >= 3 && rng() < 1 / 3 ? 3 : 2);
    const chosen: typeof pools = [];
    const used = new Set<number>();
    while (chosen.length < k) {
      const idx = Math.floor(rng() * pools.length);
      if (used.has(idx)) continue;
      used.add(idx);
      chosen.push(pools[idx]!);
    }
    const overrides: Record<string, CellValue> = {};
    for (const p of chosen) overrides[p.spec.id] = pick(p.values);
    const caseInputs = { ...base, ...overrides };
    const key = inputsKey(caseInputs);
    if (seen.has(key)) continue;
    seen.add(key);
    cases.push({
      caseId: `fuzz-det:${String(cases.length + 1).padStart(2, "0")}`,
      category: "fuzz",
      inputs: caseInputs,
    });
  }
  return cases;
}

// ---------------------------------------------------------------------------------------------
// Stratified 70/30 split

/**
 * Deterministic stratified split: per category, cases (except `baseline`, which is always
 * `train`) are shuffled with a seeded PRNG and `round(30%)` of the category goes to held-out.
 */
export function splitCases(cases: OracleTestCase[], seed: number): Map<string, CaseSplit> {
  const split = new Map<string, CaseSplit>();
  for (const category of TEST_CASE_CATEGORIES) {
    const inCat = cases.filter((c) => c.category === category);
    const ids = inCat.map((c) => c.caseId).filter((id) => id !== BASELINE_CASE_ID).sort();
    const rng = mulberry32((seed ^ hashString(category)) >>> 0);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    }
    const nHeld = Math.min(ids.length, Math.round(inCat.length * HELD_OUT_FRACTION));
    ids.forEach((id, idx) => split.set(id, idx < nHeld ? "heldOut" : "train"));
    if (inCat.some((c) => c.caseId === BASELINE_CASE_ID)) split.set(BASELINE_CASE_ID, "train");
  }
  return split;
}

export function countByCategory(cases: Array<{ category: TestCaseCategory }>): CasesByCategory {
  const counts = { normal: 0, boundary: 0, fuzz: 0, invalid: 0 } as CasesByCategory;
  for (const c of cases) counts[c.category] = (counts[c.category] ?? 0) + 1;
  return counts;
}

// ---------------------------------------------------------------------------------------------
// #NAME? baseline guard

export interface BaselineGuard {
  unsupportedOutputIds: string[];
  unsupportedIntermediateRefs: CellRef[];
  blockingReasons: string[];
  outOfScopeWarnings: string[];
}

/**
 * If the oracle returns `#NAME?` for an output (or intermediate) on `baseline`, that output is
 * unsupported by the oracle. `#NAME? === #NAME?` is never a valid match (see `compareWithGuard`).
 */
export function applyBaselineNameGuard(
  baselineOutputs: Record<string, CellValue>,
  baselineIntermediates: Record<CellRef, CellValue> | undefined,
  outputs: OutputFieldSpec[],
): BaselineGuard {
  const { outputIds, intermediateRefs } = collectBaselineNameErrors(baselineOutputs, baselineIntermediates);
  const byId = new Map(outputs.map((o) => [o.id, o]));
  const blockingReasons: string[] = [];
  const outOfScopeWarnings: string[] = [];
  for (const id of outputIds) {
    const o = byId.get(id);
    const msg = `Output "${id}"${o ? ` (${o.cellRef})` : ""} evaluates to #NAME? in the LibreOffice baseline: unsupported by the oracle, cannot be verified.`;
    blockingReasons.push(msg);
    outOfScopeWarnings.push(msg);
  }
  if (intermediateRefs.length > 0) {
    outOfScopeWarnings.push(
      `Intermediate cells evaluate to #NAME? in the LibreOffice baseline (unsupported function): ${intermediateRefs.slice(0, 10).join(", ")}${intermediateRefs.length > 10 ? ", …" : ""}.`,
    );
  }
  return { unsupportedOutputIds: outputIds, unsupportedIntermediateRefs: intermediateRefs, blockingReasons, outOfScopeWarnings };
}

// ---------------------------------------------------------------------------------------------
// Certificate helpers

export function testedDomainSummary(inputs: InputFieldSpec[], suite: SuiteCase[]) {
  return inputs.map((spec) => {
    const nums = new Set<number>();
    const strs = new Set<string>();
    const bools = new Set<boolean>();
    let empty = false;
    for (const c of suite) {
      const v = c.inputs[spec.id];
      if (!v) continue;
      if (v.kind === "number") nums.add(v.value);
      else if (v.kind === "string") strs.add(v.value);
      else if (v.kind === "boolean") bools.add(v.value);
      else if (v.kind === "empty") empty = true;
    }
    const parts: string[] = [];
    if (nums.size > 0) {
      const arr = [...nums];
      parts.push(`numbers in [${Math.min(...arr)}, ${Math.max(...arr)}] (${nums.size} distinct)`);
    }
    if (strs.size > 0) {
      const arr = [...strs].map((s) => JSON.stringify(s));
      parts.push(`strings {${arr.slice(0, 12).join(", ")}${arr.length > 12 ? `, … +${arr.length - 12}` : ""}}`);
    }
    if (bools.size > 0) parts.push(`booleans {${[...bools].map((b) => (b ? "TRUE" : "FALSE")).join(", ")}}`);
    if (empty) parts.push("empty");
    return {
      inputId: spec.id,
      cellRef: spec.cellRef,
      valueType: spec.valueType,
      testedRangeOrValues: parts.join("; ") || "not exercised",
    };
  });
}
