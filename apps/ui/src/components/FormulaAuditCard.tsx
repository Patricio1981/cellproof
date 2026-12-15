import type { FormulaAudit } from "@cellproof/contracts";

export function isAuditBlocking(audit: FormulaAudit): boolean {
  return (
    audit.blockedFunctions.length > 0 ||
    audit.hasMacros ||
    audit.hasExternalLinks ||
    audit.blockingReasons.length > 0
  );
}

function Chip({ name, tone, title }: { name: string; tone: "green" | "amber" | "red"; title?: string }) {
  const styles = {
    green: "border-emerald-500/50 bg-emerald-500/15 text-emerald-200",
    amber: "border-amber-500/50 bg-amber-500/15 text-amber-200",
    red: "border-rose-500/60 bg-rose-500/20 text-rose-200",
  }[tone];
  return (
    <span className={`rounded border px-1.5 py-0.5 font-mono text-xs ${styles}`} title={title} data-tone={tone}>
      {name}
    </span>
  );
}

export function FormulaAuditCard({ audit }: { audit: FormulaAudit }) {
  const blocking = isAuditBlocking(audit);
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900 p-3" aria-label="Formula Audit">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-100">Formula Audit</h3>
        <span className={`text-xs ${blocking ? "text-rose-300" : "text-emerald-300"}`}>
          {blocking ? "Blocked — cannot be verified" : "Ready to verify"}
        </span>
      </div>

      {blocking && (
        <div role="alert" className="mt-2 rounded border border-rose-600 bg-rose-950/60 p-2 text-xs text-rose-100">
          <p className="font-semibold">This workbook cannot be turned into a verified app as-is:</p>
          <ul className="mt-1 list-disc pl-5">
            {audit.hasMacros && <li>Contains macros (VBA). Macros are never executed or translated.</li>}
            {audit.hasExternalLinks && <li>Contains links to external workbooks that the oracle cannot resolve.</li>}
            {audit.blockedFunctions.length > 0 && (
              <li>
                Unsupported functions:{" "}
                <span className="inline-flex flex-wrap gap-1 align-middle">
                  {audit.blockedFunctions.map((f) => (
                    <Chip key={f} name={f} tone="red" />
                  ))}
                </span>
              </li>
            )}
            {audit.blockingReasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-3 space-y-2">
        <div>
          <p className="text-[10px] uppercase tracking-wider text-slate-400">Supported</p>
          <div className="mt-1 flex flex-wrap gap-1">
            {audit.whitelistedFunctions.length === 0 ? (
              <span className="text-xs text-slate-500">No functions detected</span>
            ) : (
              audit.whitelistedFunctions.map((f) => <Chip key={f} name={f} tone="green" />)
            )}
          </div>
        </div>

        {audit.bestEffortFunctions.length > 0 && (
          <div>
            <p className="text-[10px] uppercase tracking-wider text-amber-300">Best effort</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {audit.bestEffortFunctions.map((f) => (
                <Chip
                  key={f}
                  name={f}
                  tone="amber"
                  title="Best effort: dynamic-array spill ranges are compared as evaluated snapshots"
                />
              ))}
            </div>
            <p className="mt-1 text-xs text-amber-200/80">
              Dynamic-array (spill) results are verified only as the snapshot LibreOffice evaluates; spill-range
              resizing is not guaranteed.
            </p>
          </div>
        )}

        {audit.volatileFunctions.length > 0 && (
          <div>
            <p className="text-[10px] uppercase tracking-wider text-amber-300">Volatile</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {audit.volatileFunctions.map((f) => (
                <Chip key={f} name={f} tone="amber" title="Volatile: recalculates on every evaluation" />
              ))}
            </div>
            <p className="mt-1 text-xs text-amber-200/80">
              Volatile functions change on every recalculation; their values are treated as per-evaluation snapshots
              and may not be reproducible.
            </p>
          </div>
        )}

        {audit.warnings.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-amber-200/90">
            {audit.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
