import { describe, expect, it } from "vitest";
import type { InspectResponse } from "@cellproof/contracts";
import { resolveRunFields } from "../src/fields.js";
import { entryFixture, inspectFixture } from "./fixtures.js";

function inspectWith(overrides: Partial<InspectResponse>): InspectResponse {
  return { ...inspectFixture, ...overrides };
}

describe("resolveRunFields", () => {
  it("uses /inspect specs verbatim when the pinned refs match", () => {
    const inspect = inspectWith({
      suggestedInputs: [
        {
          id: "quantity",
          cellRef: "Sheet1!A1",
          label: "Quantity",
          valueType: "number",
          defaultValue: { kind: "number", value: 1 },
          allowEmpty: false,
          allowInvalid: false,
        },
      ],
      suggestedOutputs: [
        {
          id: "total",
          cellRef: "Sheet1!B1",
          label: "Total",
          valueType: "number",
          dependencyRefs: ["Sheet1!A1"],
        },
      ],
    });
    const fields = resolveRunFields(entryFixture, inspect);
    expect(fields.inputs).toEqual(inspect.suggestedInputs);
    expect(fields.outputs).toEqual(inspect.suggestedOutputs);
    expect(fields.notes).toEqual([]);
  });

  it("synthesizes a conservative spec and says so when /inspect misses a pinned ref", () => {
    const inspect = inspectWith({
      sheets: [
        {
          name: "Sheet1",
          maxRow: 1,
          maxCol: 2,
          cells: [
            {
              ref: "Sheet1!A1",
              row: 1,
              col: 1,
              cachedValue: { kind: "string", value: "Rush" },
              formattedValue: "Rush",
            },
            {
              ref: "Sheet1!B1",
              row: 1,
              col: 2,
              rawFormula: "UPPER(A1)",
              cachedValue: { kind: "string", value: "RUSH" },
              formattedValue: "RUSH",
            },
          ],
        },
      ],
      dependencyGraph: { "Sheet1!B1": ["Sheet1!A1"] },
    });
    const fields = resolveRunFields(entryFixture, inspect);
    expect(fields.inputs[0]).toMatchObject({
      cellRef: "Sheet1!A1",
      valueType: "string",
      defaultValue: { kind: "string", value: "Rush" },
      allowEmpty: true,
      allowInvalid: true,
    });
    expect(fields.outputs[0]).toMatchObject({
      cellRef: "Sheet1!B1",
      valueType: "string",
      formula: "UPPER(A1)",
      dependencyRefs: ["Sheet1!A1"],
    });
    expect(fields.notes).toEqual([
      "synthesized input spec for Sheet1!A1 (not suggested by /inspect)",
      "synthesized output spec for Sheet1!B1 (not suggested by /inspect)",
    ]);
  });

  it("normalizes quoted sheet names and reports unpinned suggestions", () => {
    const inspect = inspectWith({
      sheets: [
        {
          name: "Sheet 1",
          maxRow: 1,
          maxCol: 1,
          cells: [
            {
              ref: "Sheet 1!A1",
              row: 1,
              col: 1,
              cachedValue: { kind: "number", value: 5 },
              formattedValue: "5",
            },
            {
              ref: "Sheet 1!B1",
              row: 1,
              col: 2,
              rawFormula: "A1*2",
              cachedValue: { kind: "number", value: 10 },
              formattedValue: "10",
            },
          ],
        },
      ],
      suggestedInputs: [
        {
          id: "a1",
          cellRef: "Sheet 1!A1",
          label: "A1",
          valueType: "number",
          defaultValue: { kind: "number", value: 5 },
          allowEmpty: false,
          allowInvalid: false,
        },
        {
          id: "a2",
          cellRef: "Sheet 1!A2",
          label: "A2",
          valueType: "number",
          defaultValue: { kind: "number", value: 9 },
          allowEmpty: false,
          allowInvalid: false,
        },
      ],
      suggestedOutputs: [
        {
          id: "b1",
          cellRef: "Sheet 1!B1",
          label: "B1",
          valueType: "number",
          dependencyRefs: ["Sheet 1!A1"],
        },
      ],
    });
    const fields = resolveRunFields(
      { ...entryFixture, input_refs: ["'Sheet 1'!A1"], output_refs: ["'Sheet 1'!B1"] },
      inspect,
    );
    expect(fields.inputs).toHaveLength(1);
    expect(fields.inputs[0]?.cellRef).toBe("Sheet 1!A1");
    expect(fields.notes).toEqual([
      "/inspect also suggested 1 input(s) and 0 output(s) not pinned by the manifest; they were not used",
    ]);
  });

  it("renames colliding input/output ids deterministically and records a note", () => {
    const inspect = inspectWith({
      suggestedInputs: [
        {
          id: "total",
          cellRef: "Sheet1!A1",
          label: "Quantity",
          valueType: "number",
          defaultValue: { kind: "number", value: 1 },
          allowEmpty: false,
          allowInvalid: false,
        },
      ],
      suggestedOutputs: [
        {
          id: "total_output_Sheet1_B1",
          cellRef: "Sheet1!C1",
          label: "Other",
          valueType: "number",
          dependencyRefs: ["Sheet1!A1"],
        },
        {
          id: "total",
          cellRef: "Sheet1!B1",
          label: "Total",
          valueType: "number",
          dependencyRefs: ["Sheet1!A1"],
        },
      ],
    });
    const entry = {
      ...entryFixture,
      input_refs: ["Sheet1!A1"],
      output_refs: ["Sheet1!C1", "Sheet1!B1"],
    } as unknown as typeof entryFixture;
    const fields = resolveRunFields(entry, inspect);
    expect(fields.inputs[0]?.id).toBe("total");
    expect(fields.outputs[0]?.id).toBe("total_output_Sheet1_B1");
    // The deterministic rename collides with an existing output id, so a numeric suffix is appended.
    expect(fields.outputs[1]?.id).toBe("total_output_Sheet1_B1_2");
    const allIds = [...fields.inputs.map((i) => i.id), ...fields.outputs.map((o) => o.id)];
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(fields.notes).toEqual([
      "duplicate output id total for Sheet1!B1 was renamed to total_output_Sheet1_B1_2",
    ]);
  });

  it("throws instead of running with zero inputs", () => {
    const entry = { ...entryFixture, input_refs: [] } as unknown as typeof entryFixture;
    expect(() => resolveRunFields(entry, inspectFixture)).toThrow(/no usable input fields/);
  });
});
