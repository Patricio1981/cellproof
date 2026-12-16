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
    green: "border-emerald-200 bg-emerald-50 text-emerald-800",
    amber: "border-amber-300 bg-amber-50 text-amber-900",
    red: "border-rose-300 bg-rose-50 text-rose-800",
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
    <section className="rounded-lg border border-stone-200 bg-white p-3" aria-label="Formula Audit" data-slot="formula-audit">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-stone-900">Formula Audit</h3>
        <span className={`text-xs font-medium ${blocking ? "text-rose-700" : "text-emerald-700"}`}>
          {blocking ? "Blocked — cannot be verified" : "Ready to verify"}
        </span>
      </div>

      {blocking && (
        <div role="alert" className="mt-2 rounded-lg border border-rose-300 bg-rose-50 p-2 text-xs text-rose-900">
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
          <p className="text-[10px] uppercase tracking-wider text-stone-500">Supported</p>
          <div className="mt-1 flex flex-wrap gap-1">
            {audit.whitelistedFunctions.length === 0 ? (
              <span className="text-xs text-stone-500">No functions detected</span>
            ) : (
              audit.whitelistedFunctions.map((f) => <Chip key={f} name={f} tone="green" />)
            )}
          </div>
        </div>

        {audit.bestEffortFunctions.length > 0 && (
          <div>
            <p className="text-[10px] uppercase tracking-wider text-amber-700">Best effort</p>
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
            <p className="mt-1 text-xs text-amber-800/80">
              Dynamic-array (spill) results are verified only as the snapshot LibreOffice evaluates; spill-range
              resizing is not guaranteed.
            </p>
          </div>
        )}

        {audit.volatileFunctions.length > 0 && (
          <div>
            <p className="text-[10px] uppercase tracking-wider text-amber-700">Volatile</p>
            <div className="mt-1 flex flex-wrap gap-1">
              {audit.volatileFunctions.map((f) => (
                <Chip key={f} name={f} tone="amber" title="Volatile: recalculates on every evaluation" />
              ))}
            </div>
            <p className="mt-1 text-xs text-amber-800/80">
              Volatile functions change on every recalculation; their values are treated as per-evaluation snapshots
              and may not be reproducible.
            </p>
          </div>
        )}

        {audit.warnings.length > 0 && (
          <ul className="list-disc pl-5 text-xs text-amber-800/90">
            {audit.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
