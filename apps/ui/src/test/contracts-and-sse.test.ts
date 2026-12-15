import { describe, expect, it } from "vitest";
import {
  BenchmarkReportSchema,
  InspectResponseSchema,
  RunSseEventSchema,
  VerifyLiveResponseSchema,
} from "@cellproof/contracts";
import { createSseParser, decodeRunEvent } from "../lib/sse";
import { oracleLabel } from "../lib/cells";
import { benchmarkReport, buildRun, inspectFixture, liveResponse } from "./fixtures";

describe("fixtures conform to the frozen contracts", () => {
  it("validates inspect, run_completed, verify-live and benchmark payloads", () => {
    expect(InspectResponseSchema.safeParse(inspectFixture).success).toBe(true);
    expect(VerifyLiveResponseSchema.safeParse(liveResponse).success).toBe(true);
    expect(BenchmarkReportSchema.safeParse(benchmarkReport).success).toBe(true);
    for (const kind of ["verified", "unverified"] as const) {
      const completed = buildRun(kind).completed;
      const parsed = RunSseEventSchema.safeParse(completed);
      expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues)).toBe(true);
    }
  });
});

describe("SSE stream parser", () => {
  it("handles chunk boundaries, CRLF, comments and multi-line data", () => {
    const got: string[] = [];
    const p = createSseParser((m) => got.push(m.data));
    p.push(": keep-alive\r\nevent: message\r\nda");
    p.push('ta: {"a":1}\r\n\r\ndata: line1\ndata: line2\n');
    p.push("\n");
    p.end();
    expect(got).toEqual(['{"a":1}', "line1\nline2"]);
  });

  it("decodes known run events and ignores unknown payloads", () => {
    expect(decodeRunEvent("not json")).toBeNull();
    expect(decodeRunEvent('{"type":"heartbeat"}')).toBeNull();
    const ok = decodeRunEvent(JSON.stringify({ type: "node_pruned", nodeId: "n1", reason: "low score" }));
    expect(ok?.event.type).toBe("node_pruned");
    expect(ok?.schemaWarning).toBeUndefined();
    const off = decodeRunEvent(JSON.stringify({ type: "node_pruned", nodeId: "n1" }));
    expect(off?.schemaWarning).toMatch(/node_pruned/);
  });
});

describe("oracle naming", () => {
  it('always renders "LibreOffice Calc <version>" without duplication', () => {
    expect(oracleLabel("LibreOffice 24.2.7.2")).toBe("LibreOffice Calc 24.2.7.2");
    expect(oracleLabel("LibreOffice Calc 25.2.3")).toBe("LibreOffice Calc 25.2.3");
    expect(oracleLabel("25.2.3")).toBe("LibreOffice Calc 25.2.3");
  });
});
