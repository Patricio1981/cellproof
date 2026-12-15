import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseManifest } from "../src/manifest.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");

async function loadManifest() {
  const raw = JSON.parse(await readFile(join(root, "manifest.json"), "utf8")) as unknown;
  return parseManifest(raw);
}

describe("benchmarks/manifest.json", () => {
  it("validates and contains the audited 6 external + 4 authored composition", async () => {
    const manifest = await loadManifest();
    expect(manifest.entries).toHaveLength(10);
    expect(manifest.entries.filter((entry) => entry.origin === "external_third_party")).toHaveLength(6);
    expect(manifest.entries.filter((entry) => entry.origin === "authored_in_buildathon")).toHaveLength(4);
    const heroes = manifest.entries.filter((entry) => entry.is_hero_demo);
    expect(heroes.map((entry) => entry.id)).toEqual(["b2b-print-quote-hero"]);
  });

  it("has complete provenance for every workbook", async () => {
    const manifest = await loadManifest();
    for (const entry of manifest.entries) {
      expect(entry.source_url, entry.id).toMatch(/^https?:\/\//);
      expect(entry.license, entry.id).not.toBe("");
      expect(entry.attribution, entry.id).not.toBe("");
      expect(entry.traps_present.length, entry.id).toBeGreaterThan(0);
      expect(entry.audit?.hasMacros, entry.id).toBe(false);
      expect(entry.audit?.externalLinks, entry.id).toBe(false);
      if (entry.audit?.oracleInspectVerifiedAt === null) {
        expect(entry.audit.oracleInspectStatus, entry.id).toMatch(/pending/i);
      }
    }
  });

  it("matches the on-disk SHA-256 for every workbook", async () => {
    const manifest = await loadManifest();
    for (const entry of manifest.entries) {
      const bytes = await readFile(join(root, manifest.workbooksDir, entry.filename));
      const actual = createHash("sha256").update(bytes).digest("hex");
      expect(actual, `${entry.id} (${entry.filename})`).toBe(entry.sha256);
    }
  });

  it("does not use the unit-test-grid workbooks in the benchmark cohort", async () => {
    const manifest = await loadManifest();
    const filenames = manifest.entries.map((entry) => entry.filename);
    expect(filenames).not.toContain("ironcalc_pmt_suite.xlsx");
    expect(filenames).not.toContain("closedxml_formulas_eval.xlsx");
  });
});
