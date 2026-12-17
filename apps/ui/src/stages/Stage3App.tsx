import { useEffect, useMemo, useRef, useState } from "react";
import {
  compareCellValues,
  type CalculateResult,
  type CellValue,
  type GeneratedUiConfig,
  type InputFieldSpec,
  type InspectResponse,
  type VerifyLiveResponse,
} from "@cellproof/contracts";
import { SheetGrid } from "../components/SheetGrid";
import { CertificateCard } from "../components/CertificateCard";
import { createCalculator, type Calculator } from "../lib/calculator";
import {
  explainExcelError,
  formatCellValue,
  formatCleanCellValue,
  formatDisplayValue,
  formatMs,
  oracleLabel,
  parseCellRef,
  parseNumericInput,
  refToKey,
  testedNumberRange,
  workbookErrorHint,
  type CellKey,
} from "../lib/cells";
import { buildBreadcrumb, computeLineage, type LineageValueSource } from "../lib/lineage";
import { curateOutputCards, pickPrimaryOutputId, resolveOutputLabel } from "../lib/outputLabels";
import { pickIntermediates, type RunState } from "../lib/runState";
import { defaultInputValues, roleKeys, type StudioConfig } from "../lib/studioConfig";

type OutputCard = GeneratedUiConfig["outputCards"][number];

export interface Stage3Props {
  inspect: InspectResponse | null;
  config: StudioConfig | null;
  run: RunState;
  exportHref: string | null;
  verifyLive: (runId: string, inputs: Record<string, CellValue>) => Promise<VerifyLiveResponse>;
}

const SOURCE_LABELS: Record<LineageValueSource, string> = {
  libreoffice_baseline: "LibreOffice (default inputs)",
  libreoffice_live: "LibreOffice (Compare Live)",
  input_value: "Input value",
  workbook_constant: "Workbook value",
  not_captured: "Not captured by oracle",
};

/** Text shown in a numeric field for a stored value (never the "(empty)" placeholder). */
function numberFieldText(value: CellValue | undefined): string {
  if (value?.kind === "number") return String(value.value);
  if (value?.kind === "string") return value.value;
  return "";
}

