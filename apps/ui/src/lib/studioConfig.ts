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

export function configFromInspect(inspect: InspectResponse): StudioConfig {
  return {
    inputs: inspect.suggestedInputs.map((i) => ({ ...i, enabled: true })),
    outputs: inspect.suggestedOutputs.map((o) => ({ ...o, enabled: true })),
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
