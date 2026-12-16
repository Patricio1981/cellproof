import type { CellRef, CellValue, GeneratedUiConfig, InputValueType } from "@cellproof/contracts";

/** Normalized, quote-insensitive key for a single cell: `sheet␀row␀col`. */
export type CellKey = string;

export interface ParsedRef {
  sheet: string;
  /** Address part after `!`, without `$` anchors, e.g. `B18` or `A2:C40`. */
  address: string;
}

export interface CellCoord {
  row: number; // 1-indexed
  col: number; // 1-indexed
}

/** Safety cap so a whole-sheet range can never freeze the browser while highlighting. */
export const MAX_RANGE_CELLS = 20_000;

export function cellKey(sheet: string, row: number, col: number): CellKey {
  return `${sheet}\u0000${row}\u0000${col}`;
}

/** Split `'Tiered Rates'!A2:C40` into `{ sheet: "Tiered Rates", address: "A2:C40" }`. */
export function parseCellRef(ref: string): ParsedRef | null {
  const bang = ref.lastIndexOf("!");
  if (bang <= 0 || bang === ref.length - 1) return null;
  let sheet = ref.slice(0, bang).trim();
  const address = ref.slice(bang + 1).replace(/\$/g, "").trim().toUpperCase();
  if (sheet.startsWith("'") && sheet.endsWith("'") && sheet.length >= 2) {
    sheet = sheet.slice(1, -1).replace(/''/g, "'");
  }
  if (!sheet || !address) return null;
  return { sheet, address };
}

export function lettersToCol(letters: string): number {
  let col = 0;
  for (const ch of letters.toUpperCase()) {
    col = col * 26 + (ch.charCodeAt(0) - 64);
  }
  return col;
}

