/**
 * Spec 17 (AUDIT2 final polish) — P1 + P2 precision fixes:
 * - honest Ultra-fast badge + per-model median decode speed
 * - stale case-count copy removed from Stage 4
 * - visible "Built with Nexus" footer link
 * - honest single-shot tie disclosure
 * - invalid numeric input handling in Compare Live
 * - offline export capability disclosure
 * - dark "vs" in Stage 4
 * - clean IEEE-754 float display in Compare Live & lineage
 * - neutral "Print Summary" label
 * - honest Hero CTA microcopy
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BenchmarkReport, GeneratedUiConfig } from "@cellproof/contracts";
import { App, type StudioApi } from "../App";
import { CertificateCard } from "../components/CertificateCard";
import { Hud } from "../components/Hud";
import { formatCellValue, formatCleanCellValue, formatCleanNumber } from "../lib/cells";
import { computeHudMetrics, type RunState } from "../lib/runState";
import { Stage1Ingest } from "../stages/Stage1Ingest";
import { Stage2Tournament } from "../stages/Stage2Tournament";
import { Stage3App } from "../stages/Stage3App";
import { BenchmarkSummary, Stage4Benchmark } from "../stages/Stage4Benchmark";
import {
  benchmarkReport,
  buildRun,
  call,
  configFixture,
  inspectFixture,
  liveResponse,
  num,
  verifiedCertificate,
} from "./fixtures";

// ---------------------------------------------------------------------------
// 1. Honest Ultra-fast badge + per-model median decode speed

describe("HUD — honest Ultra-fast badge and per-model median decode speed", () => {
  const ultra = "deepseek-v4p1-flash-1017-ultrafast";
  const calls = [
    call({ callId: "a", servedModel: ultra, decodeTokPerSec: 100 }),
    call({ callId: "b", servedModel: ultra, decodeTokPerSec: 300 }),
    call({ callId: "c", servedModel: ultra, decodeTokPerSec: 200 }),
    call({ callId: "d", servedModel: "glm-5p3", decodeTokPerSec: 50 }),
    call({ callId: "e", servedModel: "glm-5p3", decodeTokPerSec: 70 }),
    call({ callId: "f", servedModel: "glm-5p3", decodeTokPerSec: 500 }),
    call({ callId: "g", servedModel: "glm-5p3", decodeTokPerSec: null }),
  ];

  it("computeHudMetrics counts Ultra-fast calls from the histogram and computes true medians", () => {
    const m = computeHudMetrics(calls, null);
    expect(m.totalCalls).toBe(7);
    expect(m.ultraFastCalls).toBe(3);
    // True median (not mean): [50, 70, 500] → 70 (mean would be 206.67).
    expect(m.decodeByModel).toEqual([
      { model: ultra, samples: 3, medianTokPerSec: 200 },
      { model: "glm-5p3", samples: 3, medianTokPerSec: 70 },
    ]);
  });

  it("uses the cumulative histogram and never lets ultraFastCalls exceed totalCalls", () => {
    const capped = computeHudMetrics([], {
      totalCalls: 2,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      totalNexusLatencyMs: 0,
      totalOracleLatencyMs: 0,
      servedModelsHistogram: { [ultra]: 5, "glm-5p3": 1 },
    });
    expect(capped.totalCalls).toBe(2);
    expect(capped.ultraFastCalls).toBe(2);
    // Never fabricates decode values when none were reported.
    expect(capped.decodeByModel).toEqual([]);
  });

  it("renders 'Ultra-fast: n/N calls' plus per-model medians in the badge, chips and decode tooltip", () => {
    render(
      <Hud
        status="Running"
        isRecordedReplay={false}
        calls={calls}
        cumulative={null}
        apiKey={null}
        onApiKeyChange={vi.fn()}
        onOpenBenchmark={vi.fn()}
      />,
    );
    const badge = screen.getByTestId("hud-ultrafast-badge");
    expect(badge).toHaveTextContent("Ultra-fast: 3/7 calls");
    expect(badge).toHaveAttribute("data-slot", "hud-ultrafast-badge");
    const badgeTitle = badge.getAttribute("title") ?? "";
    expect(badgeTitle).toContain("Routed 3 of 7 calls to Fireworks Ultra-fast open-weight models via Nexus Auto.");
    expect(badgeTitle).toContain("Median decode (mixed roles):");
    expect(badgeTitle).toContain(`${ultra} 200 tok/s`);

    const chips = screen.getAllByTestId("hud-model-chip");
    const ultraChip = chips.find((c) => c.textContent?.startsWith(ultra))!;
    const glmChip = chips.find((c) => c.textContent?.startsWith("glm-5p3"))!;
    expect(ultraChip).toHaveAttribute("title", `${ultra} ×3 · median 200 tok/s`);
    expect(glmChip).toHaveAttribute("title", "glm-5p3 ×4 · median 70 tok/s");

    const decodeMetric = screen.getByTestId("hud-decode-tok-s").closest('[data-slot="hud-metric"]');
    const decodeTitle = decodeMetric?.getAttribute("title") ?? "";
    expect(decodeTitle).toContain("Per-model medians (mixed roles)");
    expect(decodeTitle).toContain(`${ultra} 200 tok/s`);
  });
});

// ---------------------------------------------------------------------------
// 2. Stage 4 methodology, non-hardcoded Ultra-fast share and dark "vs"

describe("Stage 4 — honest methodology copy, dynamic Ultra-fast share and dark 'vs'", () => {
  it("states manifest-pinned benchmark rows vs curated/fuzzed interactive runs with the updated hero counts", async () => {
    render(<Stage4Benchmark fetchReport={vi.fn().mockResolvedValue(benchmarkReport)} />);
    await screen.findAllByTestId("benchmark-row");
    const methodology = screen.getByTestId("benchmark-methodology");
    expect(methodology).toHaveTextContent("manifest-pinned I/O cells and a fixed seed");
    expect(methodology).toHaveTextContent("curated from the manifest for bundled demos");
    expect(methodology).toHaveTextContent("deterministic multi-factor fuzzing");
    expect(methodology).toHaveTextContent("depend on the active I/O selection and fuzzing budget");
    expect(methodology).not.toHaveTextContent("80 on tiered commission");
    expect(methodology).not.toHaveTextContent("Live interactive 80 cases");
    expect(screen.getByTestId("hero-case-counts")).toHaveTextContent(
      "Hero case counts: Benchmark suite 104 cases · Recorded Replay 103 cases (9 inputs) · Live interactive runs vary by selected I/O & fuzzing (default curated Hero: 110 cases, 9 inputs).",
    );
  });

  it("computes the Ultra-fast call share dynamically in both callout sentences", async () => {
    const report: BenchmarkReport = {
      ...benchmarkReport,
      results: [
        {
          ...benchmarkReport.results[0]!,
          singleShot: { ...benchmarkReport.results[0]!.singleShot, servedModelsHistogram: { "model-ultrafast": 2, other: 3 } },
          tournament: { ...benchmarkReport.results[0]!.tournament, servedModelsHistogram: {} },
        },
      ],
    };
    render(<Stage4Benchmark fetchReport={vi.fn().mockResolvedValue(report)} />);
    await screen.findAllByTestId("benchmark-row");
    const note = screen.getByTestId("benchmark-ultrafast-tradeoff");
    expect(note).toHaveTextContent("2/5 Nexus calls ran on Ultra-fast models (40%)");
    expect(note).toHaveTextContent(
      "Single-shot latencies ranged 22.6s–89.2s (2/10 verified) vs tournament 8/10 verified across the same oracle suites.",
    );
    expect(note).not.toHaveTextContent("60/93");
  });

  it("renders the paired-rate 'vs' with AA+ contrast classes (stone-700, medium)", () => {
    render(<BenchmarkSummary report={benchmarkReport} />);
    const card = screen.getByTestId("benchmark-case-pass-rate");
    const vs = within(card).getByText("vs");
    expect(vs.className).toContain("text-stone-700");
    expect(vs.className).toContain("font-medium");
    expect(vs.className).not.toContain("text-stone-400");
  });
});

// ---------------------------------------------------------------------------
// 3. App footer "Built with Nexus" link

describe("App footer — Built with Nexus link", () => {
  const api: StudioApi = {
    inspectDemoWorkbook: vi.fn(),
    inspectWorkbookFile: vi.fn(),
    startRun: vi.fn(),
    streamRunEvents: vi.fn(),
    streamReplay: vi.fn(),
    verifyLive: vi.fn(),
    exportUrl: (runId: string) => `/api/runs/${runId}/export`,
    fetchBenchmarks: vi.fn(),
  };

  it("renders a high-contrast external link to BUILD_WITH_NEXUS.md", () => {
    render(<App api={api} />);
    const link = screen.getByTestId("built-with-nexus-link");
    expect(link).toHaveAttribute(
      "href",
      "https://github.com/Patricio1981/cellproof/blob/main/BUILD_WITH_NEXUS.md",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveTextContent("Built with Claude Code + OpenCode on Nexus Auto (BUILD_WITH_NEXUS.md)");
  });

  it("styles footer links AA+ on #111111 in the Swiss theme", () => {
    const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
    expect(css).toContain('html[data-theme="swiss"] [data-slot="footer"] a {');
    expect(css).toMatch(/html\[data-theme="swiss"\] \[data-slot="footer"\] a \{[\s\S]*?color: #6EE7B7;/);
    expect(css).toMatch(/html\[data-theme="swiss"\] \[data-slot="footer"\] a:hover \{[\s\S]*?color: #10B981;/);
  });
});

// ---------------------------------------------------------------------------
// 4. Honest single-shot tie disclosure

describe("Stage 2 — single-shot tie note", () => {
  function verifiedTieRun(divergences: number): RunState {
    const run = buildRun("verified");
    const completed = run.completed!;
    return {
      ...run,
      completed: {
        ...completed,
        singleShotResult: {
          nodeId: "ss-0",
          passedCases: 96 - divergences,
          totalCases: 96,
          divergencesCount: divergences,
          latencyMs: 4200,
          servedModel: "glm-5p3",
        },
      },
    };
  }

  it("shows the calm tie note when both tracks verify with 0 divergences", () => {
    render(<Stage2Tournament run={verifiedTieRun(0)} onOpenApp={vi.fn()} />);
    const note = screen.getByTestId("single-shot-tie-note");
    expect(note).toHaveTextContent(
      "Single-shot also reached 0 divergences on this workbook. See Stage 4 Benchmark for cross-workbook results (8/10 vs 2/10 verified, 99.4% vs 93.4% paired cases).",
    );
    expect(note.className).toContain("sm:col-span-2");
  });

  it("does not show the tie note when single-shot has divergences", () => {
    render(<Stage2Tournament run={verifiedTieRun(3)} onOpenApp={vi.fn()} />);
    expect(screen.queryByTestId("single-shot-tie-note")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// 5. Invalid numeric input handling in Compare Live

describe("Stage 3 — invalid numeric input in Compare Live", () => {
  it("warns that non-numeric text is outside the certified domain and marks a diff inconclusive", async () => {
    const user = userEvent.setup();
    const verifyLive = vi.fn().mockResolvedValue(liveResponse);
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFixture}
        run={buildRun("verified")}
        exportHref={null}
        verifyLive={verifyLive}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    expect(screen.queryByTestId("compare-invalid-domain-warning")).not.toBeInTheDocument();

    const qty = screen.getByLabelText(/^Quantity/);
    await user.clear(qty);
    await user.type(qty, "abc");
    const warning = screen.getByTestId("compare-invalid-domain-warning");
    expect(warning).toHaveTextContent(
      "Invalid numeric input (Quantity) is outside the certified domain (0 invalid-type cases tested). LibreOffice error propagation on text-in-number cells may differ from the generated calculator.",
    );

    await user.click(screen.getByRole("button", { name: "Compare Live vs LibreOffice" }));
    await waitFor(() =>
      expect(screen.getByTestId("compare-status")).toHaveTextContent(
        "Outside certified domain (1 diff — invalid input)",
      ),
    );
    const status = screen.getByTestId("compare-status");
    expect(status.className).toContain("border-amber-400");
    expect(status.className).toContain("bg-amber-100");
    expect(status.className).toContain("text-amber-950");
    expect(screen.getByTestId("compare-invalid-note")).toHaveTextContent(
      "Comparison inconclusive for certification: numeric fields received non-numeric text, which is outside the tested domain.",
    );
    // Diffs are never hidden.
    expect(screen.getByRole("table", { name: "Live comparison" })).toBeInTheDocument();
  });

  it("keeps Match (0 diff) and Diff detected unchanged for valid inputs", async () => {
    const user = userEvent.setup();
    const verifyLive = vi.fn().mockResolvedValue(liveResponse);
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFixture}
        run={buildRun("verified")}
        exportHref={null}
        verifyLive={verifyLive}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    const qty = screen.getByLabelText(/^Quantity/);
    await user.clear(qty);
    await user.type(qty, "200");
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$100.00"));
    await user.click(screen.getByRole("button", { name: "Compare Live vs LibreOffice" }));
    await waitFor(() => expect(screen.getByTestId("compare-status")).toHaveTextContent("Match (0 diff)"));
    expect(screen.queryByTestId("compare-invalid-domain-warning")).not.toBeInTheDocument();
    expect(screen.queryByTestId("compare-invalid-note")).not.toBeInTheDocument();

    verifyLive.mockResolvedValueOnce({ ...liveResponse, oracleOutputs: { total: num(999) } });
    await user.click(screen.getByRole("button", { name: "Compare Live vs LibreOffice" }));
    await waitFor(() => expect(screen.getByTestId("compare-status")).toHaveTextContent("Diff detected (1)"));
    expect(screen.getByTestId("compare-status").className).toContain("bg-rose-600");
  });
});

// ---------------------------------------------------------------------------
// 6. Offline export capability disclosure

describe("CertificateCard — offline export disclosure", () => {
  it("explains what the offline HTML includes and excludes", () => {
    render(<CertificateCard certificate={verifiedCertificate} exportHref="/api/runs/run-1/export" />);
    expect(screen.getByTestId("export-offline-note")).toHaveTextContent(
      'Includes standalone offline app.html, calculate.ts, Vitest suite & certificate. Interactive lineage ("Why this value?") and Compare Live require the connected LibreOffice oracle and are not included in the offline HTML.',
    );
  });
});

// ---------------------------------------------------------------------------
// 7. Clean IEEE-754 float display in Compare Live & lineage

describe("Clean float formatting", () => {
  it("formatCleanNumber strips IEEE-754 noise without hiding real values", () => {
    expect(formatCleanNumber(381.40999999999997)).toBe("381.41");
    expect(formatCleanNumber(0.1 + 0.2)).toBe("0.3");
    expect(formatCleanNumber(859.92)).toBe("859.92");
    expect(formatCleanNumber(1e-9)).toBe("1e-9");
    expect(formatCleanNumber(-0)).toBe("0");
    expect(formatCleanNumber(Number.NaN)).toBe("NaN");
    expect(formatCleanNumber(Number.POSITIVE_INFINITY)).toBe("Infinity");
    // formatCellValue stays raw for existing callers.
    expect(formatCellValue(num(381.40999999999997))).toBe("381.40999999999997");
    expect(formatCleanCellValue(num(381.40999999999997))).toBe("381.41");
    expect(formatCleanCellValue({ kind: "string", value: "hello" })).toBe("hello");
    expect(formatCleanCellValue({ kind: "error", code: "#VALUE!" })).toBe("#VALUE!");
    expect(formatCleanCellValue(null)).toBe("—");
  });

  const FLOAT_CODE_TS = `
export function calculate(_inputs: Record<string, unknown>) {
  const value = { kind: "number", value: 381.40999999999997 };
  return { outputs: { total: value }, trace: { total: [] } };
}
`;

  function floatRun(formatting: GeneratedUiConfig["formatting"]): RunState {
    const base = buildRun("verified");
    const completed = base.completed;
    if (!completed || completed.status !== "verified" || !completed.artifact) throw new Error("fixture");
    return {
      ...base,
      oracle: base.oracle
        ? {
            ...base.oracle,
            baselineIntermediates: {
              "Quote!B18": num(381.40999999999997),
              "Quote!B3": num(1.25),
            },
          }
        : null,
      completed: {
        ...completed,
        artifact: {
          ...completed.artifact,
          codeTs: FLOAT_CODE_TS,
          uiConfig: { ...completed.artifact.uiConfig, formatting },
        },
      },
    };
  }

  it("renders 381.41 in the lineage breadcrumb with raw precision in the title", async () => {
    const user = userEvent.setup();
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFixture}
        run={floatRun({})}
        exportHref={null}
        verifyLive={vi.fn()}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("output-value-total")).toHaveTextContent("381.40999999999997"),
    );
    await user.click(screen.getByTestId("output-card-total"));
    const crumb = screen.getByTestId("lineage-breadcrumb");
    const value = within(crumb).getByText("= 381.41");
    expect(value).toHaveAttribute("data-testid", "lineage-value");
    expect(value).toHaveAttribute("title", "381.40999999999997");
  });

  it("renders clean floats in Compare Live without formatting and keeps raw precision in the title", async () => {
    const user = userEvent.setup();
    const verifyLive = vi.fn().mockResolvedValue({
      ...liveResponse,
      oracleOutputs: { total: num(381.40999999999997) },
    });
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFixture}
        run={floatRun({})}
        exportHref={null}
        verifyLive={verifyLive}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("output-value-total")).toHaveTextContent("381.40999999999997"),
    );
    await user.click(screen.getByRole("button", { name: "Compare Live vs LibreOffice" }));
    await waitFor(() => expect(screen.getByTestId("compare-status")).toHaveTextContent("Match (0 diff)"));
    const table = screen.getByRole("table", { name: "Live comparison" });
    const cleanCells = within(table).getAllByText("381.41");
    expect(cleanCells.length).toBeGreaterThanOrEqual(2);
    for (const cell of cleanCells) expect(cell).toHaveAttribute("title", "381.40999999999997");
  });

  it("uses the generated display format when a matching output has formatting", async () => {
    const user = userEvent.setup();
    const verifyLive = vi.fn().mockResolvedValue({
      ...liveResponse,
      oracleOutputs: { total: num(381.40999999999997) },
    });
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFixture}
        run={floatRun({ total: { displayStyle: "currency", currencySymbol: "$", decimals: 2 } })}
        exportHref={null}
        verifyLive={verifyLive}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$381.41"));
    await user.click(screen.getByRole("button", { name: "Compare Live vs LibreOffice" }));
    await waitFor(() => expect(screen.getByTestId("compare-status")).toHaveTextContent("Match (0 diff)"));
    const table = screen.getByRole("table", { name: "Live comparison" });
    expect(within(table).getAllByText("$381.41").length).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------
// 8. Neutral print label & honest Hero CTA microcopy

describe("Print Summary and Hero CTA copy", () => {
  it("labels the Stage 3 print button 'Print Summary' while keeping data-testid='print-quote'", () => {
    render(
      <Stage3App
        inspect={inspectFixture}
        config={configFixture}
        run={buildRun("verified")}
        exportHref={null}
        verifyLive={vi.fn()}
      />,
    );
    const button = screen.getByTestId("print-quote");
    expect(button).toHaveTextContent("Print Summary");
    expect(button).not.toHaveTextContent("Print Quote");
  });

  it("uses 'Load Hero Demo' and 'Watch Recorded Replay (0 quota)' in the Hero", () => {
    render(
      <Stage1Ingest
        inspect={null}
        loadedDemoId={null}
        inspecting={false}
        inspectError={null}
        config={null}
        onConfigChange={vi.fn()}
        onLoadDemo={vi.fn()}
        onUpload={vi.fn()}
        onRun={vi.fn()}
        onReplay={vi.fn()}
        runBusy={false}
        runError={null}
        quotaExhausted={false}
        hasApiKey={false}
        onQuickReplay={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Load Hero Demo (B2B Print Quote)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Watch Recorded Replay (0 quota)" })).toBeInTheDocument();
    expect(screen.queryByText("Try Hero Demo (B2B Print Quote)")).not.toBeInTheDocument();
    expect(screen.queryByText("Watch Instant Replay (0 quota)")).not.toBeInTheDocument();
  });
});
