# CellProof

**Migrate Excel logic to code you own — with proof it matches.**

CellProof turns a business `.xlsx` spreadsheet into an executable oracle (LibreOffice Calc on Modal), runs a speculative tournament on Fireworks Nexus (`model: "auto"`), and produces readable, dependency-free TypeScript, a standalone offline calculator, and tests that verify equivalence case by case. Across the 10-workbook benchmark it verifies **8/10** workbooks with **0 divergences** over 80–106 adversarial test cases each, versus **2/10** for single-shot generation. At the case level, on the 9 workbooks both tracks can be compared on (excluding the `#NAME?`-guarded one), the tournament passes **99.4%** of oracle cases (**853/858**) versus **93.4%** (**801/858**) for single-shot.

**Why an LLM + verification instead of deterministic engines?**

- **SpreadsheetWeb / HyperFormula / formula engines** execute your workbook inside an opaque runtime engine — vendor lock-in or a black-box formula interpreter, with no clean maintainable codebase for your CI.
- **Microsoft Copilot App Builder / Power Apps** stay inside Microsoft's ecosystem without exporting an independent, dependency-free, test-backed module.
- **CellProof** uses a speculative tournament on **Fireworks Nexus Ultra-fast** (`model: "auto"`) to synthesize readable, dependency-free TypeScript you own and drop into your CI — backed by **proof of equivalence**: boundary + multi-factor fuzz + unseen held-out cases against real LibreOffice Calc, a verification certificate, deterministic lineage, and **Compare Live**.

**Fireworks Ultra-fast makes that reliability affordable.** Of the **93** Nexus calls recorded across the 10-workbook benchmark, **60/93** ran on Fireworks Ultra-fast open-weight models — **45× `deepseek-v4p1-flash-1017-ultrafast`** and **15× `deepseek-v4p1-flash-1214-ultrafast`** — alongside **32× `glm-5p3`** and **1× `glm-5p3-flash`**. Measured in [`benchmarks/results.json`](benchmarks/results.json), single-shot latencies run **22.6s–89.2s** and fail **8/10** workbooks, while the tournament verifies **8/10**; the tournament consumed **14.3×** the tokens of single-shot (~976,858 vs 68,206), and **60/93** Nexus calls on Ultra-fast models make parallel multi-branch generation with counterexample repair practical in minutes. The suite currently stands at **442 tests**.

Built for the **Fireworks Ultra-fast Buildathon — Indie Track** (Dec 14–20, 2026), 100% open-weight on Fireworks Nexus.

## Live Demo & Endpoints

| Service | URL |
|---|---|
| **Live App (Modal — primary)** | https://utcmitgol--cellproof.us-east.modal.run |
| Live App (Fly.io — alternative) | https://cellproof-engine.fly.dev |
| Oracle Service (Modal, LibreOffice Calc + pyuno) | https://utcmitgol--cellproof-oracle-modal-oracleservice-web.us-east.modal.run |

