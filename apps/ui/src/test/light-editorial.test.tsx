import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { InspectResponse, RunSseEvent } from "@cellproof/contracts";
import { App, type StudioApi } from "../App";
import { Hud } from "../components/Hud";
import { DEMO_WORKBOOKS } from "../lib/demos";
import { Stage1Ingest } from "../stages/Stage1Ingest";
import { configFromInspect } from "../lib/studioConfig";
import { buildRun, inspectFixture } from "./fixtures";

function replayEvents(): RunSseEvent[] {
  const run = buildRun("verified", true);
  const started: RunSseEvent = {
    type: "run_started",
    runId: "replay-1",
    workbookHash: inspectFixture.workbookHash,
    raceVsSingleShot: true,
    isRecordedReplay: true,
    seed: 20261214,
    startedAt: "2026-12-15T10:00:00Z",
  };
  return run.completed ? [started, run.completed] : [started];
}

function heroApi(overrides: Partial<StudioApi> = {}): StudioApi {
  return {
    inspectDemoWorkbook: vi.fn().mockResolvedValue(inspectFixture),
    inspectWorkbookFile: vi.fn(),
    startRun: vi.fn(),
    streamRunEvents: vi.fn(),
    streamReplay: vi.fn(async (_id, onEvent) => {
      for (const event of replayEvents()) onEvent({ event });
    }),
    verifyLive: vi.fn(),
    exportUrl: (runId: string) => `/api/runs/${runId}/export`,
    fetchBenchmarks: vi.fn(),
    ...overrides,
  };
}

