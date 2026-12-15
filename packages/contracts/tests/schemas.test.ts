import { describe, expect, it } from "vitest";
import {
  CalculateResultSchema,
  CandidateArtifactSchema,
  CellRefSchema,
  CellValueSchema,
  EvaluateBatchRequestSchema,
  EvaluateBatchResponseSchema,
  FormulaAuditSchema,
  InputFieldSpecSchema,
  InspectResponseSchema,
  InspectWorkbookRequestSchema,
  OracleHealthResponseSchema,
  OracleInspectJsonRequestSchema,
  OutputFieldSpecSchema,
  RuntimeCalculateResultSchema,
  RuntimeCellValueSchema,
  RunSseEventSchema,
  STANDARD_TOLERANCE,
  StartRunRequestSchema,
  StartRunResponseSchema,
  ToleranceConfigSchema,
  VerificationCertificateSchema,
  compareCellValues,
  VerifyLiveRequestSchema,
  VerifyLiveResponseSchema,
  type EvaluateBatchRequest,
  type EvaluateBatchResponse,
  type InspectResponse,
  type RunSseEvent,
  type VerifyLiveResponse,
} from "../src/index.js";
import {
  HASH,
  artifact,
  bool,
  empty,
  enumInputSpec,
  err,
  inputSpec,
  num,
  outputSpec,
  str,
  streamCall,
  summary,
  telemetryLog,
  verifiedCertificate,
} from "./fixtures.js";

describe("§1 primitives", () => {
  it("CellRef accepts sheet-qualified refs (incl. quoted sheet names)", () => {
    for (const ref of ["Quote!B18", "'Price List'!C4", "Sheet1!A1:B2"]) {
      expect(CellRefSchema.safeParse(ref).success).toBe(true);
    }
  });

  it("CellRef rejects unqualified or malformed refs", () => {
    for (const ref of ["B18", "!B18", "Quote!", "", 42]) {
      expect(CellRefSchema.safeParse(ref).success).toBe(false);
    }
  });

  it("CellValue accepts every kind", () => {
    for (const value of [num(1.5), str("x"), bool(true), empty(), err("#DIV/0!")]) {
      expect(CellValueSchema.parse(value)).toEqual(value);
    }
  });

  it("CellValue rejects malformed values", () => {
    const bad: unknown[] = [
      { kind: "number", value: "1" },
      { kind: "number", value: Number.NaN },
      { kind: "number", value: Number.POSITIVE_INFINITY },
      { kind: "string" },
      { kind: "boolean", value: 1 },
      { kind: "error", code: "#SPILL!" },
      { kind: "date", value: "2026-12-14" },
      null,
      0,
    ];
    for (const value of bad) {
      expect(CellValueSchema.safeParse(value).success).toBe(false);
    }
  });

  it("FormulaAudit requires every field", () => {
    const audit = {
      whitelistedFunctions: ["SUM", "ROUND"],
      bestEffortFunctions: ["VLOOKUP"],
      volatileFunctions: [],
      blockedFunctions: [],
      hasMacros: false,
      hasExternalLinks: false,
      blockingReasons: [],
      warnings: [],
    };
    expect(FormulaAuditSchema.safeParse(audit).success).toBe(true);
    const { warnings: _w, ...missing } = audit;
    expect(FormulaAuditSchema.safeParse(missing).success).toBe(false);
  });

  it("InputFieldSpec accepts number and enum inputs and rejects bad valueType", () => {
    expect(InputFieldSpecSchema.safeParse(inputSpec).success).toBe(true);
    expect(InputFieldSpecSchema.safeParse(enumInputSpec).success).toBe(true);
    expect(InputFieldSpecSchema.safeParse({ ...inputSpec, valueType: "date" }).success).toBe(false);
    expect(InputFieldSpecSchema.safeParse({ ...inputSpec, cellRef: "B3" }).success).toBe(false);
  });

  it("OutputFieldSpec accepts mixed outputs and requires dependencyRefs", () => {
    expect(OutputFieldSpecSchema.safeParse(outputSpec).success).toBe(true);
    expect(OutputFieldSpecSchema.safeParse({ ...outputSpec, valueType: "mixed" }).success).toBe(true);
    const { dependencyRefs: _d, ...missing } = outputSpec;
    expect(OutputFieldSpecSchema.safeParse(missing).success).toBe(false);
  });

  it("ToleranceConfig rejects unknown modes and negative tolerances", () => {
    expect(ToleranceConfigSchema.safeParse({ mode: "finance", absTol: 1e-6, relTol: 1e-6 }).success).toBe(true);
    expect(ToleranceConfigSchema.safeParse({ mode: "loose", absTol: 1, relTol: 1 }).success).toBe(false);
    expect(ToleranceConfigSchema.safeParse({ mode: "standard", absTol: -1, relTol: 0 }).success).toBe(false);
  });
});

