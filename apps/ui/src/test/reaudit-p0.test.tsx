/**
 * Regression tests for specs/16_AUDIT_P0_REGRESSION_FIXES.md (re-audit P1 micro-fixes):
 * - #N/A workbook notes attributed to the probable-cause input row (never a borrowed note)
 * - Single-shot "Time: running…" replaced by the measured node-call latency / "completed"
 * - AA+ emerald-700 action buttons
 * - Stage 4 benchmark caveats visible in the header
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BenchmarkReport, InputFieldSpec, InspectResponse, RunSseEvent } from "@cellproof/contracts";
import { CertificateCard } from "../components/CertificateCard";
import { Hud } from "../components/Hud";
import { initialRunState, runReducer, type RunState } from "../lib/runState";
import { Stage2Tournament } from "../stages/Stage2Tournament";
import { Stage3App } from "../stages/Stage3App";
import { Stage4Benchmark, ultraFastCallShare } from "../stages/Stage4Benchmark";
import { configFromInspect } from "../lib/studioConfig";
import {
  HASH,
  CANDIDATE_CODE_TS,
  benchmarkReport,
  buildRun,
  call,
  inspectFixture,
  summary,
  verifiedCertificate,
} from "./fixtures";

// ---------------------------------------------------------------------------
// Fixtures: hero-like quote with a Quantity tier note and an Urgency enum input.

const urgencyInput: InputFieldSpec = {
  id: "urgency",
  cellRef: "Quote!B6",
  label: "Urgency",
  valueType: "enum",
  defaultValue: { kind: "string", value: "Rush" },
  enumOptions: ["Standard", "Rush", "Same-Day"],
  allowEmpty: true,
  allowInvalid: false,
};

const noteInspect: InspectResponse = {
  ...inspectFixture,
  sheets: inspectFixture.sheets.map((s) =>
    s.name !== "Quote"
      ? s
      : {
          ...s,
          cells: [
            ...s.cells,
            { ref: "Quote!A6" as const, row: 6, col: 1, cachedValue: { kind: "string" as const, value: "Urgency" }, formattedValue: "Urgency" },
            { ref: "Quote!B6" as const, row: 6, col: 2, cachedValue: { kind: "string" as const, value: "Rush" }, formattedValue: "Rush" },
            {
              ref: "Quote!C2" as const,
              row: 2,
              col: 3,
              cachedValue: { kind: "string" as const, value: "Orders below 100 hit the #N/A tier trap" },
              formattedValue: "Orders below 100 hit the #N/A tier trap",
            },
            {
              ref: "Quote!C6" as const,
              row: 6,
              col: 3,
              cachedValue: { kind: "string" as const, value: "Urgency must match the tier table or lookups return #N/A" },
              formattedValue: "Urgency must match the tier table or lookups return #N/A",
            },
          ],
        },
  ),
  suggestedInputs: [...inspectFixture.suggestedInputs, urgencyInput],
};

/** #N/A when Urgency is not a matching string, or when Quantity is below the 100 tier. */
const NA_ATTRIBUTION_CODE_TS = CANDIDATE_CODE_TS.replace(
  'const value: CellValue = { kind: "number", value: total };',
  `const urgency = inputs["urgency"];
  const value: CellValue =
    urgency === undefined || urgency.kind !== "string"
      ? { kind: "error", code: "#N/A" }
      : qty < 100
        ? { kind: "error", code: "#N/A" }
        : { kind: "number", value: total };`,
);

function runWithNoteFixture(): RunState {
  const run = buildRun("verified");
  const completed = run.completed!;
  const artifact = completed.artifact!;
  return {
    ...run,
    completed: {
      ...completed,
      artifact: {
        ...artifact,
        codeTs: NA_ATTRIBUTION_CODE_TS,
        uiConfig: { ...artifact.uiConfig, inputGroups: [{ groupName: "Order", fieldIds: ["qty", "urgency"] }] },
      },
    },
  };
}

function renderStage3() {
  return render(
    <Stage3App
      inspect={noteInspect}
      config={configFromInspect(noteInspect)}
      run={runWithNoteFixture()}
      exportHref={null}
      verifyLive={vi.fn()}
    />,
  );
}

// ---------------------------------------------------------------------------
// 1. #N/A note attribution

