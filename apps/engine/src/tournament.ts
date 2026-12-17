/**
 * Speculative tournament (specs/03_MODULES_SPEC.md §2.4).
 *
 * Round 0: 6 concurrent Nexus Auto candidates (2× cell_faithful, 2× semantic_clean,
 * 2× excel_defensive) → sandbox → early win if 0 train AND 0 held-out divergences and 0 runtime
 * errors → otherwise prune to Top-2 ranked on TRAIN ONLY → Rounds 1 & 2 repair with ≤ 8 TRAIN
 * counterexamples. `overfit_held_out` (0 train, > 0 held-out) is terminal and never re-selected.
 */
import { performance } from "node:perf_hooks";
import {
  type CandidateArtifact,
  type CandidateStrategy,
  type CellRef,
  type CellValue,
  type DivergenceExample,
  type InputFieldSpec,
  type InspectResponse,
  type NexusCallRole,
  type NexusCallTelemetry,
  type OracleTestCase,
  type OutputFieldSpec,
  type RunSseEvent,
  type RunTelemetryLog,
  type RunTelemetrySummary,
  type SingleShotResult,
  type ToleranceConfig,
  type VerificationCertificate,
} from "@cellproof/contracts";
import {
  BASELINE_CASE_ID,
  MAX_FUZZ_CASES,
  applyBaselineNameGuard,
  countByCategory,
  generateDeterministicCases,
  generateDeterministicFuzzCases,
  parseFuzzCases,
  splitCases,
} from "./case-generator.js";
import { buildCertificate } from "./certificate.js";
import {
  evaluateCandidate,
  headlineCounterexample,
  sampleTrainDivergences,
  type CandidateEvaluation,
  type SuiteCase,
} from "./evaluator.js";
import type { ChatMessage, LlmClient } from "./nexus-client.js";
import type { OracleClient } from "./oracle-client.js";
import {
  candidateMessages,
  extractCode,
  fuzzMessages,
  repairMessages,
  singleShotMessages,
  type WorkbookContext,
} from "./prompts.js";
import { runCandidateBatch, type SandboxBatchResult, type SandboxCase } from "./sandbox.js";
import { buildUiConfig } from "./ui-config.js";
import { intermediateRefsFor } from "./workbook-graph.js";

export const ROUND0_STRATEGIES: CandidateStrategy[] = [
  "cell_faithful",
  "cell_faithful",
  "semantic_clean",
  "semantic_clean",
  "excel_defensive",
  "excel_defensive",
];
export const TOP_K = 2;
export const MAX_REPAIR_EXAMPLES = 8;
export const REPAIR_ROUNDS = [1, 2] as const;

export interface TournamentInput {
  runId: string;
  workbookHash: string;
  workbookBytes: Uint8Array | null;
  inspect: InspectResponse | null;
  inputs: InputFieldSpec[];
  outputs: OutputFieldSpec[];
  tolerance: ToleranceConfig;
  raceVsSingleShot: boolean;
  seed: number;
  /** Ask Nexus Auto for adversarial fuzz cases (default true). */
  fuzz?: boolean;
  fuzzTimeoutMs?: number;
}

export interface TournamentDeps {
  llm: LlmClient;
  oracle: OracleClient;
  emit: (event: RunSseEvent) => void;
  sandbox?: (codeTs: string, cases: SandboxCase[]) => Promise<SandboxBatchResult>;
  /** Called once the oracle suite exists (before any candidate is evaluated). */
  onOracleSuite?: (info: OracleSuiteInfo) => void;
}

export interface OracleSuiteInfo {
  suite: SuiteCase[];
  oracleVersion: string;
  intermediateRefs: CellRef[];
  baselineIntermediates: Record<CellRef, CellValue>;
  unsupportedOutputIds: string[];
}

export interface TournamentNode {
  nodeId: string;
  parentNodeId: string | null;
  round: 0 | 1 | 2;
  track: "tournament" | "single_shot";
  strategy: CandidateStrategy | "single_shot_baseline";
  codeTs: string | null;
  evaluation: CandidateEvaluation | null;
  /** Train-only examples exposed via SSE and repair prompts. */
  sampleDivergences: DivergenceExample[];
  servedModel: string | null;
  latencyMs: number;
  pruned: boolean;
  error: string | null;
}

