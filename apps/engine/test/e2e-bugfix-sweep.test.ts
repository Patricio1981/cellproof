/**
 * Focused tests for the E2E critical audit bugfix sweep (specs/18_E2E_BUGFIX_SWEEP.md):
 * P1-2 universal business totals in the exporter's standalone app.html, and
 * P2-4 linking Nexus telemetry calls to tournament nodes via `callIdPrefix`.
 */
import { describe, expect, it } from "vitest";
import {
  NexusCallTelemetrySchema,
  RunSseEventSchema,
  STANDARD_TOLERANCE,
  type NexusCallTelemetry,
  type RunSseEvent,
  type SheetPreview,
} from "@cellproof/contracts";
import { buildTelemetry, NexusClient } from "../src/nexus-client.js";
import { runTournament } from "../src/tournament.js";
import { generateAppHtml, type ExportInput } from "../src/exporter.js";
import { CORRECT_CODE, FakeOracle, INPUTS, INSPECT, OUTPUTS, ScriptedLlm, WORKBOOK_HASH, fenced } from "./fixtures.js";

// ---------------------------------------------------------------------------
// P2-4 — callIdPrefix links telemetry calls to tournament nodes
// ---------------------------------------------------------------------------

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("buildTelemetry callIdPrefix", () => {
  const raw = { model: "m", usage: { prompt_tokens: 10, completion_tokens: 5 } };

  it("formats callId as `${callIdPrefix}:${randomUUID()}` when a prefix is provided", () => {
    const t = buildTelemetry({
      role: "candidate_gen",
      raw,
      latencyMs: 100,
      ttftMs: 50,
      streamUsed: true,
      callIdPrefix: "n01-r0-cell_faithful",
    });
    expect(t.callId).toMatch(/^n01-r0-cell_faithful:/);
    expect(t.callId.split(":")[1]).toMatch(UUID_RE);
    // Still a plain string that parses against the frozen contract schema.
    expect(() => NexusCallTelemetrySchema.parse(t)).not.toThrow();
  });

  it("keeps a plain random UUID callId when no prefix is provided", () => {
    const t = buildTelemetry({ role: "candidate_gen", raw, latencyMs: 100, ttftMs: null, streamUsed: false });
    expect(t.callId).toMatch(UUID_RE);
  });
});

describe("NexusClient.chat forwards callIdPrefix", () => {
  function nonStreamFetch(): { impl: typeof fetch } {
    const impl = (async () =>
      new Response(
        JSON.stringify({
          model: "m",
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
        { status: 200 },
      )) as typeof fetch;
    return { impl };
  }

  it("records telemetry with the prefixed callId (non-stream path)", async () => {
    const { impl } = nonStreamFetch();
    const client = new NexusClient({ apiKey: "k", fetchImpl: impl, preferStream: false, now: () => 1 });
    const res = await client.chat({
      role: "repair",
      messages: [{ role: "user", content: "fix" }],
      callIdPrefix: "n04-r1-repair",
    });
    expect(res.telemetry.callId).toMatch(/^n04-r1-repair:[0-9a-f-]{36}$/);
  });

  it("records telemetry with the prefixed callId (stream path)", async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode(`data: ${JSON.stringify({ model: "m", choices: [{ delta: { content: "hi" } }] })}\n\n`));
        c.enqueue(
          enc.encode(`data: ${JSON.stringify({ model: "m", usage: { prompt_tokens: 1, completion_tokens: 2 } })}\n\n`),
        );
        c.enqueue(enc.encode("data: [DONE]\n\n"));
        c.close();
      },
    });
    const impl = (async () => new Response(stream, { status: 200 })) as typeof fetch;
    const client = new NexusClient({ apiKey: "k", fetchImpl: impl, preferStream: true, now: () => 1 });
    const res = await client.chat({
      role: "candidate_gen",
      messages: [{ role: "user", content: "gen" }],
      callIdPrefix: "n01-r0-semantic_clean",
    });
    expect(res.telemetry.callId).toMatch(/^n01-r0-semantic_clean:[0-9a-f-]{36}$/);
  });
});

