# `@cellproof/engine` — nexus-swarm-engine

Node 24 + TypeScript (Hono) service that turns an inspected `.xlsx` into a verified TypeScript
`calculate()` via a speculative tournament on Fireworks Nexus Auto (`model: "auto"`), using
`services/oracle-modal` (LibreOffice Calc) as the only source of truth.
All wire types come from `@cellproof/contracts`.

## API (`API_ROUTES`)

| Route | Notes |
|---|---|
| `GET /health` | Liveness + config flags (never exposes keys). |
| `POST /api/workbooks/inspect` | `multipart/form-data` (`file`) or JSON `{ demoWorkbookId }` (resolved via `<BENCHMARKS_DIR>/manifest.json`) → proxied to oracle `/inspect` → `InspectResponse`. |
| `POST /api/runs` | `StartRunRequest` → `202 { runId, streamUrl }`. `X-Fireworks-Api-Key` = BYOK (no limits). Without it the server key is used under **5 runs/IP/hour** and **`MAX_DAILY_SERVER_RUNS = 80`/UTC day** (`429` + `Retry-After`). |
| `GET /api/runs/:runId/events` | SSE (`data: <RunSseEvent JSON>`), full history then live; every event validated with `RunSseEventSchema`. |
| `POST /api/runs/:runId/verify-live` | Candidate in sandbox + oracle `/evaluate-batch` (`caseId: "live"`, formula-only `intermediateRefs`) → `VerifyLiveResponse`. |
| `GET /api/runs/:runId/export` | `cellproof-<workbook>.zip`: `src/calculate.ts`, `src/ui-config.json`, `tests/calculate.test.ts` (every train + held-out oracle case), `verification-certificate.json`, `package.json` (vitest + typescript), `tsconfig.json`, `README.md`. |
| `GET /api/benchmarks` | `<BENCHMARKS_DIR>/results.json` (validated) or an empty valid `BenchmarkReport`. |
| `GET /api/replays/:demoWorkbookId` | Labelled replay (`isRecordedReplay: true`) of `replays/<id>.jsonl` + `<id>.meta.json`; registers an in-memory run (artifact + certificate + inspect) so verify-live/export keep working. `?speed=0` = instant. 404 if unknown. |
| `GET /*` | Serves `apps/ui/dist` (SPA fallback) when present. |

## Pipeline

1. **Cases** (`case-generator.ts`): ~50–80 deterministic cases (baseline, 0/-1/min/max/min-1/max+1, .5/.005, large/small, empty, enum options + case variants, `""`, `__NON_EXISTENT__`, boundary pairs, seeded mixes) + ≤30 Nexus fuzz cases; out-of-domain values only when `allowInvalid`/`allowEmpty`. Stratified **70/30 train/held-out** split, seed `20261214`, `baseline` always train.
2. **Oracle**: one `/evaluate-batch` with `captureIntermediatesForCaseIds: ["baseline"]`. **`#NAME?` guard**: baseline `#NAME?` outputs are flagged unsupported, and an oracle `#NAME?` never counts as a match.
3. **Sandbox** (`sandbox.ts` + `sandbox-worker.mjs`): esbuild → CJS; `new Worker(…, { env: {}, resourceLimits })`; `vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } })` with constructor back-doors poisoned; JSON-only boundary; 100 ms/case, 2000 ms/batch (`worker.terminate()`). Non-finite numbers survive in memory (`RuntimeCalculateResultSchema`) and are serialized as strings + `runtimeError` in `DivergenceExample`s.
4. **Tournament** (`tournament.ts`): 6 concurrent round-0 candidates (2× each strategy) → early win only with 0 train **and** 0 held-out divergences → train-only Top-2 → 2 repair rounds with ≤8 **train** counterexamples. `overfit_held_out` is terminal. Otherwise `unverified` + "No verified implementation found".
5. **Telemetry** (`nexus-client.ts`): stream with `include_usage`, automatic non-stream fallback; only real `model`/`usage`/`cost` fields are recorded (`null` otherwise).

## Replays — IMPORTANT

`replays/b2b-print-quote-hero.*` is a **placeholder fixture** (`"source": "placeholder_fixture"`): it
contains no Nexus calls and no LibreOffice results, and its certificate is `unverified`. Before judging,
record a real capture: run the engine with `RECORD_REPLAYS_DIR=/some/dir`, do a live hero run, then copy
the generated `<id>.jsonl` / `<id>.meta.json` over the placeholder files (renamed to `b2b-print-quote-hero.*`).

## Develop

```bash
pnpm --filter @cellproof/engine typecheck
pnpm --filter @cellproof/engine test
pnpm --filter @cellproof/engine build && ORACLE_MODAL_URL=… pnpm --filter @cellproof/engine start
```

Environment: see `.env.example`.

## Deploy (Fly.io)

From the repository root (not run as part of this task):

```bash
fly secrets set FIREWORKS_API_KEY=… ORACLE_MODAL_URL=… --config apps/engine/fly.toml
fly deploy --config apps/engine/fly.toml --dockerfile apps/engine/Dockerfile \
           --ignorefile apps/engine/Dockerfile.dockerignore .
```

`fly.toml` keeps one machine always on (`auto_stop_machines = "off"`, `min_machines_running = 1`)
because runs live in memory.
