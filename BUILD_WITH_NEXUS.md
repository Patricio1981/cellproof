# Build with Fireworks Nexus — Build Log (Days 1–4)

CellProof was built during the Fireworks Ultra-fast Buildathon window
(Mon 2026-12-14 → Sun 2026-12-20 23:59 PST). This log summarizes the Days 1–4
build journey from the repository's git history (`git log --oneline`), with
commit hashes and measured results.

## Workflow disclosure

- **Product code:** 100% of product code (contracts, oracle service, engine,
  UI, benchmark runner, tests) was written with **Claude Code via Fireworks
  Nexus Auto** (`model: "auto"`) and cross-reviewed with **OpenCode via
  Fireworks Nexus Auto** (`model: "auto"`) in clean CLI sessions.
- **Orchestration and QA:** **Antigravity** was used for architecture/spec
  orchestration and external QA audits (it did not author product code).
- **Runtime inference:** every live model call runs on Fireworks Nexus Auto
  (`model: "auto"` at `https://api.fireworks.ai/inference/v1/chat/completions`),
  routing across open-weight models including Fireworks Ultra-fast
  `deepseek-v4p1-flash-1017-ultrafast` and `deepseek-v4p1-flash-1214-ultrafast`.
- Metrics below are **measured** unless explicitly marked as *estimated*.
  Usage proofs come from `nexus claude usage --json` and the Fireworks Nexus
  web dashboard (private screenshots redacted before sharing).

## Log format

| Date (UTC-3) | Branch / worktree | Brief | CLI + model | What was built | Verification | Review |
|---|---|---|---|---|---|---|

## Sessions

### Day 1 — Mon 2026-12-14 → Tue 2026-12-15 — Contracts, oracle, engine, UI, 10-workbook benchmark

| Field | Value |
|---|---|
| Branch | `main`, `feat/oracle-modal`, `feat/engine`, `feat/ui`, `feat/benchmarks` |
| CLI | `nexus claude --model auto`, cross-review via `nexus opencode --model auto` |
| Commits | `ba73f5b`, `cee68fe`, `89cecd1`, `d51289c`, `c98a4f4`, `6b20554`, `f2d8cd7`, `679e3f6`, `6190d74`, `29128a5`, `59fb176`, `f09cdbb`, `cd5ca04` |
| Scope | Monorepo bootstrap (`pnpm-workspace.yaml`, root `package.json`, `tsconfig.base.json`), frozen `@cellproof/contracts`, LibreOffice oracle service, Nexus speculative-tournament engine, CellProof Studio UI, and 10-workbook benchmark harness |
| Deliverables | Zod schemas + TS types, equivalence comparator (`compareCellValues`), `#NAME?` baseline guard, tolerance presets, JSON Schema artifact (`packages/contracts/schemas/contracts.schema.json`); FastAPI `services/oracle-modal` with openpyxl static inspector + LibreOffice Calc (pyuno primary, soffice fallback); `apps/engine` with hermetic sandbox, 70/30 train/held-out tournament, SSE API, ZIP export, and live-captured `b2b-print-quote-hero` replay; React Studio UI (HUD, 4 stages, deterministic lineage); benchmark harness with 6 open-licensed external workbooks + 4 clean-room MIT workbooks and canonical Cohort B IDs |
| Verification | `pnpm --filter @cellproof/contracts typecheck` · `build` · `pnpm contracts:schema` · `test` (144 contracts tests); live Modal `/inspect` verification for 6 external workbooks (`59fb176`) |
| Cross-review | Clean read-only audit via `opencode run` (Fireworks Nexus Auto) over the staged diff; surgical fixes applied for `WorkbookHashSchema`, `RuntimeCalculateResultSchema` and ISO-8601 local/offset timestamps |

**Gate 1a — Nexus CLI + dashboard (verified 2026-12-14/15, 2026 UTC)**

- `nexus claude` and `nexus opencode` both report `on` with `model: "auto"`.
- `nexus claude usage --json` shows served model `glm-5p3-flash` on the smoke call.
- Fireworks Nexus web dashboard → `Analytics → Usage`: `13.71K` tokens recorded on the
  initial smoke check; Pro Pass active through Dec 23.

**Gate 1b — direct Fireworks API (verified 2026-12-15, 2026 UTC)**

- `POST https://api.fireworks.ai/inference/v1/chat/completions` with `"model": "auto"`,
  both non-stream and `stream: true` + `stream_options: { include_usage: true }`.
- Both returned HTTP 200 with a real `model` plus header `x-firerouter-served-model`,
  and usage fields `usage.prompt_tokens`, `usage.completion_tokens`, `usage.cost`,
  `usage.prompt_tokens_details.cached_tokens`, `usage.completion_tokens_details.reasoning_tokens`.