describe("Stage 3 — #N/A notes are attributed to the probable-cause input", () => {
  it("Quantity = 250 + Urgency = (empty) shows the Urgency row note, NEVER the Quantity tier note", async () => {
    const user = userEvent.setup();
    renderStage3();
    // Default qty 10 < 100 → #N/A, but neither input is a probable cause → no borrowed note.
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("#N/A"));
    expect(screen.queryByTestId("error-hint-total")).not.toBeInTheDocument();

    const qty = screen.getByLabelText(/^Quantity/);
    await user.clear(qty);
    await user.type(qty, "250");
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("$125.00"));
    expect(screen.queryByTestId("error-hint-total")).not.toBeInTheDocument();

    // The real cause: Urgency left empty → the note on Urgency's row explains the #N/A…
    const urgency = screen.getByLabelText(/^Urgency/) as HTMLSelectElement;
    await user.selectOptions(urgency, "");
    await waitFor(() => expect(screen.getByTestId("output-value-total")).toHaveTextContent("#N/A"));
    const hint = screen.getByTestId("error-hint-total");
    expect(hint).toHaveTextContent("Urgency must match the tier table or lookups return #N/A");
    // …and Quantity's "Orders below 100" note (Quantity is 250) is never shown.
    expect(hint).not.toHaveTextContent("Orders below 100 hit the #N/A tier trap");
  });
});

// ---------------------------------------------------------------------------
// 2. Single-shot "Time: running…"

function reduce(events: RunSseEvent[], nowMs = 0): RunState {
  return events.reduce((s, event) => runReducer(s, { type: "event", event, nowMs }), initialRunState);
}

const ssStarted: RunSseEvent = {
  type: "run_started",
  runId: "run-ss",
  workbookHash: HASH,
  raceVsSingleShot: true,
  isRecordedReplay: false,
  seed: 1,
  startedAt: "2026-12-16T10:00:00Z",
};
const ssSpawned: RunSseEvent = {
  type: "node_spawned",
  nodeId: "ss-0",
  parentNodeId: null,
  round: 0,
  track: "single_shot",
  strategy: "single_shot_baseline",
};
const ssEvaluated: RunSseEvent = {
  type: "node_evaluated",
  nodeId: "ss-0",
  track: "single_shot",
  passedCases: 40,
  totalCases: 96,
  trainPassedCases: 30,
  trainTotalCases: 68,
  heldOutPassedCases: 10,
  heldOutTotalCases: 28,
  divergencesCount: 56,
  runtimeErrorsCount: 0,
  sandboxLatencyMs: 12,
  headlineCounterexample: "VLOOKUP(#N/A) · LibreOffice #N/A · candidate 0",
  sampleDivergences: [],
  status: "failed",
};

describe("Stage 2 — single-shot time no longer stuck on \"running…\"", () => {
  it("shows the measured node-call latency once ssNode.evaluation resolved but singleShotResult has not arrived", () => {
    const run = reduce([
      ssStarted,
      ssSpawned,
      ssEvaluated,
      { type: "nexus_telemetry", call: call({ callId: "ss-0:1", role: "single_shot", latencyMs: 4200 }), cumulative: summary },
    ]);
    render(<Stage2Tournament run={run} onOpenApp={vi.fn()} />);
    expect(screen.getByTestId("single-shot-time")).toHaveTextContent("Time: 4.2 s");
    expect(screen.getByTestId("single-shot-time")).not.toHaveTextContent("running…");
  });

  it("falls back to \"completed\" when the evaluated node has no linked telemetry call", () => {
    const run = reduce([ssStarted, ssSpawned, ssEvaluated]);
    render(<Stage2Tournament run={run} onOpenApp={vi.fn()} />);
    expect(screen.getByTestId("single-shot-time")).toHaveTextContent("Time: completed");
  });

  it("still shows \"running…\" while the single-shot node is being generated", () => {
    const run = reduce([ssStarted, ssSpawned]);
    render(<Stage2Tournament run={run} onOpenApp={vi.fn()} />);
    expect(screen.getByTestId("single-shot-time")).toHaveTextContent("Time: running…");
  });
});

// ---------------------------------------------------------------------------
// 3. AA+ green action buttons

function luminance(hex: string): number {
  const channels = [hex.slice(1, 3), hex.slice(3, 5), hex.slice(5, 7)].map((h) => Number.parseInt(h, 16) / 255);
  const linear = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}
