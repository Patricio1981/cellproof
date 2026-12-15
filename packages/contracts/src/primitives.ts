/**
 * Section 1 — Shared primitives (specs/02_CONTRACTS.md §1).
 */
import { z } from "zod";

/** A sheet-qualified cell reference, e.g. `Quote!B18` or `'Price List'!C4`. */
export const CellRefSchema = z
  .templateLiteral([z.string().min(1), "!", z.string().min(1)])
  .describe("Sheet-qualified cell reference, e.g. \"Quote!B18\" or \"'Price List'!C4\".");
export type CellRef = z.infer<typeof CellRefSchema>;

export const EXCEL_ERROR_CODES = [
  "#DIV/0!",
  "#N/A",
  "#VALUE!",
  "#REF!",
  "#NAME?",
  "#NUM!",
  "#NULL!",
] as const;
export const ExcelErrorCodeSchema = z.enum(EXCEL_ERROR_CODES);
export type ExcelErrorCode = z.infer<typeof ExcelErrorCodeSchema>;

export const NumberCellValueSchema = z.object({
  kind: z.literal("number"),
  // JSON cannot carry NaN/±Infinity, so wire values are always finite.
  // The comparator still treats non-finite in-memory numbers as divergences.
  value: z.number(),
});
export const StringCellValueSchema = z.object({
  kind: z.literal("string"),
  value: z.string(),
});
export const BooleanCellValueSchema = z.object({
  kind: z.literal("boolean"),
  value: z.boolean(),
});
export const EmptyCellValueSchema = z.object({
  kind: z.literal("empty"),
});
export const ErrorCellValueSchema = z.object({
  kind: z.literal("error"),
  code: ExcelErrorCodeSchema,
});

export const CellValueSchema = z.discriminatedUnion("kind", [
  NumberCellValueSchema,
  StringCellValueSchema,
  BooleanCellValueSchema,
  EmptyCellValueSchema,
  ErrorCellValueSchema,
]);
export type CellValue = z.infer<typeof CellValueSchema>;
export type CellValueKind = CellValue["kind"];

/**
 * Runtime (in-memory) variant of `CellValue`: identical to {@link CellValueSchema}
 * except that numbers may be `NaN`, `Infinity` or `-Infinity`.
 *
 * JSON cannot carry non-finite numbers, so wire payloads MUST use
 * {@link CellValueSchema}. Sandbox outputs, however, are validated in memory
 * (`apps/engine`) and must NOT be rejected before {@link compareCellValues},
 * which is what reports them as `non_finite_number` divergences.
 */
export const RuntimeNumberCellValueSchema = z.object({
  kind: z.literal("number"),
  // `z.number()` rejects NaN/±Infinity in Zod 4; `z.custom` accepts any JS number.
  value: z.custom<number>((v) => typeof v === "number", "Expected number"),
});
export const RuntimeCellValueSchema = z.discriminatedUnion("kind", [
  RuntimeNumberCellValueSchema,
  StringCellValueSchema,
  BooleanCellValueSchema,
  EmptyCellValueSchema,
  ErrorCellValueSchema,
]);
export type RuntimeCellValue = z.infer<typeof RuntimeCellValueSchema>;

export const FormulaSupportTierSchema = z.enum([
  "whitelisted",
  "best_effort",
  "volatile",
  "blocked",
]);
export type FormulaSupportTier = z.infer<typeof FormulaSupportTierSchema>;

export const FormulaAuditSchema = z.object({
  whitelistedFunctions: z.array(z.string()),
  bestEffortFunctions: z.array(z.string()),
  volatileFunctions: z.array(z.string()),
  blockedFunctions: z.array(z.string()),
  hasMacros: z.boolean(),
  hasExternalLinks: z.boolean(),
  blockingReasons: z.array(z.string()),
  warnings: z.array(z.string()),
});
export type FormulaAudit = z.infer<typeof FormulaAuditSchema>;

export const InputValueTypeSchema = z.enum(["number", "string", "boolean", "enum"]);
export type InputValueType = z.infer<typeof InputValueTypeSchema>;

export const InputFieldSpecSchema = z.object({
  id: z.string().min(1),
  cellRef: CellRefSchema,
  label: z.string(),
  valueType: InputValueTypeSchema,
  defaultValue: CellValueSchema,
  min: z.number().optional(),
  max: z.number().optional(),
  enumOptions: z.array(z.string()).optional(),
  allowEmpty: z.boolean(),
  allowInvalid: z.boolean(),
});
export type InputFieldSpec = z.infer<typeof InputFieldSpecSchema>;

export const OutputValueTypeSchema = z.enum(["number", "string", "boolean", "mixed"]);
export type OutputValueType = z.infer<typeof OutputValueTypeSchema>;

export const OutputFieldSpecSchema = z.object({
  id: z.string().min(1),
  cellRef: CellRefSchema,
  label: z.string(),
  valueType: OutputValueTypeSchema,
  numberFormat: z.string().optional(),
  formula: z.string().optional(),
  dependencyRefs: z.array(CellRefSchema),
});
export type OutputFieldSpec = z.infer<typeof OutputFieldSpecSchema>;

export const ToleranceModeSchema = z.enum(["standard", "finance"]);
export type ToleranceMode = z.infer<typeof ToleranceModeSchema>;

export const ToleranceConfigSchema = z.object({
  mode: ToleranceModeSchema,
  absTol: z.number().nonnegative(), // standard: 1e-9, finance: 1e-6
  relTol: z.number().nonnegative(), // standard: 1e-9, finance: 1e-6
});
export type ToleranceConfig = z.infer<typeof ToleranceConfigSchema>;

export const STANDARD_TOLERANCE: Readonly<ToleranceConfig> = Object.freeze({
  mode: "standard",
  absTol: 1e-9,
  relTol: 1e-9,
});

export const FINANCE_TOLERANCE: Readonly<ToleranceConfig> = Object.freeze({
  mode: "finance",
  absTol: 1e-6,
  relTol: 1e-6,
});

export const TOLERANCE_PRESETS: Readonly<Record<ToleranceMode, Readonly<ToleranceConfig>>> =
  Object.freeze({
    standard: STANDARD_TOLERANCE,
    finance: FINANCE_TOLERANCE,
  });
