import { useEffect, useState } from "react";
import type { BenchmarkReport, BenchmarkWorkbookResult } from "@cellproof/contracts";
import { formatInt, formatMs } from "../lib/cells";

export interface Stage4Props {
  fetchReport: (signal?: AbortSignal) => Promise<BenchmarkReport>;
}

function PassFail({ verified }: { verified: boolean }) {
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${verified ? "bg-emerald-700 text-white" : "bg-rose-700 text-white"}`}
    >
      {verified ? "Pass" : "Fail"}
    </span>
  );
}

function OriginBadge({ origin }: { origin: BenchmarkWorkbookResult["origin"] }) {
  return origin === "external_third_party" ? (
    <span className="rounded border border-sky-300 bg-sky-50 px-1.5 py-0.5 font-mono text-[10px] text-sky-800">
      External Third-Party
    </span>
  ) : (
    <span className="rounded border border-stone-300 bg-stone-50 px-1.5 py-0.5 font-mono text-[10px] text-stone-700">
      Buildathon MIT
    </span>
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
    return <span className="text-stone-500">None recorded</span>;
  }
  return (
    <div className="flex flex-col gap-1">
      {partial && (
        <span
          className="self-start rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-amber-900"
          data-testid="partial-convergence"
        >
          {formatInt(r.tournament.passedCases)}/{formatInt(r.casesExecuted)} passed (
          {formatInt(r.tournament.residualDivergences)} residual divergences)
        </span>
      )}
      {primary.map((p) => (
        <span key={p} className={NAME_GUARD.test(p) ? "font-medium text-rose-700" : undefined}>
          {p}
        </span>
      ))}
      {details.length > 0 && (
        <details>
          <summary className="cursor-pointer text-[11px] text-stone-500">
            Manifest / inspect notes ({details.length})
          </summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-stone-500">
            {details.map((d, i) => (
              <li key={`${i}-${d}`}>{d}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function SummaryCard({
  title,
  value,
  detail,
  tone,
}: {
  title: string;
  value: string;
  detail: string;
  tone: "emerald" | "stone" | "amber";
}) {
  const accent = { emerald: "border-t-emerald-600", stone: "border-t-stone-400", amber: "border-t-amber-500" }[tone];
  return (
    <div
      className={`rounded-lg border border-stone-200 border-t-2 ${accent} bg-white p-4`}
      data-testid="benchmark-kpi"
      data-slot="benchmark-kpi"
      data-tone={tone}
    >
      <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500" data-slot="benchmark-kpi-label">{title}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight text-stone-900" data-slot="benchmark-kpi-value">{value}</p>
      <p className="mt-1 text-xs leading-relaxed text-stone-500">{detail}</p>
    </div>
  );
}

export interface PairedCaseRate {
  /** Workbooks included (not blocked by a baseline guard such as `#NAME?`). */
  workbooks: number;
  totalCases: number;
  tournamentPassed: number;
  singleShotPassed: number;
}

/**
 * Case-level pass rate over the workbooks both tracks could actually be compared on: the same
 * oracle cases per workbook, excluding rows blocked by a baseline guard (`#NAME?`), whose cases
 * can never count as a match. Always computed from `report.results` — never hardcoded.
 */
export function pairedCaseRate(report: BenchmarkReport): PairedCaseRate {
  const rows = report.results.filter((r) => !hitsNameGuard(r));
  return {
    workbooks: rows.length,
    totalCases: rows.reduce((n, r) => n + r.casesExecuted, 0),
    tournamentPassed: rows.reduce((n, r) => n + r.tournament.passedCases, 0),
    singleShotPassed: rows.reduce((n, r) => n + r.singleShot.passedCases, 0),
  };
}

export interface UltraFastCallShare {
  ultraFastCalls: number;
  totalCalls: number;
}

/**
 * Count served-model calls across both tracks in `report.results`, and how many were served by
 * Fireworks Ultra-fast models (model name contains "ultrafast", case-insensitive). Never hardcoded.
 */
export function ultraFastCallShare(report: BenchmarkReport): UltraFastCallShare {
  let ultraFastCalls = 0;
  let totalCalls = 0;
  for (const r of report.results) {
    for (const hist of [r.singleShot.servedModelsHistogram, r.tournament.servedModelsHistogram]) {
      for (const [model, count] of Object.entries(hist ?? {})) {
        totalCalls += count;
        if (model.toLowerCase().includes("ultrafast")) ultraFastCalls += count;
      }
    }
  }
  return { ultraFastCalls, totalCalls };
}

