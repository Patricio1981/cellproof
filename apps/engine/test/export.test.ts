/**
 * ZIP export verification: unzip into a temp dir and run the generated Vitest suite for real.
 */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { STANDARD_TOLERANCE, VerificationCertificateSchema } from "@cellproof/contracts";
import { ENGINE_ROOT } from "../src/config.js";
import { buildExportZip, generateAppHtml, generateTestFile, type ExportInput } from "../src/exporter.js";
import { runTournament, type TournamentOutcome } from "../src/tournament.js";
import { CORRECT_CODE, FakeOracle, INPUTS, INSPECT, NAIVE_CODE, OUTPUTS, ScriptedLlm, WORKBOOK_HASH, fenced } from "./fixtures.js";

const run = promisify(execFile);
const VITEST_BIN = join(ENGINE_ROOT, "node_modules", "vitest", "vitest.mjs");
const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

async function tournament(code: string): Promise<TournamentOutcome> {
  return runTournament(
    {
      runId: "export-test",
      workbookHash: WORKBOOK_HASH,
      workbookBytes: null,
      inspect: INSPECT,
      inputs: INPUTS,
      outputs: OUTPUTS,
      tolerance: STANDARD_TOLERANCE,
      raceVsSingleShot: false,
      seed: 20261214,
      fuzz: false,
    },
    { llm: new ScriptedLlm(() => fenced(code)), oracle: new FakeOracle(), emit: () => {} },
  );
}

function unzipToTemp(bytes: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "cp-export-"));
  tmpDirs.push(dir);
  for (const [name, content] of Object.entries(unzipSync(bytes))) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  // Offline stand-in for `npm install`: reuse this workspace's vitest + typescript.
  symlinkSync(join(ENGINE_ROOT, "node_modules"), join(dir, "node_modules"), "dir");
  return dir;
}

async function runVitest(dir: string): Promise<{ code: number; output: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [VITEST_BIN, "run", "--root", dir], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? dir, CI: "1", NO_COLOR: "1" },
      timeout: 120_000,
    });
    return { code: 0, output: stdout + stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: typeof e.code === "number" ? e.code : 1, output: (e.stdout ?? "") + (e.stderr ?? "") };
  }
}

describe("ZIP export", () => {
  it("contains the required files and a runnable, passing Vitest suite for a verified run", async () => {
    const outcome = await tournament(CORRECT_CODE);
    expect(outcome.status).toBe("verified");
    const { filename, bytes } = buildExportZip({
      workbookFilename: "toy-quote.xlsx",
      artifact: outcome.artifact!,
      certificate: outcome.certificate,
      suite: outcome.suite,
      tolerance: STANDARD_TOLERANCE,
    });
    expect(filename).toBe("cellproof-toy-quote.zip");
    const dir = unzipToTemp(bytes);

    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { devDependencies: Record<string, string> };
    expect(Object.keys(pkg.devDependencies).sort()).toEqual(["typescript", "vitest"]);
    VerificationCertificateSchema.parse(JSON.parse(readFileSync(join(dir, "verification-certificate.json"), "utf8")));
    expect(readFileSync(join(dir, "src", "calculate.ts"), "utf8")).toBe(outcome.artifact!.codeTs);
    expect(JSON.parse(readFileSync(join(dir, "src", "ui-config.json"), "utf8"))).toEqual(outcome.artifact!.uiConfig);
    const testFile = readFileSync(join(dir, "tests", "calculate.test.ts"), "utf8");
    for (const c of outcome.suite) expect(testFile).toContain(JSON.stringify(c.caseId));
    expect(readFileSync(join(dir, "README.md"), "utf8")).toContain("VERIFIED");

    const result = await runVitest(dir);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(new RegExp(`${outcome.suite.length + 1} passed`));
  });

  it("the exported suite really fails for an unverified candidate (tests are not decorative)", async () => {
    const outcome = await tournament(NAIVE_CODE);
    expect(outcome.status).toBe("unverified");
    const { bytes } = buildExportZip({
      workbookFilename: "toy-quote.xlsx",
      artifact: outcome.artifact!,
      certificate: outcome.certificate,
      suite: outcome.suite,
      tolerance: STANDARD_TOLERANCE,
    });
    const dir = unzipToTemp(bytes);
    const result = await runVitest(dir);
    expect(result.code).not.toBe(0);
    expect(result.output).toMatch(/failed/);
  });

  it("is deterministic: same inputs → byte-identical test file and archive", async () => {
    const outcome = await tournament(CORRECT_CODE);
    const input = {
      workbookFilename: "toy-quote.xlsx",
      artifact: outcome.artifact!,
      certificate: outcome.certificate,
      suite: outcome.suite,
      tolerance: STANDARD_TOLERANCE,
    };
    expect(generateTestFile(outcome.suite, STANDARD_TOLERANCE, "v")).toBe(generateTestFile(outcome.suite, STANDARD_TOLERANCE, "v"));
    expect(Buffer.from(buildExportZip(input).bytes).equals(Buffer.from(buildExportZip(input).bytes))).toBe(true);
  });

  it("is deterministic with inputs + sheets (app.html included)", async () => {
    const outcome = await tournament(CORRECT_CODE);
    const input: ExportInput = {
      workbookFilename: "toy-quote.xlsx",
      artifact: outcome.artifact!,
      certificate: outcome.certificate,
      suite: outcome.suite,
      tolerance: STANDARD_TOLERANCE,
      inputs: INPUTS,
      sheets: INSPECT.sheets,
    };
    expect(Buffer.from(buildExportZip(input).bytes).equals(Buffer.from(buildExportZip(input).bytes))).toBe(true);
  });
});

