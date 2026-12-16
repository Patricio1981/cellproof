/**
 * Regression tests for specs/14_AUDIT_P0_FIXES.md (Lote 1: integrity, P0/P1 bugs, guardrails, light-lock).
 */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import {
  InspectResponseSchema,
  STANDARD_TOLERANCE,
  type InputFieldSpec,
  type InspectResponse,
  type OutputFieldSpec,
  type RunSseEvent,
  type SheetCellPreview,
} from "@cellproof/contracts";
import { createApp } from "../src/app.js";
import { ENGINE_ROOT, loadConfig } from "../src/config.js";
import { buildExportZip, generateAppHtml, testedNumberRange, type ExportInput } from "../src/exporter.js";
import { dedupeFieldIds, enrichInspectResponse, inferEnumOptions, sheetCellSlug } from "../src/inspect-enrich.js";
import { loadReplay } from "../src/replays.js";
import { runTournament } from "../src/tournament.js";
import { currencySymbolOf, formattingFor } from "../src/ui-config.js";
import { CORRECT_CODE, FakeOracle, INPUTS, INSPECT, ScriptedLlm, WORKBOOK_HASH, fenced } from "./fixtures.js";

const run = promisify(execFile);
const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

const str = (value: string) => ({ kind: "string" as const, value });
const num = (value: number) => ({ kind: "number" as const, value });
function cell(sheet: string, address: string, value: SheetCellPreview["cachedValue"], rawFormula?: string): SheetCellPreview {
  const m = /^([A-Z]+)(\d+)$/.exec(address)!;
  let col = 0;
  for (const ch of m[1]!) col = col * 26 + (ch.charCodeAt(0) - 64);
  const qualified = /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? sheet : `'${sheet}'`;
  return {
    ref: `${qualified}!${address}` as SheetCellPreview["ref"],
    row: Number(m[2]),
    col,
    cachedValue: value,
    formattedValue: value.kind === "string" || value.kind === "number" ? String(value.value) : "",
    ...(rawFormula ? { rawFormula } : {}),
  };
}

function stringInput(id: string, cellRef: string, def: string): InputFieldSpec {
  return { id, cellRef: cellRef as InputFieldSpec["cellRef"], label: id, valueType: "string", defaultValue: str(def), allowEmpty: true, allowInvalid: false };
}

async function heroReplay() {
  const loaded = await loadReplay(join(ENGINE_ROOT, "replays"), "b2b-print-quote-hero");
  expect(loaded).not.toBeNull();
  const completed = loaded!.frames.find((f) => f.event.type === "run_completed")!.event as Extract<RunSseEvent, { type: "run_completed" }>;
  return { meta: loaded!.meta, completed };
}

// ---------------------------------------------------------------------------------------------
// 1. Global id de-duplication (Loan Amortization Schedule HTTP 400)

/**
 * Mirrors the oracle's output for `loan-amortization-schedule.xlsx`: `/inspect` de-duplicates
 * ids only within each list, so the `Principal` input and the `Principal` output (and a second
 * `Principal` row on the schedule) collide across lists.
 */