function contrastRatio(hexA: string, hexB: string): number {
  const a = luminance(hexA);
  const b = luminance(hexB);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe("green action buttons use emerald-700 (AA+ on white)", () => {
  it("emerald-700 #047857 passes AA+ (5.48:1) where emerald-600 #059669 failed (3.77:1)", () => {
    expect(contrastRatio("#047857", "#FFFFFF")).toBeCloseTo(5.48, 2);
    expect(contrastRatio("#047857", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#059669", "#FFFFFF")).toBeCloseTo(3.77, 2);
    expect(contrastRatio("#059669", "#FFFFFF")).toBeLessThan(4.5);
  });

  it('"Export Code & Tests (.zip)" and "Open Verified App" use bg-emerald-700 / hover:bg-emerald-800', () => {
    render(<CertificateCard certificate={verifiedCertificate} exportHref="/export.zip" />);
    const link = screen.getByRole("link", { name: /Export Code & Tests \(\.zip\)/ });
    expect(link.className).toContain("bg-emerald-700");
    expect(link.className).toContain("hover:bg-emerald-800");
    expect(link.className).not.toContain("bg-emerald-600");

    render(<Stage2Tournament run={buildRun("verified")} onOpenApp={vi.fn()} />);
    const button = screen.getByRole("button", { name: "Open Verified App" });
    expect(button.className).toContain("bg-emerald-700");
    expect(button.className).toContain("hover:bg-emerald-800");
    expect(button.className).not.toContain("bg-emerald-600");
  });
});

// ---------------------------------------------------------------------------
// 4. Stage 4 benchmark caveats

describe("Stage 4 — benchmark caveats are visible in the header", () => {
  it("shows the token-cost, baseline-scope, sample-size and oracle caveats", async () => {
    render(<Stage4Benchmark fetchReport={vi.fn().mockResolvedValue(benchmarkReport)} />);
    await screen.findAllByTestId("benchmark-row");
    const caveats = screen.getByTestId("benchmark-caveats");
    expect(caveats).toHaveTextContent("14.3× tokens vs single-shot");
    expect(caveats).toHaveTextContent("single-shot runs without Excel-trap hints or repair loop");
    expect(caveats).toHaveTextContent("n=1 run per workbook");
    expect(caveats).toHaveTextContent("LibreOffice Calc oracle (not Microsoft Excel)");
  });
});

// ---------------------------------------------------------------------------
// 5. HUD Ultra-fast badge

describe("HUD — Ultra-fast badge", () => {
  const baseProps = {
    status: "Verified" as const,
    isRecordedReplay: false,
    apiKey: null,
    onApiKeyChange: vi.fn(),
    onOpenBenchmark: vi.fn(),
  };

  it("shows the badge when an ultrafast model is served (case-insensitive)", () => {
    render(
      <Hud
        {...baseProps}
        calls={[]}
        cumulative={{
          ...summary,
          servedModelsHistogram: { "deepseek-v4p1-flash-1017-ultrafast": 4, "glm-5p3": 2 },
        }}
      />,
    );
    const badge = screen.getByTestId("hud-ultrafast-badge");
    expect(badge).toHaveTextContent("Ultra-fast: 4/9 calls");
    expect(badge).toHaveAttribute("data-slot", "hud-ultrafast-badge");
    expect(badge).toHaveAttribute(
      "title",
      "Routed 4 of 9 calls to Fireworks Ultra-fast open-weight models via Nexus Auto.",
    );
  });

  it("does not show the badge when no ultrafast model is served", () => {
    render(
      <Hud
        {...baseProps}
        calls={[]}
        cumulative={{ ...summary, servedModelsHistogram: { "glm-5p3": 7, "glm-5p3-flash": 2 } }}
      />,
    );
    expect(screen.queryByTestId("hud-ultrafast-badge")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// 6. Stage 4 Ultra-fast call share from the real benchmarks/results.json

const REAL_RESULTS_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../benchmarks/results.json",
);

describe("Stage 4 — Ultra-fast call share and speed-vs-reliability tradeoff (real results.json)", () => {
  it("renders cleanly from benchmarks/results.json with 60/93 Ultra-fast calls", async () => {
    const realReport = JSON.parse(readFileSync(REAL_RESULTS_PATH, "utf8")) as BenchmarkReport;
    expect(ultraFastCallShare(realReport)).toEqual({ ultraFastCalls: 60, totalCalls: 93 });

    render(<Stage4Benchmark fetchReport={vi.fn().mockResolvedValue(realReport)} />);
    const rows = await screen.findAllByTestId("benchmark-row");
    expect(rows).toHaveLength(10);

    const note = screen.getByTestId("benchmark-ultrafast-tradeoff");
    expect(note).toHaveTextContent("60/93 Nexus calls ran on Ultra-fast models");
    expect(note).toHaveTextContent("22.6s–89.2s");
    expect(note).toHaveTextContent("(2/10 verified) vs tournament 8/10 verified");
    expect(note).toHaveTextContent("across the same oracle suites");
    expect(note).not.toHaveTextContent("Speed buys reliability");
    expect(note).not.toHaveTextContent("15 s");
    expect(note).not.toHaveTextContent("10+ min");
  });
});
