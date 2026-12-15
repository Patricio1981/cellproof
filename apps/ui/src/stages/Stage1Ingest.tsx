import { useRef, useState } from "react";
import type { InspectResponse, SheetCellPreview } from "@cellproof/contracts";
import { SheetGrid } from "../components/SheetGrid";
import { FormulaAuditCard, isAuditBlocking } from "../components/FormulaAuditCard";
import { DEFAULT_DEMO_ID, DEMO_WORKBOOKS } from "../lib/demos";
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
  /** One-click hero CTA: inspect the hero demo and immediately replay its recorded run. */
  onQuickReplay?: () => void;
  onOpenBenchmark?: () => void;
}

/** The four quick-start cards on the hero. */
const QUICK_DEMOS: Array<{ id: string; title: string; blurb: string }> = [
  { id: "b2b-print-quote-hero", title: "B2B Print Quote", blurb: "Tiered pricing, rush fees and a verified Order Total." },
  { id: "tiered-sales-commission", title: "Tiered Sales Commission", blurb: "Commission tiers resolved against a rate table." },
  { id: "freight-zone-weight-tariff", title: "Freight Zone & Weight Tariff", blurb: "Zone × weight lookup with band rounding." },
  { id: "easel_fy27_budget", title: "FY27 Budget", blurb: "A quarterly operating budget with roll-ups." },
];

const HERO_STEPS = [
  {
    n: 1,
    title: "Inspect & Confirm I/O",
    blurb: "CellProof reads the workbook, maps inputs and outputs, and audits every formula. You confirm.",
  },
  {
    n: 2,
    title: "Speculative Nexus Tournament",
    blurb: "Candidates are generated in parallel and repaired against counterexamples until one has 0 divergences.",
  },
  {
    n: 3,
    title: "Use & Export Standalone App",
    blurb: "You get a working app, dependency-free code you own, and the tests that prove it matches.",
  },
];

