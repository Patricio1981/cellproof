/**
 * Prompt builders for Nexus Auto calls (candidate generation, repair, fuzzing, single-shot).
 *
 * Repair prompts accept ONLY `DivergenceExample`s already filtered to the `train` split by
 * the tournament; held-out cases never reach any prompt.
 */
import type {
  CandidateStrategy,
  CellRef,
  CellValue,
  DivergenceExample,
  InputFieldSpec,
  InspectResponse,
  OutputFieldSpec,
} from "@cellproof/contracts";
import type { ChatMessage } from "./nexus-client.js";
import { formatCellValue } from "./evaluator.js";
import { upstreamClosure } from "./workbook-graph.js";

const MAX_FORMULA_LINES = 300;
const MAX_CONSTANT_LINES = 400;

const CONTRACT_TYPES = `type ExcelErrorCode = "#DIV/0!" | "#N/A" | "#VALUE!" | "#REF!" | "#NAME?" | "#NUM!" | "#NULL!";
type CellValue =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "empty" }
  | { kind: "error"; code: ExcelErrorCode };
interface TraceNode { cellRef: string /* "Sheet!A1" */; label: string; formula?: string; value: CellValue; dependsOn: string[] }
interface CalculateResult {
  outputs: Record<string, CellValue>;      // keyed by output id — EVERY output id must be present
  trace: Record<string, TraceNode[]>;      // keyed by output id -> ordered chain (debug only)
}
export function calculate(inputs: Record<string, CellValue>): CalculateResult;`;

const BASE_RULES = `You convert an Excel/LibreOffice workbook into ONE self-contained TypeScript module.
Hard rules:
- Export exactly \`export function calculate(inputs: Record<string, CellValue>): CalculateResult\` (synchronous).
- Declare the CellValue / TraceNode / CalculateResult types yourself inside the module.
- NO imports, NO require, NO I/O, NO network, NO Date.now()/Math.random(), NO eval/Function, NO globals (process, window, fetch).
- Inputs arrive as CellValue keyed by input id (a value may be { kind: "empty" } or an unexpected string — handle it like the spreadsheet would).
- Return every output id. Spreadsheet errors MUST be returned as { kind: "error", code } (never NaN/Infinity/throw).
- Ground truth is LibreOffice Calc evaluating the original workbook; numbers are compared with a tight tolerance and strings/booleans/error codes exactly.
- Embed any lookup tables / constants you need as literals.
- Keep the module COMPACT so the reply is never truncated: concise TypeScript, no long unnecessary comments, and a concise \`trace\` (the output node plus its direct dependencies only). ALWAYS close the module with \`export function calculate(inputs: Record<string, CellValue>): CalculateResult\`.
- Reply with ONE fenced \`\`\`ts code block containing the full module and nothing else.

Contract:
\`\`\`ts
${CONTRACT_TYPES}
\`\`\``;

const EXCEL_TRAPS = `Excel/LibreOffice semantics you must reproduce:
1. ROUND(x,n) is half-away-from-zero: ROUND(-2.5,0)=-3, ROUND(2.5,0)=3; correct binary noise first (e.g. 1.005 → 1.01): use Math.sign(x)*Math.round(Math.abs(x)*10^n + 1e-9)/10^n style with care.
2. ROUNDUP/ROUNDDOWN move away from / toward zero (ROUNDUP(-1.1,0)=-2, ROUNDDOWN(-1.9,0)=-1).
3. Comparisons use ~15 significant digits (0.1+0.2=0.3 is TRUE in IF).
4. Empty cell is 0 in + - * / and SUM; "" (empty string) in + - * / gives #VALUE!; SUM ignores text.
5. VLOOKUP(...,TRUE) approximate: largest key <= lookup in ascending table; below the first key → #N/A.
6. VLOOKUP/MATCH/HLOOKUP text matching is case-insensitive.
7. "Yes"="yes" is TRUE in comparisons.
8. x/0 → #DIV/0!; errors propagate through arithmetic and functions until IFERROR/ISERROR catch them.
9. SUMIF/COUNTIF criteria like ">=100", "<>X", wildcards * and ?.
10. Booleans become 1/0 in arithmetic ((A="VIP")*B).
11. INT(x) floors toward -∞ (INT(-3.2)=-4).
12. MOD(n,d) takes the sign of the divisor (MOD(-3,2)=1); MOD(n,0) → #DIV/0!.
13. IFS with no TRUE condition → #N/A.
14. ISBLANK is TRUE only for truly empty cells (not "").
15. Date serials use the 1899-12-30 epoch.`;