describe("standalone app.html", () => {
  const CAPTIONED_SHEETS = INSPECT.sheets.map((s) =>
    s.name !== "Quote"
      ? s
      : {
          ...s,
          cells: [
            ...s.cells,
            { ref: "Quote!A6" as const, row: 6, col: 1, cachedValue: { kind: "string" as const, value: "Subtotal" }, formattedValue: "Subtotal" },
            { ref: "Quote!A7" as const, row: 7, col: 1, cachedValue: { kind: "string" as const, value: "Order Total:" }, formattedValue: "Order Total:" },
          ],
        },
  );

  async function exportInput(code: string, overrides: Partial<ExportInput> = {}): Promise<ExportInput> {
    const outcome = await tournament(code);
    const artifact = outcome.artifact!;
    return {
      workbookFilename: "toy-quote.xlsx",
      artifact: {
        ...artifact,
        uiConfig: {
          ...artifact.uiConfig,
          outputCards: artifact.uiConfig.outputCards.map((card) => ({ ...card, label: card.cellRef, highlightPrimary: false })),
        },
      },
      certificate: outcome.certificate,
      suite: outcome.suite,
      tolerance: STANDARD_TOLERANCE,
      inputs: INPUTS,
      sheets: CAPTIONED_SHEETS,
      ...overrides,
    };
  }

  function appHtmlFromZip(bytes: Uint8Array): string {
    const entry = unzipSync(bytes)["app.html"];
    expect(entry).toBeDefined();
    return Buffer.from(entry!).toString("utf8");
  }

  it("is in the zip, fully offline (no external script/link/resource URLs) and mentioned first in README", async () => {
    const input = await exportInput(CORRECT_CODE);
    const { bytes } = buildExportZip(input);
    const files = unzipSync(bytes);
    expect(Object.keys(files)).toContain("app.html");
    expect(Object.keys(files)).toHaveLength(8);
    const html = appHtmlFromZip(bytes);
    expect(html).not.toMatch(/<script[^>]*\ssrc\s*=/i);
    expect(html).not.toMatch(/<link[^>]*href\s*=\s*["']?(https?:)?\/\//i);
    expect(html).not.toMatch(/https?:\/\//i);
    const readmeText = Buffer.from(files["README.md"]!).toString("utf8");
    expect(readmeText).toContain("Double-click `app.html` to run the standalone interactive app offline in any browser — no install required.");
    expect(readmeText.indexOf("app.html")).toBeLessThan(readmeText.indexOf("src/calculate.ts"));
  });

  it("labels the print button 'Print Summary' while keeping the print-quote id and data-testid", async () => {
    const html = generateAppHtml(await exportInput(CORRECT_CODE));
    expect(html).toMatch(
      /<button type="button" id="print-quote"[^>]*data-testid="print-quote">Print Summary<\/button>/,
    );
    expect(html).not.toContain(">Print Quote<");
  });

  it("resolves raw cell-address output labels to business captions and marks the total as primary", async () => {
    const html = generateAppHtml(await exportInput(CORRECT_CODE));
    const data = JSON.parse(/<script type="application\/json" id="cellproof-data">([\s\S]*?)<\/script>/.exec(html)![1]!) as {
      cards: { outputId: string; label: string; primary: boolean }[];
      fields: { id: string; label: string }[];
    };
    expect(data.cards.find((c) => c.outputId === "total")).toMatchObject({ label: "Order Total", primary: true });
    expect(data.cards.find((c) => c.outputId === "subtotal")).toMatchObject({ label: "Subtotal", primary: false });
    expect(data.fields.map((f) => f.label)).toEqual(["Quantity", "Unit price", "Urgency"]);
    expect(html).toContain("Order Total");
    expect(html).not.toContain('"label":"Quote!B7"');
  });

  it("shows the UNVERIFIED banner for unverified runs and the RECORDED REPLAY badge for replays", async () => {
    const unverified = await exportInput(NAIVE_CODE, { isRecordedReplay: true });
    expect(unverified.certificate.status).toBe("unverified");
    const html = generateAppHtml(unverified);
    expect(html).toContain(
      `UNVERIFIED — No candidate reached 0 divergences against ${unverified.certificate.oracleVersion}. Do not rely on these outputs without manual review.`,
    );
    expect(html).toContain("RECORDED REPLAY — Exported from a recorded live run");
    expect(html).not.toContain('data-testid="verified-badge"');

    const verified = await exportInput(CORRECT_CODE);
    const vhtml = generateAppHtml(verified);
    expect(vhtml).toContain(`Verified against ${verified.certificate.oracleVersion} · ${verified.certificate.casesExecuted} cases · 0 divergences`);
    expect(vhtml).not.toContain('data-testid="unverified-banner"');
    expect(vhtml).not.toContain("RECORDED REPLAY");
    expect(vhtml).toContain("Reset defaults");
    expect(vhtml).toContain("HyperFormula runs your spreadsheet's formulas inside an engine.");
  });

  it("embeds an esbuild IIFE whose CellProofCalc.calculate() really computes the outputs", async () => {
    const html = generateAppHtml(await exportInput(CORRECT_CODE));
    const iife = /<script id="cellproof-calc">([\s\S]*?)<\/script>/.exec(html)![1]!;
    const sandbox: Record<string, unknown> = {};
    runInNewContext(iife, sandbox);
    const calc = sandbox.CellProofCalc as { calculate: (inputs: Record<string, unknown>) => { outputs: Record<string, unknown> } };
    expect(typeof calc.calculate).toBe("function");
    const rush = calc.calculate({
      qty: { kind: "number", value: 10 },
      unitPrice: { kind: "number", value: 2.5 },
      tier: { kind: "string", value: "rush" },
    });
    expect(rush.outputs.subtotal).toEqual({ kind: "number", value: 25 });
    expect(rush.outputs.total).toEqual({ kind: "number", value: 37.5 });
    const bad = calc.calculate({ qty: { kind: "number", value: 1 }, unitPrice: { kind: "number", value: 1 }, tier: { kind: "string", value: "Nope" } });
    expect(bad.outputs.total).toEqual({ kind: "error", code: "#N/A" });
  });

  it("escapes </script> in code and hostile strings in embedded data", async () => {
    const base = await exportInput(CORRECT_CODE);
    const hostile = "</script><img src=x onerror=alert(1)>&\u2028";
    const input: ExportInput = {
      ...base,
      artifact: {
        ...base.artifact,
        codeTs: `${base.artifact.codeTs}\nexport const NOTE = "</script><b>x</b>";\n`,
        uiConfig: { ...base.artifact.uiConfig, title: hostile, inputGroups: [{ groupName: hostile, fieldIds: ["qty"] }] },
      },
      inputs: INPUTS.map((i) => (i.id === "qty" ? { ...i, label: hostile } : i)),
    };
    const html = generateAppHtml(input);
    expect(html.match(/<\/script>/gi)).toHaveLength(3); // exactly the three real closing tags
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;/script&gt;&lt;img"); // title is HTML-escaped
    const rawData = /id="cellproof-data">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(rawData).not.toMatch(/[<>&\u2028\u2029]/);
    const data = JSON.parse(rawData) as { fields: { label: string }[]; groups: { name: string }[] };
    expect(data.fields[0]!.label).toBe(hostile);
    expect(data.groups[0]!.name).toBe(hostile);
    const iife = /<script id="cellproof-calc">([\s\S]*?)<\/script>/.exec(html)![1]!;
    const sandbox: Record<string, unknown> = {};
    runInNewContext(iife, sandbox);
    expect((sandbox.CellProofCalc as { NOTE: string }).NOTE).toBe("</script><b>x</b>");
    // The runtime uses textContent only: no innerHTML/outerHTML/insertAdjacentHTML/document.write.
    const runtime = /<script id="cellproof-app">([\s\S]*?)<\/script>/.exec(html)![1]!;
    expect(runtime).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });
});
