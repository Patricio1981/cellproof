import type { VerificationCertificate } from "@cellproof/contracts";
import { formatInt, matchesStatement } from "../lib/cells";

export function certificateHeadline(cert: VerificationCertificate): string {
  return `${matchesStatement(cert.oracleVersion)} — Verified on ${cert.heldOutCases} unseen held-out cases (seed ${cert.seed})`;
}

export function CertificateCard({
  certificate,
  exportHref,
}: {
  certificate: VerificationCertificate;
  exportHref: string | null;
}) {
  const verified = certificate.status === "verified";
  return (
    <section
      className={`rounded-lg border p-3 ${verified ? "border-emerald-600 bg-emerald-950/30" : "border-rose-600 bg-rose-950/40"}`}
      aria-label="Verification Certificate"
    >
      <h3 className="text-sm font-semibold text-slate-100">Verification Certificate</h3>
      {verified ? (
        <p className="mt-1 text-sm font-semibold text-emerald-200" data-testid="certificate-headline">
          {certificateHeadline(certificate)}
        </p>
      ) : (
        <p className="mt-1 text-sm font-semibold text-rose-200">No verified implementation found</p>
      )}
      <p className="mt-1 text-xs text-slate-300">{certificate.honestStatement}</p>

      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-slate-300 sm:grid-cols-3">
        <div>
          <dt className="inline text-slate-400">Cases executed: </dt>
          <dd className="inline">{formatInt(certificate.casesExecuted)}</dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Train / held-out: </dt>
          <dd className="inline">
            {certificate.trainCases} / {certificate.heldOutCases}
          </dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Divergences: </dt>
          <dd className="inline">
            {certificate.trainDivergences} train + {certificate.heldOutDivergences} held-out
          </dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Tolerance: </dt>
          <dd className="inline">
            {certificate.tolerance.mode} (abs {certificate.tolerance.absTol}, rel {certificate.tolerance.relTol})
          </dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Seed: </dt>
          <dd className="inline">{certificate.seed}</dd>
        </div>
        <div>
          <dt className="inline text-slate-400">Generated: </dt>
          <dd className="inline">{certificate.generatedAt}</dd>
        </div>
      </dl>

      {certificate.testedDomainSummary.length > 0 && (
        <details className="mt-2 text-xs text-slate-300">
          <summary className="cursor-pointer text-slate-400">Tested input domain</summary>
          <ul className="mt-1 space-y-0.5 font-mono">
            {certificate.testedDomainSummary.map((d) => (
              <li key={d.inputId}>
                {d.inputId} ({d.cellRef}, {d.valueType}): {d.testedRangeOrValues}
              </li>
            ))}
          </ul>
        </details>
      )}

      {certificate.outOfScopeWarnings.length > 0 && (
        <div className="mt-2 rounded border border-amber-600/60 bg-amber-950/30 p-2 text-xs text-amber-200">
          <p className="font-semibold">Out of scope</p>
          <ul className="list-disc pl-5">
            {certificate.outOfScopeWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {exportHref && verified && (
        <a
          href={exportHref}
          download
          className="mt-3 inline-block rounded bg-slate-100 px-3 py-1.5 text-sm font-semibold text-slate-900 hover:bg-white"
        >
          Export Code &amp; Tests (.zip)
        </a>
      )}
    </section>
  );
}
