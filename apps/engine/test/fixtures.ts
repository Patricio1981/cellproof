/**
 * Test fixtures: a toy "print quote" workbook with a JS reference oracle (mimicking
 * LibreOffice semantics), candidate modules of varying quality, and a scripted LLM.
 */
import type {
  CellValue,
  EvaluateBatchRequest,
  EvaluateBatchResponse,
  InputFieldSpec,
  InspectResponse,
  NexusCallTelemetry,
  OutputFieldSpec,
} from "@cellproof/contracts";
import { buildTelemetry, type ChatRequest, type ChatResult, type LlmClient } from "../src/nexus-client.js";
import type { OracleClient } from "../src/oracle-client.js";

export const WORKBOOK_HASH = "a".repeat(64);

export const INPUTS: InputFieldSpec[] = [
  {
    id: "qty",
    cellRef: "Quote!B2",
    label: "Quantity",
    valueType: "number",
    defaultValue: { kind: "number", value: 10 },
    min: -10,
    max: 1000,
    allowEmpty: true,
    allowInvalid: true,
  },
  {
    id: "unitPrice",
    cellRef: "Quote!B3",
    label: "Unit price",
    valueType: "number",
    defaultValue: { kind: "number", value: 2.5 },
    min: 0,
    max: 100,
    allowEmpty: false,
    allowInvalid: false,
  },
  {
    id: "tier",
    cellRef: "Quote!B4",
    label: "Urgency",
    valueType: "enum",
    defaultValue: { kind: "string", value: "Standard" },
    enumOptions: ["Standard", "Rush"],
    allowEmpty: true,
    allowInvalid: true,
  },
];

export const OUTPUTS: OutputFieldSpec[] = [
  { id: "subtotal", cellRef: "Quote!B6", label: "Subtotal", valueType: "number", formula: "=ROUND(B2*B3,0)", dependencyRefs: ["Quote!B2", "Quote!B3"] },
  { id: "total", cellRef: "Quote!B7", label: "Total", valueType: "mixed", formula: "=B6*VLOOKUP(B4,Rates!A1:B2,2,FALSE)", dependencyRefs: ["Quote!B6", "Quote!B4"] },
];

export const INSPECT: InspectResponse = {
  workbookHash: WORKBOOK_HASH,
  filename: "toy-quote.xlsx",
  sheets: [
    {
      name: "Quote",
      maxRow: 7,
      maxCol: 2,
      cells: [
        { ref: "Quote!B2", row: 2, col: 2, cachedValue: { kind: "number", value: 10 }, formattedValue: "10" },
        { ref: "Quote!B3", row: 3, col: 2, cachedValue: { kind: "number", value: 2.5 }, formattedValue: "2.5" },
        { ref: "Quote!B4", row: 4, col: 2, cachedValue: { kind: "string", value: "Standard" }, formattedValue: "Standard" },
        { ref: "Quote!B6", row: 6, col: 2, rawFormula: "=ROUND(B2*B3,0)", cachedValue: { kind: "number", value: 25 }, formattedValue: "25" },
        { ref: "Quote!B7", row: 7, col: 2, rawFormula: "=B6*VLOOKUP(B4,Rates!A1:B2,2,FALSE)", cachedValue: { kind: "number", value: 25 }, formattedValue: "25" },
      ],
    },
    {
      name: "Rates",
      maxRow: 2,
      maxCol: 2,
      cells: [
        { ref: "Rates!A1", row: 1, col: 1, cachedValue: { kind: "string", value: "Standard" }, formattedValue: "Standard" },
        { ref: "Rates!B1", row: 1, col: 2, cachedValue: { kind: "number", value: 1 }, formattedValue: "1" },
        { ref: "Rates!A2", row: 2, col: 1, cachedValue: { kind: "string", value: "Rush" }, formattedValue: "Rush" },
        { ref: "Rates!B2", row: 2, col: 2, cachedValue: { kind: "number", value: 1.5 }, formattedValue: "1.5" },
      ],
    },
  ],
  dependencyGraph: {
    "Quote!B6": ["Quote!B2", "Quote!B3"],
    "Quote!B7": ["Quote!B6", "Quote!B4", "Rates!A1:B2"],
  },
  formulaAudit: {
    whitelistedFunctions: ["ROUND", "VLOOKUP"],
    bestEffortFunctions: [],
    volatileFunctions: [],
    blockedFunctions: [],
    hasMacros: false,
    hasExternalLinks: false,
    blockingReasons: [],
    warnings: [],
  },
  suggestedInputs: INPUTS,
  suggestedOutputs: OUTPUTS,
  inspectLatencyMs: 12,
};