function InputControl({
  spec,
  fieldId,
  value,
  onChange,
  tested,
}: {
  spec: InputFieldSpec | undefined;
  fieldId: string;
  value: CellValue | undefined;
  onChange: (v: CellValue) => void;
  /** Numeric range exercised by the certificate's cases, when known. */
  tested?: { min: number; max: number } | null;
}) {
  // What the user actually typed in a numeric field (e.g. "1,000") alongside the value it
  // produced, so editing stays fluid while the stored value is normalized (1000). A value that
  // changes from outside (e.g. reset to defaults) no longer matches and the draft is dropped.
  const [draft, setDraft] = useState<{ text: string; value: CellValue } | null>(null);
  const label = spec?.label ?? fieldId;
  const id = `input-${fieldId}`;
  const cls =
    "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm tabular-nums text-stone-900 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20";
  const type = spec?.valueType ?? "string";

  if (type === "boolean") {
    return (
      <label className="flex items-center gap-2 text-sm text-stone-800" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          data-slot="input-control"
          checked={value?.kind === "boolean" ? value.value : false}
          onChange={(e) => onChange({ kind: "boolean", value: e.target.checked })}
        />
        {label}
      </label>
    );
  }

  let control;
  if (type === "enum" && spec?.enumOptions) {
    control = (
      <select
        id={id}
        className={cls}
        data-slot="input-control"
        value={value?.kind === "string" ? value.value : ""}
        onChange={(e) => onChange(e.target.value === "" ? { kind: "empty" } : { kind: "string", value: e.target.value })}
      >
        {spec.allowEmpty && <option value="">(empty)</option>}
        {spec.enumOptions.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  } else if (type === "number") {
    const text =
      draft && value && JSON.stringify(draft.value) === JSON.stringify(value) ? draft.text : numberFieldText(value);
    const invalid = value?.kind === "string";
    const outside =
      !!tested && value?.kind === "number" && (value.value < tested.min || value.value > tested.max);
    control = (
      <>
        <input
          id={id}
          className={`${cls} ${invalid ? "border-rose-400" : ""}`}
          data-slot="input-control"
          inputMode="decimal"
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? `${id}-invalid` : undefined}
          value={text}
          min={spec?.min}
          max={spec?.max}
          onChange={(e) => {
            const raw = e.target.value;
            const parsed = parseNumericInput(raw);
            // Non-numeric text is kept as a string so the app mirrors the workbook (#VALUE!).
            const next: CellValue =
              parsed.kind === "invalid" ? { kind: "string", value: raw } : parsed.kind === "empty" ? { kind: "empty" } : parsed;
            setDraft({ text: raw, value: next });
            onChange(next);
          }}
        />
        {invalid && (
          <p id={`${id}-invalid`} role="alert" className="text-[11px] text-rose-700" data-testid={`invalid-number-${fieldId}`}>
            &ldquo;{value.value}&rdquo; is not a number. Use digits like 1000 or 1,250.50; the workbook would treat this as text.
          </p>
        )}
        {outside && tested && (
          <span
            className="self-start rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800"
            data-testid={`outside-domain-${fieldId}`}
            title={`Verification covered ${tested.min} to ${tested.max} for this input.`}
          >
            Outside tested domain
          </span>
        )}
      </>
    );
  } else {
    control = (
      <input
        id={id}
        className={cls}
        data-slot="input-control"
        // Never render the "(empty)" placeholder as the field's text.
        value={value === undefined || value.kind === "empty" ? "" : value.kind === "string" ? value.value : formatCellValue(value)}
        onChange={(e) => onChange(e.target.value === "" && spec?.allowEmpty ? { kind: "empty" } : { kind: "string", value: e.target.value })}
        onBlur={(e) => {
          const raw = e.target.value;
          const trimmed = raw.trim();
          if (trimmed === raw) return;
          onChange(trimmed === "" && spec?.allowEmpty ? { kind: "empty" } : { kind: "string", value: trimmed });
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-0.5">
      <label htmlFor={id} className="text-xs text-stone-700">
        {label}
        {spec?.cellRef && label.trim().toLowerCase() !== spec.cellRef.trim().toLowerCase() && (
          <span className="ml-1 font-mono text-[10px] text-stone-500">{spec.cellRef}</span>
        )}
      </label>
      {control}
    </div>
  );
}

/** Subtle monospace cell address, shown only when the visible label is not already that address. */
function CellRefTag({ label, cellRef }: { label: string; cellRef: string }) {
  if (label.trim().toLowerCase() === cellRef.trim().toLowerCase()) return null;
  return <span className="ml-1 font-mono text-[10px] font-normal tabular-nums text-stone-500">{cellRef}</span>;
}

export function Stage3App({ inspect, config, run, exportHref, verifyLive }: Stage3Props) {
  const completed = run.completed;
  const artifact = completed?.status === "verified" ? completed.artifact : null;

  const specsById = useMemo(() => {
    const map = new Map<string, InputFieldSpec>();
    for (const s of inspect?.suggestedInputs ?? []) map.set(s.id, s);
    for (const s of config?.inputs ?? []) map.set(s.id, s);
    return map;
  }, [inspect, config]);

  const fieldIds = useMemo(() => artifact?.uiConfig.inputGroups.flatMap((g) => g.fieldIds) ?? [], [artifact]);
  const defaultInputs = useMemo(() => {
    const specs = fieldIds.map((id) => specsById.get(id)).filter((s): s is InputFieldSpec => !!s);
    return defaultInputValues(specs);
  }, [fieldIds, specsById]);

  const [inputs, setInputs] = useState<Record<string, CellValue>>({});
  const [result, setResult] = useState<CalculateResult | null>(null);
  const [calcError, setCalcError] = useState<string | null>(null);
  const [selectedOutputId, setSelectedOutputId] = useState<string | null>(null);
  const [live, setLive] = useState<{ response: VerifyLiveResponse; inputs: Record<string, CellValue>; at: Date } | null>(
    null,
  );
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  /** True while a Compare Live was triggered by "Why this value?" on stale inputs. */
  const [autoRefreshing, setAutoRefreshing] = useState(false);
  const calcRef = useRef<Calculator | null>(null);
  const seqRef = useRef(0);
  const lineageRef = useRef<HTMLElement>(null);

  // Reset inputs to the workbook defaults whenever a new artifact arrives.
  useEffect(() => {
    if (!artifact) return;
    setInputs(defaultInputs);
    setLive(null);
    setSelectedOutputId(null);
  }, [artifact, defaultInputs]);

  // Bring the lineage panel into view when an output is selected.
  useEffect(() => {
    if (selectedOutputId === null) return;
    if (typeof lineageRef.current?.scrollIntoView === "function") {
      lineageRef.current.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }, [selectedOutputId]);

  // Transpile the verified candidate once (sucrase) and dispose on change.
  useEffect(() => {
    if (!artifact) return;
    try {
      calcRef.current = createCalculator(artifact.codeTs);
      setCalcError(null);
    } catch (err) {
      calcRef.current = null;
      setCalcError(`Could not load the generated code: ${(err as Error).message}`);
    }
    return () => {
      calcRef.current?.dispose();
      calcRef.current = null;
    };
  }, [artifact]);

  // Run calculate(inputs) on every input change.
  useEffect(() => {
    const calc = calcRef.current;
    if (!calc || !artifact) return;
    const seq = ++seqRef.current;
    calc
      .run(inputs)
      .then((r) => {
        if (seq !== seqRef.current) return;
        setResult(r);
        setCalcError(null);
      })
      .catch((err: Error) => {
        if (seq !== seqRef.current) return;
        setCalcError(`calculate() failed: ${err.message}`);
      });
  }, [inputs, artifact]);

  const outputLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const card of artifact?.uiConfig.outputCards ?? []) {
      map.set(card.outputId, resolveOutputLabel(card, inspect?.sheets ?? []));
    }
    return map;
  }, [artifact, inspect]);
  const primaryTotalId = useMemo(
    () => pickPrimaryOutputId(artifact?.uiConfig.outputCards ?? [], outputLabels),
    [artifact, outputLabels],
  );

  const selectedCard = artifact?.uiConfig.outputCards.find((c) => c.outputId === selectedOutputId) ?? null;
  const lineage = useMemo(
    () => (inspect && selectedCard ? computeLineage(inspect.dependencyGraph, selectedCard.cellRef) : null),
    [inspect, selectedCard],
  );
  const intermediates = pickIntermediates(run.oracle?.baselineIntermediates, live?.response.oracleIntermediates);
  const breadcrumb = useMemo(() => {
    if (!lineage || !inspect) return [];
    let overrides: Map<CellKey, CellValue> | undefined;
    if (live) {
      overrides = new Map();
      for (const [id, v] of Object.entries(live.inputs)) {
        const spec = specsById.get(id);
        const key = spec ? refToKey(spec.cellRef) : null;
        if (key) overrides.set(key, v);
      }
    }
    return buildBreadcrumb(lineage, inspect.sheets, intermediates.values, intermediates.source, overrides);
  }, [lineage, inspect, intermediates.values, intermediates.source, live, specsById]);

  const oracleName = oracleLabel(live?.response.oracleVersion ?? run.oracle?.oracleVersion ?? completed?.certificate.oracleVersion);

  if (!completed || !inspect) {
    return (
      <div className="rounded-lg border border-stone-200 bg-white p-8 text-center text-sm text-stone-500" data-slot="empty-card">
        The verified app appears here once a tournament run completes.
      </div>
    );
  }

  if (!artifact) {
    return (
      <div className="flex flex-col gap-3">
        <section role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3">
          <h2 className="text-base font-bold text-rose-900">No verified implementation found</h2>
          <p className="mt-1 text-sm text-rose-800">
            No app is generated from an unverified candidate. See Stage 2 for the best candidate&apos;s divergences.
          </p>
        </section>
        <CertificateCard certificate={completed.certificate} exportHref={null} />
      </div>
    );
  }

  const ui = artifact.uiConfig;
  const { inputKeys, outputKeys } = roleKeys(config);
  const testedRanges = new Map(
    completed.certificate.testedDomainSummary.map((d) => [d.inputId, testedNumberRange(d.testedRangeOrValues)]),
  );
  const tolerance = completed.certificate.tolerance;

  const compareRows = live
    ? ui.outputCards.map((card) => {
        const expected = live.response.oracleOutputs[card.outputId];
        const actual = result?.outputs[card.outputId];
        const match = expected && actual ? compareCellValues(expected, actual, tolerance).match : false;
        return { card, expected, actual, match };
      })
    : [];
  const diffCount = compareRows.filter((r) => !r.match).length;
  const invalidNumericFields = fieldIds.filter(
    (fid) => specsById.get(fid)?.valueType === "number" && inputs[fid]?.kind === "string",
  );
  const liveHadInvalidNumeric =
    live !== null &&
    Object.entries(live.inputs).some(
      ([fid, value]) => specsById.get(fid)?.valueType === "number" && value?.kind === "string",
    );
  const inputsChangedSinceLive = live ? JSON.stringify(live.inputs) !== JSON.stringify(inputs) : false;
  // Lineage values come from LibreOffice for a specific input set: the workbook defaults
  // (baseline) or the inputs sent at the last Compare Live. Flag when the form has moved on.
  const inputsDifferFromTrace =
    intermediates.source === "live"
      ? inputsChangedSinceLive
      : JSON.stringify(inputs) !== JSON.stringify(defaultInputs);
  const labelFor = (card: { outputId: string; label: string }) => outputLabels.get(card.outputId) ?? card.label;
  const isPrimary = (card: { outputId: string; highlightPrimary?: boolean }) =>
    primaryTotalId !== null ? card.outputId === primaryTotalId : !!card.highlightPrimary;

  const runCompare = async () => {
    if (!completed.runId) return;
    setLiveBusy(true);
    setLiveError(null);
    const snapshot = { ...inputs };
    try {
      const response = await verifyLive(completed.runId, snapshot);
      if (!response || typeof response !== "object") throw new Error("Compare Live returned no result.");
      setLive({ response, inputs: snapshot, at: new Date() });
    } catch (err) {
      setLiveError((err as Error).message);
    } finally {
      setLiveBusy(false);
      setAutoRefreshing(false);
    }
  };

  // "Why this value?" must reflect the inputs on screen: when they moved away from the values
  // the lineage was computed for, refresh it via Compare Live. On failure the stale-trace banner
  // and the error stay visible (honest fallback).
  const selectOutput = (outputId: string) => {
    setSelectedOutputId(outputId);
    if (inputsDifferFromTrace && result && completed.runId && !liveBusy) {
      setAutoRefreshing(true);
      void runCompare();
    }
  };

  const debugTrace = selectedOutputId ? (result?.trace[selectedOutputId] ?? []) : [];
  const curated = curateOutputCards(ui.outputCards, labelFor, isPrimary);
  // Current input values, so an error note is attributed only to a probable-cause input row.
  const errorCauses = fieldIds.flatMap((id) => {
    const spec = specsById.get(id);
    const value = inputs[id];
    if (!spec || !value) return [];
    return [{ cellRef: spec.cellRef, value, valueType: spec.valueType, enumOptions: spec.enumOptions }];
  });

  const renderCard = (card: OutputCard) => {
    const value = result?.outputs[card.outputId];
    const selected = card.outputId === selectedOutputId;
    const primary = isPrimary(card);
    const label = labelFor(card);
    const errorHelp = result && value?.kind === "error" ? explainExcelError(value.code) : null;
    const errorHint =
      result && value?.kind === "error"
        ? workbookErrorHint(inspect.sheets, card.cellRef, value.code, label, errorCauses)
        : null;
    const base = primary ? "bg-emerald-50/70 border-emerald-300" : "bg-white border-stone-200 hover:border-stone-300";
    return (
      <button
        key={card.outputId}
        type="button"
        onClick={() => selectOutput(card.outputId)}
        data-testid={`output-card-${card.outputId}`}
        data-slot="output-card"
        data-primary={primary ? "true" : undefined}
        data-selected={selected ? "true" : undefined}
        className={`rounded-lg border p-3 text-left transition ${
          selected ? "border-amber-400 bg-amber-50 ring-2 ring-amber-200" : base
        } ${primary ? "sm:col-span-2" : ""}`}
        title="Why this value? Click to trace its lineage"
      >
        <span
          className={`block ${
            primary ? "text-[11px] font-medium uppercase tracking-wider text-emerald-800" : "text-xs text-stone-500"
          }`}
        >
          {label}
          <CellRefTag label={label} cellRef={card.cellRef} />
        </span>
        <span
          className={`block font-mono tabular-nums ${
            primary ? "text-2xl font-bold text-emerald-800" : "text-lg font-semibold text-stone-900"
          }`}
          data-testid={`output-value-${card.outputId}`}
          data-slot="output-value"
        >
          {result ? formatDisplayValue(value, ui.formatting[card.outputId]) : "…"}
        </span>
        {errorHelp && (
          <span className="block text-xs text-rose-800" data-testid={`error-explanation-${card.outputId}`}>
            {errorHelp}
          </span>
        )}
        {errorHint && (
          <span className="block text-[11px] text-stone-600" data-testid={`error-hint-${card.outputId}`}>
            Workbook note: {errorHint}
          </span>
        )}
        <span className="text-[10px] text-amber-700/80 print:hidden">Why this value?</span>
      </button>
    );
  };

  return (
    <div className="grid min-h-0 gap-3 lg:grid-cols-2 print:block" data-slot="stage3">
      {/* Left: read-only original workbook with deterministic lineage */}
      <div className="flex min-w-0 flex-col gap-2 print:hidden lg:sticky lg:top-16 lg:self-start">
        <p className="text-xs text-stone-500">
          Original workbook (read-only). Click an output card to trace its upstream cells through the oracle&apos;s
          dependency graph.
        </p>
        <div className="h-[520px] min-h-0 overflow-hidden">
          <SheetGrid
            sheets={inspect.sheets}
            inputKeys={inputKeys}
            outputKeys={outputKeys}
            lineageKeys={lineage?.highlightKeys}
            lineageRootKey={lineage?.rootKey ?? null}
            lineageCounts={lineage?.countsBySheet}
            focusSheet={selectedCard ? (parseCellRef(selectedCard.cellRef)?.sheet ?? null) : null}
            readOnly
            label="Original workbook"
          />
        </div>

        {lineage && selectedCard && (
          <section
            ref={lineageRef}
            className="rounded-lg border border-amber-200 bg-amber-50/60 p-3"
            aria-label="Why this value?"
            data-slot="lineage-panel"
          >
            <h3 className="text-sm font-semibold text-amber-900">
              Why this value? — {labelFor(selectedCard)}
              <CellRefTag label={labelFor(selectedCard)} cellRef={selectedCard.cellRef} />
            </h3>
            <p className="text-[11px] text-stone-600">
              Deterministic lineage from the workbook&apos;s dependency graph · values from{" "}
              {intermediates.source === "live"
                ? `${oracleName} for the inputs sent at the last Compare Live (${live?.at.toLocaleTimeString("en-US")})`
                : `${oracleName} for the workbook's default inputs`}
            </p>
            {autoRefreshing && liveBusy && (
              <p
                role="status"
                data-testid="lineage-refreshing"
                className="mt-2 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-xs text-sky-900"
              >
                Refreshing with LibreOffice…
              </p>
            )}
            {inputsDifferFromTrace && (
              <div
                role="status"
                data-testid="trace-mismatch-banner"
                className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900"
              >
                <span>
                  {intermediates.source === "baseline"
                    ? "Showing LibreOffice baseline values (workbook defaults) — your edited inputs are not reflected here yet."
                    : "Inputs changed since your last Compare Live run — trace reflects previous inputs."}
                </span>
                <button
                  type="button"
                  onClick={runCompare}
                  disabled={liveBusy || !result}
                  className="rounded bg-amber-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {liveBusy ? "Comparing…" : "Compare Live now"}
                </button>
              </div>
            )}
            <ol className="mt-2 space-y-1" data-testid="lineage-breadcrumb">
              {breadcrumb.map((item) => (
                <li
                  key={`${item.step.ref}-${item.step.depth}`}
                  className="flex flex-wrap items-baseline gap-2 font-mono text-xs tabular-nums"
                  style={{ paddingLeft: `${Math.min(item.step.depth, 8) * 12}px` }}
                  data-testid="lineage-step"
                >
                  <span className="text-stone-900">{item.step.ref}</span>
                  {item.step.isRange ? (
                    <span className="text-stone-600">
                      range · {item.step.cellCount} cells{item.step.rangeTruncated ? " (truncated)" : ""}
                    </span>
                  ) : (
                    <>
                      {item.formula && <span className="text-sky-700">{item.formula}</span>}
                      {(() => {
                        const raw = item.value ? formatCellValue(item.value) : "N/A";
                        const clean = item.value ? formatCleanCellValue(item.value) : "N/A";
                        return (
                          <span
                            className="text-amber-800"
                            data-testid="lineage-value"
                            title={clean !== raw ? raw : undefined}
                          >
                            = {clean}
                          </span>
                        );
                      })()}
                      <span className="text-[10px] text-stone-500">{SOURCE_LABELS[item.source]}</span>
                    </>
                  )}
                </li>
              ))}
            </ol>
            <details className="mt-3 rounded-lg border border-stone-200 bg-white/70 p-2" data-testid="candidate-debug-trace">
              <summary className="cursor-pointer text-xs text-stone-600">Candidate Debug Trace</summary>
              <p className="mt-1 text-[11px] text-stone-500">
                Self-reported by the generated code. Not used for lineage and not verified.
              </p>
              {debugTrace.length === 0 ? (
                <p className="mt-1 text-xs text-stone-500">No trace reported for this output.</p>
              ) : (
                <ol className="mt-1 space-y-0.5 font-mono text-[11px] text-stone-600">
                  {debugTrace.map((t, i) => (
                    <li key={`${t.cellRef}-${i}`}>
                      {t.cellRef} · {t.label}
                      {t.formula ? ` · ${t.formula}` : ""} = {formatCellValue(t.value)}
                    </li>
                  ))}
                </ol>
              )}
            </details>
          </section>
        )}
      </div>

      {/* Right: fixed React shell driven by uiConfig + live calculate() */}
      <div className="flex min-w-0 flex-col gap-3">
        <section className="rounded-lg border border-stone-200 bg-white p-3" aria-label="Verified app" data-slot="app-card">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-serif text-2xl leading-tight text-stone-900" data-slot="app-title">{ui.title}</h2>
              <p className="text-sm text-stone-500">{ui.description}</p>
            </div>
            <button
              type="button"
              onClick={() => window.print()}
              className="shrink-0 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 hover:border-stone-400 hover:bg-stone-50 print:hidden"
              data-testid="print-quote"
            >
              Print Summary
            </button>
          </div>

          {curated.primary && (
            <div className="mt-3 grid" data-testid="primary-kpi">
              {renderCard(curated.primary)}
            </div>
          )}

          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {ui.inputGroups.map((group) => (
              <fieldset key={group.groupName} className="rounded-lg border border-stone-200 bg-stone-50/60 p-2" data-slot="input-group">
                <legend className="px-1 text-[11px] font-medium uppercase tracking-wider text-stone-500">
                  {group.groupName}
                </legend>
                <div className="flex flex-col gap-2">
                  {group.fieldIds.map((fid) => (
                    <InputControl
                      key={fid}
                      fieldId={fid}
                      spec={specsById.get(fid)}
                      value={inputs[fid]}
                      tested={specsById.get(fid)?.valueType === "number" ? (testedRanges.get(fid) ?? null) : null}
                      onChange={(v) => setInputs((prev) => ({ ...prev, [fid]: v }))}
                    />
                  ))}
                </div>
              </fieldset>
            ))}
          </div>

          {calcError && (
            <p role="alert" className="mt-2 rounded-lg border border-rose-300 bg-rose-50 p-2 text-xs text-rose-900">
              {calcError}
            </p>
          )}

          <div className="mt-3 grid gap-2 sm:grid-cols-2" data-testid="output-cards">
            {curated.featured.map(renderCard)}
          </div>

          {curated.technical.length > 0 && (
            <details className="mt-3 rounded-lg border border-stone-200 bg-stone-50/60 p-2" data-testid="technical-outputs">
              <summary className="cursor-pointer text-xs font-medium text-stone-600">
                Technical &amp; intermediate cells ({curated.technical.length})
              </summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">{curated.technical.map(renderCard)}</div>
            </details>
          )}
        </section>

        <section className="rounded-lg border border-stone-200 bg-white p-3 print:hidden" aria-label="Compare Live vs LibreOffice" data-slot="compare-card">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={runCompare}
              disabled={liveBusy || !result}
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              data-slot="compare-button"
            >
              {liveBusy ? "Comparing…" : "Compare Live vs LibreOffice"}
            </button>
            {live && (
              <span
                className={`rounded border px-2 py-0.5 text-xs font-semibold tabular-nums ${
                  liveHadInvalidNumeric && diffCount > 0
                    ? "border-amber-400 bg-amber-100 text-amber-950"
                    : diffCount === 0
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-rose-300 bg-rose-600 text-white"
                }`}
                data-testid="compare-status"
              >
                {liveHadInvalidNumeric && diffCount > 0
                  ? `Outside certified domain (${diffCount} diff — invalid input)`
                  : diffCount === 0
                    ? "Match (0 diff)"
                    : `Diff detected (${diffCount})`}
              </span>
            )}
            {live && (
              <span className="font-mono text-[11px] tabular-nums text-stone-500">
                {oracleName} · {live.response.oracleEngineUsed} · {formatMs(live.response.oracleLatencyMs)}
              </span>
            )}
          </div>
          {invalidNumericFields.length > 0 && (
            <p
              role="alert"
              className="mt-2 rounded-lg border border-amber-400 bg-amber-100 px-2 py-1.5 text-xs text-amber-950"
              data-testid="compare-invalid-domain-warning"
            >
              {`Invalid numeric input (${invalidNumericFields
                .map((fid) => specsById.get(fid)?.label ?? fid)
                .join(", ")}) is outside the certified domain (0 invalid-type cases tested). LibreOffice error propagation on text-in-number cells may differ from the generated calculator.`}
            </p>
          )}
          {liveError && (
            <p role="alert" className="mt-2 text-xs text-rose-700">
              {liveError}
            </p>
          )}
          {live && liveHadInvalidNumeric && diffCount > 0 && (
            <p className="mt-1 text-[11px] text-amber-800" data-testid="compare-invalid-note">
              {"Comparison inconclusive for certification: numeric fields received non-numeric text, which is outside the tested domain."}
            </p>
          )}
          {live && inputsChangedSinceLive && (
            <p className="mt-1 text-[11px] text-amber-700">Inputs changed since this comparison. Run it again to refresh.</p>
          )}
          {live && (
            <table className="mt-2 w-full text-left text-xs" aria-label="Live comparison">
              <thead className="border-b border-stone-200 text-stone-500">
                <tr>
                  <th className="py-1 font-medium">Output</th>
                  <th className="py-1 font-medium">App (this browser)</th>
                  <th className="py-1 font-medium">{oracleName}</th>
                  <th className="py-1 font-medium">Result</th>
                </tr>
              </thead>
              <tbody className="font-mono">
                {compareRows.map((r) => {
                  const fmt = ui.formatting[r.card.outputId];
                  const actualText =
                    r.match && fmt ? formatDisplayValue(r.actual, fmt) : formatCleanCellValue(r.actual);
                  const expectedText =
                    r.match && fmt ? formatDisplayValue(r.expected, fmt) : formatCleanCellValue(r.expected);
                  const actualRaw = formatCellValue(r.actual);
                  const expectedRaw = formatCellValue(r.expected);
                  return (
                    <tr key={r.card.outputId} className="border-b border-stone-100 last:border-0">
                      <td className="py-1 text-stone-700">
                        {labelFor(r.card)}
                        <CellRefTag label={labelFor(r.card)} cellRef={r.card.cellRef} />
                      </td>
                      <td
                        className="py-1 tabular-nums text-stone-900"
                        title={actualText !== actualRaw ? actualRaw : undefined}
                      >
                        {actualText}
                      </td>
                      <td
                        className="py-1 tabular-nums text-stone-900"
                        title={expectedText !== expectedRaw ? expectedRaw : undefined}
                      >
                        {expectedText}
                      </td>
                      <td className={`py-1 font-semibold ${r.match ? "text-emerald-700" : "text-rose-700"}`}>
                        {r.match ? "Match" : "Diff"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {live && live.response.allMatch !== (diffCount === 0) && (
            <p className="mt-1 text-[11px] text-amber-700">
              Note: the server-side sandbox reported {live.response.allMatch ? "a full match" : `${live.response.diffs.length} diff(s)`},
              which differs from this browser&apos;s result.
            </p>
          )}
        </section>

        <CertificateCard certificate={completed.certificate} exportHref={exportHref} />
      </div>
    </div>
  );
}
