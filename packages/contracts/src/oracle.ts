/**
 * Section 2 — `oracle-modal` HTTP contract (specs/02_CONTRACTS.md §2).
 */
import { z } from "zod";
import {
  CellRefSchema,
  CellValueSchema,
  FormulaAuditSchema,
  InputFieldSpecSchema,
  OutputFieldSpecSchema,
} from "./primitives.js";

/** SHA-256 hex digest (case-insensitive) of the raw .xlsx bytes. */
export const WorkbookHashSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{64}$/, "Expected SHA-256 hex (64 hex chars) of raw .xlsx bytes");
export type WorkbookHash = z.infer<typeof WorkbookHashSchema>;

export const OracleEngineSchema = z.enum(["pyuno", "soffice"]);
export type OracleEngine = z.infer<typeof OracleEngineSchema>;

/** Cell -> direct upstream cells. */
export const DependencyGraphSchema = z.record(CellRefSchema, z.array(CellRefSchema));
export type DependencyGraph = z.infer<typeof DependencyGraphSchema>;

/** Cell ref -> LibreOffice-evaluated value (formula cells only). */
export const CellValueMapSchema = z.record(CellRefSchema, CellValueSchema);
export type CellValueMap = z.infer<typeof CellValueMapSchema>;

// GET /health
export const OracleHealthResponseSchema = z.object({
  ok: z.boolean(),
  libreofficeVersion: z.string(),
  pyunoReady: z.boolean(),
});
export type OracleHealthResponse = z.infer<typeof OracleHealthResponseSchema>;

// POST /inspect (JSON variant; multipart/form-data with `file` is also accepted)
export const OracleInspectJsonRequestSchema = z.object({
  filename: z.string().min(1),
  workbookBase64: z.string().min(1),
});
export type OracleInspectJsonRequest = z.infer<typeof OracleInspectJsonRequestSchema>;

export const SheetCellPreviewSchema = z.object({
  ref: CellRefSchema,
  row: z.number().int().min(1), // 1-indexed
  col: z.number().int().min(1), // 1-indexed
  rawFormula: z.string().optional(),
  cachedValue: CellValueSchema,
  formattedValue: z.string(),
  numberFormat: z.string().optional(),
});
export type SheetCellPreview = z.infer<typeof SheetCellPreviewSchema>;

export const SheetPreviewSchema = z.object({
  name: z.string(),
  maxRow: z.number().int().nonnegative(),
  maxCol: z.number().int().nonnegative(),
  cells: z.array(SheetCellPreviewSchema),
});
export type SheetPreview = z.infer<typeof SheetPreviewSchema>;

export const InspectResponseSchema = z.object({
  workbookHash: WorkbookHashSchema,
  filename: z.string(),
  sheets: z.array(SheetPreviewSchema),
  dependencyGraph: DependencyGraphSchema,
  formulaAudit: FormulaAuditSchema,
  suggestedInputs: z.array(InputFieldSpecSchema),
  suggestedOutputs: z.array(OutputFieldSpecSchema),
  inspectLatencyMs: z.number().nonnegative(),
});
export type InspectResponse = z.infer<typeof InspectResponseSchema>;

// POST /evaluate-batch
export const TEST_CASE_CATEGORIES = ["normal", "boundary", "fuzz", "invalid"] as const;
export const TestCaseCategorySchema = z.enum(TEST_CASE_CATEGORIES);
export type TestCaseCategory = z.infer<typeof TestCaseCategorySchema>;

/** Exhaustive per-category counter (every category key is required). */
export const CasesByCategorySchema = z.record(TestCaseCategorySchema, z.number().int().nonnegative());
export type CasesByCategory = z.infer<typeof CasesByCategorySchema>;

export const OracleTestCaseSchema = z.object({
  caseId: z.string().min(1),
  category: TestCaseCategorySchema,
  inputs: z.record(z.string(), CellValueSchema), // keyed by InputFieldSpec.id
});
export type OracleTestCase = z.infer<typeof OracleTestCaseSchema>;

export const EvaluateBatchRequestSchema = z.object({
  workbookHash: WorkbookHashSchema,
  workbookBase64: z.string().optional(), // required on cache miss or cold start
  inputMapping: z.record(z.string(), CellRefSchema), // inputId -> CellRef
  outputRefs: z.record(z.string(), CellRefSchema), // outputId -> CellRef
  /**
   * Only formula cells from the upstream dependencyGraph closure
   * (no constants or table ranges; the UI expands ranges only for highlighting).
   */
  intermediateRefs: z.array(CellRefSchema).optional(),
  captureIntermediatesForCaseIds: z.array(z.string()).optional(), // e.g. ["baseline"] or ["live"]
  cases: z.array(OracleTestCaseSchema),
  enginePreference: OracleEngineSchema.optional(),
});
export type EvaluateBatchRequest = z.infer<typeof EvaluateBatchRequestSchema>;

export const EvaluateBatchResultItemSchema = z.object({
  caseId: z.string(),
  outputs: z.record(z.string(), CellValueSchema), // keyed by OutputFieldSpec.id
  error: z.string().optional(), // internal evaluation error if LibreOffice failed on this case
});
export type EvaluateBatchResultItem = z.infer<typeof EvaluateBatchResultItemSchema>;

export const EvaluateBatchResponseSchema = z.object({
  engineUsed: OracleEngineSchema,
  libreofficeVersion: z.string(), // exact version reported by container, e.g. "LibreOffice 24.2.7.2"
  fallbackReason: z.string().optional(),
  cacheHit: z.boolean(),
  totalLatencyMs: z.number().nonnegative(),
  perCaseAvgMs: z.number().nonnegative(),
  results: z.array(EvaluateBatchResultItemSchema),
  intermediatesByCaseId: z.record(z.string(), CellValueMapSchema).optional(),
});
export type EvaluateBatchResponse = z.infer<typeof EvaluateBatchResponseSchema>;