const STRATEGY_GUIDES: Record<CandidateStrategy, string> = {
  cell_faithful: `Strategy: CELL-FAITHFUL. Translate formula by formula in dependency order, one variable per cell (named after its reference, e.g. quote_B18), mirroring each formula exactly. Produce a detailed trace: for each output, the ordered chain of every formula cell it depends on with its formula and value.`,
  semantic_clean: `Strategy: SEMANTIC-CLEAN. Build a clean domain model with small named helper functions (e.g. unitPrice(), volumeDiscount()) while preserving the exact spreadsheet semantics. Map every trace node to the real cell reference it represents.`,
  excel_defensive: `Strategy: EXCEL-DEFENSIVE. Start the module with explicit Calc/Excel-compatible helpers and use them everywhere: excelRound, excelRoundUp, excelRoundDown, excelInt, excelMod, toNumber (empty → 0, numeric text → number, other text → #VALUE!), excelDiv (#DIV/0!), excelVlookup (exact + approximate, case-insensitive), excelEq (case-insensitive strings, 15-digit numbers), and an error sentinel that propagates #DIV/0!/#N/A/#VALUE! through every operation until IFERROR.\n${EXCEL_TRAPS}`,
};

export interface WorkbookContext {
  inspect: InspectResponse | null;
  inputs: InputFieldSpec[];
  outputs: OutputFieldSpec[];
  baselineIntermediates: Record<CellRef, CellValue>;
}

function describeInputs(inputs: InputFieldSpec[]): string {
  return inputs
    .map((i) => {
      const parts = [
        `- id "${i.id}" ← ${i.cellRef} (${i.label || "no label"}) type=${i.valueType} default=${formatCellValue(i.defaultValue)}`,
      ];
      if (i.min !== undefined) parts.push(`min=${i.min}`);
      if (i.max !== undefined) parts.push(`max=${i.max}`);
      if (i.enumOptions?.length) parts.push(`options=${JSON.stringify(i.enumOptions)}`);
      parts.push(`allowEmpty=${i.allowEmpty}`);
      return parts.join(" ");
    })
    .join("\n");
}

function describeOutputs(outputs: OutputFieldSpec[]): string {
  return outputs
    .map((o) => `- id "${o.id}" → ${o.cellRef} (${o.label || "no label"}) type=${o.valueType}${o.formula ? ` formula: ${o.formula}` : ""}`)
    .join("\n");
}

export function buildWorkbookContextText(ctx: WorkbookContext): string {
  const sections: string[] = [];
  const filename = ctx.inspect?.filename ?? "workbook.xlsx";
  sections.push(`Workbook: ${filename}`);
  sections.push(`INPUTS (keys of the \`inputs\` argument):\n${describeInputs(ctx.inputs)}`);
  sections.push(`OUTPUTS (keys of \`outputs\` you must return):\n${describeOutputs(ctx.outputs)}`);
  if (ctx.inspect) {
    const closure = upstreamClosure(ctx.inspect, ctx.outputs.map((o) => o.cellRef));
    const inputRefs = new Set(ctx.inputs.map((i) => i.cellRef));
    const formulas = closure.formulaCells.slice(0, MAX_FORMULA_LINES).map((c) => {
      const lo = ctx.baselineIntermediates[c.ref];
      const val = lo ? ` [LibreOffice value at default inputs: ${formatCellValue(lo)}]` : ` [cached: ${formatCellValue(c.cachedValue)}]`;
      return `${c.ref} = ${c.rawFormula}${val}`;
    });
    sections.push(
      `FORMULA CELLS (upstream of the outputs, dependency order not guaranteed):\n${formulas.join("\n")}${closure.formulaCells.length > MAX_FORMULA_LINES ? "\n… (truncated)" : ""}`,
    );
    const constants = closure.constantCells
      .filter((c) => !inputRefs.has(c.ref))
      .slice(0, MAX_CONSTANT_LINES)
      .map((c) => `${c.ref} = ${formatCellValue(c.cachedValue)}`);
    if (constants.length > 0) {
      sections.push(`CONSTANT CELLS / LOOKUP TABLES referenced by the formulas:\n${constants.join("\n")}`);
    }
    const audit = ctx.inspect.formulaAudit;
    const fns = [...audit.whitelistedFunctions, ...audit.bestEffortFunctions, ...audit.volatileFunctions];
    if (fns.length > 0) sections.push(`Functions used: ${fns.join(", ")}`);
  }
  return sections.join("\n\n");
}