describe("runTournament links every node call to its node", () => {
  it("emits nexus_telemetry callIds prefixed with the calling node's id", async () => {
    const events: RunSseEvent[] = [];
    const llm = new ScriptedLlm(() => fenced(CORRECT_CODE));
    await runTournament(
      {
        runId: "run-prefix",
        workbookHash: WORKBOOK_HASH,
        workbookBytes: null,
        inspect: INSPECT,
        inputs: INPUTS,
        outputs: OUTPUTS,
        tolerance: STANDARD_TOLERANCE,
        raceVsSingleShot: false,
        seed: 20261214,
        fuzz: false,
      },
      {
        llm,
        oracle: new FakeOracle(),
        emit: (e) => {
          // Every emitted event must remain a valid wire event.
          events.push(RunSseEventSchema.parse(JSON.parse(JSON.stringify(e))));
        },
      },
    );
    const nodeIds = new Set(
      events.filter((e): e is Extract<RunSseEvent, { type: "node_spawned" }> => e.type === "node_spawned").map((e) => e.nodeId),
    );
    expect(nodeIds.size).toBeGreaterThan(0);
    const telemetryEvents = events.filter((e): e is Extract<RunSseEvent, { type: "nexus_telemetry" }> => e.type === "nexus_telemetry");
    expect(telemetryEvents.length).toBeGreaterThan(0);
    for (const ev of telemetryEvents) {
      const [prefix, uuid] = ev.call.callId.split(":");
      expect(nodeIds.has(prefix!)).toBe(true);
      expect(uuid).toMatch(UUID_RE);
    }
    // The chat requests themselves carried the node id as callIdPrefix.
    for (const req of llm.requests) expect(nodeIds.has(req.callIdPrefix ?? "")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// P1-2 — universal business totals promoted as the primary card in app.html
// ---------------------------------------------------------------------------

function certificateInput(sheets: SheetPreview[]): ExportInput {
  return {
    workbookFilename: "commission.xlsx",
    artifact: {
      codeTs: "export function calculate(inputs: unknown): { outputs: Record<string, never> } { return { outputs: {} }; }",
      strategy: "cell_faithful",
      uiConfig: {
        title: "Commission",
        description: "Tiered commission",
        inputGroups: [{ groupName: "Sales", fieldIds: ["sales"] }],
        outputCards: [
          { outputId: "attainment", cellRef: "Commission!B10", label: "Commission!B10", highlightPrimary: true },
          { outputId: "payout", cellRef: "Commission!B12", label: "Commission!B12", highlightPrimary: false },
        ],
        formatting: { payout: { displayStyle: "currency", currencySymbol: "$", decimals: 2 } },
      },
    },
    certificate: {
      status: "verified",
      workbookHash: WORKBOOK_HASH,
      oracleVersion: "LibreOffice 24.2.7.2",
      seed: 20261217,
      casesExecuted: 10,
      trainCases: 7,
      heldOutCases: 3,
      casesByCategory: { normal: 4, boundary: 3, fuzz: 2, invalid: 1 },
      divergencesCount: 0,
      trainDivergences: 0,
      heldOutDivergences: 0,
      tolerance: STANDARD_TOLERANCE,
      testedDomainSummary: [{ inputId: "sales", cellRef: "Commission!B2", valueType: "number", testedRangeOrValues: "numbers in [0, 1000]" }],
      outOfScopeWarnings: [],
      generatedAt: "2026-12-17T10:00:00Z",
      honestStatement: "Zero divergences.",
    },
    suite: [],
    tolerance: STANDARD_TOLERANCE,
    inputs: [INPUTS[0]!],
    sheets,
  };
}

function appData(html: string): { cards: Array<{ outputId: string; label: string; primary: boolean }> } {
  return JSON.parse(/<script type="application\/json" id="cellproof-data">([\s\S]*?)<\/script>/.exec(html)![1]!) as {
    cards: Array<{ outputId: string; label: string; primary: boolean }>;
  };
}

describe("generateAppHtml primary business totals", () => {
  it("promotes Final Payout over the generator's highlightPrimary flag", () => {
    const sheets: SheetPreview[] = [
      {
        name: "Commission",
        maxRow: 12,
        maxCol: 2,
        cells: [
          { ref: "Commission!A10", row: 10, col: 1, cachedValue: { kind: "string", value: "Attainment Ladder" }, formattedValue: "Attainment Ladder" },
          { ref: "Commission!B10", row: 10, col: 2, cachedValue: { kind: "string", value: "Ramping" }, formattedValue: "Ramping" },
          { ref: "Commission!A12", row: 12, col: 1, cachedValue: { kind: "string", value: "Final Payout:" }, formattedValue: "Final Payout:" },
          { ref: "Commission!B12", row: 12, col: 2, cachedValue: { kind: "number", value: 9000 }, formattedValue: "$9,000.00" },
        ],
      },
    ];
    const data = appData(generateAppHtml(certificateInput(sheets)));
    expect(data.cards.find((c) => c.outputId === "payout")).toMatchObject({ label: "Final Payout", primary: true });
    expect(data.cards.find((c) => c.outputId === "attainment")).toMatchObject({ label: "Attainment Ladder", primary: false });
    // The primary card is ordered first.
    expect(data.cards[0]!.outputId).toBe("payout");
  });

  it("still promotes Order Total when that is the workbook's total label", () => {
    const sheets: SheetPreview[] = [
      {
        name: "Commission",
        maxRow: 12,
        maxCol: 2,
        cells: [
          { ref: "Commission!A10", row: 10, col: 1, cachedValue: { kind: "string", value: "Order Total:" }, formattedValue: "Order Total:" },
          { ref: "Commission!B10", row: 10, col: 2, cachedValue: { kind: "number", value: 25 }, formattedValue: "25" },
        ],
      },
    ];
    const input = certificateInput(sheets);
    const data = appData(generateAppHtml(input));
    expect(data.cards.find((c) => c.outputId === "attainment")).toMatchObject({ label: "Order Total", primary: true });
    expect(data.cards.find((c) => c.outputId === "payout")).toMatchObject({ primary: false });
  });

  it("promotes the other universal business totals (commission, monthly payment, net pay, freight…)", () => {
    const labels = [
      "Total Commission",
      "Total Payout",
      "Monthly Payment",
      "Net Pay",
      "Total Freight",
      "Invoice Total",
      "Total Cost",
      "Total Price",
      "Total Charge",
      "Total Amount",
      "Final Total",
      "Grand Total",
      "Total Due",
      "Net Total",
    ];
    for (const label of labels) {
      const sheets: SheetPreview[] = [
        {
          name: "Commission",
          maxRow: 12,
          maxCol: 2,
          cells: [
            { ref: "Commission!A10", row: 10, col: 1, cachedValue: { kind: "string", value: label }, formattedValue: label },
            { ref: "Commission!B10", row: 10, col: 2, cachedValue: { kind: "number", value: 1 }, formattedValue: "1" },
          ],
        },
      ];
      const data = appData(generateAppHtml(certificateInput(sheets)));
      expect(data.cards.find((c) => c.outputId === "attainment"), label).toMatchObject({ primary: true });
    }
    // A non-total caption never becomes primary on its own (falls back to the card flag).
    const neutral = certificateInput([
      {
        name: "Commission",
        maxRow: 12,
        maxCol: 2,
        cells: [{ ref: "Commission!A10", row: 10, col: 1, cachedValue: { kind: "string", value: "Notes" }, formattedValue: "Notes" }],
      },
    ]);
    const data = appData(generateAppHtml(neutral));
    expect(data.cards.find((c) => c.outputId === "attainment")).toMatchObject({ primary: true }); // via highlightPrimary flag
    expect(data.cards.find((c) => c.outputId === "payout")).toMatchObject({ primary: false });
  });
});

// ---------------------------------------------------------------------------
// Back-compat: the change must not disturb unrelated telemetry fields.
// ---------------------------------------------------------------------------

describe("prefixed telemetry stays schema-valid", () => {
  it("parses against NexusCallTelemetry fields unchanged", () => {
    const t: NexusCallTelemetry = buildTelemetry({
      role: "single_shot",
      raw: { model: null, usage: null },
      latencyMs: 250,
      ttftMs: null,
      streamUsed: false,
      callIdPrefix: "n01-r0-single-shot",
    });
    expect(t.callId).toMatch(/^n01-r0-single-shot:/);
    expect(t.role).toBe("single_shot");
    expect(t.servedModel).toBeNull();
    expect(t.promptTokens).toBeNull();
  });
});
