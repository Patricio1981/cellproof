import type { SheetPreview } from "@cellproof/contracts";
import { parseA1, parseCellRef } from "./cells";

export interface LabelledCard {
  label: string;
  cellRef: string;
}

/** A label that is just a sheet-qualified cell address, e.g. `Quote!B18` or `'Tiered Rates'!C4`. */
const RAW_SHEET_REF = /^[^!]+![A-Z]+\d+$/i;

/** Business totals that deserve the primary (large) output card. */
const PRIMARY_TOTAL = /\b(order total|grand total|total due|net total)\b/i;

function isRawRefLabel(card: LabelledCard): boolean {
  const label = card.label.trim();
  return label.toLowerCase() === card.cellRef.trim().toLowerCase() || RAW_SHEET_REF.test(label);
}

/**
 * Human label for an output card. When the generated label is only a cell address, use the
 * nearest non-empty text cell to its left on the same row of the original workbook
 * (the row's caption, e.g. `Order Total` for `Quote!B18`). Otherwise the label is kept.
 */
export function resolveOutputLabel(card: LabelledCard, sheets: readonly SheetPreview[]): string {
  if (!isRawRefLabel(card)) return card.label;
  const parsed = parseCellRef(card.cellRef);
  const coord = parsed ? parseA1(parsed.address) : null;
  if (!parsed || !coord) return card.label;
  const wanted = parsed.sheet.toLowerCase();
  const sheet = sheets.find((s) => s.name.toLowerCase() === wanted);
  if (!sheet) return card.label;

  const textByCol = new Map<number, string>();
  for (const cell of sheet.cells) {
    if (cell.row !== coord.row || cell.col >= coord.col) continue;
    if (cell.cachedValue.kind !== "string") continue;
    const text = cell.cachedValue.value.trim().replace(/:\s*$/, "").trim();
    if (text !== "") textByCol.set(cell.col, text);
  }
  for (let col = coord.col - 1; col >= 1; col--) {
    const text = textByCol.get(col);
    if (text !== undefined) return text;
  }
  return card.label;
}

/** True when a (resolved) label names an order-level total. */
export function isPrimaryTotalLabel(label: string): boolean {
  return PRIMARY_TOTAL.test(label);
}

/**
 * Output id to render as the primary card: the first card whose resolved label is an
 * order-level total wins; otherwise the generator's own `highlightPrimary` flags apply
 * (returned as `null`, meaning "defer to the card flag").
 */
export function pickPrimaryOutputId(
  cards: ReadonlyArray<{ outputId: string }>,
  resolvedLabels: ReadonlyMap<string, string>,
): string | null {
  for (const card of cards) {
    const label = resolvedLabels.get(card.outputId);
    if (label !== undefined && isPrimaryTotalLabel(label)) return card.outputId;
  }
  return null;
}