function UploadIcon() {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
      <path
        d="M12 16V5m0 0l-4 4m4-4l4 4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4 15v3a2 2 0 002 2h12a2 2 0 002-2v-3"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DemoPicker({ onLoadDemo, inspecting }: Pick<Stage1Props, "onLoadDemo" | "inspecting">) {
  const [demoId, setDemoId] = useState<string>(DEMO_WORKBOOKS[0]?.demoWorkbookId ?? "");
  return (
    <div>
      <label htmlFor="demo-select" className="text-sm font-semibold text-slate-900">
        Preloaded demo workbook
      </label>
      <div className="mt-2 flex gap-2">
        <select
          id="demo-select"
          value={demoId}
          onChange={(e) => setDemoId(e.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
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
          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
        >
          {inspecting ? "Inspecting…" : "Load workbook"}
        </button>
      </div>
    </div>
  );
}

function Dropzone({ onUpload, compact = false }: { onUpload: Stage1Props["onUpload"]; compact?: boolean }) {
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
    <div
      className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed text-center text-sm transition ${
        compact ? "gap-0.5 border-slate-300 bg-slate-50/60 px-3 py-2" : "gap-1 border-slate-300 bg-white px-6 py-10"
      } ${dragOver ? "border-emerald-400 bg-emerald-50/40" : "hover:border-emerald-400 hover:bg-emerald-50/40"}`}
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
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          fileRef.current?.click();
        }
      }}
      role="button"
      tabIndex={0}
      aria-label="Upload an .xlsx workbook"
    >
      {!compact && (
        <span className="mb-1 flex h-11 w-11 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-500">
          <UploadIcon />
        </span>
      )}
      <span className={compact ? "text-xs font-medium text-slate-700" : "font-medium text-slate-700"}>
        Drop an .xlsx workbook here
      </span>
      <span className={compact ? "text-[11px] text-slate-500" : "text-xs text-slate-500"}>
        or click to browse · macros are never executed
      </span>
      <input
        ref={fileRef}
        type="file"
        accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        className="hidden"
        data-testid="xlsx-input"
        onChange={(e) => accept(e.target.files?.[0])}
      />
    </div>
  );
}

function Hero(props: Stage1Props) {
  const { onLoadDemo, onUpload, onQuickReplay, onOpenBenchmark, inspecting } = props;
  return (
    <div className="mx-auto max-w-5xl space-y-6 py-4">
      <div className="flex flex-col items-center gap-4 text-center">
        <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
          Powered by Fireworks Nexus Auto · Verified by LibreOffice Calc
        </span>
        <h1 className="max-w-3xl text-3xl font-bold tracking-tight text-slate-900 sm:text-5xl">
          Turn any Excel workbook into a verified web app.
        </h1>
        <p className="max-w-2xl text-base leading-relaxed text-slate-600">
          HyperFormula runs your spreadsheet&apos;s formulas inside an engine. CellProof gives you a standalone app and
          dependency-free code you own, with the tests that prove it matches.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            disabled={inspecting}
            onClick={() => onLoadDemo(DEFAULT_DEMO_ID)}
            className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
          >
            {inspecting ? "Inspecting…" : "Try Hero Demo (B2B Print Quote)"}
          </button>
          {onQuickReplay && (
            <button
              type="button"
              onClick={onQuickReplay}
              disabled={inspecting}
              title="Replays a real recorded live run of the hero demo — zero API quota needed, clearly labeled as a recording."
              className="rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-700 shadow-sm hover:border-emerald-400 hover:bg-emerald-50/40 disabled:opacity-50"
            >
              Watch Instant Replay (0 quota)
            </button>
          )}
          {onOpenBenchmark && (
            <button
              type="button"
              onClick={onOpenBenchmark}
              className="rounded-full px-3 py-1.5 text-xs font-medium text-slate-500 underline decoration-slate-300 underline-offset-4 hover:text-emerald-700 hover:decoration-emerald-400"
            >
              Measured benchmark: 8/10 verified vs 2/10 single-shot →
            </button>
          )}
        </div>
      </div>

      <ol className="grid gap-3 sm:grid-cols-3">
        {HERO_STEPS.map((s) => (
          <li key={s.n} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">Step {s.n}</p>
            <p className="mt-1 text-sm font-semibold text-slate-900">{s.title}</p>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">{s.blurb}</p>
          </li>
        ))}
      </ol>

      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Pick a preloaded workbook">
          <h2 className="text-sm font-semibold text-slate-900">Pick a preloaded workbook</h2>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {QUICK_DEMOS.map((d) => (
              <button
                key={d.id}
                type="button"
                disabled={inspecting}
                onClick={() => onLoadDemo(d.id)}
                className="flex flex-col rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-left transition hover:border-emerald-400 hover:bg-emerald-50/40 disabled:opacity-50"
              >
                <span className="text-sm font-semibold text-slate-900">{d.title}</span>
                <span className="mt-0.5 text-xs leading-snug text-slate-500">{d.blurb}</span>
              </button>
            ))}
          </div>
          <div className="mt-4 border-t border-slate-200 pt-3">
            <DemoPicker onLoadDemo={onLoadDemo} inspecting={inspecting} />
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm" aria-label="Upload your own workbook">
          <h2 className="text-sm font-semibold text-slate-900">Upload your own .xlsx</h2>
          <div className="mt-3">
            <Dropzone onUpload={onUpload} />
          </div>
          <p className="mt-3 text-xs leading-relaxed text-slate-500">
            Formulas are inspected and audited locally in the engine; macros are never executed. External links and
            unsupported functions are reported honestly before any run.
          </p>
        </section>
      </div>
    </div>
  );
}

function CompactBar({ onLoadDemo, onUpload, inspecting }: Pick<Stage1Props, "onLoadDemo" | "onUpload" | "inspecting">) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="grid items-center gap-3 md:grid-cols-2">
        <DemoPicker onLoadDemo={onLoadDemo} inspecting={inspecting} />
        <Dropzone onUpload={onUpload} compact />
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
    <aside className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm" aria-label="Run configuration">
      <div className="space-y-2">
        <button
          type="button"
          disabled={!canRun}
          onClick={onRun}
          className="w-full rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {runBusy ? "Starting…" : "Run Speculative Tournament"}
        </button>
        {blocked && <p className="text-xs text-rose-700">Resolve the blocking issues in the Formula Audit first.</p>}
        {!blocked && (enabledInputs === 0 || enabledOutputs === 0) && (
          <p className="text-xs text-slate-500">Select at least one input and one output.</p>
        )}

        {runError && (
          <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-2 text-xs text-rose-900">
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
          className={`w-full rounded-lg border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50 ${
            highlightReplay
              ? "border-amber-400 bg-amber-50 font-semibold text-amber-900 ring-2 ring-amber-400/60"
              : "border-slate-300 bg-white text-slate-700 hover:border-slate-400 hover:bg-slate-50"
          }`}
        >
          Replay Recorded Live Run
        </button>
        {highlightReplay && (
          <p className="text-xs text-amber-800">
            The shared server quota is exhausted. Add your own API key (BYOK) for a live run, or replay a recorded
            live run — it will be labeled RECORDED REPLAY.
          </p>
        )}
      </div>

      <section>
        <h3 className="text-sm font-semibold text-slate-900">
          Inputs <span className="text-xs font-normal text-slate-500">({enabledInputs} selected)</span>
        </h3>
        {config.inputs.length === 0 && <p className="mt-1 text-xs text-slate-500">No input cells were detected.</p>}
        <ul className="mt-1 max-h-48 space-y-1.5 overflow-y-auto">
          {config.inputs.map((i) => (
            <li key={i.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-1.5">
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={i.enabled} onChange={(e) => setInput(i.id, { enabled: e.target.checked })} />
                <span className="h-2 w-2 rounded-sm bg-sky-500" aria-hidden />
                <span className="font-medium">{i.label}</span>
                {i.label.trim().toLowerCase() !== i.cellRef.trim().toLowerCase() && (
                  <span className="ml-auto font-mono text-slate-500">{i.cellRef}</span>
                )}
              </label>
              {i.valueType === "number" && i.enabled && (
                <div className="mt-1 flex items-center gap-2 pl-6 text-xs text-slate-500">
                  <label className="flex items-center gap-1">
                    min
                    <input
                      type="number"
                      aria-label={`${i.label} min`}
                      defaultValue={i.min ?? ""}
                      onBlur={(e) => setInput(i.id, { min: parseBound(e.target.value) })}
                      className="w-20 rounded border border-slate-300 bg-white px-1 py-0.5 text-slate-900"
                    />
                  </label>
                  <label className="flex items-center gap-1">
                    max
                    <input
                      type="number"
                      aria-label={`${i.label} max`}
                      defaultValue={i.max ?? ""}
                      onBlur={(e) => setInput(i.id, { max: parseBound(e.target.value) })}
                      className="w-20 rounded border border-slate-300 bg-white px-1 py-0.5 text-slate-900"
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
        <h3 className="text-sm font-semibold text-slate-900">
          Outputs <span className="text-xs font-normal text-slate-500">({enabledOutputs} selected)</span>
        </h3>
        {config.outputs.length === 0 && <p className="mt-1 text-xs text-slate-500">No output cells were detected.</p>}
        <ul className="mt-1 max-h-48 space-y-1.5 overflow-y-auto">
          {config.outputs.map((o) => (
            <li key={o.id}>
              <label className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 p-1.5 text-xs text-slate-700">
                <input type="checkbox" checked={o.enabled} onChange={(e) => setOutput(o.id, e.target.checked)} />
                <span className="h-2 w-2 rounded-sm bg-emerald-500" aria-hidden />
                <span className="font-medium">{o.label}</span>
                {o.label.trim().toLowerCase() !== o.cellRef.trim().toLowerCase() && (
                  <span className="ml-auto font-mono text-slate-500">{o.cellRef}</span>
                )}
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <label className="flex items-center justify-between gap-2 text-xs text-slate-600">
          Tolerance
          <select
            value={config.toleranceMode}
            onChange={(e) => onConfigChange({ ...config, toleranceMode: e.target.value as StudioConfig["toleranceMode"] })}
            className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-900"
          >
            <option value="standard">Standard 1e-9</option>
            <option value="finance">Finance 1e-6</option>
          </select>
        </label>
        <label className="flex items-center justify-between gap-2 text-xs text-slate-600">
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
      {inspect ? (
        <CompactBar onLoadDemo={props.onLoadDemo} onUpload={props.onUpload} inspecting={inspecting} />
      ) : (
        <Hero {...props} />
      )}

      {inspectError && (
        <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-2 text-sm text-rose-900">
          {inspectError}
        </p>
      )}

      {inspect && config && (
        <div className="grid min-h-0 gap-3 lg:grid-cols-[minmax(0,1fr)_350px]">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
              <span className="font-medium text-slate-900">{inspect.filename}</span>
              <span className="font-mono" title="SHA-256 of the raw .xlsx bytes">
                {inspect.workbookHash.slice(0, 12)}…
              </span>
              <span>Inspected in {formatMs(inspect.inspectLatencyMs)}</span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm bg-sky-500" /> Input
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
              <div className="rounded-xl border border-slate-200 bg-white p-2 font-mono text-xs text-slate-700 shadow-sm" aria-label="Cell inspector">
                <span className="text-slate-900">{toCellRef(selected.sheet, selected.row, selected.col)}</span>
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