describe("§2 oracle-modal HTTP contract", () => {
  it("OracleHealthResponse", () => {
    const health = { ok: true, libreofficeVersion: "LibreOffice 24.2.7.2", pyunoReady: true };
    expect(OracleHealthResponseSchema.parse(health)).toEqual(health);
    expect(OracleHealthResponseSchema.safeParse({ ok: true }).success).toBe(false);
  });

  it("OracleInspectJsonRequest", () => {
    expect(OracleInspectJsonRequestSchema.safeParse({ filename: "q.xlsx", workbookBase64: "UEsD" }).success).toBe(
      true,
    );
    expect(OracleInspectJsonRequestSchema.safeParse({ filename: "q.xlsx" }).success).toBe(false);
  });

  const inspect: InspectResponse = {
    workbookHash: HASH,
    filename: "b2b-print-quote-hero.xlsx",
    sheets: [
      {
        name: "Quote",
        maxRow: 18,
        maxCol: 2,
        cells: [
          {
            ref: "Quote!B18",
            row: 18,
            col: 2,
            rawFormula: "=ROUND(B16*(1+B17),2)",
            cachedValue: num(1234.56),
            formattedValue: "$1,234.56",
            numberFormat: "$#,##0.00",
          },
        ],
      },
    ],
    dependencyGraph: { "Quote!B18": ["Quote!B16", "Quote!B17"], "Quote!B16": [] },
    formulaAudit: {
      whitelistedFunctions: ["ROUND"],
      bestEffortFunctions: [],
      volatileFunctions: [],
      blockedFunctions: [],
      hasMacros: false,
      hasExternalLinks: false,
      blockingReasons: [],
      warnings: [],
    },
    suggestedInputs: [inputSpec],
    suggestedOutputs: [outputSpec],
    inspectLatencyMs: 812,
  };

  it("InspectResponse accepts a valid payload", () => {
    expect(InspectResponseSchema.parse(inspect)).toEqual(inspect);
  });

  it("InspectResponse validates SHA-256 workbookHash case-insensitively", () => {
    expect(InspectResponseSchema.safeParse({ ...inspect, workbookHash: "abc" }).success).toBe(false);
    expect(InspectResponseSchema.safeParse({ ...inspect, workbookHash: "A".repeat(64) }).success).toBe(true);
    expect(InspectResponseSchema.safeParse({ ...inspect, workbookHash: "aB".repeat(32) }).success).toBe(true);
    expect(InspectResponseSchema.safeParse({ ...inspect, workbookHash: "g".repeat(64) }).success).toBe(false);
    expect(InspectResponseSchema.safeParse({ ...inspect, workbookHash: "a".repeat(63) }).success).toBe(false);
  });

  it("InspectResponse rejects dependencyGraph keys that are not CellRefs", () => {
    expect(InspectResponseSchema.safeParse({ ...inspect, dependencyGraph: { B18: [] } }).success).toBe(false);
  });

  it("InspectResponse rejects 0-indexed rows", () => {
    const bad = structuredClone(inspect);
    bad.sheets[0]!.cells[0]!.row = 0;
    expect(InspectResponseSchema.safeParse(bad).success).toBe(false);
  });

  const batchRequest: EvaluateBatchRequest = {
    workbookHash: HASH,
    workbookBase64: "UEsDBBQ=",
    inputMapping: { quantity: "Quote!B3" },
    outputRefs: { total: "Quote!B18" },
    intermediateRefs: ["Quote!B16", "Quote!B17"],
    captureIntermediatesForCaseIds: ["baseline"],
    cases: [
      { caseId: "baseline", category: "normal", inputs: { quantity: num(500) } },
      { caseId: "c-empty", category: "boundary", inputs: { quantity: empty() } },
      { caseId: "c-invalid", category: "invalid", inputs: { quantity: str("abc") } },
    ],
    enginePreference: "pyuno",
  };

  it("EvaluateBatchRequest accepts a full request and a minimal one", () => {
    expect(EvaluateBatchRequestSchema.parse(batchRequest)).toEqual(batchRequest);
    const {
      workbookBase64: _b,
      intermediateRefs: _i,
      captureIntermediatesForCaseIds: _c,
      enginePreference: _e,
      ...minimal
    } = batchRequest;
    expect(EvaluateBatchRequestSchema.safeParse(minimal).success).toBe(true);
  });

  it("EvaluateBatchRequest rejects unknown categories and engines", () => {
    const badCategory = structuredClone(batchRequest) as unknown as { cases: Array<{ category: string }> };
    badCategory.cases[0]!.category = "random";
    expect(EvaluateBatchRequestSchema.safeParse(badCategory).success).toBe(false);
    expect(EvaluateBatchRequestSchema.safeParse({ ...batchRequest, enginePreference: "excel" }).success).toBe(false);
  });

  const batchResponse: EvaluateBatchResponse = {
    engineUsed: "soffice",
    libreofficeVersion: "LibreOffice 24.2.7.2",
    fallbackReason: "UNO socket timeout",
    cacheHit: false,
    totalLatencyMs: 2400,
    perCaseAvgMs: 25,
    results: [
      { caseId: "baseline", outputs: { total: num(1234.56) } },
      { caseId: "c-empty", outputs: { total: err("#VALUE!") } },
      { caseId: "c-crash", outputs: {}, error: "LibreOffice crashed" },
    ],
    intermediatesByCaseId: { baseline: { "Quote!B16": num(1100), "Quote!B17": num(0.1223) } },
  };

  it("EvaluateBatchResponse accepts intermediatesByCaseId keyed by CellRef", () => {
    expect(EvaluateBatchResponseSchema.parse(batchResponse)).toEqual(batchResponse);
  });

  it("EvaluateBatchResponse rejects intermediates keyed by non-CellRefs", () => {
    expect(
      EvaluateBatchResponseSchema.safeParse({ ...batchResponse, intermediatesByCaseId: { baseline: { B16: num(1) } } })
        .success,
    ).toBe(false);
  });
});

