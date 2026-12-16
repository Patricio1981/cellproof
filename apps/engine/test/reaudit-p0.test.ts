/**
 * Regression tests for specs/16_AUDIT_P0_REGRESSION_FIXES.md:
 * - app.html hidden badges + clean print CSS + stress-card marking
 * - manifest-curated /inspect for Hero (9 inputs / 14 outputs) and Loan Amortization Schedule
 * - deterministic multi-factor fuzz cases + case-insensitive enum domain + LLM fuzz merge
 * - Round 0 anti-truncation prompt rule
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  InspectResponseSchema,
  STANDARD_TOLERANCE,
  type CellValue,
  type InputFieldSpec,
  type InspectResponse,
  type RunSseEvent,
  type SheetCellPreview,
} from "@cellproof/contracts";
import { createApp } from "../src/app.js";
import {
  generateDeterministicCases,
  generateDeterministicFuzzCases,
  isInDomain,
  MAX_DETERMINISTIC_FUZZ_CASES,
  MAX_FUZZ_CASES,
} from "../src/case-generator.js";
import { ENGINE_ROOT, REPO_ROOT, loadConfig } from "../src/config.js";
import { generateAppHtml, type ExportInput } from "../src/exporter.js";
import { curateInspectRefs, enrichInspectResponse } from "../src/inspect-enrich.js";
import { candidateMessages, singleShotMessages, type WorkbookContext } from "../src/prompts.js";
import { loadReplay } from "../src/replays.js";
import { runTournament } from "../src/tournament.js";
import { bootAppHtml } from "./app-dom.js";
import { CORRECT_CODE, FakeOracle, INPUTS, OUTPUTS, ScriptedLlm, WORKBOOK_HASH, fenced } from "./fixtures.js";

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

const str = (value: string) => ({ kind: "string" as const, value });
const num = (value: number) => ({ kind: "number" as const, value });

const MANIFEST = JSON.parse(readFileSync(join(REPO_ROOT, "benchmarks", "manifest.json"), "utf8")) as {
  entries: Array<{ id: string; filename: string; input_refs?: string[]; output_refs?: string[] }>;
};
const manifestEntry = (id: string) => {
  const entry = MANIFEST.entries.find((e) => e.id === id);
  if (!entry) throw new Error(`manifest entry ${id} missing`);
  return entry;
};

async function heroReplay() {
  const loaded = await loadReplay(join(ENGINE_ROOT, "replays"), "b2b-print-quote-hero");
  expect(loaded).not.toBeNull();
  const completed = loaded!.frames.find((f) => f.event.type === "run_completed")!.event as Extract<RunSseEvent, { type: "run_completed" }>;
  return { meta: loaded!.meta, completed };
}

// ---------------------------------------------------------------------------------------------
// P0-1 — app.html hidden badges, stress cards and clean @media print

describe("app.html — P0-1 hidden domain badges and clean print", () => {
  async function heroExportInput(): Promise<ExportInput> {
    const { meta, completed } = await heroReplay();
    return {
      workbookFilename: meta.workbookFilename,
      artifact: completed.artifact!,
      certificate: completed.certificate,
      suite: meta.suite,
      tolerance: meta.tolerance,
      isRecordedReplay: true,
      inputs: meta.inputs,
      sheets: meta.inspect?.sheets ?? [],
    };
  }

  it("ships `.badge-domain[hidden] { display: none !important }` so hidden badges really hide", async () => {
    const html = generateAppHtml(await heroExportInput());
    // The base `.badge-domain { display: inline-block }` rule would otherwise beat the UA [hidden] rule.
    expect(html).toMatch(/\.badge-domain\s*\{[^}]*display:\s*inline-block/);
    expect(html).toMatch(/\.badge-domain\[hidden\]\s*\{[^}]*display:\s*none\s*!important/);
    expect(html).toMatch(/\[hidden\][^{]*\{[^}]*display:\s*none\s*!important/);
  });

  it("Hero defaults show 0 visible 'Outside tested domain' badges; an out-of-range value activates its badge", async () => {
    const input = await heroExportInput();
    const app = bootAppHtml(generateAppHtml(input), () => ({ outputs: {} }));
    const badges = app.root.findAll((n) => n.className === "badge-domain");
    expect(badges.length).toBeGreaterThan(0);
    expect(badges.every((b) => b.hidden === true)).toBe(true);
    expect(badges.filter((b) => !b.hidden)).toHaveLength(0);

    // Pick a numeric input whose tested range is known from the certificate.
    const field = app.data.fields.find((f) => f.tested !== null);
    expect(field).toBeDefined();
    const badge = app.byTestId(`outside-domain-${field!.id}`)!;
    expect(badge.hidden).toBe(true);
    const control = app.control(field!.id);
    control.value = String(field!.tested!.max + 1);
    control.fire("input");
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("Outside tested domain");
  });

  it("marks stress-test cards with data-stress and hides non-quote chrome in @media print", async () => {
    const base = await heroExportInput();
    const artifact = base.artifact;
    const input: ExportInput = {
      ...base,
      artifact: {
        ...artifact,
        uiConfig: {
          ...artifact.uiConfig,
          outputCards: [
            ...artifact.uiConfig.outputCards,
            { outputId: "stress_100k", cellRef: artifact.uiConfig.outputCards[0]!.cellRef, label: "Stress test: 100k units" },
          ],
        },
      },
    };
    const html = generateAppHtml(input);
    const app = bootAppHtml(html, () => ({ outputs: {} }));
    const stressCard = app.root.find((n) => n.attrs["data-output-id"] === "stress_100k")!;
    expect(stressCard.attrs["data-stress"]).toBe("true");
    const normalCard = app.root.find(
      (n) => n.attrs["data-output-id"] === artifact.uiConfig.outputCards[0]!.outputId,
    )!;
    expect(normalCard.attrs["data-stress"]).toBeUndefined();

    const printBlock = /@media print \{([\s\S]*?)\n\}/.exec(html)![1]!;
    for (const selector of [
      ".ref",
      ".badge-domain",
      ".field-note",
      ".badges",
      "details",
      "footer",
      '[data-stress="true"]',
      ".no-print",
      "#reset",
      ".print-btn",
    ]) {
      expect(printBlock).toContain(selector);
    }
    expect(printBlock).toMatch(/input\[type="text"\], select\s*\{[^}]*border:\s*none/);
  });
});

// ---------------------------------------------------------------------------------------------
// P0-2A — manifest-curated /inspect

describe("/inspect curation from benchmarks/manifest.json", () => {
  it("Hero: curated to exactly the 9 manifest input refs and 14 output refs (same clean app as Replay)", async () => {
    const hero = manifestEntry("b2b-print-quote-hero");
    const { meta } = await heroReplay();
    const curated = enrichInspectResponse(curateInspectRefs(meta.inspect!, hero.input_refs!, hero.output_refs!));
    InspectResponseSchema.parse(curated);
    expect(curated.suggestedInputs).toHaveLength(9);
    expect(curated.suggestedOutputs).toHaveLength(14);
    expect(curated.suggestedInputs.map((i) => i.cellRef)).toEqual(hero.input_refs);
    expect(curated.suggestedOutputs.map((o) => o.cellRef)).toEqual(hero.output_refs);
    // The oracle's own specs are preserved for pinned refs (e.g. Quantity / Urgency).
    const quantity = curated.suggestedInputs.find((i) => i.cellRef === "Quote!B4")!;
    expect(quantity).toMatchObject({ id: "quantity", valueType: "number", label: "Quantity" });
    const urgency = curated.suggestedInputs.find((i) => i.cellRef === "Quote!B5")!;
    expect(urgency).toMatchObject({ id: "urgency", valueType: "enum", enumOptions: ["Standard", "Rush", "Same-Day"] });
    // The noisy heuristic fields are gone (Ink/Ink duplicates, tax rate, internal cells).
    expect(curated.suggestedInputs.some((i) => i.cellRef === "'Tax & Discounts'!B9")).toBe(false);
    expect(curated.suggestedOutputs.some((o) => o.cellRef === "Quote!D30")).toBe(false);
    const ids = [...curated.suggestedInputs, ...curated.suggestedOutputs].map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("POST /api/workbooks/inspect curates the Hero demo via the real manifest (9 inputs, 14 outputs)", async () => {
    const { meta } = await heroReplay();
    class HeroOracle extends FakeOracle {
      override async inspect(): Promise<InspectResponse> {
        return structuredClone(meta.inspect!);
      }
    }
    const { app } = createApp({
      config: { ...loadConfig({}), serverApiKey: "server-key", recordReplaysDir: null, uiDistDir: null },
      oracle: new HeroOracle(),
      llmFactory: () => new ScriptedLlm(() => fenced(CORRECT_CODE)),
      executeRun: async () => {},
      fuzz: false,
    });
    const res = await app.request("/api/workbooks/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ demoWorkbookId: "b2b-print-quote-hero" }),
    });
    expect(res.status).toBe(200);
    const inspect = InspectResponseSchema.parse(await res.json());
    expect(inspect.suggestedInputs).toHaveLength(9);
    expect(inspect.suggestedOutputs).toHaveLength(14);
    expect(inspect.suggestedInputs.map((i) => i.cellRef)).toEqual(manifestEntry("b2b-print-quote-hero").input_refs);
    expect(inspect.suggestedOutputs.map((o) => o.cellRef)).toEqual(manifestEntry("b2b-print-quote-hero").output_refs);
    expect(inspect.suggestedInputs.find((i) => i.id === "urgency")?.enumOptions).toEqual(["Standard", "Rush", "Same-Day"]);
  });

  it("Loan Amortization Schedule: pinned refs are kept or synthesized from real cells (label left, formula, deps)", async () => {
    const loan = manifestEntry("loan-amortization-schedule");
    expect(loan.input_refs).toHaveLength(4);
    expect(loan.output_refs).toHaveLength(12);

    const cell = (sheet: string, address: string, value: CellValue, extra: Partial<SheetCellPreview> = {}): SheetCellPreview => {
      const m = /^([A-Z]+)(\d+)$/.exec(address)!;
      let col = 0;
      for (const ch of m[1]!) col = col * 26 + (ch.charCodeAt(0) - 64);
      const qualified = /^[A-Za-z_][A-Za-z0-9_]*$/.test(sheet) ? sheet : `'${sheet}'`;
      return {
        ref: `${qualified}!${address}` as SheetCellPreview["ref"],
        row: Number(m[2]),
        col,
        cachedValue: value,
        formattedValue: value.kind === "number" ? String(value.value) : "",
        ...extra,
      };
    };
    const loanCells: SheetCellPreview[] = [
      cell("Loan", "A4", str("Principal")),
      cell("Loan", "B4", num(250000)),
      cell("Loan", "A5", str("Rate")),
      cell("Loan", "B5", num(0.05)),
      cell("Loan", "A6", str("Term (months)")),
      cell("Loan", "B6", num(360)),
      cell("Loan", "A7", str("Start Date")),
      cell("Loan", "B7", num(45875)),
      cell("Loan", "A11", str("Payment")),
      cell("Loan", "B11", num(1342.05), { rawFormula: "=PMT(B5/12,B6,-B4)", numberFormat: "\\$#,##0.00" }),
      ...Array.from({ length: 10 }, (_, i) => {
        const row = 12 + i;
        return [
          cell("Loan", `A${row}`, str(`Year ${i + 1}`)),
          cell("Loan", `B${row}`, num(100 + i), {
            rawFormula: `=CUMIPMT(B5/12,B6,B4,${i * 12 + 1},${(i + 1) * 12},0)`,
            ...(i === 0 ? { numberFormat: "\\$#,##0.00" } : {}),
          }),
        ];
      }).flat(),
    ];
    const loanInspect: InspectResponse = {
      workbookHash: "b".repeat(64),
      filename: "loan-amortization-schedule.xlsx",
      sheets: [
        { name: "Loan", maxRow: 21, maxCol: 2, cells: loanCells },
        {
          name: "Schedule",
          maxRow: 15,
          maxCol: 6,
          cells: [cell("Schedule", "A15", str("Balance")), cell("Schedule", "F15", num(0), { rawFormula: "=Loan!B4-B12" })],
        },
      ],
      dependencyGraph: {
        "Loan!B11": ["Loan!B4", "Loan!B5", "Loan!B6"],
        "Loan!B12": ["Loan!B11", "Loan!B4"],
        "Schedule!F15": ["Loan!B4", "Loan!B12"],
      },
      formulaAudit: {
        whitelistedFunctions: ["PMT", "CUMIPMT"],
        bestEffortFunctions: [],
        volatileFunctions: [],
        blockedFunctions: [],
        hasMacros: false,
        hasExternalLinks: false,
        blockingReasons: [],
        warnings: [],
      },
      // The oracle heuristic only suggested 2 of the 4 inputs and a colliding/noisy output set.
      suggestedInputs: [
        { id: "principal", cellRef: "Loan!B4", label: "Principal", valueType: "number", defaultValue: num(250000), allowEmpty: true, allowInvalid: false },
        { id: "rate", cellRef: "Loan!B5", label: "Rate", valueType: "number", defaultValue: num(0.05), allowEmpty: true, allowInvalid: false },
      ],
      suggestedOutputs: [
        { id: "payment", cellRef: "Loan!B11", label: "Payment", valueType: "number", dependencyRefs: ["Loan!B4", "Loan!B5", "Loan!B6"] },
        { id: "principal", cellRef: "Schedule!D4", label: "Principal", valueType: "number", dependencyRefs: [] },
      ],
      inspectLatencyMs: 10,
    };
    class LoanOracle extends FakeOracle {
      override async inspect(): Promise<InspectResponse> {
        return structuredClone(loanInspect);
      }
    }

    const dir = mkdtempSync(join(tmpdir(), "cp-bench-loan-"));
    tmpDirs.push(dir);
    mkdirSync(join(dir, "workbooks"));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ entries: [loan] }));
    writeFileSync(join(dir, "workbooks", loan.filename), Buffer.from("fake-loan-xlsx"));

    const { app } = createApp({
      config: { ...loadConfig({}), serverApiKey: "server-key", benchmarksDir: dir, recordReplaysDir: null, uiDistDir: null },
      oracle: new LoanOracle(),
      llmFactory: () => new ScriptedLlm(() => fenced(CORRECT_CODE)),
      executeRun: async () => {},
      fuzz: false,
    });
    const res = await app.request("/api/workbooks/inspect", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ demoWorkbookId: "loan-amortization-schedule" }),
    });
    expect(res.status).toBe(200);
    const inspect = InspectResponseSchema.parse(await res.json());
    expect(inspect.suggestedInputs.map((i) => i.cellRef)).toEqual(loan.input_refs);
    expect(inspect.suggestedOutputs.map((o) => o.cellRef)).toEqual(loan.output_refs);
    expect(inspect.suggestedInputs).toHaveLength(4);
    expect(inspect.suggestedOutputs).toHaveLength(12);

    // Oracle specs preserved for pinned refs.
    expect(inspect.suggestedInputs[0]).toMatchObject({ id: "principal", label: "Principal" });
    expect(inspect.suggestedInputs[1]).toMatchObject({ id: "rate", label: "Rate" });
    // Missed pinned refs are synthesized from the real cell (label left on the row).
    const term = inspect.suggestedInputs.find((i) => i.cellRef === "Loan!B6")!;
    expect(term).toMatchObject({ label: "Term (months)", valueType: "number", defaultValue: num(360) });
    expect(inspect.suggestedInputs.find((i) => i.cellRef === "Loan!B7")).toMatchObject({ label: "Start Date", valueType: "number" });
    // Outputs synthesized with label, formula, numberFormat and dependencyRefs.
    const b12 = inspect.suggestedOutputs.find((o) => o.cellRef === "Loan!B12")!;
    expect(b12).toMatchObject({
      label: "Year 1",
      formula: "=CUMIPMT(B5/12,B6,B4,1,12,0)",
      numberFormat: "\\$#,##0.00",
      dependencyRefs: ["Loan!B11", "Loan!B4"],
    });
    // An oracle-suggested pinned ref keeps its spec verbatim (no numberFormat injected).
    const b11 = inspect.suggestedOutputs.find((o) => o.cellRef === "Loan!B11")!;
    expect(b11).toMatchObject({ id: "payment", label: "Payment", dependencyRefs: ["Loan!B4", "Loan!B5", "Loan!B6"] });
    expect(b11.numberFormat).toBeUndefined();
    expect(inspect.suggestedOutputs.find((o) => o.cellRef === "Schedule!F15")).toMatchObject({
      label: "Balance",
      dependencyRefs: ["Loan!B4", "Loan!B12"],
    });
    // Globally unique ids (the input `principal` and any synthesized `principal` no longer collide).
    const ids = [...inspect.suggestedInputs, ...inspect.suggestedOutputs].map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    // The unpinned noisy output was dropped.
    expect(inspect.suggestedOutputs.some((o) => o.cellRef === "Schedule!D4")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// P0-2B — deterministic multi-factor fuzz cases

describe("deterministic multi-factor fuzz cases", () => {
  const SEED = 20261214;
  const deterministic = generateDeterministicCases(INPUTS, SEED);
  const defaults = Object.fromEntries(INPUTS.map((i) => [i.id, i.defaultValue])) as Record<string, CellValue>;
  const differingInputs = (inputs: Record<string, CellValue>): string[] =>
    Object.keys(defaults).filter((k) => JSON.stringify(inputs[k]) !== JSON.stringify(defaults[k]));
  const keyOf = (inputs: Record<string, CellValue>) =>
    JSON.stringify(Object.keys(inputs).sort().map((k) => [k, inputs[k]]));

  it("produces >0 deterministic multi-factor fuzz cases (2–3 inputs varied at once)", () => {
    const fuzz = generateDeterministicFuzzCases(INPUTS, SEED, deterministic);
    expect(fuzz.length).toBeGreaterThan(0);
    expect(fuzz.length).toBeLessThanOrEqual(MAX_DETERMINISTIC_FUZZ_CASES);
    expect(new Set(fuzz.map((c) => c.caseId)).size).toBe(fuzz.length);
    for (const c of fuzz) {
      expect(c.category).toBe("fuzz");
      const varied = differingInputs(c.inputs);
      expect(varied.length).toBeGreaterThanOrEqual(2);
      expect(varied.length).toBeLessThanOrEqual(3);
    }
    expect(fuzz.some((c) => differingInputs(c.inputs).length === 3)).toBe(true);
    // Deterministic for a seed.
    expect(generateDeterministicFuzzCases(INPUTS, SEED, deterministic)).toEqual(fuzz);
  });

  it("dedupes against existing cases, honours max and stays inside the declared domain", () => {
    const existingKeys = new Set(deterministic.map((c) => keyOf(c.inputs)));
    const fuzz = generateDeterministicFuzzCases(INPUTS, SEED, deterministic);
    for (const c of fuzz) expect(existingKeys.has(keyOf(c.inputs))).toBe(false);
    expect(generateDeterministicFuzzCases(INPUTS, SEED, deterministic, 4)).toHaveLength(4);

    // unitPrice disallows invalid/empty values → only in-domain numbers appear.
    const unitPrice = INPUTS.find((i) => i.id === "unitPrice")!;
    for (const c of fuzz) {
      const v = c.inputs.unitPrice!;
      expect(v.kind).toBe("number");
      expect(isInDomain(unitPrice, v)).toBe(true);
    }
    // Covers numeric edges and enum/string variants.
    const qtyValues = fuzz.map((c) => c.inputs.qty);
    expect(qtyValues.some((v) => v?.kind === "number" && (v.value === 99 || v.value === 100 || v.value === 0))).toBe(true);
    const tierVariants = fuzz.map((c) => (c.inputs.tier?.kind === "string" ? c.inputs.tier.value : null));
    expect(tierVariants.some((v) => v === "rush" || v === "RUSH" || v === " Rush " || v === "Express")).toBe(true);
  });

  it("isInDomain accepts enum values case-insensitively even when allowInvalid is false", () => {
    const strictEnum: InputFieldSpec = { ...INPUTS[2]!, allowInvalid: false, enumOptions: ["Standard", "Rush"] };
    expect(isInDomain(strictEnum, str("rush"))).toBe(true);
    expect(isInDomain(strictEnum, str("RUSH"))).toBe(true);
    expect(isInDomain(strictEnum, str("Rush"))).toBe(true);
    expect(isInDomain(strictEnum, str("Express"))).toBe(false);
  });

  it("a live tournament with a timed-out fuzz_gen still gets real multi-factor fuzz cases", async () => {
    const events: RunSseEvent[] = [];
    const llm = new ScriptedLlm((req) => {
      if (req.role === "fuzz_gen") throw new Error("timeout");
      return fenced(CORRECT_CODE);
    });
    const outcome = await runTournament(
      {
        runId: "fuzz-timeout",
        workbookHash: WORKBOOK_HASH,
        workbookBytes: null,
        inspect: null,
        inputs: INPUTS,
        outputs: OUTPUTS,
        tolerance: STANDARD_TOLERANCE,
        raceVsSingleShot: false,
        seed: SEED,
        fuzz: true,
      },
      { llm, oracle: new FakeOracle(), emit: (e) => events.push(e) },
    );
    const oracleEvent = events.find((e) => e.type === "oracle_cases_generated")!;
    if (oracleEvent.type !== "oracle_cases_generated") throw new Error("unreachable");
    expect(oracleEvent.casesByCategory.fuzz).toBeGreaterThan(0);
    expect(oracleEvent.casesByCategory.fuzz).toBeLessThanOrEqual(MAX_FUZZ_CASES);
    const detFuzz = outcome.suite.filter((c) => c.category === "fuzz" && c.caseId.startsWith("fuzz-det:"));
    expect(detFuzz.length).toBeGreaterThan(0);
    expect(detFuzz.every((c) => differingInputs(c.inputs).length >= 2)).toBe(true);
    expect(outcome.status).toBe("verified");
  });
});

// ---------------------------------------------------------------------------------------------
// P0-2B — Round 0 anti-truncation prompt rule

describe("Round 0 prompt anti-truncation rule", () => {
  const ctx: WorkbookContext = {
    inspect: null,
    inputs: INPUTS,
    outputs: OUTPUTS,
    baselineIntermediates: {},
  };
  const CLOSING = "export function calculate(inputs: Record<string, CellValue>): CalculateResult";

  it("BASE_RULES requires compact code, concise trace and the closing export signature", () => {
    const system = candidateMessages("cell_faithful", ctx, 1)[0]!.content;
    expect(system).toMatch(/COMPACT/i);
    expect(system).toMatch(/truncated/i);
    expect(system).toMatch(/no long unnecessary comments/i);
    expect(system).toMatch(/concise `trace`/i);
    expect(system).toContain(CLOSING);
    expect(singleShotMessages(ctx)[0]!.content).toContain(CLOSING);
  });
});
