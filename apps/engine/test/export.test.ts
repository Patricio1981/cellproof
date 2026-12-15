/**
 * ZIP export verification: unzip into a temp dir and run the generated Vitest suite for real.
 */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { unzipSync } from "fflate";
import { STANDARD_TOLERANCE, VerificationCertificateSchema } from "@cellproof/contracts";
import { ENGINE_ROOT } from "../src/config.js";
import { buildExportZip, generateTestFile } from "../src/exporter.js";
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
});
