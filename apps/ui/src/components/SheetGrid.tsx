import { useEffect, useMemo, useState } from "react";
import type { SheetCellPreview, SheetPreview } from "@cellproof/contracts";
import { cellKey, colToLetters, formatCellValue, toCellRef, type CellKey } from "../lib/cells";

export interface SheetGridProps {
  sheets: SheetPreview[];
  inputKeys?: Set<CellKey>;
  outputKeys?: Set<CellKey>;
  lineageKeys?: Set<CellKey>;
  lineageRootKey?: CellKey | null;
  lineageCounts?: Map<string, number>;
  /** When this changes, the grid switches to that sheet (e.g. the sheet of a clicked output). */
  focusSheet?: string | null;
  onCellClick?: (sheet: string, cell: SheetCellPreview | null, row: number, col: number) => void;
  maxRows?: number;
  maxCols?: number;
  readOnly?: boolean;
  label?: string;
}

export function SheetGrid({
  sheets,
  inputKeys,
  outputKeys,
  lineageKeys,
  lineageRootKey,
  lineageCounts,
  focusSheet,
  onCellClick,
  maxRows = 150,
  maxCols = 30,
  readOnly = false,
  label = "Workbook",
}: SheetGridProps) {
  const [active, setActive] = useState<string>(sheets[0]?.name ?? "");
  const [selected, setSelected] = useState<{ row: number; col: number } | null>(null);

  useEffect(() => {
    if (focusSheet && sheets.some((s) => s.name === focusSheet)) setActive(focusSheet);
  }, [focusSheet, sheets]);

  useEffect(() => {
    if (!sheets.some((s) => s.name === active)) setActive(sheets[0]?.name ?? "");
  }, [sheets, active]);

  const sheet = sheets.find((s) => s.name === active) ?? sheets[0];

  const cellMap = useMemo(() => {
    const map = new Map<string, SheetCellPreview>();
    for (const c of sheet?.cells ?? []) map.set(`${c.row}:${c.col}`, c);
    return map;
  }, [sheet]);

  if (!sheet) {
    return <div className="rounded-lg border border-stone-200 bg-white p-6 text-sm text-stone-500">No sheets to display.</div>;
  }

  const rows = Math.min(Math.max(sheet.maxRow, 1), maxRows);
  const cols = Math.min(Math.max(sheet.maxCol, 1), maxCols);
  const truncated = sheet.maxRow > maxRows || sheet.maxCol > maxCols;
  const selectedCell = selected ? cellMap.get(`${selected.row}:${selected.col}`) : undefined;

  return (
    <div className="flex h-full max-h-full min-h-0 flex-col overflow-hidden rounded-lg border border-stone-200 bg-white" aria-label={label} data-slot="sheet-grid">
      {/* Formula bar */}
      <div
        className="flex items-center gap-2 border-b border-stone-200 bg-stone-50 px-2 py-1.5 font-mono text-xs text-stone-700"
        data-testid="formula-bar"
        data-slot="formula-bar"
      >
        <span className="min-w-24 rounded border border-stone-200 bg-white px-2 py-0.5 text-stone-700">
          {selected ? toCellRef(sheet.name, selected.row, selected.col) : "—"}
        </span>
        <span className="text-stone-500">fx</span>
        <span className="truncate text-stone-900" title={selectedCell?.rawFormula ?? selectedCell?.formattedValue}>
          {selectedCell?.rawFormula ?? (selectedCell ? selectedCell.formattedValue || formatCellValue(selectedCell.cachedValue) : "")}
        </span>
        {selectedCell?.rawFormula && (
          <span className="ml-auto shrink-0 text-stone-500">
            cached: {selectedCell.formattedValue || formatCellValue(selectedCell.cachedValue)}
          </span>
        )}
        {readOnly && (
          <span className="ml-auto shrink-0 rounded bg-stone-200 px-1.5 text-[10px] uppercase text-stone-600">Read-only</span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto" tabIndex={0} aria-label={`Sheet ${sheet.name} grid`}>
        <table className="border-collapse font-mono text-xs" role="grid" aria-label={`Sheet ${sheet.name}`}>
          <thead className="sticky top-0 z-10 bg-stone-100">
            <tr>
              <th className="sticky left-0 z-20 w-10 border border-stone-300 bg-stone-100" />
              {Array.from({ length: cols }, (_, i) => (
                <th key={i} className="min-w-20 border border-stone-300 bg-stone-100 px-1 font-medium text-stone-600">
                  {colToLetters(i + 1)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: rows }, (_, r) => {
              const row = r + 1;
              return (
                <tr key={row}>
                  <th className="sticky left-0 z-10 border border-stone-300 bg-stone-100 px-1 text-right font-medium text-stone-600">
                    {row}
                  </th>
                  {Array.from({ length: cols }, (_, c) => {
                    const col = c + 1;
                    const key = cellKey(sheet.name, row, col);
                    const cell = cellMap.get(`${row}:${col}`);
                    const isInput = inputKeys?.has(key) ?? false;
                    const isOutput = outputKeys?.has(key) ?? false;
                    const inLineage = lineageKeys?.has(key) ?? false;
                    const isRoot = lineageRootKey === key;
                    const isSelected = selected?.row === row && selected.col === col;
                    const role = isOutput ? "output" : isInput ? "input" : undefined;
                    let cls = "max-w-48 truncate border border-stone-200 bg-white px-1.5 py-0.5 text-stone-800 cursor-default";
                    if (isInput) cls += " bg-sky-50 text-sky-900";
                    if (isOutput) cls += " bg-emerald-50 text-emerald-900 font-medium";
                    if (inLineage && !isInput && !isOutput) cls += " bg-amber-50";
                    if (inLineage) cls += " outline outline-1 -outline-offset-1 outline-amber-500";
                    if (isRoot) cls += " outline-2 outline-amber-600 bg-amber-100/80";
                    if (isSelected) cls += " ring-2 ring-inset ring-sky-500";
                    if (cell?.rawFormula) cls += " italic";
                    return (
                      <td
                        key={col}
                        className={cls}
                        data-ref={toCellRef(sheet.name, row, col)}
                        data-role={role}
                        data-lineage={inLineage ? "true" : undefined}
                        title={cell?.rawFormula ?? undefined}
                        onClick={() => {
                          setSelected({ row, col });
                          onCellClick?.(sheet.name, cell ?? null, row, col);
                        }}
                      >
                        {cell ? cell.formattedValue || (cell.cachedValue.kind === "empty" ? "" : formatCellValue(cell.cachedValue)) : ""}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-1 overflow-x-auto border-t border-stone-200 bg-stone-50 px-1 py-1" role="tablist" aria-label="Sheets">
        {sheets.map((s) => {
          const count = lineageCounts?.get(s.name) ?? 0;
          const isActive = s.name === sheet.name;
          return (
            <button
              key={s.name}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActive(s.name)}
              className={`whitespace-nowrap rounded px-2 py-0.5 text-xs ${
                isActive
                  ? "border border-stone-300 bg-white font-medium text-stone-900"
                  : "text-stone-500 hover:bg-stone-100 hover:text-stone-900"
              }`}
            >
              {s.name}
              {count > 0 && (
                <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] text-amber-800" title={`${count} lineage cells`}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
        {truncated && (
          <span className="ml-auto whitespace-nowrap px-2 text-[10px] text-stone-500">
            Showing first {rows} rows × {cols} columns of {sheet.maxRow} × {sheet.maxCol}
          </span>
        )}
      </div>
    </div>
  );
}
