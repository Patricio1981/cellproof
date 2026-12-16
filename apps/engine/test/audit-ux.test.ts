/**
 * Spec 15 (Lote 2) — business UX of the generated app: humanized titles, Print Summary in the
 * standalone app.html, and the headline KPI leading the outputs.
 */
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { STANDARD_TOLERANCE } from "@cellproof/contracts";
import { generateAppHtml, type ExportInput } from "../src/exporter.js";
import { runTournament } from "../src/tournament.js";
import { buildUiConfig, humanizeWorkbookTitle } from "../src/ui-config.js";
import { CORRECT_CODE, FakeOracle, INPUTS, INSPECT, OUTPUTS, ScriptedLlm, WORKBOOK_HASH, fenced } from "./fixtures.js";

describe("humanized app title (buildUiConfig)", () => {
  it("turns workbook slugs into Title Case business titles, keeping acronyms and dropping -hero/-demo", () => {
    expect(humanizeWorkbookTitle("b2b-print-quote-hero.xlsx")).toBe("B2B Print Quote");
    expect(humanizeWorkbookTitle("easel_fy27_budget.xlsx")).toBe("Easel FY27 Budget");
    expect(humanizeWorkbookTitle("tiered-sales-commission-demo.xlsm")).toBe("Tiered Sales Commission");
    expect(humanizeWorkbookTitle("freight-zone-weight-tariff.XLSX")).toBe("Freight Zone Weight Tariff");
    expect(humanizeWorkbookTitle("VAT_report.xls")).toBe("VAT Report");
    expect(humanizeWorkbookTitle("uploads/q4 pricing.xlsx")).toBe("Q4 Pricing");
    // A workbook literally named "demo" keeps its only word; an empty name falls back.
    expect(humanizeWorkbookTitle("demo.xlsx")).toBe("Demo");
    expect(humanizeWorkbookTitle(".xlsx")).toBe("Calculator");
  });

  it("buildUiConfig uses the humanized title and keeps the raw filename in the description", () => {
    const ui = buildUiConfig("b2b-print-quote-hero.xlsx", INPUTS, OUTPUTS);
    expect(ui.title).toBe("B2B Print Quote");
    expect(ui.description).toContain("b2b-print-quote-hero.xlsx");
  });
});

/** Minimal DOM for the app.html runtime (createElement / textContent / listeners only). */
class Node {
  children: Node[] = [];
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
  appendChild(c: Node) {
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
}

describe("standalone app.html — Print Summary and KPI first", () => {
  async function exportInput(): Promise<ExportInput> {
    const outcome = await runTournament(
      { runId: "ux", workbookHash: WORKBOOK_HASH, workbookBytes: null, inspect: INSPECT, inputs: INPUTS, outputs: OUTPUTS, tolerance: STANDARD_TOLERANCE, raceVsSingleShot: false, seed: 20261214, fuzz: false },
      { llm: new ScriptedLlm(() => fenced(CORRECT_CODE)), oracle: new FakeOracle(), emit: () => {} },
    );
    const artifact = outcome.artifact!;
    // Put the primary card last so the reordering is observable.
    const cards = artifact.uiConfig.outputCards.map((c, i, all) => ({ ...c, highlightPrimary: i === all.length - 1 }));
    return {
      workbookFilename: "b2b-print-quote-hero.xlsx",
      artifact: { ...artifact, uiConfig: { ...artifact.uiConfig, outputCards: cards } },
      certificate: outcome.certificate,
      suite: outcome.suite,
      tolerance: STANDARD_TOLERANCE,
      inputs: INPUTS,
    };
  }

  it("renders a Print Summary button wired to window.print() and ships @media print rules", async () => {
    const html = generateAppHtml(await exportInput());
    expect(html).toMatch(/<button type="button" id="print-quote"[^>]*>Print Summary<\/button>/);
    expect(html).toContain("@media print");
    expect(html).toMatch(/@media print \{[\s\S]*\.print-btn[\s\S]*display: none !important;/);
    // No inline handler: the runtime binds the click.
    expect(html).not.toMatch(/onclick=/i);

    const data = /<script type="application\/json" id="cellproof-data">([\s\S]*?)<\/script>/.exec(html)![1]!;
    const runtime = /<script id="cellproof-app">([\s\S]*?)<\/script>/.exec(html)![1]!;
    const byId: Record<string, Node> = {};
    for (const id of ["inputs", "outputs", "reset", "calc-error", "print-quote"]) byId[id] = new Node("div");
    byId["cellproof-data"] = Object.assign(new Node("script"), { textContent: data });
    let printed = 0;
    const window = {
      CellProofCalc: { calculate: () => ({ outputs: {}, trace: {} }) },
      print: () => {
        printed++;
      },
    };
    const document = { getElementById: (id: string) => byId[id] ?? null, createElement: (tag: string) => new Node(tag) };
    runInNewContext(runtime, { document, window, Intl, JSON, isFinite, Number, String, Math });
    expect(printed).toBe(0);
    byId["print-quote"]!.fire("click");
    expect(printed).toBe(1);

    // The headline KPI is the first output card.
    const first = byId.outputs!.children[0]!;
    expect(first.attrs["data-primary"]).toBe("true");
    expect(first.attrs["data-output-id"]).toBe("total");
    expect(byId.outputs!.children.map((c) => c.attrs["data-output-id"])).toEqual(["total", "subtotal"]);
    expect(byId.outputs!.children.filter((c) => c.attrs["data-primary"] === "true")).toHaveLength(1);
  });

  it("uses the humanized title in the page heading", async () => {
    const input = await exportInput();
    const html = generateAppHtml({ ...input, artifact: { ...input.artifact, uiConfig: { ...input.artifact.uiConfig, title: buildUiConfig(input.workbookFilename, INPUTS, OUTPUTS).title } } });
    expect(html).toContain("<h1>B2B Print Quote</h1>");
    expect(html).toContain("<title>B2B Print Quote — CellProof</title>");
  });
});
