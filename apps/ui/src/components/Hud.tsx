import { useState } from "react";
import type { NexusCallTelemetry, RunTelemetrySummary } from "@cellproof/contracts";
import { formatInt, formatMs } from "../lib/cells";
import { computeHudMetrics, type HudStatus } from "../lib/runState";
import { ApiKeyModal } from "./ApiKeyModal";

export interface HudProps {
  status: HudStatus;
  isRecordedReplay: boolean;
  calls: NexusCallTelemetry[];
  cumulative: RunTelemetrySummary | null;
  apiKey: string | null;
  onApiKeyChange: (key: string | null) => void;
  onOpenBenchmark: () => void;
}

const STATUS_STYLES: Record<HudStatus, string> = {
  Idle: "border border-stone-200 bg-stone-100 text-stone-700",
  Running: "bg-sky-700 text-white animate-pulse",
  Verified: "bg-emerald-700 text-white",
  Unverified: "bg-rose-700 text-white",
  Error: "bg-rose-700 text-white",
};

function Metric({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="flex flex-col leading-tight" title={title} data-slot="hud-metric">
      <span className="text-[10px] uppercase tracking-wider text-stone-500" data-slot="hud-metric-label">{label}</span>
      <span
        className="font-mono text-sm tabular-nums text-stone-900"
        data-testid={`hud-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`}
        data-slot="hud-metric-value"
      >
        {value}
      </span>
    </div>
  );
}

