import { useCallback, useReducer, useRef, useState } from "react";
import type { InspectResponse } from "@cellproof/contracts";
import * as defaultApi from "./lib/api";
import { ApiError } from "./lib/api";
import type { DecodedEvent } from "./lib/sse";
import { DEFAULT_DEMO_ID, demoHasReplay } from "./lib/demos";
import { hudStatus, initialRunState, runReducer } from "./lib/runState";
import { buildStartRunRequest, configFromInspect, type StudioConfig } from "./lib/studioConfig";
import { Hud } from "./components/Hud";
import { Stage1Ingest } from "./stages/Stage1Ingest";
import { Stage2Tournament } from "./stages/Stage2Tournament";
import { Stage3App } from "./stages/Stage3App";
import { Stage4Benchmark } from "./stages/Stage4Benchmark";

export type StudioApi = Pick<
  typeof defaultApi,
  | "inspectDemoWorkbook"
  | "inspectWorkbookFile"
  | "startRun"
  | "streamRunEvents"
  | "streamReplay"
  | "verifyLive"
  | "exportUrl"
  | "fetchBenchmarks"
>;

type Stage = 1 | 2 | 3 | 4;

const STAGES: Array<{ id: Stage; label: string }> = [
  { id: 1, label: "1 · Ingest & Confirm" },
  { id: 2, label: "2 · Speculative Tournament" },
  { id: 3, label: "3 · Verified App & Lineage" },
  { id: 4, label: "4 · Benchmark" },
];

const KEY_STORAGE = "cellproof.byok";

function readStoredKey(): string | null {
  try {
    return sessionStorage.getItem(KEY_STORAGE);
  } catch {
    return null;
  }
}