export interface TournamentOutcome {
  status: "verified" | "unverified";
  winningNodeId: string | null;
  bestCandidateNodeId: string | null;
  artifact: CandidateArtifact | null;
  certificate: VerificationCertificate;
  suite: SuiteCase[];
  oracleVersion: string;
  intermediateRefs: CellRef[];
  baselineIntermediates: Record<CellRef, CellValue>;
  unsupportedOutputIds: string[];
  nodes: TournamentNode[];
  telemetry: RunTelemetryLog;
}

function emptySummary(): RunTelemetrySummary {
  return {
    totalCalls: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalNexusLatencyMs: 0,
    totalOracleLatencyMs: 0,
    servedModelsHistogram: {},
  };
}

/** Train-only ranking: (trainPassedCases DESC, runtimeErrorsCount ASC, sandboxLatencyMs ASC). */
export function rankNodes(a: TournamentNode, b: TournamentNode): number {
  const ea = a.evaluation;
  const eb = b.evaluation;
  if (!ea || !eb) return ea ? -1 : eb ? 1 : 0;
  return (
    eb.trainPassedCases - ea.trainPassedCases ||
    ea.runtimeErrorsCount - eb.runtimeErrorsCount ||
    ea.sandboxLatencyMs - eb.sandboxLatencyMs
  );
}

/** Whether a node may be selected for repair (never looks at held-out results). */
export function isRepairEligible(n: TournamentNode): boolean {
  if (n.track !== "tournament" || n.pruned || !n.evaluation || n.codeTs === null) return false;
  const status = n.evaluation.status;
  if (status === "overfit_held_out" || status === "verified") return false;
  if (status === "sandbox_error" && n.sampleDivergences.length === 0) return false;
  return n.sampleDivergences.length > 0;
}

/** Selects the Top-K repair parents by train-only ranking. */
export function selectTopK(pool: TournamentNode[], k = TOP_K): TournamentNode[] {
  return pool.filter(isRepairEligible).sort(rankNodes).slice(0, k);
}

