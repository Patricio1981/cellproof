import { useEffect, useState } from "react";
import type { BenchmarkReport, BenchmarkWorkbookResult } from "@cellproof/contracts";
import { formatInt, formatMs } from "../lib/cells";

export interface Stage4Props {
  fetchReport: (signal?: AbortSignal) => Promise<BenchmarkReport>;
}

function PassFail({ verified }: { verified: boolean }) {
  return (
    <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${verified ? "bg-emerald-700 text-white" : "bg-rose-700 text-white"}`}>
      {verified ? "Pass" : "Fail"}
    </span>
  );
}

function OriginBadge({ origin }: { origin: BenchmarkWorkbookResult["origin"] }) {
  return origin === "external_third_party" ? (
    <span className="rounded border border-sky-500/60 px-1.5 py-0.5 text-[10px] text-sky-200">External Third-Party</span>
  ) : (
    <span className="rounded border border-slate-500 px-1.5 py-0.5 text-[10px] text-slate-300">Buildathon MIT</span>
  );
}

const NAME_GUARD = /#NAME\?/;
/** Note fragments that explain *why* a row failed; everything else is manifest / `/inspect` bookkeeping. */
const PRIMARY_REASON = /#NAME\?|baseline guard|partial convergence/i;

/** Split a runner `failureNotes` string into the visible reason(s) and collapsible synthesis details. */
export function splitFailureNotes(notes: string | undefined | null): { primary: string[]; details: string[] } {
  const trimmed = notes?.trim() ?? "";
  if (trimmed === "") return { primary: [], details: [] };
  if (!trimmed.includes("|")) return { primary: [trimmed], details: [] };
  const parts = trimmed
    .split("|")
    .map((p) => p.trim())
    .filter((p) => p !== "");
  return {
    primary: parts.filter((p) => PRIMARY_REASON.test(p)),
    details: parts.filter((p) => !PRIMARY_REASON.test(p)),
  };
}

function hitsNameGuard(r: BenchmarkWorkbookResult): boolean {
  return NAME_GUARD.test(r.failureNotes ?? "");
}

function FailureNotesCell({ r }: { r: BenchmarkWorkbookResult }) {
  const { primary, details } = splitFailureNotes(r.failureNotes);
  const partial = !r.tournament.verified && !hitsNameGuard(r);
  if (!partial && primary.length === 0 && details.length === 0) {
    return <span className="text-slate-500">None recorded</span>;
  }
  return (
    <div className="flex flex-col gap-1">
      {partial && (
        <span
          className="self-start rounded bg-amber-900/60 px-1.5 py-0.5 text-[11px] font-semibold text-amber-100"
          data-testid="partial-convergence"
        >
          {formatInt(r.tournament.passedCases)}/{formatInt(r.casesExecuted)} passed (
          {formatInt(r.tournament.residualDivergences)} residual divergences)
        </span>
      )}
      {primary.map((p) => (
        <span key={p} className={NAME_GUARD.test(p) ? "font-medium text-rose-200" : undefined}>
          {p}
        </span>
      ))}
      {details.length > 0 && (
        <details>
          <summary className="cursor-pointer text-[11px] text-slate-400">Manifest / inspect notes ({details.length})</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-400">
            {details.map((d, i) => (
              <li key={`${i}-${d}`}>{d}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function SummaryCard({ title, value, detail, tone }: { title: string; value: string; detail: string; tone: "emerald" | "slate" | "amber" }) {
  const border = { emerald: "border-emerald-600/70", slate: "border-slate-700", amber: "border-amber-600/70" }[tone];
  return (
    <div className={`rounded-lg border ${border} bg-slate-900 p-3`} data-testid="benchmark-kpi">
      <p className="text-[11px] uppercase tracking-wider text-slate-400">{title}</p>
      <p className="mt-0.5 text-xl font-semibold text-slate-100">{value}</p>
      <p className="mt-0.5 text-xs text-slate-400">{detail}</p>
    </div>
  );
}

/** Three headline KPIs computed from the recorded results (never estimated). */
export function BenchmarkSummary({ report }: { report: BenchmarkReport }) {
  const total = report.results.length;
  if (total === 0) return null;
  const verified = report.results.filter((r) => r.tournament.verified);
  const ssPassed = report.results.filter((r) => r.singleShot.verified).length;
  const unverified = report.results.filter((r) => !r.tournament.verified);
  const unverifiedDetail =
    unverified.length === 0
      ? "Every workbook verified"
      : unverified
          .map((r) =>
            hitsNameGuard(r)
              ? `${r.filename}: #NAME? guard`
              : `${r.filename}: ${formatInt(r.tournament.passedCases)}/${formatInt(r.casesExecuted)} · ${formatInt(r.tournament.residualDivergences)} residual`,
          )
          .join(" · ");
  return (
    <div className="grid gap-3 sm:grid-cols-3" aria-label="Benchmark summary">
      <SummaryCard
        title="Nexus Tournament"
        value={`${verified.length}/${total} Verified`}
        detail="0 divergences on every verified workbook (train + held-out)"
        tone="emerald"
      />
      <SummaryCard
        title="Single-shot Baseline"
        value={`${ssPassed}/${total} Verified`}
        detail="Same oracle cases, same seed and split"
        tone="slate"
      />
      <SummaryCard
        title="Honest Non-Verified"
        value={`${unverified.length}/${total}`}
        detail={unverifiedDetail}
        tone="amber"
      />
    </div>
  );
}

