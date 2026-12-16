import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BenchmarkReport, InspectResponse, RunSseEvent } from "@cellproof/contracts";
import { App, type StudioApi } from "../App";
import { resolveOutputLabel } from "../lib/outputLabels";
import { runReducer } from "../lib/runState";
import { Stage2Tournament } from "../stages/Stage2Tournament";
import { Stage3App } from "../stages/Stage3App";
import { BenchmarkSummary, splitFailureNotes, Stage4Benchmark } from "../stages/Stage4Benchmark";
import { benchmarkReport, buildRun, configFixture, inspectFixture, liveResponse, num } from "./fixtures";

// ---------------------------------------------------------------------------
// P1a — resume a dropped live stream
// ---------------------------------------------------------------------------

describe("Resume stream", () => {
  it("runReducer 'resume' clears the error and keeps everything already received", () => {
    const base = buildRun("unverified");
    const running = { ...base, phase: "running" as const, completed: null };
    const errored = runReducer(running, { type: "client_error", message: "dropped", recoverable: true });
    expect(errored.phase).toBe("error");
    const resumed = runReducer(errored, { type: "resume" });
    expect(resumed.phase).toBe("running");
    expect(resumed.error).toBeNull();
    expect(resumed.nodes).toBe(running.nodes);
    expect(resumed.nodeOrder).toEqual(running.nodeOrder);
    expect(resumed.oracle).toBe(running.oracle);
    expect(resumed.calls).toBe(running.calls);
  });

  it("Stage 2 shows 'Resume stream' only for recoverable errors with an onResume handler", async () => {
    const user = userEvent.setup();
    const errored = runReducer(buildRun("verified"), { type: "client_error", message: "dropped", recoverable: true });
    const onResume = vi.fn();
    const { rerender } = render(<Stage2Tournament run={errored} onOpenApp={vi.fn()} onResume={onResume} />);
    await user.click(screen.getByRole("button", { name: "Resume stream" }));
    expect(onResume).toHaveBeenCalledTimes(1);

    rerender(<Stage2Tournament run={errored} onOpenApp={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Resume stream" })).not.toBeInTheDocument();

    const fatal = runReducer(buildRun("verified"), { type: "client_error", message: "fatal", recoverable: false });
    rerender(<Stage2Tournament run={fatal} onOpenApp={vi.fn()} onResume={onResume} />);
    expect(screen.queryByRole("button", { name: "Resume stream" })).not.toBeInTheDocument();
  });

  it("App resumes the live stream from the last event id after the stream drops", async () => {
    const user = userEvent.setup();
    const verified = buildRun("verified");
    const started: RunSseEvent = {
      type: "run_started",
      runId: "run-1",
      workbookHash: inspectFixture.workbookHash,
      raceVsSingleShot: true,
      isRecordedReplay: false,
      seed: 20261214,
      startedAt: "2026-12-15T10:00:00Z",
    };
    const streamRunEvents = vi
      .fn<StudioApi["streamRunEvents"]>()
      .mockImplementationOnce(async (_run, onEvent, _signal, options) => {
        onEvent({ event: started, eventId: "0" });
        options?.onEventId?.("0");
        // ...then the stream ends without a terminal event (retries exhausted).
      })
      .mockImplementationOnce(async (_run, onEvent, _signal, options) => {
        options?.onEventId?.("1");
        onEvent({ event: verified.completed as RunSseEvent, eventId: "1" });
      });
    const api: StudioApi = {
      inspectDemoWorkbook: vi.fn().mockResolvedValue(inspectFixture),
      inspectWorkbookFile: vi.fn(),
      startRun: vi.fn().mockResolvedValue({ runId: "run-1", streamUrl: "/api/runs/run-1/events" }),
      streamRunEvents,
      streamReplay: vi.fn(),
      verifyLive: vi.fn(),
      exportUrl: (runId: string) => `/api/runs/${runId}/export`,
      fetchBenchmarks: vi.fn(),
    };
    render(<App api={api} />);
    await user.click(screen.getByRole("button", { name: "Load workbook" }));
    await screen.findByText("Formula Audit");
    await user.click(screen.getByRole("button", { name: "Run Speculative Tournament" }));

    const resume = await screen.findByRole("button", { name: "Resume stream" });
    expect(screen.getByText(/The event stream ended before the run completed/)).toBeInTheDocument();
    await user.click(resume);

    await waitFor(() => expect(screen.getByTestId("hud-status")).toHaveTextContent("Verified"));
    expect(streamRunEvents).toHaveBeenCalledTimes(2);
    const [runArg, , , options] = streamRunEvents.mock.calls[1]!;
    expect(runArg).toEqual({ runId: "run-1", streamUrl: "/api/runs/run-1/events" });
    expect(options?.afterId).toBe("0");
    expect(screen.queryByRole("button", { name: "Resume stream" })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// P1b / P2a — Stage 3 trace mismatch banner, business labels, primary total
// ---------------------------------------------------------------------------

describe("Stage 3 — 'Why this value?' mismatch banner", () => {
  it("warns when edited inputs differ from the baseline, then from the last Compare Live", async () => {
    const user = userEvent.setup();
    const verifyLive = vi.fn().mockResolvedValue(liveResponse);
    render(
      <Stage3App inspect={inspectFixture} config={configFixture} run={buildRun("verified")} exportHref={null} verifyLive={verifyLive} />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
    await user.click(screen.getByTestId("output-card-total"));
    const why = screen.getByRole("region", { name: "Why this value?" });
    expect(within(why).queryByTestId("trace-mismatch-banner")).not.toBeInTheDocument();

    const qty = screen.getByLabelText(/Quantity/);
    await user.clear(qty);
    await user.type(qty, "200");
    const banner = await within(why).findByTestId("trace-mismatch-banner");
    expect(banner).toHaveTextContent(
      "Showing LibreOffice baseline values (workbook defaults) — your edited inputs are not reflected here yet.",
    );

    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$100.00"));
    await user.click(within(banner).getByRole("button", { name: "Compare Live now" }));
    expect(verifyLive).toHaveBeenCalledWith("run-1", { qty: num(200) });
    await waitFor(() => expect(within(why).queryByTestId("trace-mismatch-banner")).not.toBeInTheDocument());

    await user.type(qty, "0");
    expect(await within(why).findByTestId("trace-mismatch-banner")).toHaveTextContent(
      "Inputs changed since your last Compare Live run — trace reflects previous inputs.",
    );
  });
});

const inspectWithOrderTotal: InspectResponse = {
  ...inspectFixture,
  sheets: inspectFixture.sheets.map((sheet) =>
    sheet.name !== "Quote"
      ? sheet
      : {
          ...sheet,
          cells: [
            ...sheet.cells.filter((c) => c.ref !== "Quote!A18"),
            { ref: "Quote!A3", row: 3, col: 1, cachedValue: { kind: "string", value: "Effective Multiplier" }, formattedValue: "Effective Multiplier" },
            { ref: "Quote!A18", row: 18, col: 1, cachedValue: { kind: "string", value: "Order Total:" }, formattedValue: "Order Total:" },
          ],
        },
  ),
};

describe("Stage 3 — business labels and primary total", () => {
  it("resolveOutputLabel uses the nearest text caption to the left of a raw-ref label", () => {
    const sheets = inspectWithOrderTotal.sheets;
    expect(resolveOutputLabel({ label: "Quote!B18", cellRef: "Quote!B18" }, sheets)).toBe("Order Total");
    expect(resolveOutputLabel({ label: "quote!b18", cellRef: "Quote!B18" }, sheets)).toBe("Order Total");
    expect(resolveOutputLabel({ label: "Quote!B3", cellRef: "Quote!B3" }, sheets)).toBe("Effective Multiplier");
    // Generator labels that are already business labels are kept.
    expect(resolveOutputLabel({ label: "Grand total", cellRef: "Quote!B18" }, sheets)).toBe("Grand total");
    // Numeric cells are skipped while scanning left (B2 = 10 → A2 "Quantity"); no caption → original label.
    expect(resolveOutputLabel({ label: "Quote!C2", cellRef: "Quote!C2" }, sheets)).toBe("Quantity");
    expect(resolveOutputLabel({ label: "Quote!B4", cellRef: "Quote!B4" }, sheets)).toBe("Quote!B4");
    expect(resolveOutputLabel({ label: "Nope!B2", cellRef: "Nope!B2" }, sheets)).toBe("Nope!B2");
  });

  it("highlights the Order Total card as primary instead of a non-total card", async () => {
    const run = buildRun("verified");
    const completed = run.completed;
    if (!completed || completed.status !== "verified" || !completed.artifact) throw new Error("fixture");
    run.completed = {
      ...completed,
      artifact: {
        ...completed.artifact,
        uiConfig: {
          ...completed.artifact.uiConfig,
          outputCards: [
            { outputId: "mult", cellRef: "Quote!B3", label: "Quote!B3", highlightPrimary: true },
            { outputId: "total", cellRef: "Quote!B18", label: "Quote!B18" },
          ],
        },
      },
    };
    const user = userEvent.setup();
    render(
      <Stage3App inspect={inspectWithOrderTotal} config={configFixture} run={run} exportHref={null} verifyLive={vi.fn().mockResolvedValue(liveResponse)} />,
    );
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));

    const total = screen.getByTestId("output-card-total");
    const mult = screen.getByTestId("output-card-mult");
    expect(total).toHaveAttribute("data-primary", "true");
    expect(total.className).toContain("sm:col-span-2");
    expect(screen.getByTestId("output-value-total").className).toContain("text-2xl");
    expect(mult).not.toHaveAttribute("data-primary");
    expect(within(total).getByText("Order Total")).toBeInTheDocument();
    expect(within(total).getByText("Quote!B18")).toBeInTheDocument();
    expect(within(mult).getByText("Effective Multiplier")).toBeInTheDocument();

    await user.click(total);
    expect(screen.getByRole("heading", { name: /Why this value\? — Order Total/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Compare Live vs LibreOffice" }));
    const table = await screen.findByRole("table", { name: "Live comparison" });
    expect(within(table).getByText("Order Total")).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// P1c / P2b — Stage 4 KPI cards, collapsible notes, suite methodology
// ---------------------------------------------------------------------------

const realisticReport: BenchmarkReport = {
  ...benchmarkReport,
  results: [
    {
      ...benchmarkReport.results[0]!,
      failureNotes:
        "synthesized input spec for Invoice!F16 (not suggested by /inspect) | /inspect also suggested 8 input(s) and 20 output(s) not pinned by the manifest; they were not used",
    },
    {
      ...benchmarkReport.results[0]!,
      workbookId: "closedxml_using_tables",
      filename: "closedxml_using_tables.xlsx",
      casesExecuted: 106,
      singleShot: { ...benchmarkReport.results[0]!.singleShot, verified: false, passedCases: 0, residualDivergences: 106 },
      tournament: { ...benchmarkReport.results[0]!.tournament, verified: false, passedCases: 0, residualDivergences: 106 },
      failureNotes:
        "synthesized input spec for 'Contacts Table'!B3 (not suggested by /inspect) | synthesized input spec for 'Contacts Table'!C3 (not suggested by /inspect) | baseline #NAME? guard: 2 intermediate cell(s) returned #NAME? at baseline; verified is recorded as false (a #NAME? baseline never counts as a match)",
    },
    {
      ...benchmarkReport.results[1]!,
      casesExecuted: 100,
      tournament: { ...benchmarkReport.results[1]!.tournament, passedCases: 95, residualDivergences: 5 },
      failureNotes:
        "synthesized output spec for Loan!B11 (not suggested by /inspect) | /inspect also suggested 1 input(s) and 59 output(s) not pinned by the manifest; they were not used",
    },
  ],
};

describe("Stage 4 — summary cards and notes", () => {
  it("splitFailureNotes keeps single notes visible and collapses |-delimited synthesis notes", () => {
    expect(splitFailureNotes(undefined)).toEqual({ primary: [], details: [] });
    expect(splitFailureNotes("Single-shot mis-rounded.")).toEqual({ primary: ["Single-shot mis-rounded."], details: [] });
    const split = splitFailureNotes(realisticReport.results[1]!.failureNotes);
    expect(split.primary).toHaveLength(1);
    expect(split.primary[0]).toMatch(/^baseline #NAME\? guard/);
    expect(split.details).toHaveLength(2);
  });

  it("renders KPI cards computed from results", () => {
    render(<BenchmarkSummary report={realisticReport} />);
    const kpis = screen.getAllByTestId("benchmark-kpi");
    expect(kpis).toHaveLength(3);
    expect(kpis[0]).toHaveTextContent("Nexus Tournament");
    expect(kpis[0]).toHaveTextContent("1/3 Verified");
    expect(kpis[0]).toHaveTextContent("0 divergences");
    expect(kpis[1]).toHaveTextContent("Single-shot Baseline");
    expect(kpis[1]).toHaveTextContent("0/3 Verified");
    expect(kpis[2]).toHaveTextContent("Honest Non-Verified");
    expect(kpis[2]).toHaveTextContent("2/3");
    expect(kpis[2]).toHaveTextContent("closedxml_using_tables.xlsx: #NAME? guard");
    expect(kpis[2]).toHaveTextContent("loan-amortization-schedule.xlsx: 95/100 · 5 residual");
  });

  it("leads with the primary reason and collapses manifest / inspect notes", async () => {
    render(<Stage4Benchmark fetchReport={vi.fn().mockResolvedValue(realisticReport)} />);
    const rows = await screen.findAllByTestId("benchmark-row");
    const [invoice, closedxml, loan] = rows as [HTMLElement, HTMLElement, HTMLElement];

    expect(screen.getByTestId("benchmark-methodology")).toHaveTextContent("manifest-pinned I/O cells and a fixed seed");
    expect(screen.getByTestId("benchmark-methodology")).toHaveTextContent(
      "Interactive Stage 1 runs use /inspect (curated from the manifest for bundled demos, plus deterministic multi-factor fuzzing)",
    );

    // Verified row: no badge, synthesis notes collapsed.
    expect(within(invoice).queryByTestId("partial-convergence")).not.toBeInTheDocument();
    expect(within(invoice).getByText("Manifest / inspect notes (2)").tagName).toBe("SUMMARY");

    // #NAME? row: guard visible, no partial-convergence badge.
    expect(within(closedxml).getByText(/^baseline #NAME\? guard/)).toBeVisible();
    expect(within(closedxml).queryByTestId("partial-convergence")).not.toBeInTheDocument();
    expect(within(closedxml).getByText("Manifest / inspect notes (2)")).toBeInTheDocument();

    // Partial convergence row: crisp badge first.
    expect(within(loan).getByTestId("partial-convergence")).toHaveTextContent("95/100 passed (5 residual divergences)");
    expect(within(loan).getByText("Manifest / inspect notes (2)").closest("details")).not.toHaveAttribute("open");
  });
});
