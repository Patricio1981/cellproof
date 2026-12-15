# Build with Fireworks Nexus — Session Log

All CellProof code is written during the Fireworks Ultra-fast Buildathon window
(Mon 2026-12-14 → Sun 2026-12-20 23:59 PST) through Fireworks Nexus CLIs
(`nexus claude` / `nexus opencode`, model `auto`). Cross-reviews of `git diff`
also run through Nexus in clean CLI sessions. No LLM outside Fireworks is used
to build or run the product.

Metrics in this log are **measured** unless explicitly marked as *estimated*.
Usage proofs come from `nexus claude usage --json` and the Fireworks Nexus web
dashboard (private screenshots are redacted before sharing).

## Log format

| Date (UTC-3) | Branch / worktree | Brief | CLI + model | What was built | Verification | Review |
|---|---|---|---|---|---|---|

## Sessions

### Day 1 — Mon 2026-12-14 — Brief 0: Bootstrap & frozen contracts

| Field | Value |
|---|---|
| Branch | `main` (no worktrees yet) |
| CLI | `nexus claude --model auto` |
| Scope | Monorepo bootstrap (`pnpm-workspace.yaml`, root `package.json`, `tsconfig.base.json`, `.gitignore`, this log) + `packages/contracts` (`@cellproof/contracts`) |
| Deliverables | Zod schemas + TS types for all frozen contracts (`specs/02_CONTRACTS.md` §1–§5), Equivalence Comparator (`compareCellValues`), `#NAME?` baseline guard, tolerance presets, `computeDecodeTokPerSec`, JSON Schema artifact (`packages/contracts/schemas/contracts.schema.json`) |
| Verification | `pnpm --filter @cellproof/contracts typecheck` · `build` · `pnpm contracts:schema` · `test` (`vitest run`) — see results below |
| Cross-review | Clean read-only audit via `opencode run` (Fireworks Nexus Auto) over the staged diff; surgical fixes applied for `WorkbookHashSchema`, `RuntimeCalculateResultSchema` and ISO-8601 local/offset timestamps |
| Nexus usage proof | Gate 1a + Gate 1b passed (verified 2026-12-14/15 UTC) — see below |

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

**Cross-review (verified 2026-12-15, 2026 UTC)**

- Clean read-only audit of the staged diff via `opencode run` (Fireworks Nexus Auto).
- Applied three surgical fixes: (1) `WorkbookHashSchema` now accepts uppercase hex,
  (2) added `RuntimeCellValueSchema` / `RuntimeCalculateResultSchema` so in-memory sandbox
  outputs keep `NaN`/`±Infinity` until `compareCellValues` reports `non_finite_number`,
  (3) ISO-8601 timestamps accept UTC, numeric offsets and local (no-offset) forms.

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

<!--
Template for subsequent sessions:

### Day N — <date> — <Brief>: <title>

| Field | Value |
|---|---|
| Branch | `feat/...` (git worktree) |
| CLI | `nexus claude --model auto` / `nexus opencode` |
| Scope | |
| Deliverables | |
| Verification | |
| Cross-review | |
| Nexus usage proof | |
-->
