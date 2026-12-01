import { memo, useMemo } from "react";
import { ExternalLink, Globe, Shield } from "lucide-react";
import type { DashboardSnapshot } from "@cluster-dashboard/shared";

interface Props {
  snapshot: DashboardSnapshot;
}

export const NetworkCard = memo(function NetworkCard({ snapshot }: Props) {
  const { unifi, traefik, crowdsec, coredns, probes = [], netalertx } = snapshot.network;
  const maxChanUtil = useMemo(
    () =>
      unifi.aps?.reduce<number | null>(
        (mx, ap) =>
          ap.maxChannelUtilPct !== null
            ? Math.max(mx ?? 0, ap.maxChannelUtilPct)
            : mx,
        null
      ),
    [unifi.aps]
  );

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-cyan-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Network, Ingress & Security
          </h3>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <a
            href={snapshot.deepLinks.unifi}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-slate-400 hover:text-cyan-300"
          >
            UniFi <ExternalLink className="h-3 w-3" />
          </a>
          <a
            href={snapshot.deepLinks.traefik}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-slate-400 hover:text-cyan-300"
          >
            Traefik <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* Top KPI row */}
      <div className="grid grid-cols-2 gap-2 font-mono text-xs tabular-nums sm:grid-cols-4">
        <div className="rounded-lg bg-slate-950/80 p-2.5">
          <div className="text-[10px] text-slate-400">UniFi LAN/WAN</div>
          <div className="mt-0.5 text-sm font-bold text-slate-100">
            {unifi.online ? `${unifi.clientsTotal} clients` : "Offline"}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            AP {unifi.apsOnline}/{unifi.apsTotal}
            {maxChanUtil !== null ? ` · ${maxChanUtil}% ch` : ""}
            {unifi.wanLatencyMs !== null ? ` · ${unifi.wanLatencyMs}ms` : ""}
          </div>
        </div>

        <div className="rounded-lg bg-slate-950/80 p-2.5">
          <div className="text-[10px] text-slate-400">Traefik Ingress</div>
          <div className="mt-0.5 text-sm font-bold text-cyan-300">
            {traefik.online ? `${traefik.totalRps} req/s` : "Offline"}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            <span className={traefik.error5xxPct > 1 ? "text-amber-400" : ""}>
              {traefik.error5xxPct}% 5xx
            </span>{" "}
            · p95 {traefik.p95Ms}ms
          </div>
        </div>

        <div className="rounded-lg bg-slate-950/80 p-2.5">
          <div className="text-[10px] text-slate-400">CoreDNS</div>
          <div className="mt-0.5 text-sm font-bold text-slate-100">
            {coredns?.online ? `${coredns.qps} q/s` : "Offline"}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            p95 {coredns ? `${coredns.p95Ms}ms` : "—"} ·{" "}
            <span
              className={
                (coredns?.servfailCount5m ?? 0) >= 5 ? "text-amber-400" : ""
              }
            >
              {coredns?.servfailCount5m ?? 0} sf
            </span>
          </div>
        </div>

        <div className="rounded-lg bg-slate-950/80 p-2.5">
          <div className="flex items-center gap-1 text-[10px] text-slate-400">
            <Shield className="h-3 w-3 text-emerald-400" /> CrowdSec
          </div>
          <div className="mt-0.5 text-sm font-bold text-slate-100">
            {crowdsec.online ? `${crowdsec.activeBans} bans` : "Offline"}
          </div>
          <div className="truncate text-[10px] text-slate-400">
            {(crowdsec.newBans15m ?? 0) > 0
              ? `+${crowdsec.newBans15m} in 15m`
              : crowdsec.topScenarios[0]?.scenario.replace("crowdsecurity/", "") ||
                "No active bans"}
          </div>
        </div>
      </div>

      {/* Synthetic Probes & NetAlertX */}
      {(probes.length > 0 || netalertx?.metricsAvailable) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {probes.map((p) => (
            <span
              key={p.id}
              title={`${p.target} (${p.detail || (p.ok ? "ok" : "fail")})`}
              className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[10px] ${
                p.ok
                  ? "border-slate-800 bg-slate-950/80 text-slate-300"
                  : "border-rose-500/40 bg-rose-500/15 text-rose-200"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  p.ok ? "bg-emerald-400" : "bg-rose-400"
                }`}
              />
              {p.name.replace("Registry ", "reg:").replace("VolSync ", "")}
              {p.latencyMs !== null && p.ok && (
                <span className="text-slate-500">{p.latencyMs}ms</span>
              )}
            </span>
          ))}
          {netalertx?.metricsAvailable && (
            <span className="inline-flex items-center gap-1.5 rounded border border-slate-800 bg-slate-950/80 px-2 py-0.5 font-mono text-[10px] text-slate-300">
              LAN {netalertx.connectedDevices} up
              {netalertx.downDevices > 0 && (
                <span className="text-amber-300">· {netalertx.downDevices} down</span>
              )}
            </span>
          )}
        </div>
      )}

      {/* Top Routers */}
      <div>
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Top Ingress Routers
        </div>
        <div className="space-y-1">
          {traefik.routers.slice(0, 5).map((r) => (
            <div
              key={r.router}
              className="flex items-center justify-between rounded bg-slate-950/60 px-2.5 py-1 font-mono text-xs tabular-nums"
            >
              <span className="truncate text-slate-200">{r.router}</span>
              <div className="flex items-center gap-3 text-[11px] text-slate-400">
                <span>{r.rps} rps</span>
                <span className={r.error5xxPct > 1 ? "text-amber-400" : ""}>
                  {r.error5xxPct}% 5xx
                </span>
                <span>{r.p95Ms}ms</span>
              </div>
            </div>
          ))}
          {traefik.routers.length === 0 && (
            <div className="rounded bg-slate-950/50 px-3 py-2 text-xs text-slate-500">
              No router telemetry available yet.
            </div>
          )}
        </div>
      </div>

      {/* CrowdSec top scenarios */}
      {crowdsec.topScenarios.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {crowdsec.topScenarios.map((sc) => (
            <span
              key={sc.scenario}
              className="rounded border border-slate-800 bg-slate-950/80 px-2 py-0.5 font-mono text-[10px] text-slate-300"
            >
              {sc.scenario.replace("crowdsecurity/", "")}:{" "}
              <strong className="text-amber-300">{sc.count}</strong>
            </span>
          ))}
        </div>
      )}
    </div>
  );
});
