import type { VerificationCertificate } from "@cellproof/contracts";
import { formatInt, matchesStatement } from "../lib/cells";

const CATEGORY_ORDER = ["normal", "boundary", "fuzz", "invalid"] as const;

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
      className={`rounded-lg border p-3 ${verified ? "border-emerald-300 bg-emerald-50/60" : "border-rose-300 bg-rose-50/60"}`}
      aria-label="Verification Certificate"
      data-slot="certificate-card"
    >
      <h3 className="text-sm font-semibold text-stone-900">Verification Certificate</h3>
      {verified ? (
        <p className="mt-1 text-sm font-semibold text-emerald-800" data-testid="certificate-headline">
          {certificateHeadline(certificate)}
        </p>
      ) : (
        <p className="mt-1 text-sm font-semibold text-rose-800">No verified implementation found</p>
      )}
      <p className="mt-1 text-xs text-stone-700">{certificate.honestStatement}</p>
      <p className="mt-1 text-[11px] text-stone-600" data-testid="certificate-scope">
        Verification covers the {formatInt(certificate.casesExecuted)} oracle cases sampled within the tested input
        domain listed below ({CATEGORY_ORDER.map((c) => `${formatInt(certificate.casesByCategory[c] ?? 0)} ${c}`).join(" / ")}) —
        not every possible input.
      </p>

      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-stone-700 sm:grid-cols-3">
        <div>
          <dt className="inline text-stone-500">Cases executed: </dt>
          <dd className="inline">{formatInt(certificate.casesExecuted)}</dd>
        </div>
        <div data-testid="certificate-categories">
          <dt className="inline text-stone-500">Normal / boundary / fuzz / invalid: </dt>
          <dd className="inline tabular-nums">
            {CATEGORY_ORDER.map((c) => formatInt(certificate.casesByCategory[c] ?? 0)).join(" / ")}
          </dd>
        </div>
        <div>
          <dt className="inline text-stone-500">Train / held-out: </dt>
          <dd className="inline">
            {certificate.trainCases} / {certificate.heldOutCases}
          </dd>
        </div>
        <div>
          <dt className="inline text-stone-500">Divergences: </dt>
          <dd className="inline">
            {certificate.trainDivergences} train + {certificate.heldOutDivergences} held-out
          </dd>
        </div>
        <div>
          <dt className="inline text-stone-500">Tolerance: </dt>
          <dd className="inline">
            {certificate.tolerance.mode} (abs {certificate.tolerance.absTol}, rel {certificate.tolerance.relTol})
          </dd>
        </div>
        <div>
          <dt className="inline text-stone-500">Seed: </dt>
          <dd className="inline">{certificate.seed}</dd>
        </div>
        <div>
          <dt className="inline text-stone-500">Generated: </dt>
          <dd className="inline">{certificate.generatedAt}</dd>
        </div>
      </dl>

      {certificate.testedDomainSummary.length > 0 && (
        <details className="mt-2 text-xs text-stone-700">
          <summary className="cursor-pointer text-stone-600">Tested input domain</summary>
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
        <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">
          <p className="font-semibold">Out of scope</p>
          <ul className="list-disc pl-5">
            {certificate.outOfScopeWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {exportHref && verified && (
        <div className="mt-3">
          <a
            href={exportHref}
            download
            className="inline-block rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800"
          >
            Export Code &amp; Tests (.zip)
          </a>
          <p className="mt-1.5 text-[11px] text-stone-500" data-testid="export-offline-note">
            {
              'Includes standalone offline app.html, calculate.ts, Vitest suite & certificate. Interactive lineage ("Why this value?") and Compare Live require the connected LibreOffice oracle and are not included in the offline HTML.'
            }
          </p>
        </div>
      )}
    </section>
  );
}