const LOAN_HASH = "b".repeat(64);
const LOAN_INSPECT: InspectResponse = {
  workbookHash: LOAN_HASH,
  filename: "loan-amortization-schedule.xlsx",
  sheets: [
    {
      name: "Loan",
      maxRow: 11,
      maxCol: 2,
      cells: [
        cell("Loan", "A4", str("Principal")),
        cell("Loan", "B4", num(250000)),
        cell("Loan", "A5", str("Rate")),
        cell("Loan", "B5", num(0.05)),
        cell("Loan", "A11", str("Payment")),
        cell("Loan", "B11", num(1342.05), "=PMT(B5/12,360,-B4)"),
      ],
    },
    {
      name: "Schedule",
      maxRow: 5,
      maxCol: 4,
      cells: [
        cell("Schedule", "C4", str("Principal")),
        cell("Schedule", "D4", num(300.38), "=Loan!B11-Loan!B4*Loan!B5/12"),
        cell("Schedule", "C5", str("Principal")),
        cell("Schedule", "D5", num(301.63), "=D4*(1+Loan!B5/12)"),
      ],
    },
  ],
  dependencyGraph: {
    "Loan!B11": ["Loan!B4", "Loan!B5"],
    "Schedule!D4": ["Loan!B11", "Loan!B4", "Loan!B5"],
    "Schedule!D5": ["Schedule!D4", "Loan!B5"],
  },
  formulaAudit: {
    whitelistedFunctions: ["PMT"],
    bestEffortFunctions: [],
    volatileFunctions: [],
    blockedFunctions: [],
    hasMacros: false,
    hasExternalLinks: false,
    blockingReasons: [],
    warnings: [],
  },
  suggestedInputs: [
    { id: "principal", cellRef: "Loan!B4", label: "Principal", valueType: "number", defaultValue: num(250000), allowEmpty: true, allowInvalid: false },
    { id: "rate", cellRef: "Loan!B5", label: "Rate", valueType: "number", defaultValue: num(0.05), allowEmpty: true, allowInvalid: false },
  ],
  suggestedOutputs: [
    { id: "payment", cellRef: "Loan!B11", label: "Payment", valueType: "number", dependencyRefs: ["Loan!B4", "Loan!B5"] },
    { id: "principal", cellRef: "Schedule!D4", label: "Principal", valueType: "number", dependencyRefs: ["Loan!B11"] },
    { id: "principal_schedule_d4", cellRef: "Schedule!D5", label: "Principal", valueType: "number", dependencyRefs: ["Schedule!D4"] },
  ],
  inspectLatencyMs: 10,
};

class LoanOracle extends FakeOracle {
  override async inspect(): Promise<InspectResponse> {
    return structuredClone(LOAN_INSPECT);
  }
}

describe("global id de-duplication", () => {
  it("slugs sheet-qualified refs to [a-z0-9_]", () => {
    expect(sheetCellSlug("Schedule!D4")).toBe("schedule_d4");
    expect(sheetCellSlug("'Tax & Discounts'!$B$9")).toBe("tax_discounts_b9");
  });

  it("keeps first occurrences, suffixes later duplicates with the sheet/cell slug, then _2, _3", () => {
    const { inputs, outputs } = dedupeFieldIds(LOAN_INSPECT.suggestedInputs, LOAN_INSPECT.suggestedOutputs);
    expect(inputs.map((i) => i.id)).toEqual(["principal", "rate"]);
    // Single pass in order: D4 claims `principal_schedule_d4`, so D5's own (pre-existing) id collides too.
    expect(outputs.map((o) => o.id)).toEqual(["payment", "principal_schedule_d4", "principal_schedule_d4_schedule_d5"]);
    const all = [...inputs, ...outputs].map((f) => f.id);
    expect(new Set(all).size).toBe(all.length);
    for (const id of all) expect(id).toMatch(/^[a-z0-9_]+$/);
    // Same cellRef ↔ field pairing; only ids change.
    expect(outputs.map((o) => o.cellRef)).toEqual(LOAN_INSPECT.suggestedOutputs.map((o) => o.cellRef));
  });

  it("falls back to _2, _3 when the slugged id is also taken", () => {
    const f = (id: string, cellRef: string) => ({ id, cellRef });
    const { inputs, outputs } = dedupeFieldIds(
      [f("total", "S!A1"), f("total_s_a2", "X!B1"), f("total_s_a2_2", "X!B2")],
      [f("total", "S!A2"), f("total", "S!A2")],
    );
    expect(inputs.map((i) => i.id)).toEqual(["total", "total_s_a2", "total_s_a2_2"]);
    expect(outputs.map((o) => o.id)).toEqual(["total_s_a2_3", "total_s_a2_4"]);
  });

  it("is a no-op on already-unique ids", () => {
    const enriched = enrichInspectResponse(INSPECT);
    expect(enriched.suggestedInputs.map((i) => i.id)).toEqual(INSPECT.suggestedInputs.map((i) => i.id));
    expect(enriched.suggestedOutputs.map((o) => o.id)).toEqual(INSPECT.suggestedOutputs.map((o) => o.id));
  });

  it("POST /api/workbooks/inspect returns unique ids, so the loan suggestions start a run (202, not 400)", async () => {
    const raw = [...LOAN_INSPECT.suggestedInputs, ...LOAN_INSPECT.suggestedOutputs].map((f) => f.id);
    expect(new Set(raw).size).toBeLessThan(raw.length); // the bug precondition

    const { app } = createApp({
      config: { ...loadConfig({}), serverApiKey: "server-key", benchmarksDir: mkdtempSync(join(tmpdir(), "cp-bench-")), recordReplaysDir: null, uiDistDir: null },
      oracle: new LoanOracle(),
      llmFactory: () => new ScriptedLlm(() => fenced(CORRECT_CODE)),
      executeRun: async () => {},
      fuzz: false,
    });
    const form = new FormData();
    form.append("file", new File([Buffer.from("loan-bytes")], "loan-amortization-schedule.xlsx"));
    const res = await app.request("/api/workbooks/inspect", { method: "POST", body: form });
    expect(res.status).toBe(200);
    const inspect = InspectResponseSchema.parse(await res.json());
    const ids = [...inspect.suggestedInputs, ...inspect.suggestedOutputs].map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);

    const started = await app.request("/api/runs", {
      method: "POST",
      headers: { "content-type": "application/json", [`X-Fireworks-Api-Key`]: "byok" },
      body: JSON.stringify({
        workbookHash: LOAN_HASH,
        inputs: inspect.suggestedInputs,
        outputs: inspect.suggestedOutputs,
        tolerance: STANDARD_TOLERANCE,
        raceVsSingleShot: false,
      }),
    });
    expect(started.status).toBe(202);
  });
});