describe("§3 candidate artifact & certificate", () => {
  it("CalculateResult", () => {
    const result = {
      outputs: { total: num(1234.56) },
      trace: {
        total: [
          { cellRef: "Quote!B16", label: "Subtotal", value: num(1100), dependsOn: [] },
          {
            cellRef: "Quote!B18",
            label: "Total",
            formula: "=ROUND(B16*(1+B17),2)",
            value: num(1234.56),
            dependsOn: ["Quote!B16", "Quote!B17"],
          },
        ],
      },
    };
    expect(CalculateResultSchema.parse(result)).toEqual(result);
    expect(CalculateResultSchema.safeParse({ outputs: {} }).success).toBe(false);
  });

  it("CandidateArtifact accepts all strategies and rejects unknown ones", () => {
    for (const strategy of ["cell_faithful", "semantic_clean", "excel_defensive"] as const) {
      expect(CandidateArtifactSchema.safeParse({ ...artifact, strategy }).success).toBe(true);
    }
    expect(CandidateArtifactSchema.safeParse({ ...artifact, strategy: "single_shot_baseline" }).success).toBe(false);
  });

  it("GeneratedUiConfig rejects unknown display styles", () => {
    const bad = structuredClone(artifact) as unknown as {
      uiConfig: { formatting: Record<string, { displayStyle: string }> };
    };
    bad.uiConfig.formatting["total"]!.displayStyle = "emoji";
    expect(CandidateArtifactSchema.safeParse(bad).success).toBe(false);
  });

  it("VerificationCertificate accepts a consistent verified certificate", () => {
    expect(VerificationCertificateSchema.parse(verifiedCertificate)).toEqual(verifiedCertificate);
  });

  it("VerificationCertificate accepts an honest unverified certificate", () => {
    const cert = {
      ...verifiedCertificate,
      status: "unverified" as const,
      divergencesCount: 2,
      trainDivergences: 0,
      heldOutDivergences: 2,
      honestStatement: "No verified implementation found: best candidate had 2 held-out divergences across 96 executed cases.",
    };
    expect(VerificationCertificateSchema.safeParse(cert).success).toBe(true);
  });

  it("VerificationCertificate rejects 'verified' with held-out divergences", () => {
    const cert = { ...verifiedCertificate, divergencesCount: 1, heldOutDivergences: 1 };
    expect(VerificationCertificateSchema.safeParse(cert).success).toBe(false);
  });

  it("VerificationCertificate rejects 'verified' without held-out cases", () => {
    const cert = {
      ...verifiedCertificate,
      casesExecuted: 68,
      heldOutCases: 0,
      casesByCategory: { normal: 40, boundary: 24, fuzz: 4, invalid: 0 },
    };
    expect(VerificationCertificateSchema.safeParse(cert).success).toBe(false);
  });

  it("VerificationCertificate rejects inconsistent counts", () => {
    expect(VerificationCertificateSchema.safeParse({ ...verifiedCertificate, trainCases: 60 }).success).toBe(false);
    expect(
      VerificationCertificateSchema.safeParse({
        ...verifiedCertificate,
        casesByCategory: { normal: 1, boundary: 1, fuzz: 1, invalid: 1 },
      }).success,
    ).toBe(false);
    expect(
      VerificationCertificateSchema.safeParse({
        ...verifiedCertificate,
        status: "unverified",
        divergencesCount: 3,
        trainDivergences: 1,
        heldOutDivergences: 1,
      }).success,
    ).toBe(false);
  });

  it("VerificationCertificate requires every casesByCategory key and an ISO timestamp", () => {
    expect(
      VerificationCertificateSchema.safeParse({
        ...verifiedCertificate,
        casesByCategory: { normal: 96 },
      }).success,
    ).toBe(false);
    expect(VerificationCertificateSchema.safeParse({ ...verifiedCertificate, generatedAt: "today" }).success).toBe(
      false,
    );
  });

  it("accepts UTC, numeric-offset and local ISO-8601 timestamps", () => {
    for (const generatedAt of [
      "2026-12-14T18:00:00Z",
      "2026-12-14T18:00:00+00:00",
      "2026-12-14T18:00:00",
      "2026-12-14T18:00:00.000-03:00",
    ]) {
      expect(VerificationCertificateSchema.safeParse({ ...verifiedCertificate, generatedAt }).success).toBe(true);
    }
  });

  it("VerificationCertificate requires an integer seed", () => {
    expect(VerificationCertificateSchema.safeParse({ ...verifiedCertificate, seed: 1.5 }).success).toBe(false);
    const { seed: _s, ...missing } = verifiedCertificate;
    expect(VerificationCertificateSchema.safeParse(missing).success).toBe(false);
  });
});

