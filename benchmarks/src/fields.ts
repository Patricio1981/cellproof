/**
 * Resolve the exact input/output fields sent to `POST /api/runs`.
 *
 * The manifest pins audited refs. When `/inspect` suggests a field for that ref
 * we use the oracle's spec verbatim. When the heuristic misses a pinned ref we
 * synthesize a conservative spec from the sheet preview and say so in the
 * result's `failureNotes` — no silent substitution.
 */
import type {
  CellRef,
  CellValue,
  InputFieldSpec,
  InputValueType,
  InspectResponse,
  OutputFieldSpec,
  OutputValueType,
  SheetCellPreview,
} from "@cellproof/contracts";
import { normalizeCellRef, type ManifestEntry } from "./manifest.js";

export interface ResolvedFields {
  inputs: InputFieldSpec[];
  outputs: OutputFieldSpec[];
  notes: string[];
}

interface CellLocation {
  sheetName: string;
  preview: SheetCellPreview;
}

function indexCells(inspect: InspectResponse): Map<string, CellLocation> {
  const index = new Map<string, CellLocation>();
  for (const sheet of inspect.sheets) {
    for (const cell of sheet.cells) {
      index.set(normalizeCellRef(cell.ref), { sheetName: sheet.name, preview: cell });
    }
  }
  return index;
}

function indexDependencies(inspect: InspectResponse): Map<string, CellRef[]> {
  const index = new Map<string, CellRef[]>();
  for (const [ref, deps] of Object.entries(inspect.dependencyGraph)) {
    index.set(normalizeCellRef(ref), deps);
  }
  return index;
}

function sanitizeId(prefix: string, ref: string): string {
  return `${prefix}_${ref.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
}

function inputValueType(value: CellValue): InputValueType {
  switch (value.kind) {
    case "number":
      return "number";
    case "string":
      return "string";
    case "boolean":
      return "boolean";
    case "empty":
    case "error":
      return "number";
  }
}

function inputDefault(value: CellValue): CellValue {
  return value.kind === "error" ? { kind: "empty" } : value;
}

function outputValueType(value: CellValue): OutputValueType {
  switch (value.kind) {
    case "number":
      return "number";
    case "string":
      return "string";
    case "boolean":
      return "boolean";
    case "empty":
    case "error":
      return "mixed";
  }
}

function synthesizeInput(ref: CellRef, location: CellLocation | undefined, notes: string[]): InputFieldSpec {
  const cached = location?.preview.cachedValue ?? { kind: "empty" as const };
  if (!location) notes.push(`input ref ${ref} is not present in the workbook; using an empty number input`);
  else notes.push(`synthesized input spec for ${ref} (not suggested by /inspect)`);
  return {
    id: sanitizeId("in", ref),
    cellRef: (location?.preview.ref ?? ref) as CellRef,
    label: ref,
    valueType: inputValueType(cached),
    defaultValue: inputDefault(cached),
    allowEmpty: true,
    allowInvalid: true,
  };
}

function synthesizeOutput(
  ref: CellRef,
  location: CellLocation | undefined,
  dependencies: Map<string, CellRef[]>,
  notes: string[],
): OutputFieldSpec {
  const cached = location?.preview.cachedValue ?? { kind: "empty" as const };
  if (!location) notes.push(`output ref ${ref} is not present in the workbook; using a mixed empty output`);
  else notes.push(`synthesized output spec for ${ref} (not suggested by /inspect)`);
  const canonical = (location?.preview.ref ?? ref) as CellRef;
  const deps = dependencies.get(normalizeCellRef(canonical)) ?? dependencies.get(normalizeCellRef(ref)) ?? [];
  return {
    id: sanitizeId("out", ref),
    cellRef: canonical,
    label: ref,
    valueType: outputValueType(cached),
    ...(location?.preview.numberFormat ? { numberFormat: location.preview.numberFormat } : {}),
    ...(location?.preview.rawFormula ? { formula: location.preview.rawFormula } : {}),
    dependencyRefs: deps,
  };
}

function dedupeByRef<T extends { cellRef: CellRef }>(fields: T[], notes: string[], kind: string): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const field of fields) {
    const key = normalizeCellRef(field.cellRef);
    if (seen.has(key)) {
      notes.push(`duplicate ${kind} ref ${field.cellRef} was ignored`);
      continue;
    }
    seen.add(key);
    result.push(field);
  }
  return result;
}

function ensureUniqueIds(
  inputs: InputFieldSpec[],
  outputs: OutputFieldSpec[],
  notes: string[],
): { inputs: InputFieldSpec[]; outputs: OutputFieldSpec[] } {
  const seen = new Set<string>();
  const rename = <T extends InputFieldSpec | OutputFieldSpec>(field: T, kind: "input" | "output"): T => {
    if (!seen.has(field.id)) {
      seen.add(field.id);
      return field;
    }
    const originalId = field.id;
    const base = `${originalId}_${sanitizeId(kind, field.cellRef)}`;
    let candidate = base;
    let suffix = 2;
    while (seen.has(candidate)) candidate = `${base}_${suffix++}`;
    seen.add(candidate);
    notes.push(`duplicate ${kind} id ${originalId} for ${field.cellRef} was renamed to ${candidate}`);
    return { ...field, id: candidate };
  };
  return {
    inputs: inputs.map((field) => rename(field, "input")),
    outputs: outputs.map((field) => rename(field, "output")),
  };
}

export function resolveRunFields(entry: ManifestEntry, inspect: InspectResponse): ResolvedFields {
  const notes: string[] = [];
  const cells = indexCells(inspect);
  const dependencies = indexDependencies(inspect);

  const suggestedInputs = new Map(
    inspect.suggestedInputs.map((field) => [normalizeCellRef(field.cellRef), field] as const),
  );
  const suggestedOutputs = new Map(
    inspect.suggestedOutputs.map((field) => [normalizeCellRef(field.cellRef), field] as const),
  );

  const inputs = entry.input_refs.map((ref) => {
    const normalized = normalizeCellRef(ref);
    return suggestedInputs.get(normalized) ?? synthesizeInput(ref, cells.get(normalized), notes);
  });
  const outputs = entry.output_refs.map((ref) => {
    const normalized = normalizeCellRef(ref);
    return suggestedOutputs.get(normalized) ?? synthesizeOutput(ref, cells.get(normalized), dependencies, notes);
  });

  const pinnedInputs = new Set(entry.input_refs.map(normalizeCellRef));
  const pinnedOutputs = new Set(entry.output_refs.map(normalizeCellRef));
  const extraInputs = inspect.suggestedInputs.filter((field) => !pinnedInputs.has(normalizeCellRef(field.cellRef)));
  const extraOutputs = inspect.suggestedOutputs.filter((field) => !pinnedOutputs.has(normalizeCellRef(field.cellRef)));
  if (extraInputs.length > 0 || extraOutputs.length > 0) {
    notes.push(
      `/inspect also suggested ${extraInputs.length} input(s) and ${extraOutputs.length} output(s) not pinned by the manifest; they were not used`,
    );
  }

  const dedupedInputs = dedupeByRef(inputs, notes, "input");
  const dedupedOutputs = dedupeByRef(outputs, notes, "output");
  if (dedupedInputs.length === 0) throw new Error(`no usable input fields for ${entry.id}`);
  if (dedupedOutputs.length === 0) throw new Error(`no usable output fields for ${entry.id}`);
  const unique = ensureUniqueIds(dedupedInputs, dedupedOutputs, notes);
  return { inputs: unique.inputs, outputs: unique.outputs, notes };
}
