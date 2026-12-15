import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App, type StudioApi } from "../App";
import { ApiError } from "../lib/api";
import { DEMO_WORKBOOKS } from "../lib/demos";
import { buildRun, inspectFixture } from "./fixtures";
import type { RunSseEvent } from "@cellproof/contracts";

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

describe("App — quota exhaustion falls back to an honest recorded replay", () => {
  it("lists demo workbooks with the hero first, highlights replay on HTTP 429 and labels the replay", async () => {
    const user = userEvent.setup();
    const api: StudioApi = {
      inspectDemoWorkbook: vi.fn().mockResolvedValue(inspectFixture),
      inspectWorkbookFile: vi.fn(),
      startRun: vi.fn().mockRejectedValue(new ApiError(429, "Server quota exhausted (HTTP 429).")),
      streamRunEvents: vi.fn(),
      streamReplay: vi.fn(async (_id, onEvent) => {
        for (const event of replayEvents()) onEvent({ event });
      }),
      verifyLive: vi.fn(),
      exportUrl: (runId: string) => `/api/runs/${runId}/export`,
      fetchBenchmarks: vi.fn(),
    };
    render(<App api={api} />);

    const select = screen.getByLabelText("Preloaded demo workbook") as HTMLSelectElement;
    expect(select.value).toBe("b2b-print-quote-hero");
    expect(Array.from(select.options).map((o) => o.value)).toEqual(DEMO_WORKBOOKS.map((d) => d.demoWorkbookId));
    expect(select.options[0]?.text).toBe("B2B Print Quote (Hero Demo)");

    await user.click(screen.getByRole("button", { name: "Load workbook" }));
    expect(api.inspectDemoWorkbook).toHaveBeenCalledWith("b2b-print-quote-hero");
    await screen.findByText("Formula Audit");

    await user.click(screen.getByRole("button", { name: "Run Speculative Tournament" }));
    expect(await screen.findByText(/Server quota exhausted/)).toBeInTheDocument();
    const replay = screen.getByRole("button", { name: "Replay Recorded Live Run" });
    expect(replay.className).toContain("ring-amber-400/60");

    await user.click(replay);
    expect(api.streamReplay).toHaveBeenCalledWith("b2b-print-quote-hero", expect.any(Function), expect.any(AbortSignal));
    await waitFor(() => expect(screen.getByTestId("hud-recorded-replay")).toHaveTextContent("RECORDED REPLAY"));
    expect(screen.getByTestId("hud-status")).toHaveTextContent("Verified");
  });
});
