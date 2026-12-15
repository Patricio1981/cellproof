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
                {r.failureNotes?.trim() ? r.failureNotes : <span className="text-slate-500">None recorded</span>}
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
      {report && <BenchmarkTable report={report} />}
    </div>
  );
}
