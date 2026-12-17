/**
 * Spec 15 (Lote 2) — business UX, 1280×900 demo polish and jury-proof copy.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BenchmarkReport, RunSseEvent, VerifyLiveResponse } from "@cellproof/contracts";
import { Hud } from "../components/Hud";
import { CertificateCard } from "../components/CertificateCard";
import { curateOutputCards } from "../lib/outputLabels";
import { initialRunState, runReducer, type RunState } from "../lib/runState";
import { Stage2Tournament } from "../stages/Stage2Tournament";
import { Stage3App } from "../stages/Stage3App";
import { BenchmarkSummary, Stage4Benchmark, formatPassRate, pairedCaseRate } from "../stages/Stage4Benchmark";
import {
  HASH,
  benchmarkReport,
  buildRun,
  call,
  configFixture,
  inspectFixture,
  liveResponse,
  num,
  verifiedCertificate,
} from "./fixtures";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ---------------------------------------------------------------------------------------------
// 1. Stage 3 — KPI above the fold, "Why this value?" auto-refresh, curation, Print Quote
// ---------------------------------------------------------------------------------------------

describe("Stage 3 — business-first app card", () => {
  it("renders the primary KPI before the inputs", async () => {
    render(
      <Stage3App inspect={inspectFixture} config={configFixture} run={buildRun("verified")} exportHref={null} verifyLive={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    const kpi = screen.getByTestId("primary-kpi");
    const card = screen.getByTestId("output-card-total");
    expect(kpi).toContainElement(card);
    expect(card).toHaveAttribute("data-primary", "true");
    const qty = screen.getByLabelText(/Quantity/);
    // The KPI precedes the first input in document order (visible without scrolling).
    expect(card.compareDocumentPosition(qty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const appCard = screen.getByRole("region", { name: "Verified app" });
    expect(appCard).toContainElement(kpi);
  });

  it("'Why this value?' on edited inputs refreshes the lineage via verifyLive with the on-screen values", async () => {
    const user = userEvent.setup();
    const pending = deferred<VerifyLiveResponse>();
    const verifyLive = vi.fn().mockReturnValue(pending.promise);
    render(
      <Stage3App inspect={inspectFixture} config={configFixture} run={buildRun("verified")} exportHref={null} verifyLive={verifyLive} />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    const qty = screen.getByLabelText(/Quantity/);
    await user.clear(qty);
    await user.type(qty, "200");
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$100.00"));
    expect(verifyLive).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("output-card-total"));
    expect(verifyLive).toHaveBeenCalledTimes(1);
    expect(verifyLive).toHaveBeenCalledWith("run-1", { qty: num(200) });
    const why = screen.getByRole("region", { name: "Why this value?" });
    expect(within(why).getByTestId("lineage-refreshing")).toHaveTextContent("Refreshing with LibreOffice…");

    await act(async () => pending.resolve(liveResponse));
    await waitFor(() => expect(within(why).queryByTestId("lineage-refreshing")).not.toBeInTheDocument());
    expect(within(why).queryByTestId("trace-mismatch-banner")).not.toBeInTheDocument();
    const crumb = within(why).getByTestId("lineage-breadcrumb");
    expect(within(crumb).getByText("= 100")).toBeInTheDocument();
    expect(within(crumb).getByText("= 200")).toBeInTheDocument();
    expect(why).toHaveTextContent("for the inputs sent at the last Compare Live");

    // Inputs unchanged since that refresh: selecting again does not call LibreOffice again.
    await user.click(screen.getByTestId("output-card-total"));
    expect(verifyLive).toHaveBeenCalledTimes(1);
  });

  it("does not auto-refresh at the workbook defaults, and keeps the honest fallback when the refresh fails", async () => {
    const user = userEvent.setup();
    const verifyLive = vi.fn().mockRejectedValue(new Error("Oracle unavailable"));
    render(
      <Stage3App inspect={inspectFixture} config={configFixture} run={buildRun("verified")} exportHref={null} verifyLive={verifyLive} />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    await user.click(screen.getByTestId("output-card-total"));
    expect(verifyLive).not.toHaveBeenCalled();

    const qty = screen.getByLabelText(/Quantity/);
    await user.clear(qty);
    await user.type(qty, "200");
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$100.00"));
    await user.click(screen.getByTestId("output-card-total"));
    expect(verifyLive).toHaveBeenCalledWith("run-1", { qty: num(200) });

    const why = screen.getByRole("region", { name: "Why this value?" });
    await waitFor(() => expect(within(why).queryByTestId("lineage-refreshing")).not.toBeInTheDocument());
    expect(within(why).getByTestId("trace-mismatch-banner")).toHaveTextContent(
      "Showing LibreOffice baseline values (workbook defaults) — your edited inputs are not reflected here yet.",
    );
    expect(screen.getByText("Oracle unavailable")).toBeInTheDocument();
  });

  it("has a Print Summary button that calls window.print()", async () => {
    const user = userEvent.setup();
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(
      <Stage3App inspect={inspectFixture} config={configFixture} run={buildRun("verified")} exportHref={null} verifyLive={vi.fn()} />,
    );
    const button = screen.getByRole("button", { name: "Print Summary" });
    expect(button.className).toContain("print:hidden");
    await user.click(button);
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("groups stress-test, raw-ref and surplus outputs into a collapsed block when there are more than 8", async () => {
    const run = buildRun("verified");
    const completed = run.completed;
    if (!completed || completed.status !== "verified" || !completed.artifact) throw new Error("fixture");
    const business = ["Subtotal", "Tax", "Shipping", "Discount", "Unit price", "Setup fee", "Margin", "Lead time"];
    run.completed = {
      ...completed,
      artifact: {
        ...completed.artifact,
        uiConfig: {
          ...completed.artifact.uiConfig,
          outputCards: [
            { outputId: "stress_a", cellRef: "Quote!C20", label: "Stress test A" },
            ...business.map((label, i) => ({ outputId: `b${i}`, cellRef: `Quote!C${i + 2}` as const, label })),
            { outputId: "raw", cellRef: "Quote!C9", label: "Quote!C9" },
            { outputId: "total", cellRef: "Quote!B18", label: "Total", highlightPrimary: true },
          ],
        },
      },
    };
    render(<Stage3App inspect={inspectFixture} config={configFixture} run={run} exportHref={null} verifyLive={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));

    const technical = screen.getByTestId("technical-outputs");
    expect(technical.tagName).toBe("DETAILS");
    expect(technical).not.toHaveAttribute("open");
    expect(within(technical).getByText("Technical & intermediate cells (3)").tagName).toBe("SUMMARY");
    for (const id of ["stress_a", "raw", "b7"]) expect(technical).toContainElement(screen.getByTestId(`output-card-${id}`));
    // Primary KPI is never hidden; business outputs come first.
    expect(technical).not.toContainElement(screen.getByTestId("output-card-total"));
    const featured = screen.getByTestId("output-cards");
    for (let i = 0; i < 7; i++) expect(featured).toContainElement(screen.getByTestId(`output-card-b${i}`));
  });

  it("shows every output directly for small fixtures (≤ 8 outputs)", () => {
    const cards = Array.from({ length: 8 }, (_, i) => ({ outputId: `o${i}`, cellRef: `S!A${i + 1}` as const, label: i === 0 ? "Stress test" : `Out ${i}` }));
    const curated = curateOutputCards(cards, (c) => c.label, (c) => c.outputId === "o7");
    expect(curated.technical).toEqual([]);
    expect(curated.primary?.outputId).toBe("o7");
    expect(curated.featured.map((c) => c.outputId)).toEqual(["o0", "o1", "o2", "o3", "o4", "o5", "o6"]);
  });
});

// ---------------------------------------------------------------------------------------------
// 2. HUD at 1280×900
// ---------------------------------------------------------------------------------------------

describe("HUD — compact at 1280×900", () => {
  it("renders model chips on one truncated line with the full text as a tooltip", () => {
    const model = "deepseek-v4p1-flash-1017-ultrafast";
    const calls = Array.from({ length: 7 }, (_, i) => call({ callId: `c${i}`, servedModel: model }));
    render(
      <Hud status="Running" isRecordedReplay={false} calls={calls} cumulative={null} apiKey={null} onApiKeyChange={vi.fn()} onOpenBenchmark={vi.fn()} />,
    );
    const chip = screen.getByTestId("hud-model-chip");
    expect(chip).toHaveTextContent(`${model} ×7`);
    for (const cls of ["whitespace-nowrap", "truncate", "max-w-[200px]"]) expect(chip.className).toContain(cls);
    expect(chip).toHaveAttribute("title", `${model} ×7`);
    const header = screen.getByRole("banner", { name: "Nexus Auto Telemetry HUD" });
    expect(header.className).toContain("gap-x-4");
    expect(header.className).toContain("gap-y-1.5");
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Stage 2 copy
// ---------------------------------------------------------------------------------------------

function reduce(events: RunSseEvent[], nowMs = 0): RunState {
  return events.reduce((s, event) => runReducer(s, { type: "event", event, nowMs }), initialRunState);
}

const started = (isRecordedReplay: boolean): RunSseEvent => ({
  type: "run_started",
  runId: "run-2",
  workbookHash: HASH,
  raceVsSingleShot: true,
  isRecordedReplay,
  seed: 1,
  startedAt: "2026-12-16T10:00:00Z",
});

const singleShotEvaluated = (headline?: string): RunSseEvent => ({
  type: "node_evaluated",
  nodeId: "ss-0",
  track: "single_shot",
  passedCases: 0,
  totalCases: 80,
  trainPassedCases: 0,
  trainTotalCases: 56,
  heldOutPassedCases: 0,
  heldOutTotalCases: 24,
  divergencesCount: 80,
  runtimeErrorsCount: 0,
  sandboxLatencyMs: 12,
  headlineCounterexample: headline,
  sampleDivergences: [],
  status: "failed",
});

const singleShotSpawned: RunSseEvent = {
  type: "node_spawned",
  nodeId: "ss-0",
  parentNodeId: null,
  round: 0,
  track: "single_shot",
  strategy: "single_shot_baseline",
};

describe("Stage 2 — clear status copy", () => {
  it("says 'Replaying recorded run…' (never 'Streaming live events…') during a replay", () => {
    render(<Stage2Tournament run={reduce([started(true)])} onOpenApp={vi.fn()} />);
    expect(screen.getByTestId("stream-status")).toHaveTextContent("Replaying recorded run…");
    expect(screen.queryByText(/Streaming live events/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("live-waiting")).not.toBeInTheDocument();
  });

  it("keeps 'Streaming live events…' for live runs and shows an elapsed-seconds counter while waiting", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-16T10:00:00Z"));
    render(<Stage2Tournament run={reduce([started(false)], Date.now())} onOpenApp={vi.fn()} />);
    expect(screen.getByTestId("stream-status")).toHaveTextContent("Streaming live events…");
    const waiting = screen.getByTestId("live-waiting");
    expect(waiting).toHaveTextContent("Generating oracle cases in LibreOffice & running Nexus candidates…");
    expect(screen.getByTestId("live-elapsed")).toHaveTextContent("0s elapsed");
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId("live-elapsed")).toHaveTextContent("3s elapsed");
  });

  it("explains a failed Single-shot with its headline counterexample (full text in title, wrapped in place)", () => {
    const headline = "ROUND(-2.5,0) · LibreOffice -3 · candidate -2";
    render(<Stage2Tournament run={reduce([started(false), singleShotSpawned, singleShotEvaluated(headline)])} onOpenApp={vi.fn()} />);
    const reason = screen.getByTestId("single-shot-failure-reason");
    expect(reason).toHaveTextContent(`Why it failed: ${headline}`);
    expect(reason).toHaveAttribute("title", headline);
    expect(reason.className).toContain("whitespace-normal");
    expect(reason.className).toContain("break-words");
    expect(reason.className).not.toContain("truncate");
  });

  it("falls back to 'Format/export error' when a 0/80 Single-shot has no counterexample", () => {
    render(<Stage2Tournament run={reduce([started(false), singleShotSpawned, singleShotEvaluated()])} onOpenApp={vi.fn()} />);
    expect(screen.getByText("Cases passed: 0/80")).toBeInTheDocument();
    expect(screen.getByTestId("single-shot-failure-reason")).toHaveTextContent("Why it failed: Format/export error");
  });

  it("keeps the full counterexample text in the title of truncated tree chips", () => {
    render(<Stage2Tournament run={buildRun("verified")} onOpenApp={vi.fn()} />);
    const chip = within(screen.getByTestId("node-n0-a")).getByTestId("counterexample-chip");
    expect(chip).toHaveAttribute("title", "ROUND(-2.5,0) · LibreOffice -3 · candidate -2");
  });
});

// ---------------------------------------------------------------------------------------------
// 4. Certificate and benchmark transparency
// ---------------------------------------------------------------------------------------------

describe("CertificateCard — case breakdown", () => {
  it("shows the normal / boundary / fuzz / invalid breakdown and the sampled-cases scope", () => {
    render(<CertificateCard certificate={verifiedCertificate} exportHref={null} />);
    expect(screen.getByTestId("certificate-categories")).toHaveTextContent("Normal / boundary / fuzz / invalid: 40 / 30 / 16 / 10");
    const scope = screen.getByTestId("certificate-scope");
    expect(scope).toHaveTextContent("Verification covers the 96 oracle cases sampled within the tested input domain");
    expect(scope).toHaveTextContent("40 normal / 30 boundary / 16 fuzz / 10 invalid");
  });
});

describe("Stage 4 — paired case pass rate and TTVA tooltip", () => {
  const row = benchmarkReport.results[0]!;
  const report: BenchmarkReport = {
    ...benchmarkReport,
    results: [
      { ...row, workbookId: "a", filename: "a.xlsx", casesExecuted: 100, singleShot: { ...row.singleShot, passedCases: 90 }, tournament: { ...row.tournament, passedCases: 100 } },
      { ...row, workbookId: "b", filename: "b.xlsx", casesExecuted: 50, singleShot: { ...row.singleShot, passedCases: 40 }, tournament: { ...row.tournament, verified: false, passedCases: 47, residualDivergences: 3 } },
      {
        ...row,
        workbookId: "guarded",
        filename: "guarded.xlsx",
        casesExecuted: 106,
        singleShot: { ...row.singleShot, verified: false, passedCases: 0 },
        tournament: { ...row.tournament, verified: false, passedCases: 0, residualDivergences: 106 },
        failureNotes: "baseline #NAME? guard: 2 intermediate cell(s) returned #NAME? at baseline",
      },
    ],
  };

  it("computes the paired rate from report entries, excluding #NAME?-guarded workbooks", () => {
    expect(pairedCaseRate(report)).toEqual({ workbooks: 2, totalCases: 150, tournamentPassed: 147, singleShotPassed: 130 });
    expect(formatPassRate(853, 858)).toBe("99.4%");
    expect(formatPassRate(801, 858)).toBe("93.4%");
    expect(formatPassRate(857, 858)).toBe("99.9%");
    expect(formatPassRate(10, 10)).toBe("100%");
    expect(formatPassRate(0, 0)).toBe("N/A");

    render(<BenchmarkSummary report={report} />);
    expect(screen.getAllByTestId("benchmark-kpi")).toHaveLength(3);
    const card = screen.getByTestId("benchmark-case-pass-rate");
    expect(card).toHaveTextContent("2 comparable workbooks");
    expect(within(card).getByTestId("case-rate-tournament")).toHaveTextContent("98.0% (147/150) Tournament");
    expect(within(card).getByTestId("case-rate-single-shot")).toHaveTextContent("86.7% (130/150) Single-shot");
  });

  it("yields 99.4% (853/858) vs 93.4% (801/858) on the recorded benchmarks/results.json", () => {
    const path = resolve(process.cwd(), "../../benchmarks/results.json");
    const recorded = JSON.parse(readFileSync(path, "utf8")) as BenchmarkReport;
    expect(pairedCaseRate(recorded)).toEqual({ workbooks: 9, totalCases: 858, tournamentPassed: 853, singleShotPassed: 801 });
    render(<BenchmarkSummary report={recorded} />);
    expect(screen.getByTestId("case-rate-tournament")).toHaveTextContent("99.4% (853/858) Tournament");
    expect(screen.getByTestId("case-rate-single-shot")).toHaveTextContent("93.4% (801/858) Single-shot");
  });

  it("titles the TTVA column 'Time to Verified App' and explains the hero case counts", async () => {
    render(<Stage4Benchmark fetchReport={vi.fn().mockResolvedValue(report)} />);
    await screen.findAllByTestId("benchmark-row");
    expect(screen.getByRole("columnheader", { name: "TTVA" })).toHaveAttribute("title", "Time to Verified App");
    expect(screen.getByTestId("hero-case-counts")).toHaveTextContent(
      "Benchmark suite 104 cases · Recorded Replay 103 cases (9 inputs) · Live interactive runs vary by selected I/O & fuzzing (default curated Hero: 110 cases, 9 inputs).",
    );
  });
});