function BrandMark() {
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true" className="shrink-0">
      <rect x="2" y="2" width="10" height="10" rx="2" fill="#059669" />
      <rect x="16" y="2" width="10" height="10" rx="2" fill="#A7F3D0" />
      <rect x="2" y="16" width="10" height="10" rx="2" fill="#A7F3D0" />
      <rect x="16" y="16" width="10" height="10" rx="2" fill="#ECFDF5" stroke="#059669" strokeWidth="1.5" />
      <path d="M17.5 21.5l2.4 2.4 4-4.6" stroke="#059669" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Hud({ status, isRecordedReplay, calls, cumulative, apiKey, onApiKeyChange, onOpenBenchmark }: HudProps) {
  const [keyOpen, setKeyOpen] = useState(false);
  const m = computeHudMetrics(calls, cumulative);
  const quietIdle = status === "Idle" && calls.length === 0 && cumulative === null;

  const ttft = m.ttftMs === null ? "N/A" : `${Math.round(m.ttftMs)}`;
  const decode = m.decodeTokPerSec === null ? "N/A" : m.decodeTokPerSec.toFixed(1);
  const medianList = m.decodeByModel
    .map((d) => `${d.model} ${Math.round(d.medianTokPerSec).toLocaleString("en-US")} tok/s (n=${d.samples})`)
    .join(", ");
  const medianSummary = m.decodeByModel.length > 0 ? `Median decode (mixed roles): ${medianList}.` : "";
  const ultraFastTitle =
    `Routed ${m.ultraFastCalls} of ${m.totalCalls} calls to Fireworks Ultra-fast open-weight models via Nexus Auto.` +
    (medianSummary ? ` ${medianSummary}` : "");

  return (
    <header
      className="sticky top-0 z-30 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-stone-200 bg-white/95 px-4 py-2 backdrop-blur-sm"
      aria-label="Nexus Auto Telemetry HUD"
      data-slot="hud"
    >
      <div className="flex items-center gap-2.5">
        <BrandMark />
        <div className="flex flex-col leading-tight">
          <span className="text-sm font-semibold tracking-tight text-stone-900" data-slot="hud-brand">CellProof</span>
          <span className="text-[11px] text-stone-500" data-slot="hud-subtitle">Verified Excel → Web App</span>
        </div>
      </div>

      <div className="flex items-center gap-2">
        <span
          className={`rounded px-2 py-0.5 text-xs font-semibold ${STATUS_STYLES[status]}`}
          data-testid="hud-status"
          data-slot="status-badge"
        >
          {status}
        </span>
        {m.ultraFastCalls > 0 && (
          <span
            className="whitespace-nowrap rounded border border-emerald-700 bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-900"
            title={ultraFastTitle}
            data-testid="hud-ultrafast-badge"
            data-slot="hud-ultrafast-badge"
          >
            Ultra-fast: {formatInt(m.ultraFastCalls)}/{formatInt(m.totalCalls)} calls
          </span>
        )}
        {isRecordedReplay && (
          <span
            className="rounded border border-amber-400 bg-amber-50 px-2 py-0.5 font-mono text-xs font-bold tracking-wide text-amber-900"
            title="This run is a recorded capture of a real live run, replayed because live inference is unavailable. It is not happening now."
            data-testid="hud-recorded-replay"
            data-slot="replay-badge"
          >
            RECORDED REPLAY
          </span>
        )}
      </div>

      {quietIdle ? (
        <div className="flex min-w-0 flex-1 items-center">
          <span
            className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 font-mono text-[11px] text-stone-600"
            data-testid="hud-idle-ready"
            data-slot="hud-idle-pill"
          >
            Fireworks Nexus Auto · Ready
          </span>
        </div>
      ) : (
        <>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1" aria-label="Served models">
            <span className="text-[10px] uppercase tracking-wider text-stone-500">Served models</span>
            {m.histogram.length === 0 ? (
              <span className="text-xs text-stone-500">No Nexus calls yet</span>
            ) : (
              m.histogram.map(([model, count]) => {
                const speed = m.decodeByModel.find((d) => d.model === model);
                return (
                  <span
                    key={model}
                    className="max-w-[200px] truncate whitespace-nowrap rounded border border-stone-200 bg-stone-50 px-1.5 py-0.5 font-mono text-xs text-stone-700"
                    title={
                      `${model} ×${count}` +
                      (speed
                        ? ` · median ${Math.round(speed.medianTokPerSec).toLocaleString("en-US")} tok/s`
                        : "")
                    }
                    data-testid="hud-model-chip"
                    data-slot="hud-model-chip"
                  >
                    {model} ×{count}
                  </span>
                );
              })
            )}
          </div>

          <div className="flex items-center gap-4">
            <Metric
              label="Tokens"
              value={formatInt(m.totalTokens)}
              title={`${formatInt(m.promptTokens)} prompt + ${formatInt(m.completionTokens)} completion tokens across ${m.totalCalls} calls (as reported by Nexus usage)`}
            />
            <Metric
              label="TTFT (ms)"
              value={ttft}
              title={
                m.ttftMs === null
                  ? "Not measured: no streamed call reported a first-token time"
                  : `Mean over ${m.ttftSamples} streamed call(s)`
              }
            />
            <Metric
              label="Decode tok/s"
              value={decode}
              title={
                (m.decodeTokPerSec === null
                  ? "Not measured: requires a streamed call with TTFT and a decode window > 50 ms"
                  : `Mean over ${m.decodeSamples} call(s); excludes time-to-first-token`) +
                (m.decodeByModel.length > 0 ? ` Per-model medians (mixed roles): ${medianList}.` : "")
              }
            />
            {m.costUsd !== null && (
              <Metric
                label="Cost"
                value={`$${m.costUsd.toFixed(4)}`}
                title={`Sum of costs reported by Nexus on ${m.costSamples} of ${m.totalCalls} calls`}
              />
            )}
            <Metric label="Nexus time" value={formatMs(m.nexusTimeMs)} title="Sum of Nexus call latencies" />
            <Metric label="Oracle time" value={formatMs(m.oracleTimeMs)} title="LibreOffice oracle evaluation time" />
          </div>
        </>
      )}

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setKeyOpen(true)}
          className="rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-700 hover:border-stone-400 hover:bg-stone-50"
          title="Bring your own Fireworks API key"
          data-slot="hud-button"
        >
          {apiKey ? "API Key (BYOK) ✓" : "API Key (BYOK)"}
        </button>
        <button
          type="button"
          onClick={onOpenBenchmark}
          className="rounded border border-stone-300 bg-white px-2 py-1 text-xs text-stone-700 hover:border-stone-400 hover:bg-stone-50"
          data-slot="hud-button"
        >
          Benchmark
        </button>
      </div>

      {keyOpen && (
        <ApiKeyModal
          initialKey={apiKey}
          onClose={() => setKeyOpen(false)}
          onSave={(k) => {
            onApiKeyChange(k);
            setKeyOpen(false);
          }}
        />
      )}
    </header>
  );
}
