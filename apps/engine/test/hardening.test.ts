/**
 * Spec 19 — surgical engine hardening: rate-limit IP identity, static SPA fallback /
 * malformed URLs / robots.txt / security headers, and clean 422s for corrupt uploads.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { STANDARD_TOLERANCE } from "@cellproof/contracts";
import { createApp, type AppDeps } from "../src/app.js";
import { ENGINE_ROOT, loadConfig, type EngineConfig } from "../src/config.js";
import { OracleError, type OracleClient } from "../src/oracle-client.js";
import { ServerKeyRateLimiter } from "../src/rate-limit.js";
import { CORRECT_CODE, FakeOracle, INPUTS, INSPECT, OUTPUTS, WORKBOOK_HASH, ScriptedLlm, fenced } from "./fixtures.js";

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

const runBody = JSON.stringify({
  workbookHash: WORKBOOK_HASH,
  inputs: INPUTS,
  outputs: OUTPUTS,
  tolerance: STANDARD_TOLERANCE,
  raceVsSingleShot: false,
});

// Fresh app per test with a tight limiter (2 runs per IP per hour) so the effective
// client identity is observable from the outside in a handful of requests.
function makeApp(deps: Partial<AppDeps> = {}, configOver: Partial<EngineConfig> = {}) {
  const config: EngineConfig = {
    ...loadConfig({}),
    serverApiKey: "server-key",
    benchmarksDir: mkdtempSync(join(tmpdir(), "cp-bench-")),
    replaysDir: join(ENGINE_ROOT, "replays"),
    recordReplaysDir: null,
    uiDistDir: null,
    ...configOver,
  };
  tmpDirs.push(config.benchmarksDir);
  const engine = createApp({
    config,
    oracle: new FakeOracle(),
    llmFactory: () => new ScriptedLlm(() => fenced(CORRECT_CODE)),
    executeRun: async () => {},
    rateLimiter: new ServerKeyRateLimiter(2, 1000),
    ...deps,
  });
  engine.workbooks.put({ workbookHash: WORKBOOK_HASH, filename: "toy-quote.xlsx", bytes: null, inspect: INSPECT, demoWorkbookId: null });
  return engine;
}

function startRun(app: ReturnType<typeof makeApp>["app"], headers: Record<string, string>) {
  return app.request("/api/runs", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: runBody });
}

const savedFlyAppName = process.env.FLY_APP_NAME;
beforeEach(() => {
  delete process.env.FLY_APP_NAME;
});
afterEach(() => {
  if (savedFlyAppName === undefined) delete process.env.FLY_APP_NAME;
  else process.env.FLY_APP_NAME = savedFlyAppName;
});

describe("rate-limit IP identity (clientIp)", () => {
  it("ignores fly-client-ip when FLY_APP_NAME is unset (spoofable header shares one bucket)", async () => {
    const { app } = makeApp();
    expect((await startRun(app, { "fly-client-ip": "1.1.1.1" })).status).toBe(202);
    expect((await startRun(app, { "fly-client-ip": "1.1.1.1" })).status).toBe(202);
    // A different spoofed Fly IP is still limited: the header is not the identity.
    const limited = await startRun(app, { "fly-client-ip": "2.2.2.2" });
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { scope: string }).scope).toBe("ip");
    // A real proxy header still distinguishes callers.
    expect((await startRun(app, { "x-forwarded-for": "3.3.3.3" })).status).toBe(202);
  });

  it("trusts fly-client-ip when FLY_APP_NAME is set (Fly.io deployment)", async () => {
    process.env.FLY_APP_NAME = "cellproof-engine";
    const { app } = makeApp();
    expect((await startRun(app, { "fly-client-ip": "1.1.1.1" })).status).toBe(202);
    expect((await startRun(app, { "fly-client-ip": "1.1.1.1" })).status).toBe(202);
    expect((await startRun(app, { "fly-client-ip": "1.1.1.1" })).status).toBe(429);
    // Distinct Fly IPs get distinct buckets.
    expect((await startRun(app, { "fly-client-ip": "2.2.2.2" })).status).toBe(202);
  });

  it("extracts the first IP from x-forwarded-for", async () => {
    const { app } = makeApp();
    expect((await startRun(app, { "x-forwarded-for": "9.9.9.9, 8.8.8.8" })).status).toBe(202);
    expect((await startRun(app, { "x-forwarded-for": "9.9.9.9, 8.8.8.8" })).status).toBe(202);
    expect((await startRun(app, { "x-forwarded-for": "9.9.9.9, 8.8.8.8" })).status).toBe(429);
    // The second (not the first) entry is a different bucket — proving the first entry is used.
    expect((await startRun(app, { "x-forwarded-for": "8.8.8.8" })).status).toBe(202);
  });

  it("falls back to x-real-ip when x-forwarded-for is absent", async () => {
    const { app } = makeApp();
    expect((await startRun(app, { "x-real-ip": "5.5.5.5" })).status).toBe(202);
    expect((await startRun(app, { "x-real-ip": "5.5.5.5" })).status).toBe(202);
    expect((await startRun(app, { "x-real-ip": "5.5.5.5" })).status).toBe(429);
    expect((await startRun(app, { "x-real-ip": "6.6.6.6" })).status).toBe(202);
  });
});

describe("static handler hardening", () => {
  function makeUiApp() {
    const uiDist = mkdtempSync(join(tmpdir(), "cp-ui-"));
    tmpDirs.push(uiDist);
    mkdirSync(join(uiDist, "assets"));
    writeFileSync(join(uiDist, "index.html"), "<!doctype html><html><body>CellProof Studio</body></html>");
    writeFileSync(join(uiDist, "assets", "app.js"), "console.log('app');");
    return makeApp({}, { uiDistDir: uiDist }).app;
  }

  it("returns 400 for malformed percent-escaped URLs", async () => {
    const app = makeUiApp();
    const res = await app.request("/%E0%A4%A");
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("Bad Request");
  });

  it("returns a real 404 for missing asset-like and favicon paths (never index.html)", async () => {
    const app = makeUiApp();
    for (const path of ["/assets/missing.js", "/favicon.ico", "/assets/nope.css"]) {
      const res = await app.request(path);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain("CellProof Studio");
    }
  });

  it("still falls back to index.html for extensionless SPA routes", async () => {
    const app = makeUiApp();
    const res = await app.request("/runs/abc");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("CellProof Studio");
  });

  it("serves /robots.txt as text/plain with nosniff", async () => {
    const app = makeUiApp();
    const res = await app.request("/robots.txt");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res.text()).toBe("User-agent: *\nAllow: /\n");
  });

  it("serves index.html with nosniff and no-cache", async () => {
    const app = makeUiApp();
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  it("serves /assets/* with nosniff and immutable caching", async () => {
    const app = makeUiApp();
    const res = await app.request("/assets/app.js");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/javascript");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });

  it("blocks path traversal outside the UI root with 404", async () => {
    const app = makeUiApp();
    expect((await app.request("/..%2F..%2Fpackage.json")).status).toBe(404);
  });
});

describe("clean 422 for corrupt .xlsx uploads", () => {
  function failingInspectOracle(err: unknown): OracleClient {
    return {
      inspect: () => Promise.reject(err),
      evaluateBatch: async () => {
        throw new Error("not used in this test");
      },
    };
  }

  async function uploadCorrupt(app: ReturnType<typeof makeApp>["app"]) {
    const form = new FormData();
    form.append("file", new File([Buffer.from("this is not a zip file")], "corrupt.xlsx"));
    return app.request("/api/workbooks/inspect", { method: "POST", body: form });
  }

  it("maps a 422 oracle rejection to HTTP 422 with the sanitized detail message", async () => {
    const { app } = makeApp({
      oracle: failingInspectOracle(new OracleError('Oracle /inspect returned HTTP 422: {"detail":"Not a valid zip file"}', 422)),
    });
    const res = await uploadCorrupt(app);
    expect(res.status).toBe(422);
    const raw = await res.text();
    expect(raw).not.toContain('{"detail":');
    const body = JSON.parse(raw) as { error: string };
    expect(body.error).toBe("Not a valid zip file");
  });

  it("maps a 400 oracle rejection to 422 with a clean fallback when no detail is extractable", async () => {
    const { app } = makeApp({
      oracle: failingInspectOracle(new OracleError("Oracle /inspect returned HTTP 400: pure garbage, not JSON", 400)),
    });
    const res = await uploadCorrupt(app);
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("Invalid or unreadable .xlsx workbook");
    expect(body.error).not.toContain("garbage");
  });

  it("still maps 503 to 503 and unexpected errors to 502", async () => {
    const down = makeApp({ oracle: failingInspectOracle(new OracleError("ORACLE_MODAL_URL is not configured", 503)) });
    expect((await uploadCorrupt(down.app)).status).toBe(503);
    const broken = makeApp({ oracle: failingInspectOracle(new Error("socket hang up")) });
    const res = await uploadCorrupt(broken.app);
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe("socket hang up");
  });
});
