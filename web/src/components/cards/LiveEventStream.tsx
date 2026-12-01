import { memo } from "react";
import { Terminal } from "lucide-react";
import type { DashboardSnapshot, LiveEventItem } from "@cluster-dashboard/shared";
import { formatRelativeTime, severityBadgeClass } from "../../utils/format";

interface Props {
  snapshot: DashboardSnapshot;
  onInspectEvent: (event: LiveEventItem) => void;
}

export const LiveEventStream = memo(function LiveEventStream({
  snapshot,
  onInspectEvent,
}: Props) {
  const { liveEvents, loki } = snapshot;

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-cyan-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Live Errors & Events (Loki · K8s · HA)
          </h3>
        </div>
        <div className="font-mono text-xs text-slate-400 tabular-nums">
          Loki 15m:{" "}
          <span
            className={
              loki.totalErrors15m > 25 ? "font-semibold text-amber-300" : "text-slate-200"
            }
          >
            {loki.online ? `${loki.totalErrors15m} errors` : "Offline"}
          </span>
        </div>
      </div>

      <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
        {liveEvents.map((ev) => (
          <button
            key={ev.id}
            onClick={() => onInspectEvent(ev)}
            className="flex w-full items-start justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-950/75 px-3 py-2 text-left text-xs hover:border-slate-700 hover:bg-slate-900"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${severityBadgeClass(ev.severity)}`}
                >
                  {ev.severity}
                </span>
                <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                  {ev.domain}
                </span>
                <span className="truncate font-mono text-[11px] font-medium text-cyan-300">
                  {ev.source}
                </span>
              </div>
              <div className="mt-1 line-clamp-2 font-mono text-[11px] text-slate-300">
                {ev.message}
              </div>
            </div>
            <span className="shrink-0 font-mono text-[10px] text-slate-500">
              {formatRelativeTime(ev.ts)}
            </span>
          </button>
        ))}

        {liveEvents.length === 0 && (
          <div className="rounded-lg bg-slate-950/60 p-4 text-center text-xs text-slate-500">
            No warning events or error log bursts in the current window.
          </div>
        )}
      </div>
    </div>
  );
});