describe("Light Editorial — HUD quiet idle state", () => {
  it("shows a discreet Ready pill instead of a wall of N/A when Idle with 0 calls", () => {
    render(
      <Hud
        status="Idle"
        isRecordedReplay={false}
        calls={[]}
        cumulative={null}
        apiKey={null}
        onApiKeyChange={vi.fn()}
        onOpenBenchmark={vi.fn()}
      />,
    );
    expect(screen.getByTestId("hud-status")).toHaveTextContent("Idle");
    expect(screen.getByTestId("hud-idle-ready")).toHaveTextContent(/^Fireworks Nexus Auto$/);
    // No wall of zeroed metrics while nothing has run.
    expect(screen.queryByLabelText("Served models")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hud-tokens")).not.toBeInTheDocument();
    expect(screen.queryByTestId("hud-ttft-ms-")).not.toBeInTheDocument();
    expect(screen.queryByText(/N\/A/)).not.toBeInTheDocument();
    // Actions are always available.
    expect(screen.getByRole("button", { name: "API Key (BYOK)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Benchmark" })).toBeInTheDocument();
  });

  it("renders the full telemetry bar (with every data-testid) once a call arrives", () => {
    render(
      <Hud
        status="Running"
        isRecordedReplay={false}
        calls={[
          {
            callId: "c1",
            role: "candidate_gen",
            requestedModel: "auto",
            servedModel: "glm-5p3-fast",
            promptTokens: 10,
            completionTokens: 5,
            ttftMs: 120,
            latencyMs: 2000,
            decodeTokPerSec: 50,
            measuredTokPerSec: null,
            costUsd: null,
            rawModelFieldPresent: false,
            streamUsed: true,
          },
        ]}
        cumulative={null}
        apiKey={null}
        onApiKeyChange={vi.fn()}
        onOpenBenchmark={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("hud-idle-ready")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Served models")).toBeInTheDocument();
    expect(screen.getByTestId("hud-tokens")).toBeInTheDocument();
    expect(screen.getByTestId("hud-ttft-ms-")).toHaveTextContent("120");
    expect(screen.getByTestId("hud-decode-tok-s")).toHaveTextContent("50.0");
    expect(screen.getByTestId("hud-nexus-time")).toBeInTheDocument();
    expect(screen.getByTestId("hud-oracle-time")).toBeInTheDocument();
  });
});

describe("Light Editorial — Stage 1 hero one-click entry", () => {
  it("renders the hero with 1-click CTAs, 3 steps and 4 quick demo cards", () => {
    const api = heroApi();
    render(<App api={api} />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Excel model → tested TypeScript code, verified against LibreOffice" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Fireworks Nexus Auto · LibreOffice Calc oracle")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Load a demo workbook or upload most business .xlsx files to inspect formulas, verify equivalence, and export standalone code and tests.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/HyperFormula runs your spreadsheet's formulas/)).not.toBeInTheDocument();
    // The classic select + Load workbook are preserved for existing flows, collapsed
    // under the 4 quick-start demo cards.
    const pickerCard = document.querySelector<HTMLElement>('[data-slot="demo-picker-card"]');
    if (!pickerCard) throw new Error("demo picker card not rendered");
    expect(pickerCard.tagName).toBe("DETAILS");
    expect(within(pickerCard).getByText(`More preloaded workbooks (all ${DEMO_WORKBOOKS.length})`)).toBeInTheDocument();
    expect(within(pickerCard).getByLabelText("Preloaded demo workbook")).toBeInTheDocument();
    expect(within(pickerCard).getByRole("button", { name: "Load workbook" })).toBeInTheDocument();
    // 3-step strip.
    for (const title of ["Inspect & Confirm I/O", "Speculative Nexus Tournament", "Export Verified Code & Tests"]) {
      expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    }
    expect(
      screen.getByText("Download dependency-free TypeScript you own, Vitest tests, and a standalone offline calculator."),
    ).toBeInTheDocument();
    expect(screen.getByText("TypeScript + Vitest + offline app.html")).toBeInTheDocument();
    expect(screen.getByText("Excel → Verified TypeScript")).toBeInTheDocument();
    // Keyboard-accessible dropzone.
    expect(screen.getByLabelText("Upload an .xlsx workbook")).toBeInTheDocument();
    expect(screen.getByText("Drop an .xlsx workbook here")).toBeInTheDocument();
  });

  it("loads a quick demo card with one click (Tiered Sales Commission)", async () => {
    const user = userEvent.setup();
    const api = heroApi();
    render(<App api={api} />);

    await user.click(screen.getByRole("button", { name: /Tiered Sales Commission/ }));
    expect(api.inspectDemoWorkbook).toHaveBeenCalledWith("tiered-sales-commission");
    await screen.findByText("Formula Audit");
  });

  it("one-click 'Watch Recorded Replay' inspects the hero demo, replays it and lands on Stage 2 verified", async () => {
    const user = userEvent.setup();
    const api = heroApi();
    render(<App api={api} />);

    await user.click(screen.getByRole("button", { name: "Watch Recorded Replay (0 quota)" }));
    // The hero workbook is inspected first so Stage 3 has sheets + lineage…
    await waitFor(() => expect(api.inspectDemoWorkbook).toHaveBeenCalledWith("b2b-print-quote-hero"));
    // …then the recorded replay is streamed and Stage 2 opens.
    await waitFor(() => expect(api.streamReplay).toHaveBeenCalledWith("b2b-print-quote-hero", expect.any(Function), expect.any(AbortSignal)));
    await waitFor(() => expect(screen.getByTestId("hud-status")).toHaveTextContent("Verified"));
    expect(screen.getByTestId("hud-recorded-replay")).toHaveTextContent("RECORDED REPLAY");

    // Stage 3 has the workbook and the verified app because the quick replay inspected it.
    await user.click(screen.getByRole("tab", { name: "3 · Verified App & Lineage" }));
    expect(await screen.findByLabelText("Original workbook")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$12.50"));
  });

  it("links the hero benchmark pill to Stage 4", async () => {
    const user = userEvent.setup();
    const api = heroApi({ fetchBenchmarks: vi.fn().mockRejectedValue(new Error("offline")) });
    render(<App api={api} />);

    await user.click(screen.getByRole("button", { name: /View full 10-workbook benchmark/ }));
    expect(screen.getByRole("heading", { name: "Benchmark — Single-shot vs Nexus Tournament" })).toBeInTheDocument();
  });
});

// Hero-workbook shape: raw `Quote!D22`/`Quote!D32` suggested-output labels with row captions.
const inspectWithRawQuoteOutputs: InspectResponse = {
  ...inspectFixture,
  sheets: [
    {
      name: "Quote",
      maxRow: 32,
      maxCol: 4,
      cells: [
        { ref: "Quote!A2", row: 2, col: 1, cachedValue: { kind: "string", value: "Quantity" }, formattedValue: "Quantity" },
        { ref: "Quote!B2", row: 2, col: 2, cachedValue: { kind: "number", value: 10 }, formattedValue: "10" },
        {
          ref: "Quote!A22",
          row: 22,
          col: 1,
          cachedValue: { kind: "string", value: "Volume Tier Rate:" },
          formattedValue: "Volume Tier Rate:",
        },
        {
          ref: "Quote!D22",
          row: 22,
          col: 4,
          rawFormula: "=VLOOKUP(B2,'Tiered Rates'!A2:C4,3,TRUE)",
          cachedValue: { kind: "number", value: 1.25 },
          formattedValue: "1.25",
        },
        {
          ref: "Quote!A32",
          row: 32,
          col: 1,
          cachedValue: { kind: "string", value: "Order Total:" },
          formattedValue: "Order Total:",
        },
        {
          ref: "Quote!D32",
          row: 32,
          col: 4,
          rawFormula: "=ROUND(B2*D22,2)",
          cachedValue: { kind: "number", value: 12.5 },
          formattedValue: "$12.50",
        },
      ],
    },
  ],
  suggestedOutputs: [
    {
      id: "rate",
      cellRef: "Quote!D22",
      label: "Quote!D22",
      valueType: "number",
      formula: "=VLOOKUP(B2,'Tiered Rates'!A2:C4,3,TRUE)",
      dependencyRefs: ["Quote!B2"],
    },
    {
      id: "total",
      cellRef: "Quote!D32",
      label: "Quote!D32",
      valueType: "number",
      formula: "=ROUND(B2*D22,2)",
      dependencyRefs: ["Quote!B2", "Quote!D22"],
    },
  ],
};

describe("Light Editorial — Stage 1 ConfigPanel business output labels", () => {
  it("resolves raw output cell refs (Quote!D32) to human business labels (Order Total) from inspect.sheets", () => {
    render(
      <Stage1Ingest
        inspect={inspectWithRawQuoteOutputs}
        loadedDemoId={null}
        inspecting={false}
        inspectError={null}
        config={configFromInspect(inspectWithRawQuoteOutputs)}
        onConfigChange={vi.fn()}
        onLoadDemo={vi.fn()}
        onUpload={vi.fn()}
        onRun={vi.fn()}
        onReplay={vi.fn()}
        runBusy={false}
        runError={null}
        quotaExhausted={false}
        hasApiKey={false}
      />,
    );
    const aside = screen.getByLabelText("Run configuration");
    // Raw refs become their row captions from the original workbook.
    expect(within(aside).getByText("Order Total")).toBeInTheDocument();
    expect(within(aside).getByText("Volume Tier Rate")).toBeInTheDocument();
    // The raw cell address is kept once per output, as the subtle monospace tag.
    expect(within(aside).getAllByText("Quote!D32")).toHaveLength(1);
    expect(within(aside).getAllByText("Quote!D22")).toHaveLength(1);
    // Inputs keep their generator labels (never raw-ref resolved).
    expect(within(aside).getByText("Quantity")).toBeInTheDocument();
  });
});
