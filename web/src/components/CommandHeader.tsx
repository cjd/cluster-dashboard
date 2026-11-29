import { useState } from "react";
import {
  Activity,
  History,
  Maximize2,
  Minimize2,
  RefreshCw,
  ScrollText,
  Shield,
  ShieldAlert,
} from "lucide-react";
import type { DashboardSnapshot, UserContext } from "@cluster-dashboard/shared";
import type { StreamStatus } from "../hooks/useStream";
import { formatRelativeTime } from "../utils/format";

export type TimeRange = "live" | "1h" | "6h" | "24h";

interface Props {
  snapshot: DashboardSnapshot | null;
  userContext: UserContext;
  streamStatus: StreamStatus;
  timeRange: TimeRange;
  kiosk: boolean;
  refreshing: boolean;
  onChangeRange: (range: TimeRange) => void;
  onToggleKiosk: () => void;
  onForceRefresh: () => void;
  onOpenAudit: () => void;
  onOpenHistory: () => void;
}

export function CommandHeader({
  snapshot,
  userContext,
  streamStatus,
  timeRange,
  kiosk,
  refreshing,
  onChangeRange,
  onToggleKiosk,
  onForceRefresh,
  onOpenAudit,
  onOpenHistory,
}: Props) {
  const [showCollectors, setShowCollectors] = useState(false);

  const status = snapshot?.overallStatus ?? "nominal";
  const critCount =
    snapshot?.issues.filter((i) => i.severity === "critical").length ?? 0;
  const warnCount =
    snapshot?.issues.filter((i) => i.severity === "warning").length ?? 0;
  const isAdmin = userContext.role === "admin";

  const statusBadge =
    status === "critical"
      ? {
          bg: "bg-rose-500/20 border-rose-500/50 text-rose-300",
          dot: "bg-rose-500 animate-ping",
          label: "CRITICAL",
        }
      : status === "degraded"
        ? {
            bg: "bg-amber-500/20 border-amber-500/50 text-amber-300",
            dot: "bg-amber-400",
            label: "DEGRADED",
          }
        : {
            bg: "bg-emerald-500/20 border-emerald-500/40 text-emerald-300",
            dot: "bg-emerald-400",
            label: "ALL SYSTEMS NOMINAL",
          };

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-[1800px] flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Activity className="h-5 w-5 text-cyan-400" />
            <span className="text-sm font-bold tracking-wide text-slate-100">
              CLUSTER PULSE
            </span>
            {snapshot?.mockMode && (
              <span className="rounded border border-purple-500/40 bg-purple-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-purple-300">
                MOCK
              </span>
            )}
          </div>

          <div
            className={`flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${statusBadge.bg}`}
          >
            <span className="relative flex h-2 w-2">
              <span
                className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${statusBadge.dot}`}
              />
              <span
                className={`relative inline-flex h-2 w-2 rounded-full ${
                  status === "critical"
                    ? "bg-rose-500"
                    : status === "degraded"
                      ? "bg-amber-400"
                      : "bg-emerald-400"
                }`}
              />
            </span>
            <span>{statusBadge.label}</span>
          </div>

          <div className="flex items-center gap-1.5 text-xs tabular-nums">
            <span
              className={`rounded-md px-2 py-0.5 font-medium ${
                critCount > 0
                  ? "bg-rose-500/20 text-rose-300 ring-1 ring-rose-500/40"
                  : "bg-slate-900 text-slate-500"
              }`}
            >
              {critCount} Crit
            </span>
            <span
              className={`rounded-md px-2 py-0.5 font-medium ${
                warnCount > 0
                  ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40"
                  : "bg-slate-900 text-slate-500"
              }`}
            >
              {warnCount} Warn
            </span>
          </div>

          {/* Collector Health Dots */}
          <div className="relative">
            <button
              onClick={() => setShowCollectors((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1 text-xs text-slate-300 hover:border-slate-700"
              title="Collector statuses"
            >
              <span className="text-slate-400">Sources:</span>
              <span className="flex items-center gap-1">
                {(snapshot?.collectors || []).map((c) => (
                  <span
                    key={c.name}
                    title={`${c.name}: ${c.status}${c.lastError ? ` (${c.lastError})` : ""}`}
                    className={`h-2 w-2 rounded-full ${
                      c.status === "ok"
                        ? "bg-emerald-400"
                        : c.status === "degraded"
                          ? "bg-amber-400"
                          : "bg-rose-500"
                    }`}
                  />
                ))}
              </span>
            </button>
            {showCollectors && (
              <div className="absolute left-0 top-full z-40 mt-2 w-72 rounded-xl border border-slate-700 bg-slate-900 p-3 shadow-2xl">
                <div className="mb-2 flex items-center justify-between text-xs font-semibold text-slate-300">
                  <span>Collector Health</span>
                  <span className="font-mono text-[11px] text-slate-500">
                    SSE: {streamStatus}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {(snapshot?.collectors || []).map((c) => (
                    <div
                      key={c.name}
                      className="flex items-center justify-between rounded bg-slate-950/70 px-2 py-1 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            c.status === "ok"
                              ? "bg-emerald-400"
                              : c.status === "degraded"
                                ? "bg-amber-400"
                                : "bg-rose-500"
                          }`}
                        />
                        <span className="font-mono text-slate-200">{c.name}</span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-400">
                        {c.durationMs !== null ? `${c.durationMs}ms` : "—"} ·{" "}
                        {formatRelativeTime(c.lastSuccessAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right controls */}
        <div className="flex flex-wrap items-center gap-2">
          {!kiosk && (
            <>
              <div className="flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs">
                {(["live", "1h", "6h", "24h"] as TimeRange[]).map((r) => (
                  <button
                    key={r}
                    onClick={() => onChangeRange(r)}
                    className={`rounded-md px-2.5 py-1 font-mono uppercase transition ${
                      timeRange === r
                        ? "bg-cyan-500/20 text-cyan-300"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>

              <button
                onClick={onOpenHistory}
                className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
              >
                <History className="h-3.5 w-3.5 text-slate-400" />
                <span className="hidden sm:inline">History</span>
              </button>

              <button
                onClick={onOpenAudit}
                className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
              >
                <ScrollText className="h-3.5 w-3.5 text-slate-400" />
                <span className="hidden sm:inline">Audit</span>
              </button>

              {isAdmin && (
                <button
                  onClick={onForceRefresh}
                  disabled={refreshing}
                  className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200 disabled:opacity-50"
                  title="Force collector refresh"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${refreshing ? "animate-spin text-cyan-400" : ""}`}
                  />
                  <span className="hidden md:inline">Refresh</span>
                </button>
              )}

              <div
                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                  isAdmin
                    ? "border-cyan-500/30 bg-cyan-500/10 text-cyan-300"
                    : "border-slate-800 bg-slate-900 text-slate-400"
                }`}
                title={`Authenticated user: ${userContext.user}`}
              >
                {isAdmin ? (
                  <Shield className="h-3.5 w-3.5" />
                ) : (
                  <ShieldAlert className="h-3.5 w-3.5" />
                )}
                <span className="font-mono">
                  {isAdmin ? "Admin" : "Read-Only"}
                </span>
              </div>
            </>
          )}

          <button
            onClick={onToggleKiosk}
            className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-700 hover:text-white"
            title={kiosk ? "Exit Kiosk Mode (Esc)" : "Enter Kiosk Mode"}
          >
            {kiosk ? (
              <>
                <Minimize2 className="h-3.5 w-3.5 text-cyan-400" />
                <span>Exit Kiosk</span>
              </>
            ) : (
              <>
                <Maximize2 className="h-3.5 w-3.5 text-slate-400" />
                <span className="hidden sm:inline">Kiosk</span>
              </>
            )}
          </button>

          <span
            className={`hidden font-mono text-[11px] xl:inline ${
              streamStatus === "live"
                ? "text-emerald-400"
                : streamStatus === "connecting"
                  ? "text-amber-400"
                  : "text-rose-400"
            }`}
          >
            ● {streamStatus.toUpperCase()}
          </span>
        </div>
      </div>
    </header>
  );
}
