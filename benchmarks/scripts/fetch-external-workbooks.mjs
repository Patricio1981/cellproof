#!/usr/bin/env node
/**
 * Download the 6 untouched third-party benchmark workbooks (Cohort A) from their
 * verified upstream URLs and check every byte against the audited SHA-256 in
 * specs/04_EXCEL_TRAPS_AND_BENCHMARK_PLAN.md §3.
 *
 * Usage:
 *   node scripts/fetch-external-workbooks.mjs            # download missing files + verify all
 *   node scripts/fetch-external-workbooks.mjs --force    # re-download even if present
 *
 * Exits non-zero on any hash mismatch or HTTP failure. It never rewrites a file
 * that fails verification: the bad download is deleted so the manifest can never
 * point at an unverified workbook.
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const workbooksDir = join(here, "..", "workbooks");

/** Audited Cohort A files (specs/04 §3) plus audited substitutes used by the Tuesday gate. */
export const EXTERNAL_WORKBOOKS = [
  {
    id: "ironcalc_invoice",
    filename: "ironcalc_invoice.xlsx",
    url: "https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/templates/invoice.xlsx",
    sha256: "1b98e69f3481a56534cbefd089a8bb7f933d1fd19e8aebd77a0f5c4376e8e0df",
    role: "benchmark",
  },
  {
    id: "ironcalc_travel_expenses",
    filename: "ironcalc_travel_expenses.xlsx",
    url: "https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/templates/travel_expenses_tracker.xlsx",
    sha256: "45309189e60959d2ff788c0071da3af28c3ecc92c07e41bdde2f22f3c588e295",
    role: "benchmark",
  },
  {
    id: "ironcalc_weekly_timesheet",
    filename: "ironcalc_weekly_timesheet.xlsx",
    url: "https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/templates/weekly_timesheet.xlsx",
    sha256: "b81160fb0edf01a17cf388bd66f8dbdeecbfe511337e46880cd3b39e629a2ee0",
    role: "benchmark",
  },
  {
    id: "ironcalc_pmt_suite",
    filename: "ironcalc_pmt_suite.xlsx",
    url: "https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/calc_tests/FINANCIAL/PMT.xlsx",
    sha256: "602904b17011854d7c214a1764ea6ef13cb3ba7c471cdb1d8b1a7867d2438e16",
    role: "audited-substitute",
  },
  {
    id: "easel_fy27_budget",
    filename: "easel_fy27_budget.xlsx",
    url: "https://raw.githubusercontent.com/just-every/run-easel/main/fixtures/fy27-budget.xlsx",
    sha256: "750d9f4a63e8ce86e4b4a317abb2463f91ee3a5c651a2df11e01793f442fbece",
    role: "benchmark",
  },
  {
    id: "closedxml_formulas_eval",
    filename: "closedxml_formulas_eval.xlsx",
    url: "https://raw.githubusercontent.com/ClosedXML/ClosedXML/develop/ClosedXML.Tests/Resource/Examples/Misc/FormulasWithEvaluation.xlsx",
    // specs/04 §3 lists 31fb8a5f...a7d5e867... (63 hex chars — malformed SHA-256).
    // Re-downloaded on 2026-12-15 and hashed locally; this is the 64-char value.
    sha256: "31fb8a5f509298604fe3549b98e1ed6d75a57d5e867b752e3e61ff57a7baef88",
    specSha256: "31fb8a5f509298604fe3549b98e1ed6d75a7d5e867b752e3e61ff57a7baef88",
    role: "audited-substitute",
  },
  {
    id: "ironcalc_gantt_project_tracker",
    filename: "ironcalc_gantt_project_tracker.xlsx",
    url: "https://raw.githubusercontent.com/ironcalc/IronCalc/main/xlsx/tests/templates/gantt_project_tracker.xlsx",
    sha256: "7ef5929fe212ed4ce2140422703462626d3a2f709cad6ba399d7997ef877e1ab",
    role: "benchmark",
  },
  {
    id: "apache_poi_multisheet_refs",
    filename: "apache_poi_multisheet_refs.xlsx",
    url: "https://raw.githubusercontent.com/apache/poi/trunk/test-data/spreadsheet/55906-MultiSheetRefs.xlsx",
    sha256: "7a5cb4687ad8835a83fee98bf451b400b8ec7c2ae7fa88793930cab648c6e362",
    role: "audited-substitute",
  },
  {
    id: "closedxml_using_tables",
    filename: "closedxml_using_tables.xlsx",
    url: "https://raw.githubusercontent.com/ClosedXML/ClosedXML/develop/ClosedXML.Tests/Resource/Examples/Tables/UsingTables.xlsx",
    sha256: "adcf40d7ea5b7fafd4917855805883c2a32d8db1636be074582b5cf21ea51574",
    role: "benchmark",
  },
];

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function download(entry) {
  const response = await fetch(entry.url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText} for ${entry.url}`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function main() {
  const force = process.argv.includes("--force");
  const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
  await mkdir(workbooksDir, { recursive: true });

  const rows = [];
  let failures = 0;

  for (const entry of EXTERNAL_WORKBOOKS) {
    if (only && entry.id !== only) continue;
    const target = join(workbooksDir, entry.filename);
    let bytes;
    let source = "reused";
    try {
      if (!force) {
        try {
          bytes = await readFile(target);
        } catch {
          bytes = undefined;
        }
      }
      if (!bytes) {
        bytes = await download(entry);
        source = "downloaded";
        await writeFile(target, bytes);
      }
      const actual = sha256(bytes);
      const ok = actual === entry.sha256;
      if (!ok) {
        failures += 1;
        await rm(target, { force: true });
      }
      rows.push({
        id: entry.id,
        role: entry.role,
        source,
        ok,
        expected: entry.sha256,
        actual,
        bytes: bytes.byteLength,
      });
      console.log(`${ok ? "OK  " : "FAIL"} ${entry.id} (${source}, ${bytes.byteLength} bytes) sha256=${actual}`);
      if (!ok) console.error(`      expected ${entry.sha256}`);
    } catch (error) {
      failures += 1;
      rows.push({ id: entry.id, role: entry.role, source, ok: false, error: String(error) });
      console.error(`FAIL ${entry.id}: ${String(error)}`);
    }
  }

  const reportPath = join(here, "..", "workbooks", "_fetch-report.json");
  await writeFile(
    reportPath,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), files: rows }, null, 2)}\n`,
  );
  if (failures > 0) {
    console.error(`\n${failures} workbook(s) failed verification. See ${reportPath}`);
    process.exitCode = 1;
  } else {
    console.log(`\nAll workbooks verified against audited SHA-256. Report: ${reportPath}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
