import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CONTRACT_SCHEMAS, buildContractsJsonSchema, serializeContractsJsonSchema } from "../src/index.js";

const artifactPath = resolve(dirname(fileURLToPath(import.meta.url)), "../schemas/contracts.schema.json");

describe("JSON Schema artifact", () => {
  it("is in sync with the Zod schemas (run `pnpm contracts:schema` to regenerate)", () => {
    expect(readFileSync(artifactPath, "utf8")).toBe(serializeContractsJsonSchema());
  });

  it("is deterministic", () => {
    expect(serializeContractsJsonSchema()).toBe(serializeContractsJsonSchema());
  });

  it("defines every named contract under $defs", () => {
    const doc = buildContractsJsonSchema();
    expect(doc.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(Object.keys(doc.$defs)).toEqual(Object.keys(CONTRACT_SCHEMAS));
    for (const name of [
      "CellValue",
      "InspectResponse",
      "EvaluateBatchRequest",
      "EvaluateBatchResponse",
      "VerificationCertificate",
      "RunSseEvent",
      "NexusCallTelemetry",
      "BenchmarkReport",
    ]) {
      expect(doc.$defs).toHaveProperty(name);
    }
  });

  it("contains only internal $refs that resolve to $defs", () => {
    const doc = buildContractsJsonSchema();
    const refs = JSON.stringify(doc).match(/"\$ref":"[^"]+"/g) ?? [];
    expect(refs.length).toBeGreaterThan(0);
    for (const raw of refs) {
      const ref = raw.slice('"$ref":"'.length, -1);
      expect(ref.startsWith("#/$defs/")).toBe(true);
      expect(doc.$defs).toHaveProperty(ref.slice("#/$defs/".length));
    }
  });

  it("encodes the RunSseEvent union with all 8 event types", () => {
    const sse = buildContractsJsonSchema().$defs["RunSseEvent"] as { oneOf?: unknown[]; anyOf?: unknown[] };
    expect((sse.oneOf ?? sse.anyOf)?.length).toBe(8);
  });
});