export async function runTournament(input: TournamentInput, deps: TournamentDeps): Promise<TournamentOutcome> {
  const sandbox = deps.sandbox ?? ((code: string, cases: SandboxCase[]) => runCandidateBatch(code, cases));
  const calls: NexusCallTelemetry[] = [];
  const summary = emptySummary();
  const nodes: TournamentNode[] = [];
  let nodeCounter = 0;
  let completed = false;

  const emit = (e: RunSseEvent) => {
    if (!completed || e.type === "run_completed") deps.emit(e);
  };
  const onCall = (call: NexusCallTelemetry) => {
    if (completed) return;
    calls.push(call);
    summary.totalCalls += 1;
    summary.totalPromptTokens += call.promptTokens ?? 0;
    summary.totalCompletionTokens += call.completionTokens ?? 0;
    summary.totalNexusLatencyMs += call.latencyMs;
    if (call.servedModel !== null) {
      summary.servedModelsHistogram[call.servedModel] = (summary.servedModelsHistogram[call.servedModel] ?? 0) + 1;
    }
    emit({ type: "nexus_telemetry", call, cumulative: { ...summary, servedModelsHistogram: { ...summary.servedModelsHistogram } } });
  };
  const chat = (
    role: NexusCallRole,
    messages: ChatMessage[],
    opts: { signal?: AbortSignal; callIdPrefix?: string } = {},
  ) =>
    deps.llm.chat(
      {
        role,
        messages,
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.callIdPrefix ? { callIdPrefix: opts.callIdPrefix } : {}),
      },
      onCall,
    );

  emit({
    type: "run_started",
    runId: input.runId,
    workbookHash: input.workbookHash,
    raceVsSingleShot: input.raceVsSingleShot,
    isRecordedReplay: false,
    seed: input.seed,
    startedAt: new Date().toISOString(),
  });

  // ---------------------------------------------------------------- 1. Cases (deterministic + fuzz)
  const ctx: WorkbookContext = {
    inspect: input.inspect,
    inputs: input.inputs,
    outputs: input.outputs,
    baselineIntermediates: {},
  };
  const deterministic = generateDeterministicCases(input.inputs, input.seed);
  const warnings: string[] = [];
  let fuzzCases: OracleTestCase[] = [];
  if (input.fuzz !== false && input.inputs.length > 0) {
    // LLM fuzz cases first (if the call succeeds), then deterministic multi-factor fuzz cases
    // so a timeout or partial LLM reply can never leave the run with 0 fuzz cases.
    // Combined and de-duplicated up to MAX_FUZZ_CASES.
    let llmFuzz: OracleTestCase[] = [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.fuzzTimeoutMs ?? 25_000);
    try {
      const res = await chat("fuzz_gen", fuzzMessages(ctx, MAX_FUZZ_CASES), { signal: controller.signal });
      llmFuzz = parseFuzzCases(res.content, input.inputs, deterministic);
    } catch {
      warnings.push("Nexus fuzz generation unavailable for this run; deterministic multi-factor fuzz cases were used instead.");
    } finally {
      clearTimeout(timer);
    }
    const detFuzz = generateDeterministicFuzzCases(
      input.inputs,
      input.seed,
      [...deterministic, ...llmFuzz],
      Math.max(0, MAX_FUZZ_CASES - llmFuzz.length),
    );
    fuzzCases = [...llmFuzz, ...detFuzz].slice(0, MAX_FUZZ_CASES);
  }
  const allCases = [...deterministic, ...fuzzCases];

  // ---------------------------------------------------------------- 2. Oracle (whole batch at once)
  const outputRefs = Object.fromEntries(input.outputs.map((o) => [o.id, o.cellRef]));
  const intermediateRefs = intermediateRefsFor(input.inspect, input.outputs.map((o) => o.cellRef));
  const oracleRes = await deps.oracle.evaluateBatch(
    {
      workbookHash: input.workbookHash,
      inputMapping: Object.fromEntries(input.inputs.map((i) => [i.id, i.cellRef])),
      outputRefs,
      ...(intermediateRefs.length > 0 ? { intermediateRefs } : {}),
      captureIntermediatesForCaseIds: [BASELINE_CASE_ID],
      cases: allCases,
    },
    input.workbookBytes,
  );
  summary.totalOracleLatencyMs += oracleRes.totalLatencyMs;
  const oracleVersion = oracleRes.libreofficeVersion;

  const resultById = new Map(oracleRes.results.map((r) => [r.caseId, r]));
  const usable = allCases.filter((c) => {
    const r = resultById.get(c.caseId);
    return r && !r.error && input.outputs.every((o) => r.outputs[o.id] !== undefined);
  });
  const dropped = allCases.length - usable.length;
  if (!usable.some((c) => c.caseId === BASELINE_CASE_ID)) {
    throw new Error("LibreOffice oracle could not evaluate the baseline case (default inputs).");
  }
  if (dropped > 0) warnings.push(`${dropped} generated case(s) could not be evaluated by LibreOffice and were excluded.`);

  const split = splitCases(usable, input.seed);
  const suite: SuiteCase[] = usable.map((c) => ({
    caseId: c.caseId,
    category: c.category,
    split: split.get(c.caseId) ?? "train",
    inputs: c.inputs,
    expected: Object.fromEntries(input.outputs.map((o) => [o.id, resultById.get(c.caseId)!.outputs[o.id]!])),
  }));
  const baselineIntermediates = (oracleRes.intermediatesByCaseId?.[BASELINE_CASE_ID] ?? {}) as Record<CellRef, CellValue>;
  ctx.baselineIntermediates = baselineIntermediates;

  // #NAME? baseline guard.
  const baseline = suite.find((c) => c.caseId === BASELINE_CASE_ID)!;
  const guard = applyBaselineNameGuard(baseline.expected, baselineIntermediates, input.outputs);
  warnings.push(...guard.outOfScopeWarnings);

  deps.onOracleSuite?.({
    suite,
    oracleVersion,
    intermediateRefs,
    baselineIntermediates,
    unsupportedOutputIds: guard.unsupportedOutputIds,
  });

  emit({
    type: "oracle_cases_generated",
    totalCases: suite.length,
    trainCases: suite.filter((c) => c.split === "train").length,
    heldOutCases: suite.filter((c) => c.split === "heldOut").length,
    casesByCategory: countByCategory(suite),
    oracleVersion,
    oracleEngineUsed: oracleRes.engineUsed,
    oracleLatencyMs: oracleRes.totalLatencyMs,
    baselineIntermediates,
  });

  const sandboxCases: SandboxCase[] = suite.map((c) => ({ caseId: c.caseId, inputs: c.inputs }));

  // ---------------------------------------------------------------- 3. Node lifecycle
  const spawn = (
    round: 0 | 1 | 2,
    parent: TournamentNode | null,
    track: "tournament" | "single_shot",
    strategy: CandidateStrategy | "single_shot_baseline",
  ): TournamentNode => {
    nodeCounter += 1;
    const tag = track === "single_shot" ? "single-shot" : strategy;
    const node: TournamentNode = {
      nodeId: `n${String(nodeCounter).padStart(2, "0")}-r${round}-${tag}`,
      parentNodeId: parent?.nodeId ?? null,
      round,
      track,
      strategy,
      codeTs: null,
      evaluation: null,
      sampleDivergences: [],
      servedModel: null,
      latencyMs: 0,
      pruned: false,
      error: null,
    };
    nodes.push(node);
    emit({ type: "node_spawned", nodeId: node.nodeId, parentNodeId: node.parentNodeId, round, track, strategy });
    return node;
  };

  const generateAndEvaluate = async (node: TournamentNode, role: NexusCallRole, messages: ChatMessage[]) => {
    const t0 = performance.now();
    let truncated = false;
    try {
      // Link the call to its node so the UI's Node Inspector can match it by `callId` prefix.
      const res = await chat(role, messages, { callIdPrefix: node.nodeId });
      node.servedModel = res.telemetry.servedModel;
      node.codeTs = extractCode(res.content);
      truncated = res.finishReason === "length" || (res.telemetry.completionTokens ?? 0) >= 16384;
    } catch (err) {
      node.error = `Nexus call failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
    }
    let evaluation: CandidateEvaluation;
    if (node.codeTs !== null) {
      const batch = await sandbox(node.codeTs, sandboxCases);
      evaluation = evaluateCandidate(suite, batch, input.tolerance);
    } else {
      const batch: SandboxBatchResult = {
        results: [],
        compileError: node.error ?? "No code produced",
        batchTimedOut: false,
        totalLatencyMs: 0,
      };
      evaluation = evaluateCandidate(suite, batch, input.tolerance);
    }
    // A response cut off at the output-token limit produces broken/absent code; report the
    // honest truncation reason instead of a confusing transpile syntax error.
    if (truncated && (node.codeTs === null || evaluation.compileError !== null)) {
      node.error = "Output truncated at 16,384 token limit";
    }
    node.evaluation = evaluation;
    node.latencyMs = performance.now() - t0;
    // STRICTLY train-only samples.
    node.sampleDivergences = node.codeTs !== null ? sampleTrainDivergences(evaluation, MAX_REPAIR_EXAMPLES) : [];
    const headline = node.error ?? headlineCounterexample(evaluation);
    emit({
      type: "node_evaluated",
      nodeId: node.nodeId,
      track: node.track,
      passedCases: evaluation.passedCases,
      totalCases: evaluation.totalCases,
      trainPassedCases: evaluation.trainPassedCases,
      trainTotalCases: evaluation.trainTotalCases,
      heldOutPassedCases: evaluation.heldOutPassedCases,
      heldOutTotalCases: evaluation.heldOutTotalCases,
      divergencesCount: evaluation.divergencesCount,
      runtimeErrorsCount: evaluation.runtimeErrorsCount,
      sandboxLatencyMs: evaluation.sandboxLatencyMs,
      ...(headline ? { headlineCounterexample: headline.slice(0, 160) } : {}),
      sampleDivergences: node.sampleDivergences,
      status: evaluation.status,
    });
    return node;
  };

  const prune = (node: TournamentNode, reason: string) => {
    if (node.pruned) return;
    node.pruned = true;
    emit({ type: "node_pruned", nodeId: node.nodeId, reason: reason.slice(0, 300) });
  };

  const pruneReason = (n: TournamentNode, rank: number | null): string => {
    const ev = n.evaluation;
    const headline = ev ? headlineCounterexample(ev) : undefined;
    const suffix = headline ? ` · ${headline}` : n.error ? ` · ${n.error}` : "";
    if (ev?.status === "overfit_held_out") {
      return `overfit_held_out (terminal): 0 train divergences but fails unseen held-out cases`;
    }
    if (!ev || ev.status === "sandbox_error") return `sandbox_error without actionable train counterexamples${suffix}`;
    return `Not in top-${TOP_K} by train score (rank ${rank ?? "?"}, ${ev.trainPassedCases}/${ev.trainTotalCases} train cases passed)${suffix}`;
  };

  // ---------------------------------------------------------------- 4. Single-shot track (parallel)
  let singleShotPromise: Promise<TournamentNode> | null = null;
  if (input.raceVsSingleShot) {
    const ss = spawn(0, null, "single_shot", "single_shot_baseline");
    singleShotPromise = generateAndEvaluate(ss, "single_shot", singleShotMessages(ctx));
  }

  // ---------------------------------------------------------------- 5. Round 0
  const round0 = ROUND0_STRATEGIES.map((strategy) => spawn(0, null, "tournament", strategy));
  const variantOf = new Map<string, number>();
  await Promise.all(
    round0.map((node) => {
      const strategy = node.strategy as CandidateStrategy;
      const v = (variantOf.get(strategy) ?? 0) + 1;
      variantOf.set(strategy, v);
      return generateAndEvaluate(node, "candidate_gen", candidateMessages(strategy, ctx, v));
    }),
  );

  const tournamentNodes = () => nodes.filter((n) => n.track === "tournament");
  const findWinner = () =>
    guard.unsupportedOutputIds.length > 0
      ? undefined
      : tournamentNodes().find((n) => n.evaluation?.status === "verified");

  // ---------------------------------------------------------------- 6. Repair rounds
  let pool: TournamentNode[] = round0;
  for (const round of REPAIR_ROUNDS) {
    if (findWinner()) break;
    const ranked = pool.filter(isRepairEligible).sort(rankNodes);
    const top = ranked.slice(0, TOP_K);
    for (const n of pool) {
      if (top.includes(n)) continue;
      const rank = ranked.indexOf(n);
      prune(n, pruneReason(n, rank >= 0 ? rank + 1 : null));
    }
    if (top.length === 0) break;
    const children = await Promise.all(
      top.map((parent) => {
        const strategy = parent.strategy as CandidateStrategy;
        const child = spawn(round, parent, "tournament", strategy);
        // Only train-split counterexamples (already filtered in sampleDivergences).
        const trainOnly = parent.sampleDivergences.filter((d) => suite.find((c) => c.caseId === d.caseId)?.split === "train");
        return generateAndEvaluate(child, "repair", repairMessages(strategy, ctx, parent.codeTs ?? "", trainOnly));
      }),
    );
    pool = [...top, ...children];
  }

  // ---------------------------------------------------------------- 7. Outcome
  const singleShotNode = singleShotPromise ? await singleShotPromise : null;
  const winner = findWinner() ?? null;
  const best =
    winner ??
    tournamentNodes()
      .filter((n) => n.evaluation && n.codeTs !== null)
      .sort(rankNodes)[0] ??
    null;

  const certificate = buildCertificate({
    workbookHash: input.workbookHash,
    oracleVersion,
    seed: input.seed,
    suite,
    evaluation: best?.codeTs ? best.evaluation : null,
    tolerance: input.tolerance,
    inputs: input.inputs,
    formulaAudit: input.inspect?.formulaAudit ?? null,
    warnings: [...guard.blockingReasons, ...warnings],
    unsupportedOutputIds: guard.unsupportedOutputIds,
  });
  // Belt and braces: the winner must agree with the certificate.
  const status = winner && certificate.status === "verified" ? "verified" : "unverified";

  const artifact: CandidateArtifact | null =
    best?.codeTs && best.strategy !== "single_shot_baseline"
      ? {
          codeTs: best.codeTs,
          uiConfig: buildUiConfig(input.inspect?.filename ?? "workbook.xlsx", input.inputs, input.outputs),
          strategy: best.strategy,
        }
      : null;

  const singleShotResult: SingleShotResult | undefined =
    singleShotNode && singleShotNode.evaluation
      ? {
          nodeId: singleShotNode.nodeId,
          passedCases: singleShotNode.evaluation.passedCases,
          totalCases: singleShotNode.evaluation.totalCases,
          divergencesCount: singleShotNode.evaluation.divergencesCount,
          latencyMs: singleShotNode.latencyMs,
          servedModel: singleShotNode.servedModel,
        }
      : undefined;

  const telemetry: RunTelemetryLog = {
    runId: input.runId,
    calls: [...calls],
    summary: { ...summary, servedModelsHistogram: { ...summary.servedModelsHistogram } },
  };

  emit({
    type: "run_completed",
    runId: input.runId,
    status,
    winningNodeId: status === "verified" ? winner!.nodeId : null,
    bestCandidateNodeId: best?.nodeId ?? null,
    artifact,
    certificate,
    ...(singleShotResult ? { singleShotResult } : {}),
    telemetry,
  });
  completed = true;

  return {
    status,
    winningNodeId: status === "verified" ? winner!.nodeId : null,
    bestCandidateNodeId: best?.nodeId ?? null,
    artifact,
    certificate,
    suite,
    oracleVersion,
    intermediateRefs,
    baselineIntermediates,
    unsupportedOutputIds: guard.unsupportedOutputIds,
    nodes,
    telemetry,
  };
}