export function App({ api = defaultApi }: { api?: StudioApi }) {
  const [stage, setStage] = useState<Stage>(1);
  const [apiKey, setApiKeyState] = useState<string | null>(readStoredKey);
  const [inspect, setInspect] = useState<InspectResponse | null>(null);
  const [loadedDemoId, setLoadedDemoId] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [config, setConfig] = useState<StudioConfig | null>(null);
  const [run, dispatch] = useReducer(runReducer, initialRunState);
  const [runBusy, setRunBusy] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [quotaExhausted, setQuotaExhausted] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  /** The live (non-replay) run stream currently attached, so a dropped stream can be resumed. */
  const activeStreamRef = useRef<{ runId: string; streamUrl: string } | null>(null);
  /** SSE id of the last event received on the active live stream. */
  const lastEventIdRef = useRef<string | null>(null);

  const setApiKey = (key: string | null) => {
    setApiKeyState(key);
    try {
      if (key) sessionStorage.setItem(KEY_STORAGE, key);
      else sessionStorage.removeItem(KEY_STORAGE);
    } catch {
      /* storage unavailable */
    }
    if (key) setQuotaExhausted(false);
  };

  const handleInspect = async (load: () => Promise<InspectResponse>, demoId: string | null) => {
    setInspecting(true);
    setInspectError(null);
    try {
      const res = await load();
      setInspect(res);
      setConfig(configFromInspect(res));
      setLoadedDemoId(demoId);
      abortRef.current?.abort();
      activeStreamRef.current = null;
      lastEventIdRef.current = null;
      dispatch({ type: "reset" });
    } catch (err) {
      setInspectError(`Could not inspect the workbook: ${(err as Error).message}`);
    } finally {
      setInspecting(false);
    }
  };

  const consume = async (
    stream: (onEvent: (e: DecodedEvent) => void, signal: AbortSignal) => Promise<void>,
    ctrl: AbortController,
  ) => {
    let terminal = false;
    try {
      await stream((decoded) => {
        if (decoded.event.type === "run_completed" || decoded.event.type === "run_error") terminal = true;
        dispatch({ type: "event", event: decoded.event, schemaWarning: decoded.schemaWarning });
      }, ctrl.signal);
      if (!terminal && !ctrl.signal.aborted) {
        dispatch({ type: "client_error", message: "The event stream ended before the run completed.", recoverable: true });
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
      dispatch({ type: "client_error", message: (err as Error).message, recoverable: true });
    }
  };

  const consumeLiveStream = (stream: { runId: string; streamUrl: string }, ctrl: AbortController) =>
    consume(
      (onEvent, signal) =>
        api.streamRunEvents(stream, onEvent, signal, {
          afterId: lastEventIdRef.current ?? undefined,
          onEventId: (id) => {
            lastEventIdRef.current = id;
          },
        }),
      ctrl,
    );

  const startLiveRun = async () => {
    if (!inspect || !config) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunBusy(true);
    setRunError(null);
    let started;
    try {
      started = await api.startRun(buildStartRunRequest(inspect.workbookHash, config), apiKey, ctrl.signal);
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) setQuotaExhausted(true);
      setRunError((err as Error).message);
      setRunBusy(false);
      return;
    }
    setRunBusy(false);
    activeStreamRef.current = { runId: started.runId, streamUrl: started.streamUrl };
    lastEventIdRef.current = null;
    dispatch({ type: "connecting", isRecordedReplay: false, raceVsSingleShot: config.raceVsSingleShot });
    setStage(2);
    await consumeLiveStream(started, ctrl);
  };

  const resumeLiveRun = async () => {
    const stream = activeStreamRef.current;
    if (!stream) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    dispatch({ type: "resume" });
    await consumeLiveStream(stream, ctrl);
  };

  const startReplay = async () => {
    // Only demos with a recorded run have a replay; others would 404.
    if (!loadedDemoId || !demoHasReplay(loadedDemoId)) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    activeStreamRef.current = null;
    lastEventIdRef.current = null;
    setRunError(null);
    dispatch({ type: "connecting", isRecordedReplay: true, raceVsSingleShot: config?.raceVsSingleShot ?? false });
    setStage(2);
    await consume((onEvent, signal) => api.streamReplay(loadedDemoId, onEvent, signal), ctrl);
  };

  /** One-click entry from the hero: inspect the hero workbook (so Stage 3 has sheets + lineage), then replay. */
  const startQuickReplay = async () => {
    const demoId = DEFAULT_DEMO_ID;
    setInspecting(true);
    setInspectError(null);
    let nextConfig: StudioConfig;
    try {
      const res = await api.inspectDemoWorkbook(demoId);
      setInspect(res);
      nextConfig = configFromInspect(res);
      setConfig(nextConfig);
      setLoadedDemoId(demoId);
      abortRef.current?.abort();
      activeStreamRef.current = null;
      lastEventIdRef.current = null;
      dispatch({ type: "reset" });
    } catch (err) {
      setInspectError(`Could not inspect the workbook: ${(err as Error).message}`);
      setInspecting(false);
      return;
    }
    setInspecting(false);

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    activeStreamRef.current = null;
    lastEventIdRef.current = null;
    setRunError(null);
    dispatch({ type: "connecting", isRecordedReplay: true, raceVsSingleShot: nextConfig.raceVsSingleShot });
    setStage(2);
    await consume((onEvent, signal) => api.streamReplay(demoId, onEvent, signal), ctrl);
  };

  const fetchReport = useCallback((signal?: AbortSignal) => api.fetchBenchmarks(signal), [api]);

  const status = hudStatus(run);
  const canResume = !!run.error?.recoverable && !run.isRecordedReplay && activeStreamRef.current !== null;

  return (
    <div className="flex min-h-full flex-col" data-slot="app-shell">
      <Hud
        status={status}
        isRecordedReplay={run.isRecordedReplay}
        calls={run.calls}
        cumulative={run.cumulative}
        apiKey={apiKey}
        onApiKeyChange={setApiKey}
        onOpenBenchmark={() => setStage(4)}
      />

      <nav className="border-b border-stone-200 bg-white" role="tablist" aria-label="Stages" data-slot="stage-nav">
        <div className="mx-auto flex w-full max-w-7xl gap-1 overflow-x-auto px-4 pt-2">
          {STAGES.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={stage === s.id}
              data-slot="stage-tab"
              data-active={stage === s.id ? "true" : undefined}
              onClick={() => setStage(s.id)}
              className={`whitespace-nowrap px-3 py-2 text-sm ${
                stage === s.id
                  ? "border-b-2 border-emerald-700 font-semibold text-stone-900"
                  : "border-b-2 border-transparent text-stone-500 hover:text-stone-900"
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </nav>

      <main className="mx-auto w-full max-w-7xl flex-1 p-4">
        {stage === 1 && (
          <Stage1Ingest
            inspect={inspect}
            loadedDemoId={loadedDemoId}
            inspecting={inspecting}
            inspectError={inspectError}
            config={config}
            onConfigChange={setConfig}
            onLoadDemo={(id) => handleInspect(() => api.inspectDemoWorkbook(id), id)}
            onUpload={(file) => handleInspect(() => api.inspectWorkbookFile(file), null)}
            onRun={startLiveRun}
            onReplay={startReplay}
            runBusy={runBusy}
            runError={runError}
            quotaExhausted={quotaExhausted}
            hasApiKey={!!apiKey}
            onQuickReplay={() => void startQuickReplay()}
            onOpenBenchmark={() => setStage(4)}
          />
        )}
        {stage === 2 && (
          <Stage2Tournament
            run={run}
            onOpenApp={() => setStage(3)}
            onResume={canResume ? () => void resumeLiveRun() : undefined}
          />
        )}
        {stage === 3 && (
          <Stage3App
            inspect={inspect}
            config={config}
            run={run}
            exportHref={run.completed?.runId ? api.exportUrl(run.completed.runId) : null}
            verifyLive={(runId, inputs) => api.verifyLive(runId, inputs)}
          />
        )}
        {stage === 4 && <Stage4Benchmark fetchReport={fetchReport} />}
      </main>

      <footer className="border-t border-stone-200 bg-white px-4 py-2 text-[11px] text-stone-500" data-slot="footer">
        <div className="mx-auto flex w-full max-w-7xl flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            CellProof · equivalence is always stated against LibreOffice Calc as the oracle · telemetry values are shown
            exactly as reported by Fireworks Nexus (N/A when not reported).
          </span>
          <a
            href="https://github.com/Patricio1981/cellproof/blob/main/BUILD_WITH_NEXUS.md"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="built-with-nexus-link"
          >
            Built with Claude Code + OpenCode on Nexus Auto (BUILD_WITH_NEXUS.md)
          </a>
        </div>
      </footer>
    </div>
  );
}