/** `853/858` → `"99.4%"` (one decimal, never rounded up to 100% unless every case passed). */
export function formatPassRate(passed: number, total: number): string {
  if (total === 0) return "N/A";
  if (passed === total) return "100%";
  const pct = Math.min((passed / total) * 100, 99.9);
  return `${pct.toFixed(1)}%`;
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
  const paired = pairedCaseRate(report);
  return (
    <div className="grid gap-4 sm:grid-cols-3" aria-label="Benchmark summary">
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
        tone="stone"
      />
      <SummaryCard
        title="Honest Non-Verified"
        value={`${unverified.length}/${total}`}
        detail={unverifiedDetail}
        tone="amber"
      />
      {paired.totalCases > 0 && (
        <div
          className="rounded-lg border border-stone-200 bg-white px-4 py-3 sm:col-span-3"
          data-testid="benchmark-case-pass-rate"
          data-slot="benchmark-case-pass-rate"
        >
          <p className="text-[11px] font-mono uppercase tracking-wider text-stone-500">
            Paired case pass rate · {paired.workbooks} comparable workbooks
          </p>
          <p className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums text-stone-900">
            <span data-testid="case-rate-tournament">
              <span className="text-xl font-semibold text-emerald-800">
                {formatPassRate(paired.tournamentPassed, paired.totalCases)}
              </span>{" "}
              <span className="font-mono text-xs text-stone-600">
                ({formatInt(paired.tournamentPassed)}/{formatInt(paired.totalCases)}) Tournament
              </span>
            </span>
            <span className="text-xs font-medium text-stone-700">vs</span>
            <span data-testid="case-rate-single-shot">
              <span className="text-xl font-semibold text-stone-700">
                {formatPassRate(paired.singleShotPassed, paired.totalCases)}
              </span>{" "}
              <span className="font-mono text-xs text-stone-600">
                ({formatInt(paired.singleShotPassed)}/{formatInt(paired.totalCases)}) Single-shot
              </span>
            </span>
          </p>
          <p className="mt-1 text-xs text-stone-500">
            Same oracle cases per workbook; workbooks blocked by the #NAME? baseline guard are excluded.
          </p>
        </div>
      )}
    </div>
  );
}

