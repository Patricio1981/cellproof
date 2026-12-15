/**
 * Honest `VerificationCertificate` builder.
 *
 * Sacred rule: `"verified"` ONLY with 0 divergences on BOTH train AND held-out (and at least
 * one case in each split, no oracle-unsupported outputs); otherwise `"unverified"` with
 * "No verified implementation found" in the statement.
 */
import {
  VerificationCertificateSchema,
  type FormulaAudit,
  type InputFieldSpec,
  type ToleranceConfig,
  type VerificationCertificate,
} from "@cellproof/contracts";
import { countByCategory, testedDomainSummary } from "./case-generator.js";
import type { CandidateEvaluation, SuiteCase } from "./evaluator.js";

export interface CertificateInput {
  workbookHash: string;
  oracleVersion: string;
  seed: number;
  suite: SuiteCase[];
  /** Evaluation of the winning / best candidate (null when no candidate produced code). */
  evaluation: CandidateEvaluation | null;
  tolerance: ToleranceConfig;
  inputs: InputFieldSpec[];
  formulaAudit?: FormulaAudit | null;
  /** Extra out-of-scope notes (baseline #NAME? guard, dropped oracle cases, …). */
  warnings: string[];
  unsupportedOutputIds: string[];
  generatedAt?: Date;
}

export function outOfScopeFromAudit(audit: FormulaAudit | null | undefined): string[] {
  if (!audit) return [];
  const out: string[] = [];
  if (audit.volatileFunctions.length > 0) {
    out.push(`Volatile functions frozen at the LibreOffice evaluation snapshot: ${audit.volatileFunctions.join(", ")}.`);
  }
  if (audit.bestEffortFunctions.length > 0) {
    out.push(`Best-effort functions (outside the whitelist; verified only on the executed cases): ${audit.bestEffortFunctions.join(", ")}.`);
  }
  for (const w of audit.warnings) out.push(w);
  return out;
}

export function buildCertificate(input: CertificateInput): VerificationCertificate {
  const trainCases = input.suite.filter((c) => c.split === "train").length;
  const heldOutCases = input.suite.length - trainCases;
  const ev = input.evaluation;
  const trainDivergences = ev ? ev.trainDivergencesCount : trainCases;
  const heldOutDivergences = ev ? ev.heldOutDivergencesCount : heldOutCases;
  const divergencesCount = trainDivergences + heldOutDivergences;
  const runtimeErrors = ev ? ev.runtimeErrorsCount : input.suite.length;

  const reasons: string[] = [];
  if (!ev) reasons.push("no candidate produced runnable code");
  if (input.unsupportedOutputIds.length > 0) {
    reasons.push(`outputs unsupported by the oracle (#NAME? at baseline): ${input.unsupportedOutputIds.join(", ")}`);
  }
  if (trainCases === 0 || heldOutCases === 0) reasons.push("the suite needs at least one train and one held-out case");

  const verified = ev !== null && divergencesCount === 0 && runtimeErrors === 0 && reasons.length === 0;
  const total = input.suite.length;
  const honestStatement = verified
    ? `Zero divergences across ${trainCases} train and ${heldOutCases} unseen held-out cases (seed ${input.seed}), matching ${input.oracleVersion} within the declared input domain.`
    : `No verified implementation found: best candidate had ${trainDivergences} train and ${heldOutDivergences} held-out divergences across ${total} executed cases${reasons.length > 0 ? ` (${reasons.join("; ")})` : ""}.`;

  const warnings = [...new Set([...input.warnings, ...outOfScopeFromAudit(input.formulaAudit)])];

  return VerificationCertificateSchema.parse({
    status: verified ? "verified" : "unverified",
    workbookHash: input.workbookHash,
    oracleVersion: input.oracleVersion,
    seed: input.seed,
    casesExecuted: total,
    trainCases,
    heldOutCases,
    casesByCategory: countByCategory(input.suite),
    divergencesCount,
    trainDivergences,
    heldOutDivergences,
    tolerance: input.tolerance,
    testedDomainSummary: testedDomainSummary(input.inputs, input.suite),
    outOfScopeWarnings: warnings,
    generatedAt: (input.generatedAt ?? new Date()).toISOString(),
    honestStatement,
  });
}