The primary endpoint is a single persistent Modal container ([`apps/engine/modal_app.py`](apps/engine/modal_app.py)): always warm, never scaled past one container (runs live in memory), and without the 5-minute machine cap of a Fly.io trial account. The Fly.io deployment ([`apps/engine/fly.toml`](apps/engine/fly.toml)) serves the same build. See [Deployment](#deployment).

The UI is the **Light Editorial Studio UI** with 1-click entry: **Load Hero Demo** (loads and inspects the bundled hero workbook in 1 click) and **Watch Recorded Replay (0 quota)**. It supports two modes:

- **Recorded Replay** — instant and consumes zero quota. Streams a labelled recording (`isRecordedReplay: true`) of the `b2b-print-quote-hero` live run; verify-live and export still work against the recorded artifact.
- **Live SSE Tournament** — runs the real speculative tournament against Fireworks Nexus Auto and streams progress over SSE. Server-key runs are rate-limited to **5 runs/IP/hour** and **80 runs/UTC day** globally; supply your own key (`X-Fireworks-Api-Key`, BYOK) to bypass those limits. If the stream drops, the client reconnects with `Last-Event-ID`.

The downloadable `.zip` now ships **8 files**, including `app.html` — a 100% offline standalone interactive app (zero external URLs, business labels resolved from workbook sheets, explicit `UNVERIFIED` warning / `RECORDED REPLAY` disclosure, headline KPI first and a one-click **Print Summary** button with clean print styles) — alongside `src/calculate.ts`, `tests/calculate.test.ts` (Vitest), and `verification-certificate.json`.

## Measured Benchmark Results

Measured 2026-12-15 against the live engine (`https://cellproof-engine.fly.dev`) with the live Modal oracle (LibreOffice 26.8.3.1). Single-shot and the tournament consume the exact same oracle case suite (same 70/30 train/held-out split and seed). Source: [`benchmarks/results.json`](benchmarks/results.json). This table and the numbers below come only from that recorded artifact; the Dec 16 post-deploy Modal smoke check on commit `793819c` is an ad-hoc live check and is not part of `benchmarks/results.json`.

> **Benchmark suite vs interactive suite.** The benchmark runner pins each workbook's input/output cells in [`benchmarks/manifest.json`](benchmarks/manifest.json) and uses a fixed seed, so its case counts are reproducible (e.g. **104** cases on the hero, **100** on `tiered-sales-commission`). Interactive Stage 1 runs use `/inspect` (curated from the manifest for bundled demos, plus deterministic multi-factor fuzzing), so their suite sizes depend on the active I/O selection and fuzzing budget rather than being fixed to a single constant (e.g. **110** cases on the hero and **110** on `tiered-sales-commission` with the default curated I/O); Recorded Replays stream a captured run (e.g. **103** cases in the hero replay). Both are real oracle suites; they are simply not the same set of cells. For the hero specifically: **104** cases in the benchmark suite recorded in [`benchmarks/results.json`](benchmarks/results.json), **103** cases (9 inputs) in the recorded replay artifact [`apps/engine/replays/b2b-print-quote-hero.jsonl`](apps/engine/replays/b2b-print-quote-hero.jsonl), and **110** cases (9 inputs / 14 outputs: 50 normal / 30 boundary / 30 fuzz) in an ad-hoc live Modal smoke check on commit `793819c` (Dec 16) — that smoke check is not part of `benchmarks/results.json`.

| Workbook | Origin | Cases | Single-shot | Tournament | Tokens (S/T) | Time (S/T ms) |
|---|---|---:|---|---|---:|---:|
| `ironcalc_invoice.xlsx` | External (Apache-2.0 OR MIT) | 80 | unverified · 78 passed · 2 div | **verified · 80 passed · 0 div** | 17,194 / 109,055 | 33,545 / 116,866 |
| `ironcalc_travel_expenses.xlsx` | External (Apache-2.0 OR MIT) | 80 | unverified · 72 passed · 8 div | **verified · 80 passed · 0 div** | 9,081 / 91,517 | 89,185 / 51,418 |
| `ironcalc_weekly_timesheet.xlsx` | External (Apache-2.0 OR MIT) | 106 | verified · 106 passed · 0 div | **verified · 106 passed · 0 div** | 6,340 / 104,887 | 60,208 / 104,412 |
| `easel_fy27_budget.xlsx` | External (MIT) | 102 | unverified · 101 passed · 1 div | **verified · 102 passed · 0 div** | 7,483 / 45,614 | 31,651 / 32,073 |
| `ironcalc_gantt_project_tracker.xlsx` | External (Apache-2.0 OR MIT) | 106 | verified · 106 passed · 0 div | **verified · 106 passed · 0 div** | 5,202 / 39,017 | 22,588 / 21,404 |
| `closedxml_using_tables.xlsx` | External (MIT) | 106 | unverified · 0 passed · 106 div | unverified · 0 passed · 106 div | 2,580 / 67,044 | 35,229 / 38,730 |
| `b2b-print-quote-hero.xlsx` (hero) | Buildathon MIT | 104 | unverified · 92 passed · 12 div | **verified · 104 passed · 0 div** | 4,994 / 103,850 | 44,224 / 32,857 |
| `tiered-sales-commission.xlsx` | Buildathon MIT | 100 | unverified · 85 passed · 15 div | **verified · 100 passed · 0 div** | 4,561 / 140,765 | 47,551 / 103,628 |
| `freight-zone-weight-tariff.xlsx` | Buildathon MIT | 80 | unverified · 71 passed · 9 div | **verified · 80 passed · 0 div** | 5,850 / 105,180 | 55,517 / 44,069 |
| `loan-amortization-schedule.xlsx` | Buildathon MIT | 100 | unverified · 90 passed · 10 div | unverified · 95 passed · 5 div | 4,921 / 169,929 | 48,768 / 57,953 |

**Totals:** Tournament **8/10 verified** (0 residual divergences each) vs single-shot **2/10 verified**. Paired case pass rate over the 9 comparable workbooks (`closedxml_using_tables.xlsx` excluded by the `#NAME?` baseline guard): Tournament **99.4%** (853/858) vs single-shot **93.4%** (801/858). Stage 4 computes this figure from `benchmarks/results.json` at render time.

The two non-verified workbooks are reported as-is:

- `closedxml_using_tables.xlsx` — 0/106 on both tracks. The `#NAME?` baseline guard fires (2 intermediate cells returned `#NAME?` at baseline), so no run can be recorded as verified.
- `loan-amortization-schedule.xlsx` — tournament reached 95/100 with 5 residual divergences (single-shot: 90/100, 10 divergences).

`div` = residual divergences. No metric is estimated or smoothed; `benchmarks/README.md` carries the full per-row notes and honesty rules.

## Architecture & Monorepo Layout

```text
packages/contracts/      @cellproof/contracts — frozen Zod schemas, TS types,
                         equivalence comparator, JSON Schema artifact
apps/engine/             @cellproof/engine — Hono service (Modal primary via
                         modal_app.py, Fly.io via fly.toml): Nexus Auto
                         speculative tournament, hermetic sandbox, oracle
                         orchestration, SSE API, ZIP exporter, recorded replays
apps/ui/                 @cellproof/ui — React Studio UI (ingest, tournament
                         stream, verification certificate, benchmark table)
services/oracle-modal/   FastAPI service on Modal — openpyxl static inspector +
                         LibreOffice Calc (pyuno primary, soffice fallback)
benchmarks/              10 open-license workbooks, manifest, runner, measured
                         results.json, honest benchmark README
```

Flow: upload or pick a workbook → `POST /api/workbooks/inspect` → Modal oracle inspects and suggests I/O refs → `POST /api/runs` generates deterministic + fuzz cases, evaluates them in LibreOffice, runs 6 initial concurrent tournament candidates (plus up to 4 repair candidates, up to 10 total spawned) on Fireworks Nexus Auto, repairs against train counterexamples, and evaluates each candidate in the sandbox against train + held-out oracle cases → verified TypeScript `calculate()` + web UI + downloadable ZIP with tests and certificate.

## Quickstart (Local Development & Tests)

Prerequisites: Node.js ≥ 24, pnpm 12.23.0, Python ≥ 3.11 with LibreOffice installed (for the oracle tests and local oracle).

```bash
# Python environment for the oracle (--system-site-packages exposes LibreOffice's pyuno)
python3 -m venv --system-site-packages .venv && ./.venv/bin/pip install -e "services/oracle-modal[test]"

# Install and verify the monorepo
pnpm install
pnpm build
pnpm typecheck
pnpm test

# Contracts JSON Schema (optional regeneration)
pnpm contracts:schema

# Oracle Python tests (real LibreOffice required, no mocks)
./.venv/bin/pytest -v services/oracle-modal

# Run the oracle locally (from services/oracle-modal)
../../.venv/bin/uvicorn cellproof_oracle.app:app --reload --port 8000

# Run the engine locally (from the repository root)
pnpm --filter @cellproof/engine build
ORACLE_MODAL_URL=http://127.0.0.1:8000 \
FIREWORKS_API_KEY=... \
pnpm --filter @cellproof/engine start

# Run the UI in dev mode
VITE_API_BASE=http://127.0.0.1:8080 pnpm --filter @cellproof/ui dev

# Benchmark (live engine + oracle)
CELLPROOF_ENGINE_URL=https://utcmitgol--cellproof.us-east.modal.run \
FIREWORKS_API_KEY=... \
pnpm --filter benchmark-workbooks bench -- --markdown
```

Single-package checks: `pnpm --filter @cellproof/contracts test`, `pnpm --filter @cellproof/engine test`, `pnpm --filter @cellproof/ui test`, `pnpm --filter benchmark-workbooks test`.

Current verified test suite total: **442 tests** (144 contracts + 129 engine + 119 UI + 26 benchmarks + 24 pytest).

## Deployment

The engine image builds the whole monorepo (contracts → engine → UI) and serves the API and Studio UI on port 8080. Runs are held in memory, so each target runs **exactly one** instance.

**Modal (primary)** — [`apps/engine/modal_app.py`](apps/engine/modal_app.py) (`APP_NAME = "cellproof-engine"`, label `cellproof`): one persistent container (`min_containers=1`, `max_containers=1`), up to 100 concurrent requests.

```bash
# from the repository root, with the Modal CLI authenticated (pip install modal)
modal secret create cellproof-engine-secrets FIREWORKS_API_KEY=... ORACLE_MODAL_URL=...
modal deploy apps/engine/modal_app.py
# → https://<workspace>--cellproof.modal.run
```

**Fly.io (alternative)** — [`apps/engine/fly.toml`](apps/engine/fly.toml) + [`apps/engine/Dockerfile`](apps/engine/Dockerfile):

```bash
fly secrets set FIREWORKS_API_KEY=... ORACLE_MODAL_URL=... --config apps/engine/fly.toml
fly deploy --config apps/engine/fly.toml --dockerfile apps/engine/Dockerfile \
           --ignorefile apps/engine/Dockerfile.dockerignore .
```

The oracle service in `services/oracle-modal/` is deployed separately on Modal (see its README).

## Explicit Limitations & Equivalence Scope

- **Equivalence target is LibreOffice Calc, not Microsoft Excel.** Verification means matching the Modal LibreOffice Calc oracle (LibreOffice 26.8.3.1 during the recorded benchmark) on the generated bounded input domain (train + held-out cases). It does not claim exhaustive equivalence over all possible inputs or Excel-specific behavior.
- **Structured table references are guarded.** Workbooks whose baseline intermediates return `#NAME?` (e.g. structured table refs in `closedxml_using_tables.xlsx`) are flagged and can never be reported as verified.
- **Volatile and dynamic-array functions** (`TODAY`, `NOW`, `SEQUENCE`, `FILTER`, `UNIQUE`) are reported as oracle warnings / out-of-scope notes, not hidden.
- **Oracle I/O heuristics are imperfect.** When `/inspect` misses a manifest-pinned ref, the benchmark runner synthesizes a conservative input/output spec and records it in `failureNotes`.
- **Partial convergence is possible.** `loan-amortization-schedule.xlsx` reached 95/100 with 5 residual divergences and is honestly reported as unverified.
- **Runs are in-memory** on a single always-on engine instance (one Modal container, or one Fly.io machine); replays are labelled recordings, not live calls.
- **Time metrics** (`timeToVerifiedMs`) are wall-clock event-arrival times including SSE delivery overhead; `nexusLatencyMs` sums per-call Nexus latency.
- **Token budget & baseline scope:** across the 10-workbook benchmark ([`benchmarks/results.json`](benchmarks/results.json)), the speculative tournament consumed `976,858` total tokens vs `68,206` for the 1-turn single-shot baseline (~14.3x), and the single-shot baseline does not receive the tournament's Excel-trap hints or iterative repair loop; a token-matched sequential-retry baseline with identical hints has not been run yet and is left as future work.
- **Divergence types (numeric value vs error-code mismatch):** [`benchmarks/results.json`](benchmarks/results.json) records aggregate residual divergences per workbook without splitting numeric value errors from error-code mismatches. In the recorded hero replay ([`apps/engine/replays/b2b-print-quote-hero.jsonl`](apps/engine/replays/b2b-print-quote-hero.jsonl), single-shot 83/103 with 20 divergences), 2 of the 8 captured sample divergences are valid-input failures (`urgency="rush"` / `"RUSH"`, where LibreOffice evaluates `0.15` on `Quote!D24`, `106.88` on `Quote!D25`, and Order Total `$859.92` on `Quote!D32` while single-shot returns `#N/A` / `#VALUE!`), and 6 are error-code propagation mismatches (`#VALUE!` where LibreOffice returns `#N/A` on invalid inputs).

## Disclosure

- **Prior work:** zero product code was written before the Dec 14–20, 2026 buildathon window (initial repository commit Dec 14, 2026). Pre-window ideation, architecture design, and spec review took place on Dec 13, 2026; no code from that planning exists in the repository.
- **AI assistance:** all repository code, tests, benchmarks, and documentation were authored and cross-reviewed during the buildathon window via Fireworks Nexus CLI (`claude` and `opencode` with model `auto`, 100% open-weight models), and all runtime inference runs exclusively on Fireworks Nexus Auto (`model: "auto"` at `https://api.fireworks.ai/inference/v1/chat/completions`). Antigravity was used as high-level architect and CLI orchestrator (not as code author), and the pre-window spec review on Dec 13 used Opus. [`BUILD_WITH_NEXUS.md`](BUILD_WITH_NEXUS.md) records the Day 1 Nexus setup/Brief 0 log (it does not log every subsequent session). No LLM outside these was used to build or run the product.
- **Datasets / workbooks:** 6 open-licensed external workbooks, unmodified, plus 4 clean-room MIT workbooks authored during this buildathon (including the `b2b-print-quote-hero` demo):
  - IronCalc — `ironcalc_invoice.xlsx`, `ironcalc_travel_expenses.xlsx`, `ironcalc_weekly_timesheet.xlsx`, `ironcalc_gantt_project_tracker.xlsx` — **Apache-2.0 OR MIT**
  - Easel (run-easel) — `easel_fy27_budget.xlsx` — **MIT**
  - ClosedXML — `closedxml_using_tables.xlsx` — **MIT**
  - Buildathon clean-room — `b2b-print-quote-hero.xlsx`, `tiered-sales-commission.xlsx`, `freight-zone-weight-tariff.xlsx`, `loan-amortization-schedule.xlsx` — **MIT**
  
  Provenance, source URLs, hashes, and attribution are recorded in [`benchmarks/manifest.json`](benchmarks/manifest.json); full license texts and attributions are in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md). All data is synthetic; no real PII.

## License

[MIT](LICENSE). Third-party workbooks keep their upstream licenses (MIT, or Apache-2.0 OR MIT) — see [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