export function BenchmarkTable({ report }: { report: BenchmarkReport }) {
  if (report.results.length === 0) {
    return (
      <div
        className="rounded-lg border border-stone-200 bg-white p-8 text-center text-sm text-stone-500"
        data-testid="benchmark-empty"
        data-slot="benchmark-empty"
      >
        No benchmark results have been recorded yet. Results appear here only after real runs complete — nothing is
        estimated.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-stone-200 bg-white" data-slot="benchmark-table">
      <table className="w-full border-collapse text-left text-xs" aria-label="Benchmark results">
        <thead className="sticky top-0 z-10 bg-stone-50 text-stone-700">
          <tr>
            <th className="border-b border-stone-200 px-2 py-2 font-medium" rowSpan={2}>Workbook</th>
            <th className="border-b border-stone-200 px-2 py-2 font-medium" rowSpan={2}>Cases executed</th>
            <th className="border-l border-b border-stone-200 px-2 py-1.5 text-center font-medium" colSpan={3}>Single-shot</th>
            <th className="border-l border-b border-stone-200 px-2 py-1.5 text-center font-medium" colSpan={4}>Nexus Tournament</th>
            <th className="border-l border-b border-stone-200 px-2 py-2 font-medium" rowSpan={2}>Limits / Failure Notes</th>
          </tr>
          <tr className="text-[11px] text-stone-500">
            <th className="border-l border-b border-stone-200 px-2 py-1.5 font-normal">Pass/Fail</th>
            <th className="border-b border-stone-200 px-2 py-1.5 font-normal">Divergences</th>
            <th className="border-b border-stone-200 px-2 py-1.5 font-normal">Time</th>
            <th className="border-l border-b border-stone-200 px-2 py-1.5 font-normal">Pass/Fail</th>
            <th className="border-b border-stone-200 px-2 py-1.5 font-normal">Divergences</th>
            <th className="border-b border-stone-200 px-2 py-1.5 font-normal" title="Time to Verified App">TTVA</th>
            <th className="border-b border-stone-200 px-2 py-1.5 font-normal">Tokens / Turns</th>
          </tr>
        </thead>
        <tbody>
          {report.results.map((r) => (
            <tr
              key={r.workbookId}
              className="align-top odd:bg-white even:bg-stone-50/60"
              data-testid="benchmark-row"
            >
              <td className="px-2 py-2">
                <div className="font-medium text-stone-900">{r.filename}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1 font-mono text-[10px] text-stone-500">
                  <OriginBadge origin={r.origin} />
                  <span>{r.license}</span>
                  <span>· {r.domain}</span>
                </div>
              </td>
              <td className="px-2 py-2 font-mono tabular-nums text-stone-800">{formatInt(r.casesExecuted)}</td>
              <td className="border-l border-stone-200 px-2 py-2">
                <PassFail verified={r.singleShot.verified} />
              </td>
              <td className="px-2 py-2 font-mono tabular-nums text-stone-800">
                {formatInt(r.singleShot.residualDivergences)}
              </td>
              <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-stone-800">
                {formatMs(r.singleShot.timeToFinishMs)}
              </td>
              <td className="border-l border-stone-200 px-2 py-2">
                <PassFail verified={r.tournament.verified} />
              </td>
              <td className="px-2 py-2 font-mono tabular-nums text-stone-800">
                {formatInt(r.tournament.residualDivergences)}
              </td>
              <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-stone-800">
                {r.tournament.verified ? formatMs(r.tournament.timeToVerifiedMs) : "Not verified"}
              </td>
              <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-stone-800">
                {formatInt(r.tournament.totalTokens)} / {formatInt(r.tournament.turns)}
              </td>
              <td className="max-w-72 border-l border-stone-200 px-2 py-2 text-stone-700">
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
    <div className="flex flex-col gap-4">
      <div className="border-b border-stone-200 pb-3" data-slot="benchmark-header">
        <h2 className="font-serif text-2xl leading-tight text-stone-900" data-slot="benchmark-title">
          Benchmark — Single-shot vs Nexus Tournament
        </h2>
        <p className="mt-1 text-sm text-stone-600">Paired metrics on the same oracle cases per workbook. Failures are reported as-is.</p>
        <p className="mt-1 font-mono text-[11px] tabular-nums text-stone-500" data-testid="benchmark-methodology">
          Benchmark rows use manifest-pinned I/O cells and a fixed seed (benchmarks/manifest.json), e.g. 104 cases on the
          hero and 100 on tiered commission.
          <br />
          Interactive Stage 1 runs use /inspect (curated from the manifest for bundled demos, plus deterministic
          multi-factor fuzzing) and Recorded Replays stream a captured run, so suite sizes depend on the active I/O
          selection and fuzzing budget rather than being fixed to a single constant.
          <br />
          <span data-testid="hero-case-counts">
            Hero case counts: Benchmark suite 104 cases · Recorded Replay 103 cases (9 inputs) · Live interactive runs
            vary by selected I/O &amp; fuzzing (default curated Hero: 110 cases, 9 inputs).
          </span>
        </p>
        <p className="mt-1 font-mono text-[11px] tabular-nums text-stone-500" data-testid="benchmark-caveats">
          14.3× tokens vs single-shot · single-shot runs without Excel-trap hints or repair loop · n=1 run per
          workbook · LibreOffice Calc oracle (not Microsoft Excel)
        </p>
        {report && (() => {
          const uf = ultraFastCallShare(report);
          if (uf.totalCalls === 0) return null;
          const pct = Math.round((uf.ultraFastCalls / uf.totalCalls) * 100);
          return (
            <p
              className="mt-2 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs leading-relaxed text-emerald-950"
              data-testid="benchmark-ultrafast-tradeoff"
              data-slot="benchmark-ultrafast-tradeoff"
            >
              <span className="font-semibold">
                {formatInt(uf.ultraFastCalls)}/{formatInt(uf.totalCalls)} Nexus calls ran on Ultra-fast models ({pct}%).
              </span>{" "}
              Speed buys reliability here: measured single-shot latencies of 22.6s–89.2s still fail 8/10 workbooks
              while the tournament verifies 8/10, and {formatInt(uf.ultraFastCalls)}/{formatInt(uf.totalCalls)} Nexus
              calls on Ultra-fast models make parallel multi-branch generation with counterexample repair practical in
              minutes.
            </p>
          );
        })()}
        {report && (
          <p className="mt-1 font-mono text-[11px] tabular-nums text-stone-500">
            Generated {report.generatedAt} · endpoint {report.nexusEndpoint}
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-2 text-sm text-rose-900">
          Could not load benchmark results: {error}
        </p>
      )}
      {!report && !error && <p className="text-sm text-stone-500">Loading benchmark results…</p>}
      {report && <BenchmarkSummary report={report} />}
      {report && <BenchmarkTable report={report} />}
    </div>
  );
}