describe("§3 runtime (in-memory) values", () => {
  it("CellValueSchema still rejects non-finite numbers (wire-safe)", () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(CellValueSchema.safeParse({ kind: "number", value }).success).toBe(false);
    }
  });

  it("RuntimeCellValueSchema accepts NaN, Infinity and -Infinity", () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(RuntimeCellValueSchema.parse({ kind: "number", value })).toEqual({ kind: "number", value });
    }
    // Other kinds keep their wire behavior.
    expect(RuntimeCellValueSchema.safeParse({ kind: "number", value: "1" }).success).toBe(false);
    expect(RuntimeCellValueSchema.safeParse({ kind: "string", value: "x" }).success).toBe(true);
  });

  it("RuntimeCalculateResultSchema accepts non-finite outputs and feeds them to compareCellValues", () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const result = RuntimeCalculateResultSchema.parse({
        outputs: { total: { kind: "number", value } },
        trace: {
          total: [
            { cellRef: "Quote!B18", label: "Total", value: { kind: "number", value }, dependsOn: [] },
          ],
        },
      });
      const comparison = compareCellValues(
        { kind: "number", value: 1 },
        result.outputs["total"]!,
        STANDARD_TOLERANCE,
      );
      expect(comparison).toEqual({ match: false, reason: "non_finite_number" });
    }
  });

  it("RuntimeCalculateResultSchema still rejects malformed shapes", () => {
    expect(RuntimeCalculateResultSchema.safeParse({ outputs: {} }).success).toBe(false);
    expect(
      RuntimeCalculateResultSchema.safeParse({ outputs: { total: { kind: "number", value: "1" } }, trace: {} })
        .success,
    ).toBe(false);
  });
});

