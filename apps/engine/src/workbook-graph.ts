/**
 * Upstream closure over `InspectResponse.dependencyGraph`.
 *
 * `intermediateRefs` sent to the oracle contain ONLY formula cells of the upstream closure
 * (no constants, no ranges); ranges in the graph are expanded only to find the cells inside.
 */
import type { CellRef, InspectResponse, SheetCellPreview } from "@cellproof/contracts";

interface ParsedRef {
  sheet: string;
  /** Inclusive bounds, 1-indexed. */
  c1: number;
  r1: number;
  c2: number;
  r2: number;
}

function colToNum(col: string): number {
  let n = 0;
  for (const ch of col.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function normalizeSheetName(raw: string): string {
  const s = raw.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

/** Parses `Sheet!A1`, `'My Sheet'!$B$2:C10`. Returns null on anything else (e.g. whole columns). */
export function parseRef(ref: string): ParsedRef | null {
  const bang = ref.lastIndexOf("!");
  if (bang <= 0) return null;
  const sheet = normalizeSheetName(ref.slice(0, bang));
  const addr = ref.slice(bang + 1).replace(/\$/g, "").toUpperCase();
  const m = /^([A-Z]{1,3})(\d+)(?::([A-Z]{1,3})(\d+))?$/.exec(addr);
  if (!m) return null;
  const c1 = colToNum(m[1]!);
  const r1 = Number(m[2]);
  const c2 = m[3] ? colToNum(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) : r1;
  return { sheet, c1: Math.min(c1, c2), r1: Math.min(r1, r2), c2: Math.max(c1, c2), r2: Math.max(r1, r2) };
}

function cellKey(sheet: string, col: number, row: number): string {
  return `${sheet}\u0000${col}\u0000${row}`;
}

export function refKey(ref: string): string | null {
  const p = parseRef(ref);
  if (!p || p.c1 !== p.c2 || p.r1 !== p.r2) return null;
  return cellKey(p.sheet, p.c1, p.r1);
}

export interface UpstreamClosure {
  /** Formula cells (in deterministic sheet/row/col order) — these are the `intermediateRefs`. */
  formulaCells: SheetCellPreview[];
  /** Non-formula cells reached (constants, lookup tables, inputs). */
  constantCells: SheetCellPreview[];
}

export function upstreamClosure(inspect: InspectResponse, startRefs: string[], maxCells = 5000): UpstreamClosure {
  const sheetOrder = new Map(inspect.sheets.map((s, i) => [s.name, i]));
  const cells = new Map<string, SheetCellPreview>();
  const cellsBySheet = new Map<string, SheetCellPreview[]>();
  for (const sheet of inspect.sheets) {
    const list: SheetCellPreview[] = [];
    for (const c of sheet.cells) {
      cells.set(cellKey(sheet.name, c.col, c.row), c);
      list.push(c);
    }
    cellsBySheet.set(sheet.name, list);
  }
  const graph = new Map<string, CellRef[]>();
  for (const [ref, deps] of Object.entries(inspect.dependencyGraph)) {
    const k = refKey(ref);
    if (k) graph.set(k, deps as CellRef[]);
  }

  const visited = new Set<string>();
  const queue: string[] = [];
  const enqueueRef = (ref: string) => {
    const p = parseRef(ref);
    if (!p) return;
    if (p.c1 === p.c2 && p.r1 === p.r2) {
      queue.push(cellKey(p.sheet, p.c1, p.r1));
      return;
    }
    for (const c of cellsBySheet.get(p.sheet) ?? []) {
      if (c.col >= p.c1 && c.col <= p.c2 && c.row >= p.r1 && c.row <= p.r2) queue.push(cellKey(p.sheet, c.col, c.row));
    }
  };
  startRefs.forEach(enqueueRef);
  while (queue.length > 0 && visited.size < maxCells) {
    const k = queue.shift()!;
    if (visited.has(k)) continue;
    visited.add(k);
    for (const dep of graph.get(k) ?? []) enqueueRef(dep);
  }

  const formulaCells: SheetCellPreview[] = [];
  const constantCells: SheetCellPreview[] = [];
  for (const k of visited) {
    const c = cells.get(k);
    if (!c) continue;
    const isFormula = typeof c.rawFormula === "string" && c.rawFormula.length > 0;
    (isFormula ? formulaCells : constantCells).push(c);
  }
  const sheetOf = (c: SheetCellPreview) => normalizeSheetName(c.ref.slice(0, c.ref.lastIndexOf("!")));
  const order = (a: SheetCellPreview, b: SheetCellPreview) =>
    (sheetOrder.get(sheetOf(a)) ?? 0) - (sheetOrder.get(sheetOf(b)) ?? 0) || a.row - b.row || a.col - b.col;
  formulaCells.sort(order);
  constantCells.sort(order);
  return { formulaCells, constantCells };
}

/** Formula-only `intermediateRefs` for the given outputs (includes the output cells themselves). */
export function intermediateRefsFor(inspect: InspectResponse | null, outputRefs: string[]): CellRef[] {
  if (!inspect) return [];
  return upstreamClosure(inspect, outputRefs).formulaCells.map((c) => c.ref);
}
