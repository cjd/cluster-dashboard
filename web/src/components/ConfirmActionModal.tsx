import { useEffect, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import type { PendingAction } from "../types";

interface Props {
  action: PendingAction | null;
  busy: boolean;
  onClose: () => void;
  onConfirm: (action: PendingAction) => Promise<void>;
}

export function ConfirmActionModal({ action, busy, onClose, onConfirm }: Props) {
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTyped("");
    setError(null);
  }, [action]);

  if (!action) return null;

  const phraseRequired = action.confirmPhrase || "";
  const canConfirm = !phraseRequired || typed.trim() === phraseRequired;

  const handleConfirm = async () => {
    setError(null);
    try {
      await onConfirm(action);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`rounded-lg p-2 ${
                action.dangerous
                  ? "bg-rose-500/20 text-rose-400"
                  : "bg-amber-500/20 text-amber-400"
              }`}
            >
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-100">
                {action.title}
              </h3>
              <p className="font-mono text-xs text-slate-400">
                {action.targetLabel}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={busy}
            className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-4 text-sm text-slate-300">{action.description}</p>

        {phraseRequired && (
          <div className="mt-4">
            <label className="block text-xs font-medium text-slate-400">
              Type{" "}
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-rose-300">
                {phraseRequired}
              </span>{" "}
              to confirm
            </label>
            <input
              type="text"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={phraseRequired}
              autoFocus
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-cyan-500 focus:outline-none"
            />
          </div>
        )}

        {error && (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onClose}
            disabled={busy}
            className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-sm text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={busy || !canConfirm}
            className={`rounded-lg px-4 py-1.5 text-sm font-medium text-white disabled:opacity-40 ${
              action.dangerous
                ? "bg-rose-600 hover:bg-rose-500"
                : "bg-cyan-600 hover:bg-cyan-500"
            }`}
          >
            {busy ? "Executing..." : "Confirm & Execute"}
          </button>
        </div>
      </div>
    </div>
  );
}
