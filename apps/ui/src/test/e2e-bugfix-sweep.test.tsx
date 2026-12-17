/**
 * Focused tests for the E2E critical audit bugfix sweep (specs/18_E2E_BUGFIX_SWEEP.md):
 * P1-1 BYOK modal portal/Escape/contrast, P1-2 universal primary totals, P1-3 Stage 1
 * Cell Inspector reset, P2-4 node call linking + Inspector scroll + failure pill wrapping,
 * P2-5 Stage 4 KPI tones + nowrap numeric cells.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BYOK_HEADER, type InspectResponse, type RunSseEvent } from "@cellproof/contracts";
import { Hud } from "../components/Hud";
import { pickPrimaryOutputId } from "../lib/outputLabels";
import { callsForNode, initialRunState, runReducer } from "../lib/runState";
import { Stage1Ingest } from "../stages/Stage1Ingest";
import { Stage2Tournament } from "../stages/Stage2Tournament";
import { BenchmarkSummary, BenchmarkTable } from "../stages/Stage4Benchmark";
import { benchmarkReport, buildRun, call, configFixture, inspectFixture } from "./fixtures";

const noop = vi.fn();

// ---------------------------------------------------------------------------
// P1-1 — BYOK modal: portal to document.body, legible header pill, Escape closes
// ---------------------------------------------------------------------------

describe("BYOK modal (ApiKeyModal via Hud)", () => {
  function renderHud() {
    return render(
      <Hud
        status="Idle"
        isRecordedReplay={false}
        calls={[]}
        cumulative={null}
        apiKey={null}
        onApiKeyChange={noop}
        onOpenBenchmark={noop}
      />,
    );
  }

  it("renders in document.body outside the HUD header, shows the header name, and closes on Escape", async () => {
    const user = userEvent.setup();
    renderHud();
    await user.click(screen.getByRole("button", { name: "API Key (BYOK)" }));

    const dialog = screen.getByRole("dialog", { name: /Bring your own Fireworks API key/ });
    // Portaled out of the sticky backdrop-blurred <header>: not clipped by it, no HUD CSS inheritance.
    expect(dialog.closest('[data-slot="hud"]')).toBeNull();
    expect(dialog.closest("header")).toBeNull();
    expect(dialog.parentElement).toBe(document.body);
    expect(document.querySelector('[data-slot="hud"] [data-slot="api-key-modal"]')).toBeNull();

    // The header name is visible with clear contrast on the parchment modal surface.
    const headerName = screen.getByTestId("byok-header-name");
    expect(headerName).toHaveTextContent(BYOK_HEADER);
    expect(headerName.tagName).toBe("CODE");
    expect(headerName.className).toContain("text-stone-800");
    expect(headerName.className).toContain("bg-stone-200/80");

    // Disabled "Remove key" is readable (explicit disabled colors, not faded to invisible).
    const remove = screen.getByRole("button", { name: "Remove key" });
    expect(remove).toBeDisabled();
    expect(remove.className).toContain("text-stone-600");
    expect(remove.className).toContain("disabled:text-stone-500");
    expect(remove.className).toContain("disabled:opacity-60");

    // Escape closes cleanly.
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps the modal open on non-Escape keys and closes on overlay click", async () => {
    const user = userEvent.setup();
    renderHud();
    await user.click(screen.getByRole("button", { name: "API Key (BYOK)" }));
    fireEvent.keyDown(document, { key: "Enter" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// P1-2 — universal primary totals in the UI label picker
// ---------------------------------------------------------------------------

describe("pickPrimaryOutputId universal totals", () => {
  const labelsOf = (entries: Record<string, string>) => new Map(Object.entries(entries));

  it("promotes Final Payout when it is the business total", () => {
    const cards = [{ outputId: "attainment" }, { outputId: "payout" }];
    const labels = labelsOf({ attainment: "Attainment Ladder", payout: "Final Payout" });
    expect(pickPrimaryOutputId(cards, labels)).toBe("payout");
  });

  it("still promotes Order Total first when present", () => {
    const cards = [{ outputId: "payout" }, { outputId: "total" }];
    const labels = labelsOf({ payout: "Final Payout", total: "Order Total" });
    // First card whose resolved label matches wins, preserving card order.
    expect(pickPrimaryOutputId(cards, labels)).toBe("payout");
    const orderFirst = [{ outputId: "total" }, { outputId: "payout" }];
    expect(pickPrimaryOutputId(orderFirst, labels)).toBe("total");
    // Order Total alone (B2B Print Quote shape) is still picked.
    expect(pickPrimaryOutputId([{ outputId: "sub" }, { outputId: "total" }], labelsOf({ sub: "Subtotal", total: "Order Total" }))).toBe(
      "total",
    );
  });

  it("matches the full universal total list and ignores non-totals", () => {
    for (const label of [
      "Order Total",
      "Grand Total",
      "Total Due",
      "Net Total",
      "Final Payout",
      "Total Payout",
      "Total Commission",
      "Final Total",
      "Total Cost",
      "Total Price",
      "Total Freight",
      "Total Charge",
      "Monthly Payment",
      "Net Pay",
      "Total Amount",
      "Invoice Total",
    ]) {
      expect(pickPrimaryOutputId([{ outputId: "x" }], labelsOf({ x: label })), label).toBe("x");
    }
    expect(pickPrimaryOutputId([{ outputId: "x" }], labelsOf({ x: "Attainment Ladder" }))).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// P1-3 — Stage 1 Cell Inspector resets when switching workbooks
// ---------------------------------------------------------------------------

describe("Stage1Ingest Cell Inspector", () => {
  function stage1(inspect: InspectResponse) {
    return (
      <Stage1Ingest
        inspect={inspect}
        loadedDemoId={null}
        inspecting={false}
        inspectError={null}
        config={configFixture}
        onConfigChange={noop}
        onLoadDemo={noop}
        onUpload={noop}
        onRun={noop}
        onReplay={noop}
        runBusy={false}
        runError={null}
        quotaExhausted={false}
        hasApiKey={false}
      />
    );
  }

  it("clears the selected cell when a different workbookHash is loaded", () => {
    const { container, rerender } = render(stage1(inspectFixture));
    const cell = container.querySelector('[data-ref="Quote!B2"]');
    expect(cell).not.toBeNull();
    fireEvent.click(cell!);
    const inspector = screen.getByLabelText("Cell inspector");
    expect(inspector).toHaveTextContent("Quote!B2");

    // Same workbook re-rendered: selection is preserved.
    rerender(stage1({ ...inspectFixture }));
    expect(screen.getByLabelText("Cell inspector")).toHaveTextContent("Quote!B2");

    // Different workbook (new hash): the stale inspector bar is gone.
    const other: InspectResponse = {
      ...inspectFixture,
      workbookHash: "b".repeat(64),
      filename: "loan-amortization-schedule.xlsx",
    };
    rerender(stage1(other));
    expect(screen.queryByLabelText("Cell inspector")).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// P2-4 — node telemetry linking, replay message, Inspector scroll, failure pill
// ---------------------------------------------------------------------------

describe("callsForNode", () => {
  it("matches exact, `nodeId:` and `nodeId/` prefixed callIds", () => {
    const calls = [
      call({ callId: "n01-r0-cell_faithful" }),
      call({ callId: "n01-r0-cell_faithful:uuid-1" }),
      call({ callId: "n01-r0-cell_faithful/uuid-2" }),
      call({ callId: "n01-r0-cell_faithful-other:uuid-3" }),
      call({ callId: "n02-r0-semantic_clean:uuid-4" }),
    ];
    expect(callsForNode(calls, "n01-r0-cell_faithful").map((c) => c.callId)).toEqual([
      "n01-r0-cell_faithful",
      "n01-r0-cell_faithful:uuid-1",
      "n01-r0-cell_faithful/uuid-2",
    ]);
  });

  it("falls back to single_shot-role calls only for the single_shot track when unlinked", () => {
    const replayCalls = [
      call({ callId: "legacy-uuid-a", role: "single_shot" }),
      call({ callId: "legacy-uuid-b", role: "candidate_gen" }),
    ];
    // Recorded replays have un-prefixed callIds: the single-shot node still links its call.
    expect(callsForNode(replayCalls, "n01-r0-single-shot", "single_shot").map((c) => c.callId)).toEqual(["legacy-uuid-a"]);
    // No fallback without the track or for tournament nodes.
    expect(callsForNode(replayCalls, "n01-r0-single-shot")).toEqual([]);
    expect(callsForNode(replayCalls, "n01-r0-cell_faithful", "tournament")).toEqual([]);
    // A prefixed match wins over the fallback.
    const linked = [
      call({ callId: "n01-r0-single-shot:abc", role: "single_shot" }),
      call({ callId: "legacy-uuid", role: "single_shot" }),
    ];
    expect(callsForNode(linked, "n01-r0-single-shot", "single_shot").map((c) => c.callId)).toEqual(["n01-r0-single-shot:abc"]);
  });
});

describe("Stage2Tournament Node Inspector telemetry", () => {
  it("shows the prefixed telemetry call linked to the selected node", async () => {
    const user = userEvent.setup();
    const base = buildRun("verified");
    const run = {
      ...base,
      calls: [call({ callId: "n0-b:11111111-2222-3333-4444-555555555555", servedModel: "glm-5p3-fast", role: "candidate_gen" })],
    };
    render(<Stage2Tournament run={run} onOpenApp={noop} />);
    await user.click(screen.getByTestId("node-n0-b"));
    const inspector = screen.getByRole("complementary", { name: "Node inspector" });
    expect(within(inspector).getByText("glm-5p3-fast")).toBeInTheDocument();
    expect(within(inspector).queryByText(/No telemetry call is linked/)).not.toBeInTheDocument();
  });

  it("explains unlinked telemetry honestly on recorded replays and live runs", async () => {
    const user = userEvent.setup();
    const replay = buildRun("verified", true);
    const { unmount } = render(<Stage2Tournament run={replay} onOpenApp={noop} />);
    await user.click(screen.getByTestId("node-n0-b"));
    expect(
      screen.getByText(
        "Per-node call linking is available on live runs (recorded replay telemetry is summarized in the HUD).",
      ),
    ).toBeInTheDocument();
    unmount();

    const live = buildRun("verified", false);
    render(<Stage2Tournament run={live} onOpenApp={noop} />);
    await user.click(screen.getByTestId("node-n0-b"));
    expect(screen.getByText("No telemetry call is linked to this node in the event stream.")).toBeInTheDocument();
  });

  it("smooth-scrolls the Node Inspector into view when a node is selected", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });
    try {
      const user = userEvent.setup();
      render(<Stage2Tournament run={buildRun("verified")} onOpenApp={noop} />);
      scrollIntoView.mockClear();
      await user.click(screen.getByTestId("node-n0-b"));
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "nearest" }));
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("lets the 'Why it failed' counterexample pill wrap instead of truncating", () => {
    const base = buildRun("verified");
    const withSpawn: RunSseEvent = {
      type: "node_spawned",
      nodeId: "n01-r0-single-shot",
      parentNodeId: null,
      round: 0,
      track: "single_shot",
      strategy: "single_shot_baseline",
    };
    const withEval: RunSseEvent = {
      type: "node_evaluated",
      nodeId: "n01-r0-single-shot",
      track: "single_shot",
      passedCases: 0,
      totalCases: 10,
      trainPassedCases: 0,
      trainTotalCases: 7,
      heldOutPassedCases: 0,
      heldOutTotalCases: 3,
      divergencesCount: 10,
      runtimeErrorsCount: 0,
      sandboxLatencyMs: 12,
      headlineCounterexample: "ROUND(-2.5,0) · LibreOffice -3 · candidate -2 — a long failure counterexample",
      sampleDivergences: [],
      status: "failed",
    };
    const run = [withSpawn, withEval].reduce(
      (state, event) => runReducer(state, { type: "event", event, nowMs: 0 }),
      base,
    );
    expect(run.raceVsSingleShot).toBe(true);
    render(<Stage2Tournament run={run} onOpenApp={noop} />);
    const pill = screen.getByTestId("single-shot-failure-reason");
    expect(pill).toHaveTextContent("Why it failed: ROUND(-2.5,0)");
    expect(pill.className).toContain("whitespace-normal");
    expect(pill.className).toContain("break-words");
    expect(pill.className).not.toContain("truncate");
    expect(pill.className).not.toContain("whitespace-nowrap");
  });

  it("keeps the initial run state untouched by the reducer smoke path", () => {
    // Guard: the fixture helpers used above still start from the shared initial state.
    expect(initialRunState.phase).toBe("idle");
  });
});

// ---------------------------------------------------------------------------
// P2-5 — Stage 4 KPI semantic tones and nowrap time/token cells
// ---------------------------------------------------------------------------

describe("Stage4Benchmark tones and numeric cell wrapping", () => {
  it("exposes data-tone emerald/stone/amber on the three KPI cards", () => {
    render(<BenchmarkSummary report={benchmarkReport} />);
    const kpis = screen.getAllByTestId("benchmark-kpi");
    expect(kpis.map((k) => k.getAttribute("data-tone"))).toEqual(["emerald", "stone", "amber"]);
    expect(kpis[0]).toHaveTextContent("1/2 Verified");
    expect(kpis[1]).toHaveTextContent("0/2 Verified");
    expect(kpis[2]).toHaveTextContent("1/2");
  });

  it("adds whitespace-nowrap to the Time, TTVA and Tokens / Turns cells", () => {
    render(<BenchmarkTable report={benchmarkReport} />);
    const rows = screen.getAllByTestId("benchmark-row");
    expect(rows).toHaveLength(2);
    const [first, second] = rows as [HTMLElement, HTMLElement];

    // The Tokens / Turns cell renders as `{tokens} / {turns}` (multiple text nodes), so
    // locate it by textContent; the Time and TTVA cells match directly.
    const tdWithText = (row: HTMLElement, text: string) =>
      [...row.querySelectorAll("td")].find((td) => td.textContent?.trim() === text);
    for (const [row, text] of [
      [first, "9.1 s"],
      [first, "41.0 s"],
      [first, "N/A / 9"],
      [second, "7.0 s"],
      [second, "Not verified"],
      [second, "52,000 / 14"],
    ] as Array<[HTMLElement, string]>) {
      const cell = tdWithText(row, text);
      expect(cell, text).toBeDefined();
      expect(cell!.tagName).toBe("TD");
      expect(cell!.className).toContain("whitespace-nowrap");
    }
  });
});
