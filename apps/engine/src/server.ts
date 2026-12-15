/**
 * nexus-swarm-engine entry point.
 */
import { serve } from "@hono/node-server";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { NexusClient } from "./nexus-client.js";
import { HttpOracleClient, UnconfiguredOracleClient } from "./oracle-client.js";

const config = loadConfig();
const oracle = config.oracleUrl ? new HttpOracleClient(config.oracleUrl) : new UnconfiguredOracleClient();
const { app } = createApp({
  config,
  oracle,
  llmFactory: (apiKey) => new NexusClient({ apiKey }),
});

serve({ fetch: app.fetch, port: config.port, hostname: "0.0.0.0" }, (info) => {
  console.log(
    `[engine] listening on :${info.port} · oracle=${config.oracleUrl ? "configured" : "MISSING (set ORACLE_MODAL_URL)"} · serverKey=${config.serverApiKey ? "configured" : "absent (BYOK/replay only)"} · ui=${config.uiDistDir ?? "not served"}`,
  );
});
