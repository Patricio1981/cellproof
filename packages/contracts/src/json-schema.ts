/**
 * Builds the JSON Schema artifact (`schemas/contracts.schema.json`) from the Zod schemas.
 * Output is deterministic: definitions are emitted in a fixed order with `$ref` links.
 */
import { z } from "zod";
import * as primitives from "./primitives.js";
import * as oracle from "./oracle.js";
import * as candidate from "./candidate.js";
import * as telemetry from "./telemetry.js";
import * as engine from "./engine.js";

export const CONTRACTS_JSON_SCHEMA_ID = "https://cellproof.dev/schemas/contracts.schema.json";

/** Named contract schemas exported as `$defs` (order is stable). */
export const CONTRACT_SCHEMAS = {
  // §1 Shared primitives
  CellRef: primitives.CellRefSchema,
  ExcelErrorCode: primitives.ExcelErrorCodeSchema,
  CellValue: primitives.CellValueSchema,
  FormulaSupportTier: primitives.FormulaSupportTierSchema,
  FormulaAudit: primitives.FormulaAuditSchema,
  InputValueType: primitives.InputValueTypeSchema,
  InputFieldSpec: primitives.InputFieldSpecSchema,
  OutputFieldSpec: primitives.OutputFieldSpecSchema,
  ToleranceConfig: primitives.ToleranceConfigSchema,
  // §2 oracle-modal
  WorkbookHash: oracle.WorkbookHashSchema,
  OracleEngine: oracle.OracleEngineSchema,
  DependencyGraph: oracle.DependencyGraphSchema,
  CellValueMap: oracle.CellValueMapSchema,
  OracleHealthResponse: oracle.OracleHealthResponseSchema,
  OracleInspectJsonRequest: oracle.OracleInspectJsonRequestSchema,
  SheetCellPreview: oracle.SheetCellPreviewSchema,
  SheetPreview: oracle.SheetPreviewSchema,
  InspectResponse: oracle.InspectResponseSchema,
  TestCaseCategory: oracle.TestCaseCategorySchema,
  CasesByCategory: oracle.CasesByCategorySchema,
  OracleTestCase: oracle.OracleTestCaseSchema,
  EvaluateBatchRequest: oracle.EvaluateBatchRequestSchema,
  EvaluateBatchResultItem: oracle.EvaluateBatchResultItemSchema,
  EvaluateBatchResponse: oracle.EvaluateBatchResponseSchema,
  // §3 Candidate artifact & certificate
  TraceNode: candidate.TraceNodeSchema,
  TraceMap: candidate.TraceMapSchema,
  CalculateResult: candidate.CalculateResultSchema,
  CandidateStrategy: candidate.CandidateStrategySchema,
  GeneratedUiConfig: candidate.GeneratedUiConfigSchema,
  CandidateArtifact: candidate.CandidateArtifactSchema,
  VerificationStatus: candidate.VerificationStatusSchema,
  VerificationCertificate: candidate.VerificationCertificateSchema,
  // §5 Telemetry (before §4 because SSE events reference it)
  NexusCallRole: telemetry.NexusCallRoleSchema,
  NexusCallTelemetry: telemetry.NexusCallTelemetrySchema,
  RunTelemetrySummary: telemetry.RunTelemetrySummarySchema,
  RunTelemetryLog: telemetry.RunTelemetryLogSchema,
  BenchmarkWorkbookResult: telemetry.BenchmarkWorkbookResultSchema,
  BenchmarkReport: telemetry.BenchmarkReportSchema,
  // §4 nexus-swarm-engine REST + SSE
  InspectWorkbookRequest: engine.InspectWorkbookRequestSchema,
  StartRunRequest: engine.StartRunRequestSchema,
  StartRunResponse: engine.StartRunResponseSchema,
  VerifyLiveRequest: engine.VerifyLiveRequestSchema,
  OutputDiff: engine.OutputDiffSchema,
  VerifyLiveResponse: engine.VerifyLiveResponseSchema,
  DivergenceExample: engine.DivergenceExampleSchema,
  NodeEvaluationStatus: engine.NodeEvaluationStatusSchema,
  SingleShotResult: engine.SingleShotResultSchema,
  RunStartedEvent: engine.RunStartedEventSchema,
  OracleCasesGeneratedEvent: engine.OracleCasesGeneratedEventSchema,
  NexusTelemetryEvent: engine.NexusTelemetryEventSchema,
  NodeSpawnedEvent: engine.NodeSpawnedEventSchema,
  NodeEvaluatedEvent: engine.NodeEvaluatedEventSchema,
  NodePrunedEvent: engine.NodePrunedEventSchema,
  RunCompletedEvent: engine.RunCompletedEventSchema,
  RunErrorEvent: engine.RunErrorEventSchema,
  RunSseEvent: engine.RunSseEventSchema,
} as const satisfies Record<string, z.ZodType>;

export type ContractSchemaName = keyof typeof CONTRACT_SCHEMAS;

export interface ContractsJsonSchemaDocument {
  $schema: "https://json-schema.org/draft/2020-12/schema";
  $id: string;
  title: string;
  description: string;
  $defs: Record<string, Record<string, unknown>>;
}

export function buildContractsJsonSchema(): ContractsJsonSchemaDocument {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(CONTRACT_SCHEMAS)) {
    registry.add(schema, { id });
  }

  const { schemas } = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    uri: (id) => `#/$defs/${id}`,
    unrepresentable: "throw",
  });

  const $defs: Record<string, Record<string, unknown>> = {};
  for (const id of Object.keys(CONTRACT_SCHEMAS)) {
    const def = schemas[id];
    if (!def) throw new Error(`Missing JSON Schema definition for ${id}`);
    const { $schema: _schema, $id: _id, ...rest } = def as Record<string, unknown>;
    $defs[id] = rest;
  }

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: CONTRACTS_JSON_SCHEMA_ID,
    title: "CellProof frozen contracts",
    description:
      "Generated from @cellproof/contracts Zod schemas (specs/02_CONTRACTS.md). Do not edit by hand; run `pnpm contracts:schema`.",
    $defs,
  };
}

/** Canonical serialized form written to disk (2-space indent + trailing newline). */
export function serializeContractsJsonSchema(): string {
  return `${JSON.stringify(buildContractsJsonSchema(), null, 2)}\n`;
}
