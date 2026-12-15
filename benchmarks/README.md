# CellProof Benchmark — `benchmark-workbooks`

Honest, reproducible measurement of the CellProof speculative tournament against a
single-shot Nexus call, on **10 open-license business workbooks** (6 untouched
third-party files + 4 clean-room MIT stress workbooks authored during the
buildathon). The Modal LibreOffice oracle is the sole source of expected values.

- [Composition](#composition)
- [Current status](#current-status)
- [How a run is measured](#how-a-run-is-measured)
- [Running the benchmark](#running-the-benchmark)
- [Results table](#results-table)
- [Honesty rules](#honesty-rules)
- [Known limitations](#known-limitations)

## Composition

`manifest.json` is the audited source of truth: provenance (`origin`,
`source_url`, `license`, `attribution`, `sha256`), pinned I/O refs, deliberate
traps and the single hero workbook. `packages/contracts` validates it on every
run, and `tests/manifest.test.ts` re-hashes every file.

| # | Workbook | Origin | License | Static formulas | Deliberate traps |
|---:|---|---|---|---:|---|
| 1 | `ironcalc_invoice.xlsx` | External (IronCalc) | Apache-2.0 OR MIT | 16 | TODAY/NOW, WORKDAY due date, SEQUENCE, VAT ROUND |
| 2 | `ironcalc_travel_expenses.xlsx` | External (IronCalc) | Apache-2.0 OR MIT | 32 | FILTER/UNIQUE, SUMIF, LARGE + INDEX/MATCH |
| 3 | `ironcalc_weekly_timesheet.xlsx` | External (IronCalc) | Apache-2.0 OR MIT | 45 | TODAY/NOW, SEQUENCE/ANCHORARRAY, SUMPRODUCT, ISOWEEKNUM |
| 4 | `easel_fy27_budget.xlsx` | External (run-easel) | MIT | 23 | chained `=C5+250` series, monthly SUM, fractional currency |
| 5 | `ironcalc_gantt_project_tracker.xlsx` | External (IronCalc) | Apache-2.0 OR MIT | 180 | TODAY/NOW, MINIFS, date serials, 120-column timeline |
| 6 | `closedxml_using_tables.xlsx` | External (ClosedXML) | MIT | 6 | structured refs, SUBTOTAL, DATE-serial age |
| 7 | **`b2b-print-quote-hero.xlsx`** | **Buildathon MIT (hero)** | **MIT** | **41** | **`VLOOKUP(...,TRUE)` #N/A below minimum, case-insensitive urgency lookup, blank-vs-0 fee, `IFERROR` #DIV/0!, ROUND half-away-from-zero** |
| 8 | `tiered-sales-commission.xlsx` | Buildathon MIT | MIT | 16 | tier boundaries, `_xlfn.IFS`, ROUNDUP, INT/MOD, clawback floor |
| 9 | `freight-zone-weight-tariff.xlsx` | Buildathon MIT | MIT | 13 | 2-D INDEX/MATCH, ROUNDUP volumetric weight, #N/A out of coverage, #DIV/0! |
| 10 | `loan-amortization-schedule.xlsx` | Buildathon MIT | MIT | 71 | PMT at 0%, per-row ROUND, IFERROR, 12-row chain |

Every file is macro-free and external-link-free (verified in the OOXML package).
All data is synthetic; no real PII. External workbooks were not modified.

### Tuesday 15-dic `/inspect` gate

`oracle-modal` was **not deployed yet** when this workbooks cohort was assembled,
so the live `/inspect` gate could not run. Every external workbook was instead
audited statically with `scripts/static_inspect.py` (sheet ranges, formula
functions, dependency refs, macro/external-link scan). The gate found that two
files are unit-test grids without business I/O and swapped them for the audited
substitutes, as `specs/04_EXCEL_TRAPS_AND_BENCHMARK_PLAN.md` instructs:

| Replaced | Reason | Substitute |
|---|---|---|
| `ironcalc_pmt_suite.xlsx` | 68-formula grid of PMT unit tests, no business I/O | `ironcalc_gantt_project_tracker.xlsx` |
| `closedxml_formulas_eval.xlsx` | 12-formula grid of formula-evaluation tests, no business I/O | `closedxml_using_tables.xlsx` |

The substitutes are kept in `workbooks/` (plus `apache_poi_multisheet_refs.xlsx`
as a spare) and are declared as audited substitutes in the fetch script. To run
the real gate once `oracle-modal` is live:

```bash
pnpm --filter benchmark-workbooks bench -- --inspect-only
# writes benchmarks/inspect-audit.json with the live InspectResponse summary
```

`manifest.json` marks every external entry `oracleInspectVerifiedAt: null` until
that command succeeds; do not publish benchmark numbers before updating it.

### Provenance and hash notes

- `workbooks/_fetch-report.json` records the upstream URL, expected hash and
  measured hash of every download.
- The SHA-256 printed in `specs/04 §3` for `closedxml_formulas_eval.xlsx` has 63
  hex characters (not a valid SHA-256). The 64-character value in this manifest
  was measured from the upstream file on 2026-12-15. That file is not part of the
  benchmark cohort.
- The 4 authored workbooks were written with `scripts/author-clean-room-workbooks.mjs`.
  A local LibreOffice 24.2.7.2 recalc filled cached values **for preview only**;
  the Modal oracle (LibreOffice 25.2.x) recalculates every case and is the only
  source of expected values. Re-running the authoring script changes the file
  hashes; update the manifest deliberately and re-run the tests.

## Current status

**No benchmark numbers have been measured yet.** `nexus-swarm-engine` and
`oracle-modal` were not running when this worktree was prepared, so the current
`results.json` is a pre-integration failure record: all 10 entries have
`casesExecuted: 0`, `verified: false` and an explicit `failureNotes` value
(`runner error: TypeError: fetch failed (engine http://127.0.0.1:8787)`). It is
committed as-is rather than deleted or padded, per the honesty rule. Regenerate
it once both services are live:

```bash
CELLPROOF_ENGINE_URL=http://127.0.0.1:8787 \
FIREWORKS_API_KEY=... \
pnpm --filter benchmark-workbooks bench -- --markdown
```

## How a run is measured

For each workbook the runner:

1. re-hashes the file and refuses to run if it differs from `manifest.json`;
2. calls `POST /api/workbooks/inspect` and validates the response against
   `@cellproof/contracts`;
3. resolves the manifest's pinned input/output refs against the oracle's
   suggested specs (synthesizing a conservative spec when `/inspect` misses a
   pinned ref, and recording that in `failureNotes`);
4. calls `POST /api/runs` once with `raceVsSingleShot: true`, so **single-shot
   and the tournament consume the exact same oracle case suite** (same 70/30
   `train`/`heldOut` split and seed);
5. consumes the SSE stream, validating every event against `RunSseEventSchema`,
   and assembles one `BenchmarkWorkbookResult`.

Metric definitions (all measured, never estimated):

| Field | Source |
|---|---|
| `casesExecuted` | `VerificationCertificate.casesExecuted` (fallback: `oracle_cases_generated.totalCases`) |
| `singleShot.*` | `run_completed.singleShotResult` + Nexus calls with `role: "single_shot"` |
| `tournament.verified` | `status: "verified"` **and** certificate `trainDivergences === 0` **and** `heldOutDivergences === 0` **and** `heldOutCases > 0` **and** no `#NAME?` in `baselineIntermediates` **and** the winning node is `verified` |
| `tournament.passedCases` / `residualDivergences` | winning (or best) `node_evaluated` + certificate |
| `timeToVerifiedMs` | wall clock from `POST /api/runs` to the winning/best `node_evaluated` event |
| `oracleLatencyMs` | `oracle_cases_generated.oracleLatencyMs` |
| `nexusLatencyMs` | sum of tournament-track `NexusCallTelemetry.latencyMs` |
| `totalTokens` | prompt + completion tokens; **null** if any call in that track lacks a token count |
| `turns` | number of Nexus calls in that track |
| `candidatesSpawned` / `candidatesRepaired` | tournament `node_spawned` events; repaired = `round > 0` |
| `servedModelsHistogram` | real `servedModel` values per track (`unknown` when null) |

The `#NAME?` baseline guard is enforced in `src/assemble.ts`: if any baseline
intermediate is `#NAME?`, the run can never be reported as verified.

## Running the benchmark

```bash
# prerequisites: nexus-swarm-engine on :8787, oracle-modal reachable by the engine
pnpm install
pnpm --filter @cellproof/contracts build

# all 10 workbooks
pnpm --filter benchmark-workbooks bench

# one workbook / finance tolerance / custom engine
pnpm --filter benchmark-workbooks bench -- --only b2b-print-quote-hero --tolerance finance
CELLPROOF_ENGINE_URL=https://engine.example pnpm --filter benchmark-workbooks bench

# README table from the last results.json (no run)
pnpm --filter benchmark-workbooks bench:markdown

# Tuesday /inspect gate
pnpm --filter benchmark-workbooks bench -- --inspect-only
```

Environment variables:

| Variable | Purpose |
|---|---|
| `CELLPROOF_ENGINE_URL` | engine base URL (default `http://127.0.0.1:8787`) |
| `FIREWORKS_API_KEY` | optional BYOK key, sent as `X-Fireworks-Api-Key` |
| `CELLPROOF_NEXUS_ENDPOINT` | endpoint recorded in the report |

**Rate limits:** without BYOK the engine allows 5 runs/IP/hour and a global
daily cap (`MAX_DAILY_SERVER_RUNS = 80`). A 10-workbook benchmark therefore needs
a BYOK key or spread-out runs; a `429` is recorded as a failed workbook, not
retried silently.

## Results table

Generated by `bench:markdown`; do not hand-edit. The table below is the current
(pre-integration) failure record and will be replaced by measured rows once the
engine and oracle are live.

<!-- BEGIN GENERATED BENCHMARK TABLE -->

<!-- Generated by `pnpm --filter benchmark-workbooks bench:markdown`. Do not edit by hand. -->

Report generated 2026-12-15T03:25:29.915Z. Nexus endpoint recorded in the report: `https://api.fireworks.ai/inference/v1/chat/completions` (model `auto`).

| Workbook | Origin | Domain | Cases | Single-shot | Tournament | Tokens (S/T) | Time (S/T ms) | Candidates (spawned/repaired) | Notes |
|---|---|---|---:|---|---|---|---:|---:|---|
| `ironcalc_invoice.xlsx` | External | B2B invoicing and accounts receivable | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `ironcalc_travel_expenses.xlsx` | External | Travel and expense tracking | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `ironcalc_weekly_timesheet.xlsx` | External | Weekly timesheet and month overview | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `easel_fy27_budget.xlsx` | External | Annual operating budget | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `ironcalc_gantt_project_tracker.xlsx` | External | Project planning and Gantt tracking | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `closedxml_using_tables.xlsx` | External | Contacts table with computed age and subtotals | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `b2b-print-quote-hero.xlsx` | Buildathon MIT | B2B print quoting | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `tiered-sales-commission.xlsx` | Buildathon MIT | Tiered sales commission | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `freight-zone-weight-tariff.xlsx` | Buildathon MIT | Freight zone and weight tariff | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |
| `loan-amortization-schedule.xlsx` | Buildathon MIT | Loan amortization | 0 | unverified · 0 passed · 0 div | unverified · 0 passed · 0 div | N/A / N/A | 0 / 0 | 0 / 0 | runner error: TypeError: fetch failed (engine http://127.0.0.1:8787); workbook was not measured |

`div` = residual divergences; `N/A` = the engine returned no real value.

> **Honesty disclosure:** *External* rows are untouched third-party open-license workbooks.
> *Buildathon MIT* rows are clean-room stress workbooks authored by this team, including the hero demo,
> and intentionally contain the traps listed in `benchmarks/manifest.json`.
> Failed or partial runs are kept in the table with their `failureNotes`; no metric is estimated, smoothed,
> or fabricated. `N/A` means the engine did not return a real value.

<!-- END GENERATED BENCHMARK TABLE -->

## Honesty rules

- Every row keeps its real `failureNotes`; failed workbooks are never removed,
  smoothed or re-run until they look good.
- `N/A` / `null` means the engine did not return a real value. Nothing is
  estimated, and no Nexus telemetry is hardcoded.
- `External` rows are untouched third-party files; `Buildathon MIT` rows are
  clean-room stress workbooks authored by this team, including the hero demo.
  This distinction is declared in the UI benchmark table, the video and this
  README.
- Volatile functions (`TODAY`, `NOW`) and dynamic arrays (`SEQUENCE`, `FILTER`,
  `UNIQUE`) are expected to produce oracle warnings/out-of-scope notes. They are
  reported, not hidden.

## Known limitations

- The live `/inspect` gate is still pending; `manifest.json` marks it explicitly.
- `closedxml_using_tables.xlsx` is the weakest business-I/O workbook in the
  cohort (contacts table). It is declared, not disguised.
- The upstream timesheet ships with an empty Hours column, so its pinned inputs
  are empty cells and the runner synthesizes input specs for them.
- Some upstream totals are hardcoded constants (invoice `H28`, travel `E14`);
  they are deliberately not used as outputs, because they would measure nothing.
- `timeToVerifiedMs` is wall-clock event-arrival time, not an engine-internal
  timer; it includes SSE delivery overhead.

## Development

```bash
pnpm --filter benchmark-workbooks typecheck
pnpm --filter benchmark-workbooks test
pnpm --filter benchmark-workbooks workbooks:fetch   # re-download + verify external files
pnpm --filter benchmark-workbooks workbooks:author  # re-author the 4 MIT fixtures (needs soffice)
python3 benchmarks/scripts/static_inspect.py benchmarks/workbooks/<file>.xlsx
```
