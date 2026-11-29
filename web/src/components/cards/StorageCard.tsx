import { ExternalLink, HardDrive, ShieldCheck } from "lucide-react";
import type { DashboardSnapshot } from "@cluster-dashboard/shared";
import { formatBytes, pctBarColor } from "../../utils/format";

interface Props {
  snapshot: DashboardSnapshot;
  onSelectVolume: (volumeName: string) => void;
}

export function StorageCard({ snapshot, onSelectVolume }: Props) {
  const {
    longhornVolumes,
    longhornCapacityPct,
    longhornUsedBytes,
    longhornTotalBytes,
    scrutinyDrives,
    backups,
  } = snapshot.storage;

  const sortedVolumes = [...longhornVolumes].sort((a, b) => {
    const score = (r: string) =>
      r.toLowerCase() === "faulted" ? 0 : r.toLowerCase() === "degraded" ? 1 : 2;
    return score(a.robustness) - score(b.robustness);
  });

  const healthyVols = longhornVolumes.filter(
    (v) => v.robustness.toLowerCase() === "healthy"
  ).length;
  const degradedVols = longhornVolumes.length - healthyVols;

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <HardDrive className="h-4 w-4 text-cyan-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Storage, S.M.A.R.T. & Backups
          </h3>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <a
            href={snapshot.deepLinks.longhorn}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-slate-400 hover:text-cyan-300"
          >
            Longhorn <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={snapshot.deepLinks.scrutiny}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-slate-400 hover:text-cyan-300"
          >
            Scrutiny <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* Longhorn Capacity */}
      <div className="rounded-lg bg-slate-950/80 p-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-slate-300">Longhorn NVMe Pool</span>
          <span className="font-mono text-slate-200 tabular-nums">
            {longhornTotalBytes > 0
              ? `${formatBytes(longhornUsedBytes)} / ${formatBytes(longhornTotalBytes)} (${longhornCapacityPct ?? 0}%)`
              : `${longhornVolumes.length} volumes`}
          </span>
        </div>
        {longhornCapacityPct !== null && (
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full rounded-full ${pctBarColor(longhornCapacityPct, 75, 88)}`}
              style={{ width: `${Math.min(100, longhornCapacityPct)}%` }}
            />
          </div>
        )}
        <div className="mt-2 flex items-center justify-between font-mono text-[11px] text-slate-400">
          <span className="text-emerald-400">{healthyVols} healthy</span>
          <span className={degradedVols > 0 ? "text-amber-400" : ""}>
            {degradedVols} degraded/faulted
          </span>
        </div>
      </div>

      {/* Volumes list (prioritizes unhealthy first) */}
      <div className="space-y-1">
        {sortedVolumes.slice(0, 5).map((vol) => {
          const rob = vol.robustness.toLowerCase();
          return (
            <button
              key={vol.name}
              onClick={() => onSelectVolume(vol.name)}
              className="flex w-full items-center justify-between rounded-lg bg-slate-950/60 px-2.5 py-1.5 text-left text-xs hover:bg-slate-800/80"
            >
              <div className="min-w-0 pr-2">
                <div className="truncate font-mono text-slate-200">
                  {vol.pvcName || vol.name}
                </div>
                <div className="font-mono text-[10px] text-slate-500">
                  {vol.pvcNamespace || vol.namespace} · {vol.nodeId || "detached"}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2 font-mono text-[11px]">
                <span className="text-slate-400">
                  {vol.replicasHealthy}/{vol.replicasTotal} rep
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                    rob === "healthy"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : rob === "faulted"
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-amber-500/20 text-amber-300"
                  }`}
                >
                  {vol.robustness}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Scrutiny SMART Drives */}
      <div>
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          S.M.A.R.T. Drives ({scrutinyDrives.length})
        </div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {scrutinyDrives.slice(0, 6).map((d) => (
            <div
              key={d.wwn}
              className="flex items-center justify-between rounded bg-slate-950/60 px-2.5 py-1.5 text-xs"
            >
              <div className="min-w-0 pr-2">
                <div className="truncate font-mono text-[11px] text-slate-200">
                  {d.hostId}:{d.deviceName}
                </div>
                <div className="truncate text-[10px] text-slate-500">
                  {d.model}
                </div>
              </div>
              <div className="shrink-0 text-right font-mono text-[11px] tabular-nums">
                <span
                  className={
                    d.status === "passed"
                      ? "text-emerald-400"
                      : d.status === "failed"
                        ? "font-bold text-rose-400"
                        : "text-amber-300"
                  }
                >
                  {d.smartStatus}
                </span>
                {d.tempC !== null && (
                  <div className="text-[10px] text-slate-400">{d.tempC}°C</div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Backups */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-950/70 px-3 py-2 text-xs">
        <span className="flex items-center gap-1.5 font-medium text-slate-300">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          Backups & VolSync
        </span>
        <span className="font-mono text-[11px] text-slate-400 tabular-nums">
          {backups.filter((b) => b.status === "healthy" || b.status === "running").length}/
          {backups.length} healthy
        </span>
      </div>
    </div>
  );
}
