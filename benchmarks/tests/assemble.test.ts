import { describe, expect, it } from "vitest";
import type { RunSseEvent } from "@cellproof/contracts";
import {
  assembleWorkbookResult,
  createCapturedRun,
  failedWorkbookResult,
  recordRunEvent,
} from "../src/assemble.js";
import {
  callFixture,
  certificateFixture,
  completedEvent,
  entryFixture,
  inspectFixture,
  nodeEvaluatedEvent,
  oracleCasesEvent,
} from "./fixtures.js";

function captureWith(events: RunSseEvent[], startedAt = 1_000) {
  const capture = createCapturedRun(startedAt);
  events.forEach((event, index) => recordRunEvent(capture, event, startedAt + 100 * (index + 1)));
  return capture;
}

describe("assembleWorkbookResult", () => {
  it("keeps single-shot and tournament telemetry separate", () => {
    const capture = captureWith([
      oracleCasesEvent,
      { type: "node_spawned", nodeId: "node-1", parentNodeId: null, round: 0, track: "tournament", strategy: "cell_faithful" },
      { type: "node_spawned", nodeId: "node-2", parentNodeId: "node-1", round: 1, track: "tournament", strategy: "excel_defensive" },
      nodeEvaluatedEvent(),
      nodeEvaluatedEvent({
        nodeId: "single-1",
        track: "single_shot",
        passedCases: 18,
        divergencesCount: 2,
        heldOutPassedCases: 4,
        status: "failed",
      }),
      completedEvent(),
    ]);
    const result = assembleWorkbookResult({ entry: entryFixture, inspect: inspectFixture, capture });

    expect(result.tournament.verified).toBe(true);
    expect(result.singleShot.verified).toBe(false);
    expect(result.casesExecuted).toBe(20);
    expect(result.tournament.candidatesSpawned).toBe(2);
    expect(result.tournament.candidatesRepaired).toBe(1);
    expect(result.tournament.turns).toBe(2);
    expect(result.tournament.totalTokens).toBe(300);
    expect(result.singleShot.turns).toBe(1);
    expect(result.singleShot.totalTokens).toBe(150);
    expect(result.tournament.servedModelsHistogram).toEqual({ "test-served-model": 2 });
    expect(result.singleShot.servedModelsHistogram).toEqual({ "test-served-model": 1 });
    expect(result.formulaCoverage).toEqual({ whitelistedCount: 2, bestEffortCount: 1, volatileCount: 1 });
    expect(result.failureNotes).toBeUndefined();
  });

  it("refuses a verified claim when held-out divergences exist", () => {
    const capture = captureWith([
      oracleCasesEvent,
      nodeEvaluatedEvent(),
      completedEvent({ certificate: certificateFixture({ heldOutDivergences: 1, divergencesCount: 1 }) }),
    ]);
    const result = assembleWorkbookResult({ entry: entryFixture, inspect: inspectFixture, capture });
    expect(result.tournament.verified).toBe(false);
    expect(result.failureNotes).toContain("contract violation");
  });

  it("refuses a verified claim with zero held-out cases", () => {
    const capture = captureWith([
      oracleCasesEvent,
      nodeEvaluatedEvent(),
      completedEvent({ certificate: certificateFixture({ heldOutCases: 0, trainCases: 20, casesExecuted: 20 }) }),
    ]);
    const result = assembleWorkbookResult({ entry: entryFixture, inspect: inspectFixture, capture });
    expect(result.tournament.verified).toBe(false);
    expect(result.failureNotes).toContain("zero held-out cases");
  });

  it("applies the #NAME? baseline guard", () => {
    const oracleWithNameError: RunSseEvent = {
      ...(oracleCasesEvent as Extract<RunSseEvent, { type: "oracle_cases_generated" }>),
      baselineIntermediates: { "Sheet1!B1": { kind: "error", code: "#NAME?" } },
    };
    const capture = captureWith([oracleWithNameError, nodeEvaluatedEvent(), completedEvent()]);
    const result = assembleWorkbookResult({ entry: entryFixture, inspect: inspectFixture, capture });
    expect(result.tournament.verified).toBe(false);
    expect(result.failureNotes).toContain("baseline #NAME? guard");
  });

  it("records zeros and a note when run_completed is missing", () => {
    const capture = captureWith([oracleCasesEvent]);
    capture.streamError = "socket closed";
    const result = assembleWorkbookResult({ entry: entryFixture, inspect: inspectFixture, capture });
    expect(result.tournament.verified).toBe(false);
    expect(result.singleShot.verified).toBe(false);
    expect(result.tournament.passedCases).toBe(0);
    expect(result.failureNotes).toContain("run_completed event is missing");
    expect(result.failureNotes).toContain("socket closed");
  });

  it("keeps totalTokens null when a call is missing token counts", () => {
    const completed = completedEvent({
      telemetry: {
        runId: "run-1",
        calls: [callFixture({ callId: "t-1", role: "candidate_gen", completionTokens: null })],
        summary: {
          totalCalls: 1,
          totalPromptTokens: 100,
          totalCompletionTokens: 0,
          totalNexusLatencyMs: 500,
          totalOracleLatencyMs: 900,
          servedModelsHistogram: { "test-served-model": 1 },
        },
      },
    });
    const capture = captureWith([oracleCasesEvent, nodeEvaluatedEvent(), completed]);
    const result = assembleWorkbookResult({ entry: entryFixture, inspect: inspectFixture, capture });
    expect(result.tournament.totalTokens).toBeNull();
    expect(result.singleShot.totalTokens).toBeNull();
  });

  it("records run_error messages without inventing results", () => {
    const capture = captureWith([
      oracleCasesEvent,
      { type: "run_error", runId: "run-1", message: "Nexus 429 rate limited", recoverable: false },
    ]);
    const result = assembleWorkbookResult({ entry: entryFixture, inspect: inspectFixture, capture });
    expect(result.tournament.verified).toBe(false);
    expect(result.failureNotes).toContain("Nexus 429 rate limited");
    expect(result.failureNotes).toContain("unrecoverable");
  });

  it("failedWorkbookResult is an honest zero result", () => {
    const result = failedWorkbookResult(entryFixture, "engine unreachable", inspectFixture);
    expect(result.tournament.verified).toBe(false);
    expect(result.singleShot.verified).toBe(false);
    expect(result.casesExecuted).toBe(0);
    expect(result.singleShot.totalTokens).toBeNull();
    expect(result.failureNotes).toBe("engine unreachable");
    expect(result.formulaCoverage.whitelistedCount).toBe(2);
  });
});
