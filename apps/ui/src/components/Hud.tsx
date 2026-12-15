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
  Idle: "bg-slate-700 text-slate-200",
  Running: "bg-sky-600 text-white animate-pulse",
  Verified: "bg-emerald-600 text-white",
  Unverified: "bg-rose-600 text-white",
  Error: "bg-rose-800 text-white",
};

function Metric({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="flex flex-col leading-tight" title={title}>
      <span className="text-[10px] uppercase tracking-wider text-slate-400">{label}</span>
      <span className="font-mono text-sm text-slate-100" data-testid={`hud-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`}>
        {value}
      </span>
    </div>
  );
}

export function Hud({ status, isRecordedReplay, calls, cumulative, apiKey, onApiKeyChange, onOpenBenchmark }: HudProps) {
  const [keyOpen, setKeyOpen] = useState(false);
  const m = computeHudMetrics(calls, cumulative);

  const ttft = m.ttftMs === null ? "N/A" : `${Math.round(m.ttftMs)}`;
  const decode = m.decodeTokPerSec === null ? "N/A" : m.decodeTokPerSec.toFixed(1);

  return (
    <header
      className="sticky top-0 z-30 flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-slate-800 bg-slate-900/95 px-4 py-2 backdrop-blur"
      aria-label="Nexus Auto Telemetry HUD"
    >
      <div className="flex items-center gap-2">
        <span className="font-semibold tracking-tight text-slate-100">CellProof</span>
        <span className="text-xs text-slate-400">Nexus Auto Telemetry</span>
      </div>

      <div className="flex items-center gap-2">
        <span
          className={`rounded px-2 py-0.5 text-xs font-semibold ${STATUS_STYLES[status]}`}
          data-testid="hud-status"
        >
          {status}
        </span>
        {isRecordedReplay && (
          <span
            className="rounded border border-amber-400 bg-amber-500/20 px-2 py-0.5 text-xs font-bold tracking-wide text-amber-300"
            title="This run is a recorded capture of a real live run, replayed because live inference is unavailable. It is not happening now."
            data-testid="hud-recorded-replay"
          >
            RECORDED REPLAY
          </span>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1" aria-label="Served models">
        <span className="text-[10px] uppercase tracking-wider text-slate-400">Served models</span>
        {m.histogram.length === 0 ? (
          <span className="text-xs text-slate-500">No Nexus calls yet</span>
        ) : (
          m.histogram.map(([model, count]) => (
            <span
              key={model}
              className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-xs text-slate-200"
              data-testid="hud-model-chip"
            >
              {model} ×{count}
            </span>
          ))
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
            m.decodeTokPerSec === null
              ? "Not measured: requires a streamed call with TTFT and a decode window > 50 ms"
              : `Mean over ${m.decodeSamples} call(s); excludes time-to-first-token`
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

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => setKeyOpen(true)}
          className="rounded border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white"
          title="Bring your own Fireworks API key"
        >
          {apiKey ? "API Key (BYOK) ✓" : "API Key (BYOK)"}
        </button>
        <button
          type="button"
          onClick={onOpenBenchmark}
          className="rounded border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:border-slate-500 hover:text-white"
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
