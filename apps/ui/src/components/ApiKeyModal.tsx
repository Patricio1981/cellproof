import { useState } from "react";
import { BYOK_HEADER } from "@cellproof/contracts";

export interface ApiKeyModalProps {
  initialKey: string | null;
  onSave: (key: string | null) => void;
  onClose: () => void;
}

export function ApiKeyModal({ initialKey, onSave, onClose }: ApiKeyModalProps) {
  const [value, setValue] = useState(initialKey ?? "");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      role="dialog"
      aria-modal="true"
      aria-labelledby="byok-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-lg border border-slate-700 bg-slate-900 p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="byok-title" className="text-lg font-semibold text-slate-100">
          Bring your own Fireworks API key
        </h2>
        <p className="mt-2 text-sm text-slate-400">
          Optional. Runs without a key use the shared server quota (rate-limited per IP). Your key is sent only as the{" "}
          <code className="rounded bg-slate-800 px-1 text-xs">{BYOK_HEADER}</code> header when you start a run, and is
          kept in this tab&apos;s session storage.
        </p>
        <label className="mt-4 block text-xs font-medium uppercase tracking-wide text-slate-400" htmlFor="byok-input">
          Fireworks API key
        </label>
        <input
          id="byok-input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="fw_..."
          className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 outline-none focus:border-sky-500"
        />
        <div className="mt-5 flex justify-between gap-2">
          <button
            type="button"
            onClick={() => onSave(null)}
            className="rounded px-3 py-1.5 text-sm text-slate-400 hover:text-rose-300"
            disabled={!initialKey}
          >
            Remove key
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded px-3 py-1.5 text-sm text-slate-300 hover:text-white">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onSave(value.trim() ? value.trim() : null)}
              className="rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500"
            >
              Save key
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
