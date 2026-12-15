/**
 * Runtime configuration for nexus-swarm-engine (read once from the environment).
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Fixed Fireworks chat completions endpoint (Nexus Auto routing). */
export const NEXUS_ENDPOINT = "https://api.fireworks.ai/inference/v1/chat/completions";
/** Nexus Auto model id. */
export const NEXUS_MODEL = "auto" as const;

/** Server-key protection: runs per IP per rolling hour. */
export const RUNS_PER_IP_PER_HOUR = 5;
/** Server-key protection: global daily cap (UTC day). */
export const MAX_DAILY_SERVER_RUNS = 80;

/** Default deterministic 70/30 split seed. */
export const DEFAULT_SEED = 20261214;

/** Sandbox limits. */
export const SANDBOX_PER_CASE_TIMEOUT_MS = 100;
export const SANDBOX_PER_BATCH_TIMEOUT_MS = 2000;

const here = dirname(fileURLToPath(import.meta.url));
/** `apps/engine/src` and `apps/engine/dist` both sit two levels below the repo root's `apps/`. */
export const ENGINE_ROOT = resolve(here, "..");
export const REPO_ROOT = resolve(ENGINE_ROOT, "..", "..");

export interface EngineConfig {
  port: number;
  oracleUrl: string | null;
  serverApiKey: string | null;
  benchmarksDir: string;
  replaysDir: string;
  recordReplaysDir: string | null;
  uiDistDir: string | null;
  corsOrigin: string;
  maxDailyServerRuns: number;
  runsPerIpPerHour: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): EngineConfig {
  const uiDist = env.UI_DIST_DIR ? resolve(env.UI_DIST_DIR) : resolve(REPO_ROOT, "apps", "ui", "dist");
  return {
    port: Number(env.PORT ?? 8080),
    oracleUrl: env.ORACLE_MODAL_URL ? env.ORACLE_MODAL_URL.replace(/\/+$/, "") : null,
    serverApiKey: env.FIREWORKS_API_KEY && env.FIREWORKS_API_KEY.trim() !== "" ? env.FIREWORKS_API_KEY.trim() : null,
    benchmarksDir: resolve(env.BENCHMARKS_DIR ?? resolve(REPO_ROOT, "benchmarks")),
    replaysDir: resolve(env.REPLAYS_DIR ?? resolve(ENGINE_ROOT, "replays")),
    recordReplaysDir: env.RECORD_REPLAYS_DIR ? resolve(env.RECORD_REPLAYS_DIR) : null,
    uiDistDir: existsSync(resolve(uiDist, "index.html")) ? uiDist : null,
    corsOrigin: env.CORS_ORIGIN ?? "*",
    maxDailyServerRuns: MAX_DAILY_SERVER_RUNS,
    runsPerIpPerHour: RUNS_PER_IP_PER_HOUR,
  };
}
