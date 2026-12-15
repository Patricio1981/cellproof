import type { CellRef, CellValue, InspectResponse, SheetCellPreview } from "@cellproof/contracts";
import { expandRef, indexByKey, isRangeRef, refToKey, type CellKey } from "./cells";

/**
 * Deterministic click-to-cell lineage.
 *
 * Traverses ONLY `InspectResponse.dependencyGraph` (the oracle's static graph).
 * The candidate's LLM-generated `trace` is never consulted here.
 * Range references (e.g. `'Tiered Rates'!A2:C40`) are expanded purely for grid highlighting.
 */

export interface LineageStep {
  /** Reference exactly as it appears in `dependencyGraph`. */
  ref: CellRef;
  /** BFS distance from the clicked output (0 = the output itself). */
  depth: number;
  isRange: boolean;
  /** Number of individual cells covered (1 for single cells). */
  cellCount: number;
  rangeTruncated: boolean;
  /** Direct upstream refs of this cell according to `dependencyGraph`. */
  upstream: CellRef[];
}

export interface LineageResult {
  root: CellRef;
  steps: LineageStep[];
  /** Every highlighted cell (root + upstream, ranges expanded). */
  highlightKeys: Set<CellKey>;
  rootKey: CellKey | null;
  /** Highlighted cell count per sheet name, for tab badges. */
  countsBySheet: Map<string, number>;
}

function buildGraphIndex(graph: Record<string, CellRef[]>): Map<CellKey, { ref: CellRef; upstream: CellRef[] }> {
  const index = new Map<CellKey, { ref: CellRef; upstream: CellRef[] }>();
  for (const [ref, upstream] of Object.entries(graph)) {
    const key = refToKey(ref);
    if (key) index.set(key, { ref: ref as CellRef, upstream });
  }
  return index;
}

export function computeLineage(graph: InspectResponse["dependencyGraph"], root: CellRef): LineageResult {
  const index = buildGraphIndex(graph);
  const highlightKeys = new Set<CellKey>();
  const steps: LineageStep[] = [];
  const seenRefs = new Set<string>();
  const visitedKeys = new Set<CellKey>();

  const rootKey = refToKey(root);
  const queue: Array<{ ref: CellRef; depth: number }> = [{ ref: root, depth: 0 }];

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    const { ref, depth } = item;
    const dedupe = isRangeRef(ref) ? `range:${ref}` : (refToKey(ref) ?? `raw:${ref}`);
    if (seenRefs.has(dedupe)) continue;
    seenRefs.add(dedupe);

    if (isRangeRef(ref)) {
      const expanded = expandRef(ref);
      if (!expanded) continue;
      expanded.keys.forEach((k) => highlightKeys.add(k));
      steps.push({
        ref,
        depth,
        isRange: true,
        cellCount: expanded.keys.length,
        rangeTruncated: expanded.truncated,
        upstream: [],
      });
      // Formula cells inside a referenced range still have their own graph entries.
      expanded.keys.forEach((k, i) => {
        if (visitedKeys.has(k)) return;
        const node = index.get(k);
        const cellRef = expanded.refs[i];
        if (node && cellRef && node.upstream.length > 0) {
          queue.push({ ref: node.ref, depth: depth + 1 });
        }
      });
      continue;
    }

    const key = refToKey(ref);
    if (!key) continue;
    visitedKeys.add(key);
    highlightKeys.add(key);
    const node = index.get(key);
    const upstream = node?.upstream ?? [];
    steps.push({ ref: node?.ref ?? ref, depth, isRange: false, cellCount: 1, rangeTruncated: false, upstream });
    for (const up of upstream) queue.push({ ref: up, depth: depth + 1 });
  }

  const countsBySheet = new Map<string, number>();
  for (const k of highlightKeys) {
    const sheet = k.split("\u0000")[0] ?? "";
    countsBySheet.set(sheet, (countsBySheet.get(sheet) ?? 0) + 1);
  }

  return { root, steps, highlightKeys, rootKey, countsBySheet };
}

export type LineageValueSource =
  | "libreoffice_baseline"
  | "libreoffice_live"
  | "input_value"
  | "workbook_constant"
  | "not_captured";

export interface LineageBreadcrumbItem {
  step: LineageStep;
  formula: string | undefined;
  value: CellValue | null;
  source: LineageValueSource;
}

/**
 * Attach real formulas (from the workbook) and real LibreOffice values to every lineage step.
 * Formula cells read their value from the oracle intermediates (baseline or live);
 * literal cells (inputs / constants) show the value stored in the workbook.
 */
export function buildBreadcrumb(
  lineage: LineageResult,
  sheets: InspectResponse["sheets"],
  intermediates: Record<string, CellValue> | null,
  intermediatesSource: "baseline" | "live",
  overrides?: Map<CellKey, CellValue>,
): LineageBreadcrumbItem[] {
  const cellIndex = new Map<CellKey, SheetCellPreview>();
  for (const sheet of sheets) {
    for (const cell of sheet.cells) {
      cellIndex.set(`${sheet.name}\u0000${cell.row}\u0000${cell.col}`, cell);
    }
  }
  const values = indexByKey(intermediates);

  return lineage.steps.map((step) => {
    if (step.isRange) return { step, formula: undefined, value: null, source: "workbook_constant" as const };
    const key = refToKey(step.ref);
    const cell = key ? cellIndex.get(key) : undefined;
    const formula = cell?.rawFormula;
    const oracleValue = key ? values.get(key) : undefined;
    if (oracleValue) {
      return {
        step,
        formula,
        value: oracleValue,
        source: intermediatesSource === "live" ? ("libreoffice_live" as const) : ("libreoffice_baseline" as const),
      };
    }
    if (!formula) {
      const override = key ? overrides?.get(key) : undefined;
      if (override) return { step, formula, value: override, source: "input_value" as const };
      return { step, formula, value: cell?.cachedValue ?? null, source: "workbook_constant" as const };
    }
    return { step, formula, value: null, source: "not_captured" as const };
  });
}
