import { describe, expect, it } from "vitest";
import type { BenchmarkReport } from "@cellproof/contracts";
import { renderMarkdown, renderMarkdownTable } from "../src/markdown.js";
import { failedWorkbookResult } from "../src/assemble.js";
import { entryFixture, inspectFixture } from "./fixtures.js";

function reportFixture(): BenchmarkReport {
  const failed = failedWorkbookResult(entryFixture, "engine unreachable | retry later", inspectFixture);
  const external = {
    ...failed,
    workbookId: "external_fixture",
    filename: "external.xlsx",
    origin: "external_third_party" as const,
    domain: "External domain",
    casesExecuted: 20,
    failureNotes: undefined,
    singleShot: { ...failed.singleShot, verified: false, passedCases: 18, residualDivergences: 2, totalTokens: null },
    tournament: { ...failed.tournament, verified: true, passedCases: 20, residualDivergences: 0, totalTokens: 1234 },
  };
  return {
    generatedAt: "2026-12-15T12:00:00Z",
    nexusEndpoint: "https://api.fireworks.ai/inference/v1/chat/completions",
    results: [external, failed],
  };
}

describe("markdown rendering", () => {
  it("renders both origins, N/A tokens, and an honesty disclosure", () => {
    const markdown = renderMarkdown(reportFixture());
    expect(markdown).toContain("| External |");
    expect(markdown).toContain("| Buildathon MIT |");
    expect(markdown).toContain("N/A");
    expect(markdown).toContain("Honesty disclosure");
    expect(markdown).toContain("untouched third-party open-license workbooks");
  });

  it("escapes pipes in failure notes so the table stays valid", () => {
    const table = renderMarkdownTable(reportFixture());
    expect(table).toContain("engine unreachable \\| retry later");
  });
});
