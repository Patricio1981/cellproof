import { useRef, useState } from "react";
import type { InspectResponse, SheetCellPreview } from "@cellproof/contracts";
import { SheetGrid } from "../components/SheetGrid";
import { FormulaAuditCard, isAuditBlocking } from "../components/FormulaAuditCard";
import { DEMO_WORKBOOKS } from "../lib/demos";
import { roleKeys, type StudioConfig } from "../lib/studioConfig";
import { formatCellValue, formatMs, toCellRef } from "../lib/cells";

export interface Stage1Props {
  inspect: InspectResponse | null;
  /** demoWorkbookId of the loaded workbook, or null for an uploaded file. */
  loadedDemoId: string | null;
  inspecting: boolean;
  inspectError: string | null;
  config: StudioConfig | null;
  onConfigChange: (config: StudioConfig) => void;
  onLoadDemo: (demoWorkbookId: string) => void;
  onUpload: (file: File) => void;
  onRun: () => void;
  onReplay: () => void;
  runBusy: boolean;
  runError: string | null;
  quotaExhausted: boolean;
  hasApiKey: boolean;
}

function DemoAndDropzone({
  onLoadDemo,
  onUpload,
  inspecting,
}: Pick<Stage1Props, "onLoadDemo" | "onUpload" | "inspecting">) {
  const [demoId, setDemoId] = useState<string>(DEMO_WORKBOOKS[0]?.demoWorkbookId ?? "");
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const accept = (file: File | undefined) => {
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name)) {
      alert("Please choose an .xlsx workbook.");
      return;
    }
    onUpload(file);
  };

  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="rounded-lg border border-slate-800 bg-slate-900 p-3">
        <label htmlFor="demo-select" className="text-sm font-semibold text-slate-100">
          Preloaded demo workbook
        </label>
        <div className="mt-2 flex gap-2">
          <select
            id="demo-select"
            value={demoId}
            onChange={(e) => setDemoId(e.target.value)}
            className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
          >
            {DEMO_WORKBOOKS.map((d) => (
              <option key={d.demoWorkbookId} value={d.demoWorkbookId}>
                {d.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={inspecting}
            onClick={() => onLoadDemo(demoId)}
            className="rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {inspecting ? "Inspecting…" : "Load workbook"}
          </button>
        </div>
      </div>
      <div
        className={`flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed p-3 text-center text-sm ${
          dragOver ? "border-sky-400 bg-sky-500/10" : "border-slate-700 bg-slate-900"
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          accept(e.dataTransfer.files[0]);
        }}
        onClick={() => fileRef.current?.click()}
        role="button"
        tabIndex={0}
        aria-label="Upload an .xlsx workbook"
      >
        <span className="text-slate-200">Drop an .xlsx workbook here</span>
        <span className="text-xs text-slate-500">or click to browse · macros are never executed</span>
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="hidden"
          data-testid="xlsx-input"
          onChange={(e) => accept(e.target.files?.[0])}
        />
      </div>
    </div>
  );
}

function ConfigPanel(props: Stage1Props & { inspect: InspectResponse; config: StudioConfig }) {
  const { inspect, config, onConfigChange, onRun, onReplay, runBusy, runError, quotaExhausted, hasApiKey, loadedDemoId } =
    props;
  const blocked = isAuditBlocking(inspect.formulaAudit);
  const enabledInputs = config.inputs.filter((i) => i.enabled).length;
  const enabledOutputs = config.outputs.filter((o) => o.enabled).length;
  const canRun = !blocked && enabledInputs > 0 && enabledOutputs > 0 && !runBusy;
  const highlightReplay = quotaExhausted && !hasApiKey;

  const setInput = (id: string, patch: Partial<StudioConfig["inputs"][number]>) =>
    onConfigChange({ ...config, inputs: config.inputs.map((i) => (i.id === id ? { ...i, ...patch } : i)) });
  const setOutput = (id: string, enabled: boolean) =>
    onConfigChange({ ...config, outputs: config.outputs.map((o) => (o.id === id ? { ...o, enabled } : o)) });

  const parseBound = (v: string): number | undefined => {
    if (v.trim() === "") return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  };

  return (
    <aside className="flex flex-col gap-3 rounded-lg border border-slate-800 bg-slate-900 p-3" aria-label="Run configuration">
      <div className="space-y-2">
        <button
          type="button"
          disabled={!canRun}
          onClick={onRun}
          className="w-full rounded bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {runBusy ? "Starting…" : "Run Speculative Tournament"}
        </button>
        {blocked && <p className="text-xs text-rose-300">Resolve the blocking issues in the Formula Audit first.</p>}
        {!blocked && (enabledInputs === 0 || enabledOutputs === 0) && (
          <p className="text-xs text-slate-400">Select at least one input and one output.</p>
        )}

        {runError && (
          <p role="alert" className="rounded border border-rose-700 bg-rose-950/50 p-2 text-xs text-rose-200">
            {runError}
          </p>
        )}

        <button
          type="button"
          disabled={!loadedDemoId || runBusy}
          onClick={onReplay}
          title={
            loadedDemoId
              ? "Replays a real live run that was recorded earlier. It is clearly labeled as a recording."
              : "Recorded replays exist only for the preloaded demo workbooks."
          }
          className={`w-full rounded border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 ${
            highlightReplay
              ? "border-amber-400 bg-amber-500/20 font-semibold text-amber-200 ring-2 ring-amber-400/60"
              : "border-slate-700 text-slate-300 hover:border-slate-500"
          }`}
        >
          Replay Recorded Live Run
        </button>
        {highlightReplay && (
          <p className="text-xs text-amber-200">
            The shared server quota is exhausted. Add your own API key (BYOK) for a live run, or replay a recorded
            live run — it will be labeled RECORDED REPLAY.
          </p>
        )}
      </div>

      <section>
        <h3 className="text-sm font-semibold text-slate-100">
          Inputs <span className="text-xs font-normal text-slate-400">({enabledInputs} selected)</span>
        </h3>
        {config.inputs.length === 0 && <p className="mt-1 text-xs text-slate-500">No input cells were detected.</p>}
        <ul className="mt-1 max-h-48 space-y-1.5 overflow-y-auto">
          {config.inputs.map((i) => (
            <li key={i.id} className="rounded border border-slate-800 p-1.5">
              <label className="flex items-center gap-2 text-xs text-slate-200">
                <input type="checkbox" checked={i.enabled} onChange={(e) => setInput(i.id, { enabled: e.target.checked })} />
                <span className="h-2 w-2 rounded-sm bg-blue-500" aria-hidden />
                <span className="font-medium">{i.label}</span>
                {i.label.trim().toLowerCase() !== i.cellRef.trim().toLowerCase() && (
                  <span className="ml-auto font-mono text-slate-400">{i.cellRef}</span>
                )}
              </label>
              {i.valueType === "number" && i.enabled && (
                <div className="mt-1 flex items-center gap-2 pl-6 text-xs text-slate-400">
                  <label className="flex items-center gap-1">
                    min
                    <input
                      type="number"
                      aria-label={`${i.label} min`}
                      defaultValue={i.min ?? ""}
                      onBlur={(e) => setInput(i.id, { min: parseBound(e.target.value) })}
                      className="w-20 rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-slate-100"
                    />
                  </label>
                  <label className="flex items-center gap-1">
                    max
                    <input
                      type="number"
                      aria-label={`${i.label} max`}
                      defaultValue={i.max ?? ""}
                      onBlur={(e) => setInput(i.id, { max: parseBound(e.target.value) })}
                      className="w-20 rounded border border-slate-700 bg-slate-950 px-1 py-0.5 text-slate-100"
                    />
                  </label>
                </div>
              )}
              {i.valueType === "enum" && i.enumOptions && (
                <p className="mt-1 truncate pl-6 text-[11px] text-slate-500">Options: {i.enumOptions.join(", ")}</p>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3 className="text-sm font-semibold text-slate-100">
          Outputs <span className="text-xs font-normal text-slate-400">({enabledOutputs} selected)</span>
        </h3>
        {config.outputs.length === 0 && <p className="mt-1 text-xs text-slate-500">No output cells were detected.</p>}
        <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
          {config.outputs.map((o) => (
            <li key={o.id}>
              <label className="flex items-center gap-2 rounded border border-slate-800 p-1.5 text-xs text-slate-200">
                <input type="checkbox" checked={o.enabled} onChange={(e) => setOutput(o.id, e.target.checked)} />
                <span className="h-2 w-2 rounded-sm bg-emerald-500" aria-hidden />
                <span className="font-medium">{o.label}</span>
                {o.label.trim().toLowerCase() !== o.cellRef.trim().toLowerCase() && (
                  <span className="ml-auto font-mono text-slate-400">{o.cellRef}</span>
                )}
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <label className="flex items-center justify-between gap-2 text-xs text-slate-300">
          Tolerance
          <select
            value={config.toleranceMode}
            onChange={(e) => onConfigChange({ ...config, toleranceMode: e.target.value as StudioConfig["toleranceMode"] })}
            className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-slate-100"
          >
            <option value="standard">Standard 1e-9</option>
            <option value="finance">Finance 1e-6</option>
          </select>
        </label>
        <label className="flex items-center justify-between gap-2 text-xs text-slate-300">
          Race vs Single-shot
          <input
            type="checkbox"
            role="switch"
            checked={config.raceVsSingleShot}
            onChange={(e) => onConfigChange({ ...config, raceVsSingleShot: e.target.checked })}
          />
        </label>
      </section>
    </aside>
  );
}

export function Stage1Ingest(props: Stage1Props) {
  const { inspect, inspecting, inspectError, config } = props;
  const [selected, setSelected] = useState<{ sheet: string; cell: SheetCellPreview | null; row: number; col: number } | null>(
    null,
  );
  const { inputKeys, outputKeys } = roleKeys(config);

  return (
    <div className="flex flex-col gap-3">
      <DemoAndDropzone onLoadDemo={props.onLoadDemo} onUpload={props.onUpload} inspecting={inspecting} />

      {inspectError && (
        <p role="alert" className="rounded border border-rose-700 bg-rose-950/50 p-2 text-sm text-rose-200">
          {inspectError}
        </p>
      )}

      {!inspect && !inspecting && !inspectError && (
        <div className="rounded-lg border border-slate-800 bg-slate-900 p-8 text-center text-sm text-slate-400">
          Load a demo workbook or drop your own .xlsx to inspect its formulas, inputs and outputs.
        </div>
      )}

      {inspect && config && (
        <div className="grid min-h-0 gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
              <span className="font-medium text-slate-200">{inspect.filename}</span>
              <span className="font-mono" title="SHA-256 of the raw .xlsx bytes">
                {inspect.workbookHash.slice(0, 12)}…
              </span>
              <span>Inspected in {formatMs(inspect.inspectLatencyMs)}</span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm bg-blue-500" /> Input
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm bg-emerald-500" /> Output
              </span>
            </div>
            <div className="h-[460px] min-h-0 overflow-hidden">
              <SheetGrid
                sheets={inspect.sheets}
                inputKeys={inputKeys}
                outputKeys={outputKeys}
                onCellClick={(sheet, cell, row, col) => setSelected({ sheet, cell, row, col })}
              />
            </div>
            {selected && (
              <div className="rounded-lg border border-slate-800 bg-slate-900 p-2 font-mono text-xs text-slate-300" aria-label="Cell inspector">
                <span className="text-slate-100">{toCellRef(selected.sheet, selected.row, selected.col)}</span>
                {" · "}
                {selected.cell?.rawFormula ? `formula ${selected.cell.rawFormula}` : "literal"}
                {" · cached value "}
                {selected.cell ? formatCellValue(selected.cell.cachedValue) : "(empty)"}
                {selected.cell?.numberFormat ? ` · format ${selected.cell.numberFormat}` : ""}
              </div>
            )}
            <FormulaAuditCard audit={inspect.formulaAudit} />
          </div>
          <ConfigPanel {...props} inspect={inspect} config={config} />
        </div>
      )}
    </div>
  );
}