export function BenchmarkTable({ report }: { report: BenchmarkReport }) {
  if (report.results.length === 0) {
    return (
      <div className="rounded-lg border border-slate-800 bg-slate-900 p-8 text-center text-sm text-slate-400" data-testid="benchmark-empty">
        No benchmark results have been recorded yet. Results appear here only after real runs complete — nothing is
        estimated.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-800">
      <table className="w-full border-collapse text-left text-xs" aria-label="Benchmark results">
        <thead className="bg-slate-800 text-slate-300">
          <tr>
            <th className="px-2 py-1.5 font-medium" rowSpan={2}>Workbook</th>
            <th className="px-2 py-1.5 font-medium" rowSpan={2}>Cases executed</th>
            <th className="border-l border-slate-700 px-2 py-1 text-center font-medium" colSpan={3}>Single-shot</th>
            <th className="border-l border-slate-700 px-2 py-1 text-center font-medium" colSpan={4}>Nexus Tournament</th>
            <th className="border-l border-slate-700 px-2 py-1.5 font-medium" rowSpan={2}>Limits / Failure Notes</th>
          </tr>
          <tr className="text-[11px] text-slate-400">
            <th className="border-l border-slate-700 px-2 py-1 font-normal">Pass/Fail</th>
            <th className="px-2 py-1 font-normal">Divergences</th>
            <th className="px-2 py-1 font-normal">Time</th>
            <th className="border-l border-slate-700 px-2 py-1 font-normal">Pass/Fail</th>
            <th className="px-2 py-1 font-normal">Divergences</th>
            <th className="px-2 py-1 font-normal" title="Time to verified app">TTVA</th>
            <th className="px-2 py-1 font-normal">Tokens / Turns</th>
          </tr>
        </thead>
        <tbody>
          {report.results.map((r) => (
            <tr key={r.workbookId} className="align-top odd:bg-slate-900 even:bg-slate-900/60" data-testid="benchmark-row">
              <td className="px-2 py-1.5">
                <div className="font-medium text-slate-100">{r.filename}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
                  <OriginBadge origin={r.origin} />
                  <span>{r.license}</span>
                  <span>· {r.domain}</span>
                </div>
              </td>
              <td className="px-2 py-1.5 font-mono text-slate-200">{formatInt(r.casesExecuted)}</td>
              <td className="border-l border-slate-800 px-2 py-1.5">
                <PassFail verified={r.singleShot.verified} />
              </td>
              <td className="px-2 py-1.5 font-mono text-slate-200">{formatInt(r.singleShot.residualDivergences)}</td>
              <td className="px-2 py-1.5 font-mono text-slate-200">{formatMs(r.singleShot.timeToFinishMs)}</td>
              <td className="border-l border-slate-800 px-2 py-1.5">
                <PassFail verified={r.tournament.verified} />
              </td>
              <td className="px-2 py-1.5 font-mono text-slate-200">{formatInt(r.tournament.residualDivergences)}</td>
              <td className="px-2 py-1.5 font-mono text-slate-200">
                {r.tournament.verified ? formatMs(r.tournament.timeToVerifiedMs) : "Not verified"}
              </td>
              <td className="px-2 py-1.5 font-mono text-slate-200">
                {formatInt(r.tournament.totalTokens)} / {formatInt(r.tournament.turns)}
              </td>
              <td className="max-w-72 border-l border-slate-800 px-2 py-1.5 text-slate-300">
                <FailureNotesCell r={r} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Stage4Benchmark({ fetchReport }: Stage4Props) {
  const [report, setReport] = useState<BenchmarkReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchReport(ctrl.signal)
      .then(setReport)
      .catch((err: Error) => {
        if (err.name !== "AbortError") setError(err.message);
      });
    return () => ctrl.abort();
  }, [fetchReport]);

  return (
    <div className="flex flex-col gap-3">
      <div>
        <h2 className="text-lg font-semibold text-slate-100">Benchmark — Single-shot vs Nexus Tournament</h2>
        <p className="text-sm text-slate-400">
          Paired metrics on the same oracle cases per workbook. Failures are reported as-is.
        </p>
        <p className="mt-1 text-[11px] text-slate-400" data-testid="benchmark-methodology">
          Case counts here come from manifest-pinned I/O cells and a fixed seed (benchmarks/manifest.json), e.g. 104 on the
          hero and 100 on tiered commission.
          <br />
          Interactive Stage 1 runs and Replays use /inspect auto-detected I/O, so their suites differ (e.g. 103 on the hero,
          80 on tiered commission).
        </p>
        {report && (
          <p className="mt-1 text-[11px] text-slate-500">
            Generated {report.generatedAt} · endpoint {report.nexusEndpoint}
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="rounded border border-rose-700 bg-rose-950/50 p-2 text-sm text-rose-200">
          Could not load benchmark results: {error}
        </p>
      )}
      {!report && !error && <p className="text-sm text-slate-400">Loading benchmark results…</p>}
      {report && <BenchmarkSummary report={report} />}
      {report && <BenchmarkTable report={report} />}
    </div>
  );
}