export function candidateMessages(strategy: CandidateStrategy, ctx: WorkbookContext, variant: number): ChatMessage[] {
  return [
    { role: "system", content: `${BASE_RULES}\n\n${STRATEGY_GUIDES[strategy]}` },
    {
      role: "user",
      content: `${buildWorkbookContextText(ctx)}\n\nWrite the complete TypeScript module now (candidate ${strategy} #${variant}).`,
    },
  ];
}

/** Repair prompt. `trainExamples` MUST come from the train split only. */
export function repairMessages(
  strategy: CandidateStrategy,
  ctx: WorkbookContext,
  currentCode: string,
  trainExamples: DivergenceExample[],
): ChatMessage[] {
  const examples = trainExamples.slice(0, 8).map((e) => ({
    caseId: e.caseId,
    inputs: e.inputs,
    outputId: e.outputId,
    expectedLibreOffice: e.expectedExcel,
    yourOutput: e.actualCandidate,
    ...(e.runtimeError ? { runtimeError: e.runtimeError } : {}),
  }));
  return [
    { role: "system", content: `${BASE_RULES}\n\n${STRATEGY_GUIDES[strategy]}\n\n${EXCEL_TRAPS}` },
    {
      role: "user",
      content: `${buildWorkbookContextText(ctx)}\n\nYOUR CURRENT MODULE:\n\`\`\`ts\n${currentCode}\n\`\`\`\n\nCOUNTEREXAMPLES where your module disagrees with LibreOffice Calc (LibreOffice is always right):\n${JSON.stringify(examples, null, 1)}\n\nFind the root cause of each divergence (look for the spreadsheet trap involved), fix it generally — do NOT special-case these inputs — and return the COMPLETE corrected module.`,
    },
  ];
}

export function singleShotMessages(ctx: WorkbookContext): ChatMessage[] {
  return [
    { role: "system", content: BASE_RULES },
    { role: "user", content: `${buildWorkbookContextText(ctx)}\n\nWrite the complete TypeScript module now.` },
  ];
}

export function fuzzMessages(ctx: WorkbookContext, maxCases: number): ChatMessage[] {
  return [
    {
      role: "system",
      content: `You are an adversarial QA engineer for spreadsheets. Propose input combinations most likely to expose differences between the spreadsheet and a naive TypeScript re-implementation.\n${EXCEL_TRAPS}\nReply with JSON only: {"cases":[{"inputs":{"<inputId>": <number|string|boolean|null>},"rationale":"..."}]}. Use null for an empty cell. Respect each input's declared type, min/max and options unless you deliberately test empties.`,
    },
    {
      role: "user",
      content: `${buildWorkbookContextText(ctx)}\n\nPropose up to ${maxCases} adversarial cases (exact tier thresholds, values just below/above them, .5/.005 rounding halves, zero quantities that trigger #DIV/0!, case variants of text keys, empties).`,
    },
  ];
}

/** Extracts the TypeScript module from an LLM reply (largest fenced block mentioning `calculate`). */
export function extractCode(content: string): string {
  const blocks: string[] = [];
  const re = /```(?:ts|typescript|tsx|js|javascript)?[^\n]*\n([\s\S]*?)```/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) blocks.push(m[1]!);
  const withCalc = blocks.filter((b) => b.includes("calculate"));
  const pool = withCalc.length > 0 ? withCalc : blocks;
  if (pool.length > 0) return pool.reduce((a, b) => (b.length > a.length ? b : a)).trim() + "\n";
  // Unterminated fence (truncated reply) or raw code.
  const open = /```(?:ts|typescript|tsx|js|javascript)?[^\n]*\n([\s\S]*)$/i.exec(content);
  return (open ? open[1]! : content).trim() + "\n";
}