describe("§4 engine REST", () => {
  it("InspectWorkbookRequest", () => {
    expect(InspectWorkbookRequestSchema.safeParse({ demoWorkbookId: "print-quote" }).success).toBe(true);
    expect(InspectWorkbookRequestSchema.safeParse({}).success).toBe(false);
  });

  it("StartRunRequest / StartRunResponse", () => {
    const req = {
      workbookHash: HASH,
      inputs: [inputSpec, enumInputSpec],
      outputs: [outputSpec],
      tolerance: { mode: "finance", absTol: 1e-6, relTol: 1e-6 },
      raceVsSingleShot: true,
    };
    expect(StartRunRequestSchema.parse(req)).toEqual(req);
    expect(StartRunRequestSchema.safeParse({ ...req, raceVsSingleShot: undefined }).success).toBe(false);
    expect(StartRunResponseSchema.safeParse({ runId: "r1", streamUrl: "/api/runs/r1/events" }).success).toBe(true);
  });

  it("VerifyLiveRequest / VerifyLiveResponse", () => {
    expect(VerifyLiveRequestSchema.safeParse({ inputs: { quantity: num(10) } }).success).toBe(true);
    const res: VerifyLiveResponse = {
      candidateOutputs: { total: num(-2) },
      candidateTrace: {},
      oracleOutputs: { total: num(-3) },
      oracleIntermediates: { "Quote!B16": num(-2.5) },
      oracleVersion: "LibreOffice Calc 24.2.7.2",
      oracleEngineUsed: "pyuno",
      oracleLatencyMs: 140,
      allMatch: false,
      diffs: [{ outputId: "total", expected: num(-3), actual: num(-2) }],
    };
    expect(VerifyLiveResponseSchema.parse(res)).toEqual(res);
    const { oracleIntermediates: _oi, ...missing } = res;
    expect(VerifyLiveResponseSchema.safeParse(missing).success).toBe(false);
  });
});

