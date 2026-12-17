import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { BYOK_HEADER } from "@cellproof/contracts";

export interface ApiKeyModalProps {
  initialKey: string | null;
  onSave: (key: string | null) => void;
  onClose: () => void;
}

export function ApiKeyModal({ initialKey, onSave, onClose }: ApiKeyModalProps) {
  const [value, setValue] = useState(initialKey ?? "");

  // Escape closes the modal cleanly (overlay click and Cancel remain available).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Portaled to document.body: the HUD header uses `backdrop-filter`, which makes it the
  // containing block for `position: fixed` and would vertically clip the modal off-screen.
  // The portal also lifts the modal out of `[data-slot="hud"]` CSS inheritance (e.g. the
  // white-on-white `.text-stone-700` override) so it renders on its own parchment surface.
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="byok-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-stone-200 bg-white p-5 text-stone-900 shadow-2xl"
        data-slot="api-key-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="byok-title" className="text-lg font-semibold text-stone-900">
          Bring your own Fireworks API key
        </h2>
        <p className="mt-2 text-sm text-stone-600">
          Optional. Runs without a key use the shared server quota (rate-limited per IP). Your key is sent only as the{" "}
          <code className="rounded bg-stone-200/80 px-1 text-xs text-stone-800" data-testid="byok-header-name">
            {BYOK_HEADER}
          </code>{" "}
          header when you start a run, and is kept in this tab&apos;s session storage.
        </p>
        <label className="mt-4 block text-xs font-medium uppercase tracking-wide text-stone-500" htmlFor="byok-input">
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
          className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-sm text-stone-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20"
        />
        <div className="mt-5 flex justify-between gap-2">
          <button
            type="button"
            onClick={() => onSave(null)}
            className="rounded px-3 py-1.5 text-sm text-stone-600 hover:text-rose-700 disabled:text-stone-500 disabled:opacity-60"
            disabled={!initialKey}
          >
            Remove key
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded px-3 py-1.5 text-sm text-stone-600 hover:text-stone-900"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onSave(value.trim() ? value.trim() : null)}
              className="rounded-lg bg-emerald-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-800"
            >
              Save key
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