- Zero contract drift against the frozen telemetry schema.

**Results**

- typecheck: `tsc --noEmit` clean (src + tests, incl. type-level spec-conformance assertions)
- build: `tsc -p tsconfig.build.json` clean → `dist/`
- `pnpm contracts:schema`: regenerated `packages/contracts/schemas/contracts.schema.json` (in-sync test passes)
- vitest run: 5 files, 144 tests passed, 0 skipped (Vitest 4.1.12, Node 24.22.0, pnpm 12.23.0)

**Notes**

- Stack: TypeScript 5.9.3 (strict, NodeNext), Zod 4.6.7 (native `z.toJSONSchema`, draft 2020-12).
- `VerificationCertificate` and `NexusCallTelemetry` schemas enforce honesty invariants
  (count sums, `verified` ⇒ 0 train/held-out divergences and ≥ 1 held-out case, `ttftMs`
  null on non-stream, `servedModel` null when the raw model field is absent).
- `CellValueSchema` stays JSON wire-safe (finite numbers only); `RuntimeCellValueSchema`
  is the in-memory variant and is intentionally not part of the wire JSON Schema artifact.
- A test fails if `schemas/contracts.schema.json` drifts from the Zod schemas.
- Engine inference defaults set `reasoning_effort=low` and `max_tokens=16384` for Nexus
  Auto reasoning models (`f09cdbb`).

### Day 2 — Tue 2026-12-15 — Persistent Modal deployment, 8/10 live benchmark, Light Editorial UI

| Field | Value |
|---|---|
| Branch | `main` |
| CLI | `nexus claude --model auto`, cross-review via `nexus opencode --model auto` |
| Commits | `e9f03c2`, `680c087`, `b6b4f13`, `f91bc6a`, `daef0b6`, `d68969f`, `ffd31b1` |
| Scope | Persistent Modal deployment, verified live benchmark, Light Editorial UI with 1-click entry and standalone offline `app.html` |
| Deliverables | Persistent single-container Modal deployment (`apps/engine/modal_app.py`, `min_containers=1`, `max_containers=1`) with audit P0/P1/P2 fixes (`d68969f`); SSE reconnect with `Last-Event-ID`, unique field IDs, Stage 1/3 UX polish (`e9f03c2`); root `README.md` + MIT `LICENSE` (`f91bc6a`); Light Editorial Studio UI with 1-click **Try Hero Demo** / **Watch Instant Replay** and a 100% offline standalone `app.html` shipped inside the ZIP (`ffd31b1`) |
| Verification | Live benchmark recorded: **8/10** workbooks verified with **0 divergences** vs **2/10** single-shot; paired case pass rate **99.4%** (853/858) vs **93.4%** (801/858) over the 9 comparable workbooks (`b6b4f13`); UI tests, build, and typecheck green |
| Cross-review | `opencode run` (Fireworks Nexus Auto) over staged diffs; audit P0/P1/P2 findings resolved in `d68969f` |

**Measured benchmark highlights**

- Benchmark run against the live Modal engine and live Modal oracle (LibreOffice 26.8.3.1),
  recorded in `benchmarks/results.json` (104 cases on the hero). The recorded Hero replay
  artifact `apps/engine/replays/b2b-print-quote-hero.jsonl` is a separate 103-case recording;
  the Dec 16 post-deploy Modal smoke check on commit `793819c` is an ad-hoc live check and is
  not part of `benchmarks/results.json`.
- Measured in `benchmarks/results.json`: single-shot latencies 22.6s–89.2s fail 8/10
  workbooks while the tournament verifies 8/10; 60/93 Nexus calls on Ultra-fast models make
  parallel multi-branch generation with counterexample repair practical in minutes.
- **60/93** Nexus calls ran on Fireworks Ultra-fast models
  (45× `deepseek-v4p1-flash-1017-ultrafast`, 15× `deepseek-v4p1-flash-1214-ultrafast`),
  alongside 32× `glm-5p3` and 1× `glm-5p3-flash`.
- Non-verified workbooks reported as-is: `closedxml_using_tables.xlsx` (0/106 both tracks,
  `#NAME?` baseline guard) and `loan-amortization-schedule.xlsx` (95/100, 5 residual
  divergences).

### Day 3 — Wed 2026-12-16 — Swiss Ink theme, external audit resolution, verified live Hero runs