// ------------------------------------------------------------------ reference oracle

type Num = { n: number } | { err: CellValue };
function toNum(v: CellValue | undefined): Num {
  if (!v || v.kind === "empty") return { n: 0 };
  if (v.kind === "number") return { n: v.value };
  if (v.kind === "boolean") return { n: v.value ? 1 : 0 };
  if (v.kind === "error") return { err: v };
  return { err: { kind: "error", code: "#VALUE!" } };
}

function excelRound0(x: number): number {
  return Math.sign(x) * Math.floor(Math.abs(x) + 0.5 + 1e-12);
}

export function referenceOracle(inputs: Record<string, CellValue>): Record<string, CellValue> {
  const q = toNum(inputs.qty);
  const p = toNum(inputs.unitPrice);
  let subtotal: CellValue;
  if ("err" in q) subtotal = q.err;
  else if ("err" in p) subtotal = p.err;
  else subtotal = { kind: "number", value: excelRound0(q.n * p.n) };
  const tier = inputs.tier;
  let rate: CellValue;
  if (tier?.kind === "string" && tier.value.toLowerCase() === "standard") rate = { kind: "number", value: 1 };
  else if (tier?.kind === "string" && tier.value.toLowerCase() === "rush") rate = { kind: "number", value: 1.5 };
  else rate = { kind: "error", code: "#N/A" };
  let total: CellValue;
  if (subtotal.kind === "error") total = subtotal;
  else if (rate.kind === "error") total = rate;
  else total = { kind: "number", value: (subtotal as { value: number }).value * (rate as { value: number }).value };
  return { subtotal, total };
}

export interface FakeOracleOptions {
  /** Override the expected outputs (e.g. to inject #NAME?). */
  transform?: (outputs: Record<string, CellValue>, caseId: string) => Record<string, CellValue>;
  version?: string;
}

export class FakeOracle implements OracleClient {
  readonly requests: EvaluateBatchRequest[] = [];
  constructor(private readonly options: FakeOracleOptions = {}) {}

  async inspect(): Promise<InspectResponse> {
    return INSPECT;
  }

  async evaluateBatch(request: EvaluateBatchRequest): Promise<EvaluateBatchResponse> {
    this.requests.push(request);
    const results = request.cases.map((c) => {
      const base = referenceOracle(c.inputs);
      return { caseId: c.caseId, outputs: this.options.transform ? this.options.transform(base, c.caseId) : base };
    });
    const intermediatesByCaseId: Record<string, Record<string, CellValue>> = {};
    for (const id of request.captureIntermediatesForCaseIds ?? []) {
      const r = results.find((x) => x.caseId === id);
      if (!r) continue;
      intermediatesByCaseId[id] = Object.fromEntries(
        (request.intermediateRefs ?? []).map((ref) => [ref, ref === "Quote!B6" ? r.outputs.subtotal! : r.outputs.total!]),
      );
    }
    return {
      engineUsed: "pyuno",
      libreofficeVersion: this.options.version ?? "LibreOffice 25.2.3.2",
      cacheHit: true,
      totalLatencyMs: 42,
      perCaseAvgMs: 0.5,
      results,
      intermediatesByCaseId: intermediatesByCaseId as EvaluateBatchResponse["intermediatesByCaseId"],
    };
  }
}

// ------------------------------------------------------------------ candidate modules

const HEADER = `
type CellValue =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "empty" }
  | { kind: "error"; code: string };
`;