// ---------------------------------------------------------------------------------------------
// 1b. Generic enumOptions inference from VLOOKUP / MATCH / XLOOKUP

function lookupInspect(formula: string, tableCells: SheetCellPreview[], input = stringInput("plan", "Calc!B2", "Gold")): InspectResponse {
  return {
    ...INSPECT,
    sheets: [
      { name: "Calc", maxRow: 5, maxCol: 3, cells: [cell("Calc", "B2", input.defaultValue), cell("Calc", "C5", num(1), formula)] },
      { name: "Price List", maxRow: 30, maxCol: 3, cells: tableCells },
    ],
    suggestedInputs: [input],
    suggestedOutputs: [],
  };
}
const PLANS = ["Bronze", "Silver", "Gold"].flatMap((p, i) => [cell("Price List", `A${i + 2}`, str(p)), cell("Price List", `B${i + 2}`, num(i + 1))]);

describe("enumOptions inference", () => {
  it("detects Standard / Rush / Same-Day for Urgency in the real b2b-print-quote-hero inspect (no hardcoding)", async () => {
    const { meta } = await heroReplay();
    const enriched = enrichInspectResponse(meta.inspect!);
    const urgency = enriched.suggestedInputs.find((i) => i.cellRef === "Quote!B5")!;
    expect(urgency).toMatchObject({ id: "urgency", valueType: "enum", enumOptions: ["Standard", "Rush", "Same-Day"] });
    expect(urgency.defaultValue).toEqual(str("Rush"));
    // Numeric inputs that key into VLOOKUP (Quantity → Tiered Rates) are left alone.
    expect(enriched.suggestedInputs.find((i) => i.id === "quantity")).toEqual(meta.inspect!.suggestedInputs.find((i) => i.id === "quantity"));
    InspectResponseSchema.parse(enriched);
  });

  it("VLOOKUP with an unqualified key and a quoted-sheet absolute range", () => {
    const inspect = lookupInspect("=VLOOKUP($B$2,'Price List'!$A$2:$B$4,2,FALSE())", PLANS);
    expect(enrichInspectResponse(inspect).suggestedInputs[0]).toMatchObject({ valueType: "enum", enumOptions: ["Bronze", "Silver", "Gold"] });
  });

  it("MATCH with a sheet-qualified key; default matched trimmed + case-insensitively", () => {
    const input = stringInput("plan", "Calc!B2", "  silver ");
    const inspect = lookupInspect("=INDEX('Price List'!B2:B4,MATCH(Calc!B2,'Price List'!A2:A4,0))", PLANS, input);
    expect(inferEnumOptions(input, inspect.sheets)).toEqual(["Bronze", "Silver", "Gold"]);
  });

  it("XLOOKUP (incl. the _xlfn. prefix) and a horizontal MATCH row", () => {
    const xl = lookupInspect("=_xlfn.XLOOKUP(B2,'Price List'!A2:A4,'Price List'!B2:B4)", PLANS);
    expect(inferEnumOptions(xl.suggestedInputs[0]!, xl.sheets)).toEqual(["Bronze", "Silver", "Gold"]);
    const row = ["Bronze", "Silver", "Gold"].map((p, i) => cell("Price List", `${"BCD"[i]}1`, str(p)));
    const horiz = lookupInspect("=MATCH(B2,'Price List'!B1:D1,0)", row);
    expect(inferEnumOptions(horiz.suggestedInputs[0]!, horiz.sheets)).toEqual(["Bronze", "Silver", "Gold"]);
  });

  it("does not infer when the default is not an option, there are <2 or >20 options, or the key is another cell", () => {
    const notOption = stringInput("plan", "Calc!B2", "Platinum");
    expect(inferEnumOptions(notOption, lookupInspect("=VLOOKUP(B2,'Price List'!A2:B4,2,FALSE)", PLANS, notOption).sheets)).toBeNull();

    const one = lookupInspect("=VLOOKUP(B2,'Price List'!A2:B2,2,FALSE)", PLANS);
    expect(inferEnumOptions(one.suggestedInputs[0]!, one.sheets)).toBeNull();

    const many = Array.from({ length: 21 }, (_, i) => cell("Price List", `A${i + 2}`, str(i === 0 ? "Gold" : `Plan ${i}`)));
    const tooMany = lookupInspect("=VLOOKUP(B2,'Price List'!A2:B22,2,FALSE)", many);
    expect(inferEnumOptions(tooMany.suggestedInputs[0]!, tooMany.sheets)).toBeNull();

    const otherKey = lookupInspect("=VLOOKUP(B3,'Price List'!A2:B4,2,FALSE)", PLANS);
    expect(inferEnumOptions(otherKey.suggestedInputs[0]!, otherKey.sheets)).toBeNull();

    // Already an enum with options, or a number input: untouched.
    const existing = { ...stringInput("plan", "Calc!B2", "Gold"), valueType: "enum" as const, enumOptions: ["Gold"] };
    expect(inferEnumOptions(existing, lookupInspect("=VLOOKUP(B2,'Price List'!A2:B4,2,FALSE)", PLANS).sheets)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Percent / currency formatting

describe("formattingFor", () => {
  const out = (numberFormat: string): OutputFieldSpec => ({ id: "o", cellRef: "S!A1", label: "o", valueType: "number", numberFormat, dependencyRefs: [] });

  it('LibreOffice "0.00\\ %" → percent with 2 decimals (8.25%, not 8%)', () => {
    expect(formattingFor(out("0.00\\ %"))).toEqual({ displayStyle: "percent", decimals: 2 });
    expect(formattingFor(out("0.00%"))).toEqual({ displayStyle: "percent", decimals: 2 });
    expect(formattingFor(out("0%"))).toEqual({ displayStyle: "percent", decimals: 0 });
  });

  it("explicit currency symbols (escaped, quoted or [$sym-locale]) are respected", () => {
    expect(formattingFor(out("\\$#,##0.00"))).toEqual({ displayStyle: "currency", currencySymbol: "$", decimals: 2 });
    expect(formattingFor(out("[$€-407]#,##0.00"))).toEqual({ displayStyle: "currency", currencySymbol: "€", decimals: 2 });
    expect(formattingFor(out('"£"#,##0'))).toMatchObject({ displayStyle: "currency", currencySymbol: "£" });
    expect(currencySymbolOf("[$USD-409] #,##0.00")).toBe("USD");
  });

  it("unit formats and bare locale tags are never marked as currency", () => {
    expect(formattingFor(out('0.0 "kg"'))).toEqual({ displayStyle: "decimal", decimals: 1 });
    expect(formattingFor(out('#,##0 "units"'))).toEqual({ displayStyle: "decimal" });
    expect(formattingFor(out("[$-409]#,##0.00"))).toEqual({ displayStyle: "decimal", decimals: 2 });
    expect(formattingFor(out("[Red]#,##0.00"))).toEqual({ displayStyle: "decimal", decimals: 2 });
    expect(currencySymbolOf("0.0000")).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Export: strictNullChecks tsconfig + real `tsc --noEmit` on the hero replay

describe("ZIP export typecheck", () => {
  it("tsconfig.json enables strictNullChecks (strict stays false) and `tsc --noEmit` passes with 0 errors on b2b-print-quote-hero", async () => {
    const { meta, completed } = await heroReplay();
    expect(completed.artifact).not.toBeNull();
    const { bytes } = buildExportZip({
      workbookFilename: meta.workbookFilename,
      artifact: completed.artifact!,
      certificate: completed.certificate,
      suite: meta.suite,
      tolerance: meta.tolerance,
      isRecordedReplay: true,
      inputs: meta.inputs,
      sheets: meta.inspect?.sheets ?? [],
    });
    const dir = mkdtempSync(join(tmpdir(), "cp-export-tsc-"));
    tmpDirs.push(dir);
    for (const [name, content] of Object.entries(unzipSync(bytes))) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), content);
    }
    symlinkSync(join(ENGINE_ROOT, "node_modules"), join(dir, "node_modules"), "dir");

    const tsconfig = JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8")) as { compilerOptions: Record<string, unknown> };
    expect(tsconfig.compilerOptions).toMatchObject({ strict: false, strictNullChecks: true, noEmit: true });

    const tsc = join(ENGINE_ROOT, "node_modules", "typescript", "bin", "tsc");
    let output = "";
    let code = 0;
    try {
      const r = await run(process.execPath, [tsc, "--noEmit", "-p", dir], { cwd: dir, timeout: 120_000 });
      output = r.stdout + r.stderr;
    } catch (err) {
      const e = err as { code?: number; stdout?: string; stderr?: string };
      code = typeof e.code === "number" ? e.code : 1;
      output = (e.stdout ?? "") + (e.stderr ?? "");
    }
    expect(output).not.toMatch(/error TS/);
    expect(code, output).toBe(0);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// 3b. app.html: light-lock, numeric guardrails and human error explanations

/** Just enough DOM for the app.html runtime (it uses createElement/textContent/events only). */
class FakeNode {
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<() => void>> = {};
  className = "";
  textContent = "";
  hidden = false;
  value = "";
  checked = false;
  id = "";
  name = "";
  type = "";
  htmlFor = "";
  autocomplete = "";
  title = "";
  constructor(public tag: string) {}
  get options() {
    return this.children.filter((c) => c.tag === "option");
  }
  appendChild(c: FakeNode) {
    this.children.push(c);
    return c;
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  addEventListener(type: string, fn: () => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  fire(type: string) {
    for (const fn of this.listeners[type] ?? []) fn();
  }
  find(pred: (n: FakeNode) => boolean): FakeNode | null {
    if (pred(this)) return this;
    for (const c of this.children) {
      const hit = c.find(pred);
      if (hit) return hit;
    }
    return null;
  }
}

function bootAppHtml(html: string, calculate: (inputs: Record<string, unknown>) => unknown) {
  const data = /<script type="application\/json" id="cellproof-data">([\s\S]*?)<\/script>/.exec(html)![1]!;
  const runtime = /<script id="cellproof-app">([\s\S]*?)<\/script>/.exec(html)![1]!;
  const byId: Record<string, FakeNode> = {};
  for (const id of ["inputs", "outputs", "reset", "calc-error"]) byId[id] = new FakeNode("div");
  byId["cellproof-data"] = Object.assign(new FakeNode("script"), { textContent: data });
  const root = new FakeNode("root");
  root.appendChild(byId.inputs!);
  root.appendChild(byId.outputs!);
  const calls: Array<Record<string, { kind: string; value?: unknown }>> = [];
  const document = { getElementById: (id: string) => byId[id] ?? null, createElement: (tag: string) => new FakeNode(tag) };
  const window = {
    CellProofCalc: {
      calculate: (inputs: Record<string, { kind: string; value?: unknown }>) => {
        calls.push(inputs);
        return calculate(inputs);
      },
    },
  };
  runInNewContext(runtime, { document, window, Intl, JSON, isFinite, Number, String, Math });
  const byTestId = (id: string) => root.find((n) => n.attrs["data-testid"] === id);
  const control = (fieldId: string) => root.find((n) => n.id === `in-${fieldId}`)!;
  return { calls, byTestId, control, root };
}

describe("standalone app.html guardrails", () => {
  async function exportInput(): Promise<ExportInput> {
    const outcome = await runTournament(
      { runId: "p0", workbookHash: WORKBOOK_HASH, workbookBytes: null, inspect: INSPECT, inputs: INPUTS, outputs: INSPECT.suggestedOutputs, tolerance: STANDARD_TOLERANCE, raceVsSingleShot: false, seed: 20261214, fuzz: false },
      { llm: new ScriptedLlm(() => fenced(CORRECT_CODE)), oracle: new FakeOracle(), emit: () => {} },
    );
    return { workbookFilename: "toy-quote.xlsx", artifact: outcome.artifact!, certificate: outcome.certificate, suite: outcome.suite, tolerance: STANDARD_TOLERANCE, inputs: INPUTS, sheets: INSPECT.sheets };
  }

  it("locks Chrome/Dark Reader to light mode", async () => {
    const html = generateAppHtml(await exportInput());
    expect(html).toMatch(/<meta name="color-scheme" content="only light"\s*\/?>/);
    expect(html).toMatch(/<meta name="darkreader-lock"\s*\/?>/);
    expect(html).toContain("color-scheme: only light;");
    expect(html).not.toMatch(/color-scheme:\s*light;/);
  });

  it("parses the certificate's tested numeric range", () => {
    expect(testedNumberRange("numbers in [-10, 1000] (14 distinct); empty")).toEqual({ min: -10, max: 1000 });
    expect(testedNumberRange('strings {"Rush"}')).toBeNull();
    expect(testedNumberRange(undefined)).toBeNull();
  });

  it("normalizes 1,000 → 1000, warns inline on non-numeric text and badges values outside the tested domain", async () => {
    const input = await exportInput();
    const qtyDomain = input.certificate.testedDomainSummary.find((d) => d.inputId === "qty")!;
    const tested = testedNumberRange(qtyDomain.testedRangeOrValues)!;
    expect(tested).not.toBeNull();
    const app = bootAppHtml(generateAppHtml(input), () => ({ outputs: {} }));
    const qty = app.control("qty");

    qty.value = "1,000";
    qty.fire("input");
    expect(app.calls.at(-1)!.qty).toEqual({ kind: "number", value: 1000 });
    qty.value = "12,345.67";
    qty.fire("input");
    expect(app.calls.at(-1)!.qty).toEqual({ kind: "number", value: 12345.67 });
    qty.fire("change");
    expect(qty.value).toBe("12345.67");

    const invalid = app.byTestId("invalid-number-qty")!;
    const badge = app.byTestId("outside-domain-qty")!;
    expect(invalid.hidden).toBe(true);
    qty.value = "ten";
    qty.fire("input");
    expect(app.calls.at(-1)!.qty).toEqual({ kind: "string", value: "ten" });
    expect(invalid.hidden).toBe(false);
    expect(invalid.textContent).toContain("is not a number");

    qty.value = String(tested.max + 1);
    qty.fire("input");
    expect(invalid.hidden).toBe(true);
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("Outside tested domain");
    qty.value = String(tested.min);
    qty.fire("input");
    expect(badge.hidden).toBe(true);
  });

  it("shows a human explanation next to (not instead of) Excel error codes", async () => {
    let code = "#N/A";
    const app = bootAppHtml(generateAppHtml(await exportInput()), () => ({ outputs: { total: { kind: "error", code }, subtotal: { kind: "number", value: 1 } } }));
    const value = app.root.find((n) => n.attrs["data-output-id"] === "total")!.find((n) => n.className.startsWith("card-value"))!;
    const hint = app.byTestId("error-hint-total")!;
    expect(value.textContent).toBe("#N/A");
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toMatch(/lookup value is not in its table/);
    for (const [c, re] of [["#VALUE!", /Wrong kind of value/], ["#DIV/0!", /Division by zero/], ["#NUM!", /Invalid number/]] as const) {
      code = c;
      app.control("qty").fire("input");
      expect(value.textContent).toBe(c);
      expect(hint.textContent).toMatch(re);
    }
    expect(app.byTestId("error-hint-subtotal")!.hidden).toBe(true);
  });
});