| Field | Value |
|---|---|
| Branch | `main` |
| CLI | `nexus claude --model auto`, cross-review via `nexus opencode --model auto` |
| Commits | `2b72461`, `4b21d8c`, `3c3c2f8`, `a6ec5a8`, `df13c88`, `b44a20a`, `793819c` |
| Scope | Swiss Ink theme, external audit resolution (Specs 14–16), Stage 3 business UX, benchmark transparency |
| Deliverables | Swiss Editorial + Bento Grid polish (`2b72461`); Swiss Ink theme locked with warm textured background and AA contrast (`4b21d8c`), cards tinted warm parchment `#F4EDE0` (`3c3c2f8`); external audit P0/P1 fixes, guardrails, typecheck and Chrome light-lock (`a6ec5a8`); compact HUD, Stage 3 business UX, demo narrative and benchmark transparency (`df13c88`); README update with standalone `app.html`, HyperFormula positioning, and benchmark caveats (`b44a20a`); Specs 14–16 fixes: `app.html` hidden badges + clean print CSS, manifest-curated `/inspect` for Hero (9 inputs / 14 outputs) and Loan Amortization Schedule, guaranteed deterministic multi-factor fuzz with case-insensitive enum domain, export `strictNullChecks`, and P1 diagnostics (`793819c`) |
| Verification | Ad-hoc live Modal smoke check on commit `793819c` (Dec 16, not part of `benchmarks/results.json`): 2/2 Hero runs verified **110/110** cases (9 inputs / 14 outputs: 50 normal / 30 boundary / 30 fuzz) in **59s–127s**, with **0 sandbox fails**; `pnpm --filter @cellproof/ui test`, `pnpm --filter @cellproof/ui build`, `pnpm -r typecheck` green |
| Cross-review | `opencode run` (Fireworks Nexus Auto) over staged diffs plus external QA audits via Antigravity; all reported P0/P1 findings resolved |

**Notes**

- Hero live runs now use the curated manifest inspect: **9 inputs / 14 outputs / 110 cases**
  (50 normal / 30 boundary / 30 fuzz). This **110-case Dec 16 post-deploy Modal smoke check**
  was run ad-hoc on commit `793819c`; it is distinct from the recorded benchmark artifact
  `benchmarks/results.json` (**104** hero cases) and the recorded replay artifact
  `apps/engine/replays/b2b-print-quote-hero.jsonl` (**103** hero cases).
- Ultra-fast inference is what makes the parallel tournament plus counterexample repair
  practical at interactive speed: measured in `benchmarks/results.json`, single-shot
  latencies of **22.6s–89.2s** fail **8/10** workbooks while the tournament verifies
  **8/10**, with **60/93** Nexus calls running on Ultra-fast models.

### Day 3 (late) & Day 4 — Wed 2026-12-16 → Thu 2026-12-17 — Ultra-fast telemetry, audit bugfix sweep, engine hardening & CI, unified positioning

| Field | Value |
|---|---|
| Branch | `main` |
| CLI | `nexus claude --model auto`, cross-review via `nexus opencode --model auto` |
| Commits | `9f7afb4`, `15bcaab`, `a1db341`, `ed7d7a5`, `3bc20b7`, `381b2db`, plus the unified positioning pass (Spec 22) |
| Scope | Ultra-fast telemetry surfacing, audit #2 P1/P2 resolution, E2E audit bugfix sweep, engine hardening & GitHub Actions CI, objective copy and Hero positioning |
| Deliverables | **Ultra-fast telemetry:** `Ultra-fast: n/N calls` badge and per-model median decode tok/s tooltips (`9f7afb4`, `15bcaab`). **Audit bugfix sweep (`a1db341`):** BYOK modal rendered via portal, `Final Payout` primary KPI curation, Stage 1 Cell Inspector reset, per-node `callIdPrefix` Nexus telemetry linking, and Stage 4 KPI tones & `nowrap`. **Engine hardening & CI (`ed7d7a5`):** Modal IP rate-limit + `CORS_ORIGIN`, static handler `400`/`404`/`/robots.txt`/inline SVG favicon, clean `422` for corrupt `.xlsx`, and GitHub Actions CI green at **440/440** tests. **Copy & positioning (`3bc20b7`, `381b2db`, plus Spec 22):** objective technical copy replacing promotional phrasing, Hero first-impression cleanup, and a unified positioning message across the Hero, `README.md`, and this log |
| Verification | `pnpm build && pnpm typecheck && pnpm test` — **440/440** tests green (144 contracts + 127 engine + 119 UI + 26 benchmarks + 24 pytest); GitHub Actions CI green |
| Cross-review | Every change built with **`nexus claude --model auto`** and cross-reviewed with **`nexus opencode --model auto`** (Fireworks Nexus Auto), plus external QA audits via Antigravity |

**Notes**

- **Eligibility:** on Dec 17, 2026 in `#get-help`, `Uzor | Fireworks CM` confirmed CellProof's official **Indie — Open-weight only** eligibility.
- **Workflow:** every change in this window — code, tests, CI, copy, and docs — was authored with `nexus claude --model auto` and cross-reviewed with `nexus opencode --model auto` before verification.