function candidate(roundFn: string, tierMatch: string, extra = ""): string {
  return `${HEADER}
function toNum(v: CellValue | undefined): number | CellValue {
  if (!v || v.kind === "empty") return 0;
  if (v.kind === "number") return v.value;
  if (v.kind === "boolean") return v.value ? 1 : 0;
  if (v.kind === "error") return v;
  return { kind: "error", code: "#VALUE!" };
}
${roundFn}
export function calculate(inputs: Record<string, CellValue>) {
  ${extra}
  const q = toNum(inputs.qty);
  const p = toNum(inputs.unitPrice);
  let subtotal: CellValue;
  if (typeof q !== "number") subtotal = q;
  else if (typeof p !== "number") subtotal = p;
  else subtotal = { kind: "number", value: round0(q * p) };
  const t = inputs.tier;
  let rate: number | null = null;
  if (t && t.kind === "string") {
    ${tierMatch}
  }
  let total: CellValue;
  if (subtotal.kind === "error") total = subtotal;
  else if (rate === null) total = { kind: "error", code: "#N/A" };
  else total = { kind: "number", value: (subtotal as any).value * rate };
  return {
    outputs: { subtotal, total },
    trace: { total: [{ cellRef: "Quote!B6", label: "Subtotal", value: subtotal, dependsOn: ["Quote!B2", "Quote!B3"] }] },
  };
}
`;
}

const EXCEL_ROUND = `function round0(x: number) { return Math.sign(x) * Math.floor(Math.abs(x) + 0.5 + 1e-12); }`;
const NAIVE_ROUND = `function round0(x: number) { return Math.round(x); }`;
const CASE_INSENSITIVE = `const k = t.value.toLowerCase(); if (k === "standard") rate = 1; else if (k === "rush") rate = 1.5;`;
const CASE_SENSITIVE = `if (t.value === "Standard") rate = 1; else if (t.value === "Rush") rate = 1.5;`;

export const CORRECT_CODE = candidate(EXCEL_ROUND, CASE_INSENSITIVE);
/** Fails negative halves (Math.round) AND case variants. */
export const NAIVE_CODE = candidate(NAIVE_ROUND, CASE_SENSITIVE);
/** Fails negative halves only. */
export const ROUND_BUG_CODE = candidate(NAIVE_ROUND, CASE_INSENSITIVE);
export const BROKEN_CODE = `export function calculate( {`;

/** Correct except for one exact input combination (used to simulate held-out overfitting). */
export function overfitCode(badInputsJson: string): string {
  return candidate(
    EXCEL_ROUND,
    CASE_INSENSITIVE,
    `if (JSON.stringify(inputs) === ${JSON.stringify(badInputsJson)}) { return { outputs: { subtotal: { kind: "number", value: -999 }, total: { kind: "number", value: -999 } }, trace: {} }; }`,
  );
}

export function fenced(code: string): string {
  return "Here is the module:\n```ts\n" + code + "\n```\n";
}

// ------------------------------------------------------------------ scripted LLM

export class ScriptedLlm implements LlmClient {
  readonly requests: ChatRequest[] = [];
  constructor(
    private readonly respond: (req: ChatRequest, index: number) => string,
    private readonly extras?: (req: ChatRequest, index: number) => { finishReason?: string | null; completionTokens?: number },
  ) {}

  async chat(request: ChatRequest, onCall?: (call: NexusCallTelemetry) => void): Promise<ChatResult> {
    const index = this.requests.length;
    this.requests.push(request);
    const content = this.respond(request, index);
    const extra = this.extras?.(request, index) ?? {};
    const telemetry = buildTelemetry({
      role: request.role,
      raw: {
        model: "accounts/fireworks/models/test-model",
        usage: { prompt_tokens: 100, completion_tokens: extra.completionTokens ?? 50 },
      },
      latencyMs: 500,
      ttftMs: 100,
      streamUsed: true,
      ...(request.callIdPrefix ? { callIdPrefix: request.callIdPrefix } : {}),
    });
    onCall?.(telemetry);
    return {
      content,
      telemetry,
      calls: [telemetry],
      ...(extra.finishReason !== undefined ? { finishReason: extra.finishReason } : {}),
    };
  }
}

/** Identifies the strategy of a candidate/repair prompt from its system message. */
export function strategyOf(req: ChatRequest): string {
  const sys = req.messages[0]?.content ?? "";
  if (sys.includes("Strategy: CELL-FAITHFUL")) return "cell_faithful";
  if (sys.includes("Strategy: SEMANTIC-CLEAN")) return "semantic_clean";
  if (sys.includes("Strategy: EXCEL-DEFENSIVE")) return "excel_defensive";
  return "other";
}
