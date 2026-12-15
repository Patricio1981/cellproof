/**
 * Section 3 — Candidate artifact, sandbox and verification certificate
 * (specs/02_CONTRACTS.md §3).
 */
import { z } from "zod";
import {
  CellRefSchema,
  CellValueSchema,
  InputValueTypeSchema,
  RuntimeCellValueSchema,
  ToleranceConfigSchema,
} from "./primitives.js";
import type { CellValue, RuntimeCellValue } from "./primitives.js";
import { CasesByCategorySchema, WorkbookHashSchema } from "./oracle.js";

export const TraceNodeSchema = z.object({
  cellRef: CellRefSchema,
  label: z.string(),
  formula: z.string().optional(),
  value: CellValueSchema,
  dependsOn: z.array(CellRefSchema),
});
export type TraceNode = z.infer<typeof TraceNodeSchema>;

/** Keyed by OutputFieldSpec.id -> ordered chain. Secondary debug data only. */
export const TraceMapSchema = z.record(z.string(), z.array(TraceNodeSchema));
export type TraceMap = z.infer<typeof TraceMapSchema>;

export const CalculateResultSchema = z.object({
  outputs: z.record(z.string(), CellValueSchema),
  trace: TraceMapSchema,
});
export type CalculateResult = z.infer<typeof CalculateResultSchema>;

/** Required signature of the `calculate` export in every candidate's `codeTs`. */
export type CandidateCalculateFn = (inputs: Record<string, CellValue>) => CalculateResult;

/**
 * In-memory variant of {@link CalculateResultSchema} for sandbox validation.
 * Outputs and trace values may be non-finite (`NaN`/`±Infinity`) so they can be
 * fed straight into `compareCellValues` instead of failing validation first.
 * Never use this schema on the wire — see {@link CalculateResultSchema}.
 */
export const RuntimeTraceNodeSchema = z.object({
  cellRef: CellRefSchema,
  label: z.string(),
  formula: z.string().optional(),
  value: RuntimeCellValueSchema,
  dependsOn: z.array(CellRefSchema),
});
export type RuntimeTraceNode = z.infer<typeof RuntimeTraceNodeSchema>;

export const RuntimeTraceMapSchema = z.record(z.string(), z.array(RuntimeTraceNodeSchema));
export type RuntimeTraceMap = z.infer<typeof RuntimeTraceMapSchema>;

export const RuntimeCalculateResultSchema = z.object({
  outputs: z.record(z.string(), RuntimeCellValueSchema),
  trace: RuntimeTraceMapSchema,
});
export type RuntimeCalculateResult = z.infer<typeof RuntimeCalculateResultSchema>;

/** Runtime signature of a candidate's `calculate` export (non-finite values allowed). */
export type RuntimeCandidateCalculateFn = (
  inputs: Record<string, RuntimeCellValue>,
) => RuntimeCalculateResult;

export const CandidateStrategySchema = z.enum(["cell_faithful", "semantic_clean", "excel_defensive"]);
export type CandidateStrategy = z.infer<typeof CandidateStrategySchema>;

export const DisplayStyleSchema = z.enum(["currency", "percent", "integer", "decimal", "text", "boolean"]);
export type DisplayStyle = z.infer<typeof DisplayStyleSchema>;

export const GeneratedUiConfigSchema = z.object({
  title: z.string(),
  description: z.string(),
  inputGroups: z.array(
    z.object({
      groupName: z.string(),
      fieldIds: z.array(z.string()),
    }),
  ),
  outputCards: z.array(
    z.object({
      outputId: z.string(),
      cellRef: CellRefSchema,
      label: z.string(),
      highlightPrimary: z.boolean().optional(),
    }),
  ),
  formatting: z.record(
    z.string(),
    z.object({
      displayStyle: DisplayStyleSchema,
      currencySymbol: z.string().optional(),
      decimals: z.number().int().nonnegative().optional(),
    }),
  ),
});
export type GeneratedUiConfig = z.infer<typeof GeneratedUiConfigSchema>;

export const CandidateArtifactSchema = z.object({
  codeTs: z.string(),
  uiConfig: GeneratedUiConfigSchema,
  strategy: CandidateStrategySchema,
});
export type CandidateArtifact = z.infer<typeof CandidateArtifactSchema>;

export const VerificationStatusSchema = z.enum(["verified", "unverified"]);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

export const VerificationCertificateSchema = z.object({
  status: VerificationStatusSchema,
  workbookHash: WorkbookHashSchema,
  oracleVersion: z.string(), // e.g. "LibreOffice Calc 24.2.7.2"
  seed: z.number().int(), // deterministic 70/30 train/held-out split seed
  casesExecuted: z.number().int().nonnegative(),
  trainCases: z.number().int().nonnegative(),
  heldOutCases: z.number().int().nonnegative(), // unseen cases never exposed to repair prompts
  casesByCategory: CasesByCategorySchema,
  divergencesCount: z.number().int().nonnegative(),
  trainDivergences: z.number().int().nonnegative(),
  heldOutDivergences: z.number().int().nonnegative(),
  tolerance: ToleranceConfigSchema,
  testedDomainSummary: z.array(
    z.object({
      inputId: z.string(),
      cellRef: CellRefSchema,
      valueType: InputValueTypeSchema,
      testedRangeOrValues: z.string(),
    }),
  ),
  outOfScopeWarnings: z.array(z.string()),
  generatedAt: z.iso.datetime({ offset: true, local: true }), // ISO-8601 (UTC, offset or local)
  honestStatement: z.string(),
})
  .superRefine((cert, ctx) => {
    // Honesty invariants: the certificate must be internally consistent.
    if (cert.trainCases + cert.heldOutCases !== cert.casesExecuted) {
      ctx.addIssue({
        code: "custom",
        path: ["casesExecuted"],
        message: "casesExecuted must equal trainCases + heldOutCases",
      });
    }
    const categoryTotal = Object.values(cert.casesByCategory).reduce((sum, n) => sum + n, 0);
    if (categoryTotal !== cert.casesExecuted) {
      ctx.addIssue({
        code: "custom",
        path: ["casesByCategory"],
        message: "casesByCategory must sum to casesExecuted",
      });
    }
    if (cert.trainDivergences + cert.heldOutDivergences !== cert.divergencesCount) {
      ctx.addIssue({
        code: "custom",
        path: ["divergencesCount"],
        message: "divergencesCount must equal trainDivergences + heldOutDivergences",
      });
    }
    if (cert.status === "verified") {
      if (cert.divergencesCount !== 0) {
        ctx.addIssue({
          code: "custom",
          path: ["status"],
          message: "verified requires 0 divergences on both train and held-out",
        });
      }
      if (cert.trainCases === 0 || cert.heldOutCases === 0) {
        ctx.addIssue({
          code: "custom",
          path: ["status"],
          message: "verified requires at least one train case and one held-out case",
        });
      }
    }
  });
export type VerificationCertificate = z.infer<typeof VerificationCertificateSchema>;
