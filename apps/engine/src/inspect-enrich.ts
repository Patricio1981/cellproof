/**
 * Pure, deterministic post-processing of the oracle's `InspectResponse`:
 *
 * 1. Global id de-duplication across `suggestedInputs` + `suggestedOutputs`. The oracle only
 *    de-duplicates within each list, so an input and an output can share an id (e.g. the
 *    `Loan Amortization Schedule` demo), which `POST /api/runs` then rejects with HTTP 400.
 * 2. Generic `enumOptions` inference for free-text string inputs used as the lookup key of
 *    `VLOOKUP` / `MATCH` / `XLOOKUP`: the options are the distinct non-empty strings in the
 *    first column of the referenced lookup range (no workbook-specific hardcoding).
 */
import type { CellRef, CellValue, InputFieldSpec, InspectResponse, OutputFieldSpec, SheetPreview } from "@cellproof/contracts";

const MIN_ENUM_OPTIONS = 2;
const MAX_ENUM_OPTIONS = 20;

// ------------------------------------------------------------------ ids

/** `'Tax & Discounts'!$B$9` → `tax_discounts_b9` (lowercase, `[a-z0-9_]` only). */
export function sheetCellSlug(cellRef: string): string {
  return cellRef
    .replace(/\$/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Makes every id unique across inputs followed by outputs. The first occurrence keeps its id;
 * later duplicates become `<id>_<sheet_cell_slug>`, then `<id>_<sheet_cell_slug>_2`, `_3`, …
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

// ------------------------------------------------------------------ refs

interface CellAddr {
  sheet: string;
  row: number;
  col: number;
}

function unquoteSheet(sheet: string): string {
  const s = sheet.trim();
  return s.startsWith("'") && s.endsWith("'") && s.length >= 2 ? s.slice(1, -1).replace(/''/g, "'") : s;
}

function colToNumber(letters: string): number {
  let col = 0;
  for (const ch of letters.toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return col;
}

function parseAddress(address: string): { row: number; col: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(address.trim());
  if (!m || !m[1] || !m[2]) return null;
  return { col: colToNumber(m[1]), row: Number.parseInt(m[2], 10) };
}

/** Splits `Sheet!A1` / `'My Sheet'!$A$1:$B$4` / `A1` into sheet (or `null`) + address part. */
function splitRef(ref: string): { sheet: string | null; address: string } {
  const bang = ref.lastIndexOf("!");
  if (bang < 0) return { sheet: null, address: ref.trim() };
  return { sheet: unquoteSheet(ref.slice(0, bang)), address: ref.slice(bang + 1).trim() };
}

function parseCell(ref: string, defaultSheet: string): CellAddr | null {
  const { sheet, address } = splitRef(ref);
  const a = parseAddress(address);
  return a ? { sheet: sheet ?? defaultSheet, ...a } : null;
}

function parseRange(ref: string, defaultSheet: string): { sheet: string; r0: number; r1: number; c0: number; c1: number } | null {
  const { sheet, address } = splitRef(ref);
  const [startRaw, endRaw, extra] = address.split(":");
  if (!startRaw || extra !== undefined) return null;
  // `'Sheet'!A1:'Sheet'!B4` style: strip a repeated sheet prefix on the end address.
  const start = parseAddress(startRaw);
  const end = parseAddress(endRaw === undefined ? startRaw : splitRef(endRaw).address);
  if (!start || !end) return null;
  return {
    sheet: sheet ?? defaultSheet,
    r0: Math.min(start.row, end.row),
    r1: Math.max(start.row, end.row),
    c0: Math.min(start.col, end.col),
    c1: Math.max(start.col, end.col),
  };
}

const sameSheet = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// ------------------------------------------------------------------ formula scanning

const LOOKUP_CALL = /(?<![A-Za-z0-9_.])(?:_xlfn\.)?(VLOOKUP|MATCH|XLOOKUP)\s*\(/gi;

/** Top-level arguments of the call whose `(` is at `openIdx` (quotes and nesting aware). */
function callArgs(formula: string, openIdx: number, max: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = openIdx + 1; i < formula.length; i++) {
    const ch = formula[i]!;
    if (quote) {
      current += ch;
      if (ch === quote) {
        if (formula[i + 1] === quote) {
          current += formula[++i];
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === "(" || ch === "{") {
      depth++;
      current += ch;
    } else if (ch === ")" || ch === "}") {
      if (depth === 0) {
        args.push(current.trim());
        return args;
      }
      depth--;
      current += ch;
    } else if ((ch === "," || ch === ";") && depth === 0) {
      args.push(current.trim());
      if (args.length >= max) return args;
      current = "";
    } else {
      current += ch;
    }
  }
  return args;
}

export interface LookupUse {
  /** Sheet that holds the formula (unqualified refs resolve against it). */
  formulaSheet: string;
  key: string;
  range: string;
}

/** Every `VLOOKUP/MATCH/XLOOKUP(key, range, …)` call across all formula cells. */
export function findLookupUses(sheets: readonly SheetPreview[]): LookupUse[] {
  const uses: LookupUse[] = [];
  for (const sheet of sheets) {
    for (const cell of sheet.cells) {
      const formula = cell.rawFormula;
      if (!formula) continue;
      LOOKUP_CALL.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = LOOKUP_CALL.exec(formula)) !== null) {
        const [key, range] = callArgs(formula, m.index + m[0].length - 1, 2);
        if (key && range) uses.push({ formulaSheet: sheet.name, key, range });
      }
    }
  }
  return uses;
}

/** Distinct non-empty strings of the first column (or the only row) of a range, in table order. */
function lookupColumnValues(sheets: readonly SheetPreview[], range: NonNullable<ReturnType<typeof parseRange>>): string[] {
  const sheet = sheets.find((s) => sameSheet(s.name, range.sheet));
  if (!sheet) return [];
  const horizontal = range.r0 === range.r1 && range.c1 > range.c0;
  const picked = sheet.cells
    .filter((c) =>
      horizontal
        ? c.row === range.r0 && c.col >= range.c0 && c.col <= range.c1
        : c.col === range.c0 && c.row >= range.r0 && c.row <= range.r1,
    )
    .sort((a, b) => (horizontal ? a.col - b.col : a.row - b.row));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of picked) {
    if (c.cachedValue.kind !== "string") continue;
    const text = c.cachedValue.value.trim();
    if (text === "" || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    out.push(text);
  }
  return out;
}

/**
 * Enum options for a free-text string input, inferred from the lookup tables it keys into.
 * Returns `null` unless there are 2–20 options and the default value is one of them
 * (trimmed, case-insensitive).
 */
export function inferEnumOptions(input: InputFieldSpec, sheets: readonly SheetPreview[], uses = findLookupUses(sheets)): string[] | null {
  if (input.valueType !== "string" || input.defaultValue.kind !== "string" || input.enumOptions?.length) return null;
  const target = parseCell(input.cellRef, "");
  if (!target || !target.sheet) return null;
  const wanted = input.defaultValue.value.trim().toLowerCase();
  for (const use of uses) {
    const key = parseCell(use.key, use.formulaSheet);
    if (!key || !sameSheet(key.sheet, target.sheet) || key.row !== target.row || key.col !== target.col) continue;
    const range = parseRange(use.range, use.formulaSheet);
    if (!range) continue;
    const options = lookupColumnValues(sheets, range);
    if (options.length < MIN_ENUM_OPTIONS || options.length > MAX_ENUM_OPTIONS) continue;
    if (!options.some((o) => o.toLowerCase() === wanted)) continue;
    return options;
  }
  return null;
}

// ------------------------------------------------------------------ entry point

export function enrichInspectResponse(inspect: InspectResponse): InspectResponse {
  const uses = findLookupUses(inspect.sheets);
  const withEnums: InputFieldSpec[] = inspect.suggestedInputs.map((input) => {
    const options = inferEnumOptions(input, inspect.sheets, uses);
    return options ? { ...input, valueType: "enum", enumOptions: options } : input;
  });
  const { inputs, outputs } = dedupeFieldIds<InputFieldSpec, OutputFieldSpec>(withEnums, inspect.suggestedOutputs);
  return { ...inspect, suggestedInputs: inputs, suggestedOutputs: outputs };
}

// ------------------------------------------------------------------ manifest-curated /inspect

/** `'Tax & Discounts'!$B$9` → `Tax & Discounts!B9` (unquoted sheet, no `$` anchors). */
export function normalizeCellRef(ref: string): string {
  const bang = ref.lastIndexOf("!");
  if (bang <= 0) return ref.replace(/\$/g, "");
  const sheet = unquoteSheet(ref.slice(0, bang)).replace(/\$/g, "");
  return `${sheet}!${ref.slice(bang + 1).replace(/\$/g, "")}`;
}

interface CellLocation {
  sheetName: string;
  row: number;
  col: number;
  cell: SheetPreview["cells"][number];
}

function indexSheetCells(inspect: InspectResponse): Map<string, CellLocation> {
  const index = new Map<string, CellLocation>();
  for (const sheet of inspect.sheets) {
    for (const cell of sheet.cells) {
      if (!index.has(normalizeCellRef(cell.ref))) {
        index.set(normalizeCellRef(cell.ref), { sheetName: sheet.name, row: cell.row, col: cell.col, cell });
      }
    }
  }
  return index;
}

/** Nearest non-empty text cell to the left of `location` on its row (trailing `:` stripped). */
function labelToTheLeft(sheets: readonly SheetPreview[], location: CellLocation): string | null {
  const wanted = location.sheetName.toLowerCase();
  const sheet = sheets.find((s) => s.name.toLowerCase() === wanted);
  if (!sheet) return null;
  const textByCol = new Map<number, string>();
  for (const cell of sheet.cells) {
    if (cell.row !== location.row || cell.col >= location.col || cell.cachedValue.kind !== "string") continue;
    const text = cell.cachedValue.value.trim().replace(/:\s*$/, "").trim();
    if (text !== "") textByCol.set(cell.col, text);
  }
  for (let col = location.col - 1; col >= 1; col--) {
    const text = textByCol.get(col);
    if (text !== undefined) return text;
  }
  return null;
}

/** Business id from a label (`Order Total` → `order_total`), or `null` when unusable. */
function labelSlug(label: string | null): string | null {
  if (!label) return null;
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return slug !== "" ? slug : null;
}

function inputValueTypeOf(value: CellValue): InputFieldSpec["valueType"] {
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

function outputValueTypeOf(value: CellValue): OutputFieldSpec["valueType"] {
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

function synthesizeInputSpec(ref: string, location: CellLocation | undefined, sheets: readonly SheetPreview[]): InputFieldSpec {
  const cached: CellValue = location?.cell.cachedValue ?? { kind: "empty" };
  const label = (location ? labelToTheLeft(sheets, location) : null) ?? (location?.cell.ref ?? ref);
  return {
    id: labelSlug(label) ?? `in_${sheetCellSlug(ref)}`,
    cellRef: (location?.cell.ref ?? ref) as InputFieldSpec["cellRef"],
    label,
    valueType: inputValueTypeOf(cached),
    defaultValue: cached.kind === "error" ? { kind: "empty" } : cached,
    allowEmpty: true,
    allowInvalid: true,
  };
}

function synthesizeOutputSpec(
  ref: string,
  location: CellLocation | undefined,
  sheets: readonly SheetPreview[],
  dependencies: ReadonlyMap<string, CellRef[]>,
): OutputFieldSpec {
  const cached: CellValue = location?.cell.cachedValue ?? { kind: "empty" };
  const label = (location ? labelToTheLeft(sheets, location) : null) ?? (location?.cell.ref ?? ref);
  const canonical = (location?.cell.ref ?? ref) as OutputFieldSpec["cellRef"];
  return {
    id: labelSlug(label) ?? `out_${sheetCellSlug(ref)}`,
    cellRef: canonical,
    label,
    valueType: outputValueTypeOf(cached),
    ...(location?.cell.numberFormat !== undefined ? { numberFormat: location.cell.numberFormat } : {}),
    ...(location?.cell.rawFormula !== undefined ? { formula: location.cell.rawFormula } : {}),
    dependencyRefs: dependencies.get(normalizeCellRef(canonical)) ?? dependencies.get(normalizeCellRef(ref)) ?? [],
  };
}

/**
 * Curates `suggestedInputs` / `suggestedOutputs` to exactly the manifest-pinned refs, in manifest
 * order. A ref the oracle already suggested keeps its spec verbatim; a ref the heuristic missed
 * gets a conservative spec synthesized from the real cell in `inspect.sheets` (label resolved to
 * the left on the same row, cachedValue, rawFormula, numberFormat, dependencyRefs). Call
 * `enrichInspectResponse` afterwards for id de-duplication and enum inference.
 */
export function curateInspectRefs(
  inspect: InspectResponse,
  inputRefs: readonly string[],
  outputRefs: readonly string[],
): InspectResponse {
  if (inputRefs.length === 0 || outputRefs.length === 0) return inspect;
  const cells = indexSheetCells(inspect);
  const dependencies = new Map<string, CellRef[]>(
    Object.entries(inspect.dependencyGraph).map(([ref, deps]) => [normalizeCellRef(ref), deps] as const),
  );
  const suggestedInputs = new Map(inspect.suggestedInputs.map((f) => [normalizeCellRef(f.cellRef), f] as const));
  const suggestedOutputs = new Map(inspect.suggestedOutputs.map((f) => [normalizeCellRef(f.cellRef), f] as const));

  const byRef = <T extends { cellRef: string }>(seen: Set<string>, field: T, list: T[]): void => {
    const key = normalizeCellRef(field.cellRef);
    if (seen.has(key)) return; // a duplicated pinned ref keeps only its first occurrence
    seen.add(key);
    list.push(field);
  };

  const seenInputs = new Set<string>();
  const inputs: InputFieldSpec[] = [];
  for (const ref of inputRefs) {
    const normalized = normalizeCellRef(ref);
    const field = suggestedInputs.get(normalized) ?? synthesizeInputSpec(ref, cells.get(normalized), inspect.sheets);
    byRef(seenInputs, field, inputs);
  }
  const seenOutputs = new Set<string>();
  const outputs: OutputFieldSpec[] = [];
  for (const ref of outputRefs) {
    const normalized = normalizeCellRef(ref);
    const field = suggestedOutputs.get(normalized) ?? synthesizeOutputSpec(ref, cells.get(normalized), inspect.sheets, dependencies);
    byRef(seenOutputs, field, outputs);
  }
  if (inputs.length === 0 || outputs.length === 0) return inspect;
  return { ...inspect, suggestedInputs: inputs, suggestedOutputs: outputs };
}
