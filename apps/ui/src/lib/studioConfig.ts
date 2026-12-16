import {
  TOLERANCE_PRESETS,
  type CellValue,
  type InputFieldSpec,
  type InspectResponse,
  type OutputFieldSpec,
  type StartRunRequest,
  type ToleranceMode,
} from "@cellproof/contracts";
import { refToKey, type CellKey } from "./cells";

export type EnabledInput = InputFieldSpec & { enabled: boolean };
export type EnabledOutput = OutputFieldSpec & { enabled: boolean };

export interface StudioConfig {
  inputs: EnabledInput[];
  outputs: EnabledOutput[];
  toleranceMode: ToleranceMode;
  raceVsSingleShot: boolean;
}

/** `'Tax & Discounts'!$B$9` → `tax_discounts_b9`. */
function sheetCellSlug(cellRef: string): string {
  return cellRef
    .replace(/\$/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Globally unique ids across inputs then outputs (mirrors the engine's inspect enrichment, so an
 * older engine or a cached inspect can never produce a `POST /api/runs` "ids must be unique" 400).
 * Later duplicates become `<id>_<sheet_cell_slug>`, then `_2`, `_3`, …
 */
export function dedupeFieldIds<I extends { id: string; cellRef: string }, O extends { id: string; cellRef: string }>(
  inputs: readonly I[],
  outputs: readonly O[],
): { inputs: I[]; outputs: O[] } {
  const used = new Set<string>();
  const unique = <T extends { id: string; cellRef: string }>(field: T): T => {
    if (!used.has(field.id)) {
      used.add(field.id);
      return field;
    }
    const slug = sheetCellSlug(field.cellRef);
    const base = slug ? `${field.id}_${slug}` : field.id;
    let candidate = base;
    for (let n = 2; used.has(candidate); n++) candidate = `${base}_${n}`;
    used.add(candidate);
    return { ...field, id: candidate };
  };
  return { inputs: inputs.map(unique), outputs: outputs.map(unique) };
}

export function configFromInspect(inspect: InspectResponse): StudioConfig {
  const { inputs, outputs } = dedupeFieldIds(inspect.suggestedInputs, inspect.suggestedOutputs);
  return {
    inputs: inputs.map((i) => ({ ...i, enabled: true })),
    outputs: outputs.map((o) => ({ ...o, enabled: true })),
    toleranceMode: "standard",
    raceVsSingleShot: true,
  };
}

function strip<T extends { enabled: boolean }>(item: T): Omit<T, "enabled"> {
  const { enabled: _enabled, ...rest } = item;
  return rest;
}

export function buildStartRunRequest(workbookHash: string, config: StudioConfig): StartRunRequest {
  return {
    workbookHash,
    inputs: config.inputs.filter((i) => i.enabled).map(strip),
    outputs: config.outputs.filter((o) => o.enabled).map(strip),
    tolerance: { ...TOLERANCE_PRESETS[config.toleranceMode] },
    raceVsSingleShot: config.raceVsSingleShot,
  };
}

export function roleKeys(config: StudioConfig | null): { inputKeys: Set<CellKey>; outputKeys: Set<CellKey> } {
  const inputKeys = new Set<CellKey>();
  const outputKeys = new Set<CellKey>();
  for (const i of config?.inputs ?? []) {
    const k = i.enabled ? refToKey(i.cellRef) : null;
    if (k) inputKeys.add(k);
  }
  for (const o of config?.outputs ?? []) {
    const k = o.enabled ? refToKey(o.cellRef) : null;
    if (k) outputKeys.add(k);
  }
  return { inputKeys, outputKeys };
}

export function defaultInputValues(inputs: InputFieldSpec[]): Record<string, CellValue> {
  const out: Record<string, CellValue> = {};
  for (const i of inputs) out[i.id] = i.defaultValue;
  return out;
}