export function colToLetters(col: number): string {
  let n = col;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function parseA1(address: string): CellCoord | null {
  const m = /^([A-Z]{1,3})(\d+)$/.exec(address.replace(/\$/g, "").toUpperCase());
  if (!m || !m[1] || !m[2]) return null;
  return { col: lettersToCol(m[1]), row: Number.parseInt(m[2], 10) };
}

export function formatSheetName(sheet: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`;
}

export function toCellRef(sheet: string, row: number, col: number): CellRef {
  return `${formatSheetName(sheet)}!${colToLetters(col)}${row}` as CellRef;
}

export function isRangeRef(ref: string): boolean {
  const parsed = parseCellRef(ref);
  return parsed !== null && parsed.address.includes(":");
}

/** Key of a single-cell reference, or null for ranges / unparseable refs. */
export function refToKey(ref: string): CellKey | null {
  const parsed = parseCellRef(ref);
  if (!parsed) return null;
  const coord = parseA1(parsed.address);
  return coord ? cellKey(parsed.sheet, coord.row, coord.col) : null;
}

export interface ExpandedRange {
  sheet: string;
  keys: CellKey[];
  refs: CellRef[];
  truncated: boolean;
}

/**
 * Expand a reference (single cell or rectangular range) into individual cells.
 * UI-only: used for grid highlighting, never sent back to the engine.
 */
export function expandRef(ref: string, limit = MAX_RANGE_CELLS): ExpandedRange | null {
  const parsed = parseCellRef(ref);
  if (!parsed) return null;
  const [startAddr, endAddr] = parsed.address.split(":");
  if (!startAddr) return null;
  const start = parseA1(startAddr);
  const end = parseA1(endAddr ?? startAddr);
  if (!start || !end) return null;
  const r0 = Math.min(start.row, end.row);
  const r1 = Math.max(start.row, end.row);
  const c0 = Math.min(start.col, end.col);
  const c1 = Math.max(start.col, end.col);
  const keys: CellKey[] = [];
  const refs: CellRef[] = [];
  let truncated = false;
  outer: for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      if (keys.length >= limit) {
        truncated = true;
        break outer;
      }
      keys.push(cellKey(parsed.sheet, r, c));
      refs.push(toCellRef(parsed.sheet, r, c));
    }
  }
  return { sheet: parsed.sheet, keys, refs, truncated };
}

/** Re-key a `Record<CellRef, T>` by normalized cell key so quoting differences never matter. */
export function indexByKey<T>(record: Record<string, T> | null | undefined): Map<CellKey, T> {
  const map = new Map<CellKey, T>();
  if (!record) return map;
  for (const [ref, value] of Object.entries(record)) {
    const key = refToKey(ref);
    if (key) map.set(key, value);
  }
  return map;
}

export function cellValuesEqualStrict(a: CellValue, b: CellValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Plain, honest rendering of a raw CellValue (no rounding beyond JS defaults). */
export function formatCellValue(value: CellValue | null | undefined): string {
  if (!value) return "—";
  switch (value.kind) {
    case "number":
      return Number.isFinite(value.value) ? String(value.value) : String(value.value);
    case "string":
      return value.value === "" ? '""' : value.value;
    case "boolean":
      return value.value ? "TRUE" : "FALSE";
    case "empty":
      return "(empty)";
    case "error":
      return value.code;
  }
}

/**
 * Clean human rendering of a JS number: rounds IEEE-754 noise (12 significant digits)
 * without applying financial formatting. `381.40999999999997` → `"381.41"`.
 */
export function formatCleanNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  const clean = Number(n.toPrecision(12));
  if (clean === 0) return "0";
  return String(clean);
}

/** Like `formatCellValue`, but strips IEEE-754 noise from numeric cells. */
export function formatCleanCellValue(value: CellValue | null | undefined): string {
  if (value && value.kind === "number") return formatCleanNumber(value.value);
  return formatCellValue(value);
}

type Formatting = GeneratedUiConfig["formatting"][string];

/** Display formatting driven by `GeneratedUiConfig.formatting`; errors/empties are never masked. */
export function formatDisplayValue(value: CellValue | null | undefined, fmt?: Formatting): string {
  if (!value) return "—";
  if (value.kind !== "number") return formatCellValue(value);
  const n = value.value;
  if (!Number.isFinite(n)) return String(n);
  if (!fmt) return String(n);
  const decimals = fmt.decimals;
  switch (fmt.displayStyle) {
    case "currency": {
      const d = decimals ?? 2;
      const body = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
      return `${n < 0 ? "-" : ""}${fmt.currencySymbol ?? "$"}${body}`;
    }
    case "percent": {
      const d = decimals ?? 2;
      return `${(n * 100).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}%`;
    }
    case "integer":
      return n.toLocaleString("en-US", { maximumFractionDigits: 0 });
    case "decimal": {
      const d = decimals ?? 2;
      return n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    }
    case "boolean":
      return n !== 0 ? "TRUE" : "FALSE";
    case "text":
      return String(n);
  }
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "N/A";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export function formatInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "N/A";
  return Math.round(n).toLocaleString("en-US");
}

/**
 * Always render the oracle as `LibreOffice Calc <version>`, whether the engine reports
 * `"LibreOffice 24.2.7.2"`, `"LibreOffice Calc 24.2.7.2"` or just `"24.2.7.2"`.
 */
export function oracleLabel(oracleVersion: string | null | undefined): string {
  const raw = (oracleVersion ?? "").trim();
  const version = raw.replace(/^LibreOffice(\s+Calc)?\s*/i, "").trim();
  return version ? `LibreOffice Calc ${version}` : "LibreOffice Calc (version unknown)";
}

export function matchesStatement(oracleVersion: string | null | undefined): string {
  return `Matches ${oracleLabel(oracleVersion)}`;
}

// ---------------------------------------------------------------------------
// Input guardrails (Stage 3)

const PLAIN_NUMBER = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
const GROUPED_NUMBER = /^[-+]?\d{1,3}(,\d{3})+(\.\d*)?$/;

/**
 * Parses what a user typed into a numeric field. Thousands separators are accepted
 * (`1,000` → 1000, `12,345.67` → 12345.67). Returns `empty` for blank text and `invalid`
 * (keeping the raw text) for anything that is not a number.
 */
export function parseNumericInput(
  raw: string,
): { kind: "number"; value: number } | { kind: "empty" } | { kind: "invalid"; text: string } {
  let t = raw.trim();
  if (t === "") return { kind: "empty" };
  if (GROUPED_NUMBER.test(t)) t = t.replace(/,/g, "");
  if (PLAIN_NUMBER.test(t)) {
    const n = Number(t);
    if (Number.isFinite(n)) return { kind: "number", value: n };
  }
  return { kind: "invalid", text: raw };
}

/** Parses the `numbers in [min, max]` part of a certificate `testedRangeOrValues` string. */
export function testedNumberRange(testedRangeOrValues: string | null | undefined): { min: number; max: number } | null {
  const m = /numbers in \[\s*([^,\]]+?)\s*,\s*([^\]]+?)\s*\]/.exec(testedRangeOrValues ?? "");
  if (!m) return null;
  const min = Number(m[1]);
  const max = Number(m[2]);
  return Number.isFinite(min) && Number.isFinite(max) && min <= max ? { min, max } : null;
}

/** Short business explanations for Excel error codes (shown next to, never instead of, the code). */
export const EXCEL_ERROR_EXPLANATIONS: Readonly<Record<string, string>> = Object.freeze({
  "#N/A": "No match found: a lookup value is not in its table.",
  "#VALUE!": "Wrong kind of value: text was used where a number is expected.",
  "#DIV/0!": "Division by zero: a divisor is 0 or empty.",
  "#NUM!": "Invalid number: the calculation has no valid numeric result for these inputs.",
  "#REF!": "Broken reference: the formula points to a cell that no longer exists.",
  "#NAME?": "Unknown function or name in the formula.",
  "#NULL!": "Ranges in the formula do not intersect.",
});

export function explainExcelError(code: string): string | null {
  return EXCEL_ERROR_EXPLANATIONS[code] ?? null;
}

/** Current value of one input, used to attribute a workbook note to its probable cause. */
export interface ErrorHintCause {
  cellRef: string;
  value: CellValue;
  valueType?: InputValueType;
  enumOptions?: readonly string[];
}

/**
 * Whether an input's current value looks like the probable cause of a lookup error:
 * empty, an error, text in a numeric field, or a string that does not match an enum option.
 */
function isProbableErrorCause(cause: ErrorHintCause): boolean {
  const v = cause.value;
  if (v.kind === "empty" || v.kind === "error") return true;
  if (v.kind !== "string") return false;
  if (cause.valueType === "number") return true;
  if (cause.valueType === "enum" && cause.enumOptions && cause.enumOptions.length > 0) {
    const wanted = v.value.trim().toLowerCase();
    return !cause.enumOptions.some((o) => o.toLowerCase() === wanted);
  }
  return true; // free-text lookup key
}

/**
 * A workbook note that helps explain an error in `cellRef`:
 * 1. first a text cell on the same row as the error (other than the row's caption `label`);
 * 2. otherwise a note that names the exact error code (`#N/A`, …) on the row of an input whose
 *    **current value** is the probable cause (empty / non-matching string / text in a number
 *    field) — never a note from an unrelated row (e.g. Quantity's tier note when Quantity is 250
 *    and the problem is an empty Urgency).
 */
export function workbookErrorHint(
  sheets: readonly { name: string; cells: readonly { row: number; col: number; cachedValue: CellValue }[] }[],
  cellRef: string,
  code: string,
  label: string,
  causeInputs: readonly ErrorHintCause[] = [],
): string | null {
  const parsed = parseCellRef(cellRef);
  const coord = parsed ? parseA1(parsed.address) : null;
  const caption = label.trim().replace(/:\s*$/, "").toLowerCase();
  const text = (v: CellValue) => (v.kind === "string" ? v.value.trim() : "");
  if (parsed && coord) {
    const sheet = sheets.find((s) => s.name.toLowerCase() === parsed.sheet.toLowerCase());
    const sameRow = (sheet?.cells ?? [])
      .filter((c) => c.row === coord.row && c.col !== coord.col)
      .sort((a, b) => a.col - b.col)
      .map((c) => text(c.cachedValue))
      .filter((t) => t !== "" && t.replace(/:\s*$/, "").toLowerCase() !== caption);
    if (sameRow[0]) return sameRow[0];
  }
  for (const cause of causeInputs) {
    if (!isProbableErrorCause(cause)) continue;
    const ref = parseCellRef(cause.cellRef);
    const causeCoord = ref ? parseA1(ref.address) : null;
    if (!ref || !causeCoord) continue;
    const sheet = sheets.find((s) => s.name.toLowerCase() === ref.sheet.toLowerCase());
    const note = (sheet?.cells ?? [])
      .filter((c) => c.row === causeCoord.row && c.col !== causeCoord.col)
      .sort((a, b) => a.col - b.col)
      .map((c) => text(c.cachedValue))
      .find((t) => t !== code && t.includes(code));
    if (note) return note;
  }
  return null;
}