describe("§4 SSE events (RunSseEvent)", () => {
  const events: RunSseEvent[] = [
    {
      type: "run_started",
      runId: "run-1",
      workbookHash: HASH,
      raceVsSingleShot: true,
      isRecordedReplay: false,
      seed: 20261214,
      startedAt: "2026-12-14T18:00:00Z",
    },
    {
      type: "oracle_cases_generated",
      totalCases: 96,
      trainCases: 68,
      heldOutCases: 28,
      casesByCategory: { normal: 40, boundary: 24, fuzz: 20, invalid: 12 },
      oracleVersion: "LibreOffice Calc 24.2.7.2",
      oracleEngineUsed: "pyuno",
      oracleLatencyMs: 2300,
      baselineIntermediates: { "Quote!B16": num(1100) },
    },
    { type: "nexus_telemetry", call: streamCall, cumulative: summary },
    {
      type: "node_spawned",
      nodeId: "n0",
      parentNodeId: null,
      round: 0,
      track: "tournament",
      strategy: "cell_faithful",
    },
    {
      type: "node_spawned",
      nodeId: "ss",
      parentNodeId: null,
      round: 0,
      track: "single_shot",
      strategy: "single_shot_baseline",
    },
    {
      type: "node_evaluated",
      nodeId: "n0",
      track: "tournament",
      passedCases: 94,
      totalCases: 96,
      trainPassedCases: 66,
      trainTotalCases: 68,
      heldOutPassedCases: 28,
      heldOutTotalCases: 28,
      divergencesCount: 2,
      runtimeErrorsCount: 0,
      sandboxLatencyMs: 35,
      headlineCounterexample: "ROUND(-2.5,0) · LibreOffice -3 · candidate -2",
      sampleDivergences: [
        {
          caseId: "t-17",
          category: "boundary",
          inputs: { quantity: num(-2.5) },
          outputId: "total",
          expectedExcel: num(-3),
          actualCandidate: num(-2),
        },
      ],
      status: "failed",
    },
    { type: "node_pruned", nodeId: "n5", reason: "ROUND(-2.5,0) · LibreOffice -3 · candidate -2" },
    {
      type: "run_completed",
      runId: "run-1",
      status: "verified",
      winningNodeId: "n0-r1",
      bestCandidateNodeId: "n0-r1",
      artifact,
      certificate: verifiedCertificate,
      singleShotResult: {
        nodeId: "ss",
        passedCases: 80,
        totalCases: 96,
        divergencesCount: 16,
        latencyMs: 9000,
        servedModel: null,
      },
      telemetry: telemetryLog,
    },
    { type: "run_error", runId: "run-1", message: "Oracle unavailable", recoverable: true },
  ];

  for (const event of events) {
    it(`accepts ${event.type}${event.type === "node_spawned" ? ` (${event.track})` : ""}`, () => {
      expect(RunSseEventSchema.parse(event)).toEqual(event);
    });
  }

  it("accepts every node_evaluated status, including terminal overfit_held_out", () => {
    const base = events.find((e) => e.type === "node_evaluated")!;
    for (const status of ["verified", "failed", "overfit_held_out", "sandbox_error"] as const) {
      expect(RunSseEventSchema.safeParse({ ...base, status }).success).toBe(true);
    }
    expect(RunSseEventSchema.safeParse({ ...base, status: "pruned" }).success).toBe(false);
  });

  it("accepts an unverified run_completed with null artifact and no single-shot", () => {
    const completed = events.find((e) => e.type === "run_completed")!;
    const { singleShotResult: _s, ...rest } = completed;
    const unverified = {
      ...rest,
      status: "unverified",
      winningNodeId: null,
      bestCandidateNodeId: null,
      artifact: null,
      certificate: {
        ...verifiedCertificate,
        status: "unverified",
        divergencesCount: 2,
        heldOutDivergences: 2,
      },
    };
    expect(RunSseEventSchema.safeParse(unverified).success).toBe(true);
  });

  it("rejects unknown event types", () => {
    expect(RunSseEventSchema.safeParse({ type: "node_exploded", nodeId: "x" }).success).toBe(false);
  });

  it("requires isRecordedReplay and seed on run_started", () => {
    const { isRecordedReplay: _r, ...noReplay } = events[0] as Extract<RunSseEvent, { type: "run_started" }>;
    expect(RunSseEventSchema.safeParse(noReplay).success).toBe(false);
    expect(RunSseEventSchema.safeParse({ ...events[0], seed: "42" }).success).toBe(false);
  });

  it("rejects rounds outside 0..2", () => {
    expect(RunSseEventSchema.safeParse({ ...events[3], round: 3 }).success).toBe(false);
  });

  it("requires baselineIntermediates keyed by CellRef on oracle_cases_generated", () => {
    expect(RunSseEventSchema.safeParse({ ...events[1], baselineIntermediates: { B16: num(1) } }).success).toBe(false);
    const { baselineIntermediates: _b, ...missing } = events[1] as Extract<
      RunSseEvent,
      { type: "oracle_cases_generated" }
    >;
    expect(RunSseEventSchema.safeParse(missing).success).toBe(false);
  });

  it("rejects nexus_telemetry with invalid call telemetry", () => {
    expect(
      RunSseEventSchema.safeParse({ ...events[2], call: { ...streamCall, requestedModel: "other" } }).success,
    ).toBe(false);
  });

  it("round-trips through JSON serialization (SSE data payload)", () => {
    for (const event of events) {
      expect(RunSseEventSchema.parse(JSON.parse(JSON.stringify(event)))).toEqual(event);
    }
  });
});
