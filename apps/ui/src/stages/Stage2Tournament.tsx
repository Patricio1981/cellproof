import { useEffect, useRef, useState, type RefObject } from "react";
import { DivergenceTable } from "../components/DivergenceTable";
import { formatInt, formatMs, oracleLabel } from "../lib/cells";
import {
  callsForNode,
  heldOutDivergentCases,
  servedModelLabel,
  trainDivergentCases,
  type RunState,
  type TreeNode,
} from "../lib/runState";

const STRATEGY_LABELS: Record<TreeNode["strategy"], string> = {
  cell_faithful: "Cell-faithful",
  semantic_clean: "Semantic clean",
  excel_defensive: "Excel-defensive",
  single_shot_baseline: "Single-shot baseline",
};

const STATUS_LABELS: Record<string, string> = {
  verified: "Verified",
  failed: "Failed",
  overfit_held_out: "Overfit (held-out)",
  sandbox_error: "Sandbox error",
};

export interface Stage2Props {
  run: RunState;
  onOpenApp: () => void;
  /** Re-attach to a dropped live stream (only provided for recoverable, non-replay errors). */
  onResume?: () => void;
}

function NodeCard({
  node,
  isWinner,
  isBest,
  selected,
  onSelect,
}: {
  node: TreeNode;
  isWinner: boolean;
  isBest: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const ev = node.evaluation;
  const pruned = node.prunedReason !== null;
  let border = "border-stone-200";
  if (isWinner) border = "border-emerald-500 ring-1 ring-emerald-500/30";
  else if (ev?.status === "overfit_held_out" || ev?.status === "sandbox_error") border = "border-rose-300";
  if (selected) border += " ring-2 ring-sky-500";

  const progressPct = ev && ev.totalCases > 0 ? (ev.passedCases / ev.totalCases) * 100 : 0;
  const progressTone =
    !ev || ev.status === "verified"
      ? "bg-emerald-500"
      : ev.passedCases > 0
        ? "bg-stone-400"
        : "bg-rose-500";

  return (
    <button
      type="button"
      onClick={onSelect}
      data-testid={`node-${node.nodeId}`}
      data-pruned={pruned ? "true" : undefined}
      data-winner={isWinner ? "true" : undefined}
      data-slot="node-card"
      className={`flex w-56 shrink-0 flex-col gap-1 rounded-lg border bg-white p-2 text-left transition ${border} ${
        pruned ? "opacity-50 hover:opacity-80" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-xs font-semibold text-stone-900">{STRATEGY_LABELS[node.strategy]}</span>
        <span className="font-mono text-[10px] tabular-nums text-stone-500">{node.nodeId}</span>
      </div>
      {!ev && <span className="text-xs text-sky-700">Generating & evaluating…</span>}
      {ev && (
        <>
          <span className="text-xs tabular-nums text-stone-700">
            {ev.passedCases}/{ev.totalCases} cases passed
          </span>
          <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200"
            role="progressbar"
            aria-label={`${ev.passedCases} of ${ev.totalCases} cases passed`}
            aria-valuemin={0}
            aria-valuemax={ev.totalCases}
            aria-valuenow={ev.passedCases}
          >
            <div className={`h-full rounded-full ${progressTone}`} style={{ width: `${progressPct}%` }} />
          </div>
          <span
            className={`font-mono text-[11px] tabular-nums ${isWinner ? "font-semibold text-emerald-700" : "text-stone-500"}`}
          >
            {trainDivergentCases(ev)} train + {heldOutDivergentCases(ev)} held-out divergences
          </span>
          <span className="flex items-center gap-1 text-[10px]">
            <span
              className={`rounded border px-1 ${
                ev.status === "verified"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-stone-200 bg-stone-100 text-stone-600"
              }`}
            >
              {STATUS_LABELS[ev.status] ?? ev.status}
            </span>
            {pruned && <span className="rounded border border-stone-200 bg-stone-100 px-1 text-stone-500">Pruned</span>}
            {isBest && !isWinner && (
              <span className="rounded border border-amber-300 bg-amber-50 px-1 text-amber-800">Best candidate</span>
            )}
            {ev.runtimeErrorsCount > 0 && (
              <span className="rounded border border-rose-200 bg-rose-50 px-1 tabular-nums text-rose-800">
                {ev.runtimeErrorsCount} runtime errors
              </span>
            )}
          </span>
          {ev.headlineCounterexample && !isWinner && (
            <span
              className="block truncate whitespace-nowrap rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 font-mono text-[11px] text-rose-800"
              title={ev.headlineCounterexample}
              data-testid="counterexample-chip"
            >
              {ev.headlineCounterexample}
            </span>
          )}
        </>
      )}
      {!ev && pruned && <span className="truncate text-[11px] text-stone-500">{node.prunedReason}</span>}
    </button>
  );
}

/**
 * Why the single-shot baseline did not verify, so a `0/80` never stands unexplained: the
 * headline counterexample, else the prune reason, else a format/export failure (the candidate
 * produced no comparable output at all).
 */
export function singleShotFailureReason(node: TreeNode | undefined, verified: boolean, hasResult: boolean): string | null {
  const ev = node?.evaluation;
  if (verified) return null;
  const failed = ev ? ev.status !== "verified" : hasResult;
  if (!failed) return null;
  const prefix = ev?.status === "sandbox_error" ? "Sandbox error — " : "";
  const reason =
    ev?.headlineCounterexample?.trim() || node?.prunedReason?.trim() || "Format/export error";
  return `${prefix}${reason}`;
}

/** Whole seconds elapsed since `startMs`, re-rendering once per second while `active`. */
function useElapsedSeconds(active: boolean, startMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  const [fallbackStart] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return Math.max(0, Math.floor((now - (startMs ?? fallbackStart)) / 1000));
}

function RaceCard({ run }: { run: RunState }) {
  const tournamentNodes = run.nodeOrder.map((id) => run.nodes[id]).filter((n): n is TreeNode => !!n && n.track === "tournament");
  const singleNode = run.nodeOrder.map((id) => run.nodes[id]).find((n) => n?.track === "single_shot");
  const ss = run.completed?.singleShotResult;
  const winnerId = run.completed?.winningNodeId ?? run.completed?.bestCandidateNodeId ?? null;
  const evaluated = tournamentNodes.filter((n) => n.evaluation);
  const leader =
    (winnerId ? run.nodes[winnerId] : undefined) ??
    evaluated.sort((a, b) => (b.evaluation?.passedCases ?? 0) - (a.evaluation?.passedCases ?? 0))[0];
  const elapsed =
    run.clientStartedAtMs !== null && run.clientCompletedAtMs !== null
      ? run.clientCompletedAtMs - run.clientStartedAtMs
      : null;

  const ssPassed = ss?.passedCases ?? singleNode?.evaluation?.passedCases;
  const ssTotal = ss?.totalCases ?? singleNode?.evaluation?.totalCases;
  const ssDiv = ss?.divergencesCount ?? singleNode?.evaluation?.divergencesCount;
  const ssVerified =
    singleNode?.evaluation?.status === "verified" ||
    (ss ? ss.divergencesCount === 0 && ss.passedCases === ss.totalCases : false);
  const ssFailure = singleShotFailureReason(singleNode, ssVerified, !!ss);
  // The single-shot node may already be evaluated while `run.singleShotResult` (from
  // `run_completed`) has not arrived: show the measured node-call latency, else "completed",
  // instead of a stale "running…".
  const ssCalls = singleNode ? callsForNode(run.calls, singleNode.nodeId, singleNode.track) : [];
  const ssTimeText = ss
    ? formatMs(ss.latencyMs)
    : singleNode?.evaluation
      ? ssCalls.length > 0
        ? formatMs(ssCalls.reduce((n, c) => n + c.latencyMs, 0))
        : "completed"
      : "running…";

  return (
    <section
      className="grid grid-cols-1 gap-3 rounded-lg border border-stone-200 bg-white p-3 sm:grid-cols-2"
      data-slot="tournament-summary"
      aria-label="Tournament vs Single-shot"
    >
      <div className="rounded-lg border-l-4 border-emerald-600 bg-emerald-50/50 p-2.5">
        <h3 className="text-sm font-semibold text-emerald-800">Tournament</h3>
        <p className="text-xs tabular-nums text-stone-700">
          Cases passed: {leader?.evaluation ? `${leader.evaluation.passedCases}/${leader.evaluation.totalCases}` : "—"}
        </p>
        <p className="text-xs tabular-nums text-stone-700">
          Divergences: {leader?.evaluation ? leader.evaluation.divergencesCount : "—"}
        </p>
        <p className="text-xs tabular-nums text-stone-700">
          Time:{" "}
          {run.isRecordedReplay
            ? "N/A (recorded replay playback)"
            : elapsed !== null
              ? `${formatMs(elapsed)} (client-measured)`
              : "running…"}
        </p>
        <p className="text-xs tabular-nums text-stone-500">Branches spawned: {tournamentNodes.length}</p>
      </div>
      <div
        className={`rounded-lg border-l-4 p-2.5 ${
          ss && !ssVerified ? "border-rose-400 bg-rose-50/50" : "border-stone-300 bg-stone-50/70"
        }`}
      >
        <h3 className="text-sm font-semibold text-stone-800">Single-shot</h3>
        <p className="text-xs tabular-nums text-stone-700">
          Cases passed: {ssPassed !== undefined ? `${ssPassed}/${ssTotal}` : "—"}
        </p>
        <p className="text-xs tabular-nums text-stone-700">Divergences: {ssDiv ?? "—"}</p>
        <p className="text-xs tabular-nums text-stone-700" data-testid="single-shot-time">
          Time: {ssTimeText}
        </p>
        <p className="text-xs text-stone-500">
          {ss ? `Model: ${servedModelLabel(ss.servedModel)}` : ""} {ss ? (ssVerified ? "· 0 divergences" : "· Not verified") : ""}
        </p>
        {ssFailure && (
          <p
            className="mt-1 whitespace-normal break-words rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 font-mono text-[11px] text-rose-800"
            title={ssFailure}
            data-testid="single-shot-failure-reason"
          >
            Why it failed: {ssFailure}
          </p>
        )}
      </div>
      {run.completed?.status === "verified" && ss && ssVerified && (
        <p
          className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs leading-relaxed text-stone-700 sm:col-span-2"
          data-testid="single-shot-tie-note"
        >
          {
            "Single-shot also passed this run with 0 divergences. The tournament's value is aggregate reliability across diverse workbooks — see Stage 4 Benchmark (8/10 vs 2/10 verified, 99.4% vs 93.4% paired cases)."
          }
        </p>
      )}
    </section>
  );
}

function Inspector({
  run,
  node,
  onClose,
  scrollRef,
}: {
  run: RunState;
  node: TreeNode;
  onClose: () => void;
  scrollRef?: RefObject<HTMLElement | null>;
}) {
  const ev = node.evaluation;
  const calls = callsForNode(run.calls, node.nodeId, node.track);
  const completed = run.completed;
  const code =
    completed?.artifact &&
    (completed.winningNodeId === node.nodeId || (!completed.winningNodeId && completed.bestCandidateNodeId === node.nodeId))
      ? completed.artifact.codeTs
      : null;
  const oracleName = oracleLabel(run.oracle?.oracleVersion);

  return (
    <aside
      ref={scrollRef}
      className="flex max-h-[80vh] w-full flex-col gap-3 overflow-y-auto rounded-lg border border-stone-200 bg-white p-3 lg:w-[460px]"
      data-slot="node-inspector"
      aria-label="Node inspector"
    >
      <div className="flex items-start justify-between">
        <div>
          <h3 className="text-sm font-semibold text-stone-900">{STRATEGY_LABELS[node.strategy]}</h3>
          <p className="font-mono text-[11px] tabular-nums text-stone-500">
            {node.nodeId} · round {node.round} · {node.track === "single_shot" ? "single-shot track" : "tournament"}
            {node.parentNodeId ? ` · repaired from ${node.parentNodeId}` : ""}
          </p>
        </div>
        <button type="button" onClick={onClose} className="text-xs text-stone-500 hover:text-stone-900" aria-label="Close inspector">
          Close
        </button>
      </div>

      <div className="text-xs text-stone-700">
        <p className="text-[10px] uppercase tracking-wider text-stone-500">Nexus calls</p>
        {calls.length === 0 ? (
          <p className="text-stone-500">
            {run.isRecordedReplay
              ? "Per-node call linking is available on live runs (recorded replay telemetry is summarized in the HUD)."
              : "No telemetry call is linked to this node in the event stream."}
          </p>
        ) : (
          <table className="mt-1 w-full text-left font-mono">
            <thead className="text-stone-500">
              <tr>
                <th className="font-normal">Served model</th>
                <th className="font-normal">TTFT (ms)</th>
                <th className="font-normal">Decode tok/s</th>
                <th className="font-normal">Latency</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((c) => (
                <tr key={c.callId}>
                  <td>{servedModelLabel(c.servedModel)}</td>
                  <td>{c.ttftMs === null ? "N/A" : Math.round(c.ttftMs)}</td>
                  <td>{c.decodeTokPerSec === null ? "N/A" : c.decodeTokPerSec.toFixed(1)}</td>
                  <td>{formatMs(c.latencyMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {ev && (
        <div className="grid grid-cols-2 gap-1 text-xs tabular-nums text-stone-700">
          <span>
            Train: {ev.trainPassedCases}/{ev.trainTotalCases} passed
          </span>
          <span>
            Held-out: {ev.heldOutPassedCases}/{ev.heldOutTotalCases} passed
          </span>
          <span>Divergences: {ev.divergencesCount}</span>
          <span>Sandbox: {formatMs(ev.sandboxLatencyMs)}</span>
        </div>
      )}
      {node.prunedReason && <p className="text-xs text-stone-500">Pruned: {node.prunedReason}</p>}

      {ev && ev.sampleDivergences.length > 0 && (
        <DivergenceTable
          divergences={ev.sampleDivergences}
          oracleName={oracleName}
          caption="Sample divergences (train cases only — held-out cases are never shown to repair prompts)"
        />
      )}

      <div>
        <p className="text-[10px] uppercase tracking-wider text-stone-500">Generated TypeScript</p>
        {code ? (
          <pre className="mt-1 max-h-80 overflow-auto rounded-lg border border-stone-200 bg-stone-50 p-2 font-mono text-[11px] text-stone-800">
            {code}
          </pre>
        ) : (
          <p className="text-xs text-stone-500">
            {completed ? "Code is only included in the run result for the final candidate." : "Code is available once the run completes."}
          </p>
        )}
      </div>
    </aside>
  );
}

export function Stage2Tournament({ run, onOpenApp, onResume }: Stage2Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  // Bring the Node Inspector into view when a node is selected.
  useEffect(() => {
    if (!selectedId) return;
    if (typeof inspectorRef.current?.scrollIntoView === "function") {
      inspectorRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [selectedId]);
  // Live run still waiting on the oracle's cases or the first evaluated candidate.
  const waitingLive =
    run.phase === "running" &&
    !run.isRecordedReplay &&
    (!run.oracle || !Object.values(run.nodes).some((n) => n.evaluation !== null));
  const elapsedSec = useElapsedSeconds(waitingLive, run.clientStartedAtMs);

  if (run.phase === "idle") {
    return (
      <div className="rounded-lg border border-stone-200 bg-white p-8 text-center text-sm text-stone-500">
        No tournament yet. Confirm your inputs and outputs in Stage 1, then run the speculative tournament.
      </div>
    );
  }

  const completed = run.completed;
  const winnerId = completed?.status === "verified" ? completed.winningNodeId : null;
  const bestId = completed?.bestCandidateNodeId ?? null;
  const tournamentNodes = run.nodeOrder
    .map((id) => run.nodes[id])
    .filter((n): n is TreeNode => !!n && n.track === "tournament");
  const rounds: Array<0 | 1 | 2> = [0, 1, 2];
  const selected = selectedId ? run.nodes[selectedId] : undefined;
  const oracleName = oracleLabel(run.oracle?.oracleVersion ?? completed?.certificate.oracleVersion);
  const bestNode = bestId ? run.nodes[bestId] : undefined;

  return (
    <div className="flex flex-col gap-3">
      {completed?.status === "unverified" && (
        <section role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3" data-testid="unverified-banner">
          <h2 className="text-base font-bold text-rose-900">No verified implementation found</h2>
          <p className="mt-1 text-sm text-rose-800">{completed.certificate.honestStatement}</p>
          <p className="mt-1 text-xs text-rose-700">
            No candidate reached 0 train + 0 held-out divergences against {oracleName}. Nothing is shipped as verified.
          </p>
          {bestNode?.evaluation && (
            <div className="mt-2">
              <p className="mb-1 text-xs text-rose-800">
                Best candidate ({STRATEGY_LABELS[bestNode.strategy]}, {bestNode.nodeId}): {trainDivergentCases(bestNode.evaluation)} train +{" "}
                {heldOutDivergentCases(bestNode.evaluation)} held-out divergences
              </p>
              <DivergenceTable divergences={bestNode.evaluation.sampleDivergences} oracleName={oracleName} />
            </div>
          )}
        </section>
      )}

      {run.error && (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800"
        >
          <span>
            Run error: {run.error.message}
            {run.error.recoverable ? " (recoverable)" : ""}
          </span>
          {run.error.recoverable && onResume && (
            <button
              type="button"
              onClick={onResume}
              className="rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-700"
            >
              Resume stream
            </button>
          )}
        </section>
      )}

      {completed?.status === "verified" && (
        <section className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3">
          <p className="text-sm text-emerald-900">{completed.certificate.honestStatement}</p>
          <button
            type="button"
            onClick={onOpenApp}
            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800"
          >
            Open Verified App
          </button>
        </section>
      )}

      {run.raceVsSingleShot && <RaceCard run={run} />}

      <div className="flex flex-col gap-3 lg:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-3" aria-label="Tournament tree">
          <div className="self-start rounded-lg border border-sky-200 bg-sky-50 p-2">
            <p className="text-sm font-semibold tabular-nums text-sky-900" data-testid="root-oracle">
              {run.oracle
                ? `Root Oracle (${run.oracle.trainCases} train + ${run.oracle.heldOutCases} held-out cases)`
                : "Root Oracle (generating cases…)"}
            </p>
            {run.oracle && (
              <p className="font-mono text-[11px] tabular-nums text-sky-700">
                {oracleName} · {run.oracle.oracleEngineUsed} · {formatMs(run.oracle.oracleLatencyMs)} · seed{" "}
                {run.seed ?? "N/A"}
              </p>
            )}
          </div>

          {rounds.map((round) => {
            const nodes = tournamentNodes.filter((n) => n.round === round);
            if (nodes.length === 0) return null;
            return (
              <div key={round} className="border-l-2 border-stone-200 pl-3">
                <p className="mb-1 font-mono text-[10px] uppercase tracking-wider text-stone-500">
                  {round === 0 ? "Round 0 — parallel generation" : `Round ${round} — counterexample repair`}
                </p>
                <div className="flex flex-wrap gap-2">
                  {nodes.map((n) => (
                    <NodeCard
                      key={n.nodeId}
                      node={n}
                      isWinner={n.nodeId === winnerId}
                      isBest={completed?.status === "unverified" && n.nodeId === bestId}
                      selected={n.nodeId === selectedId}
                      onSelect={() => setSelectedId(n.nodeId)}
                    />
                  ))}
                </div>
              </div>
            );
          })}

          {waitingLive && (
            <p className="text-xs tabular-nums text-sky-800" role="status" data-testid="live-waiting">
              Generating oracle cases in LibreOffice &amp; running Nexus candidates…{" "}
              <span data-testid="live-elapsed">{elapsedSec}s elapsed</span>
            </p>
          )}
          {run.phase === "running" && (
            <p className="text-xs tabular-nums text-sky-700" data-testid="stream-status">
              {run.isRecordedReplay ? "Replaying recorded run…" : "Streaming live events…"}{" "}
              {formatInt(run.calls.length)} Nexus calls so far.
            </p>
          )}
          {run.schemaWarnings.length > 0 && (
            <details className="text-[11px] text-amber-800">
              <summary>{run.schemaWarnings.length} event(s) did not match the frozen contract schema</summary>
              <ul className="list-disc pl-5">
                {run.schemaWarnings.slice(0, 20).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </details>
          )}
        </div>
        {selected && <Inspector run={run} node={selected} onClose={() => setSelectedId(null)} scrollRef={inspectorRef} />}
      </div>
    </div>
  );
}
