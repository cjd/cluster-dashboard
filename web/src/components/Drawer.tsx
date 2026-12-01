import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  RefreshCw,
  RotateCcw,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type {
  AuditLogEntry,
  DashboardSnapshot,
  HaIgnoreRecord,
  IssueHistoryRecord,
  LogLine,
} from "@cluster-dashboard/shared";
import { actionHintToPending, type DrawerTarget, type PendingAction } from "../types";
import {
  fetchAuditApi,
  fetchIssueHistoryApi,
  fetchLogsApi,
  formatBytes,
  formatRelativeTime,
  formatUptime,
  safeExternalUrl,
  severityBadgeClass,
} from "../utils/format";

interface Props {
  target: DrawerTarget | null;
  snapshot: DashboardSnapshot;
  isAdmin: boolean;
  onClose: () => void;
  onSelectTarget: (target: DrawerTarget) => void;
  onTriggerAction: (action: PendingAction) => void;
}

function LogViewer({
  lines,
  loading,
  error,
  onReload,
}: {
  lines: LogLine[];
  loading: boolean;
  error: string | null;
  onReload: () => void;
}) {
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
          Recent Logs ({lines.length})
        </span>
        <button
          onClick={onReload}
          disabled={loading}
          className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700 disabled:opacity-50"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          Reload
        </button>
      </div>
      {error && (
        <div className="mb-2 rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 font-mono text-xs text-rose-300">
          {error}
        </div>
      )}
      <div className="max-h-72 space-y-1 overflow-y-auto font-mono text-[11px]">
        {lines.map((l, idx) => (
          <div
            key={`${l.ts}-${idx}`}
            className="rounded bg-slate-900/70 px-2 py-1 text-slate-300"
          >
            <span className="mr-2 text-slate-500">
              {l.ts.slice(11, 19)}
            </span>
            {l.level && (
              <span
                className={`mr-2 uppercase ${
                  l.level.includes("err") || l.level.includes("crit")
                    ? "text-rose-400"
                    : l.level.includes("warn")
                      ? "text-amber-300"
                      : "text-cyan-400"
                }`}
              >
                [{l.level}]
              </span>
            )}
            <span className="break-all">{l.line}</span>
          </div>
        ))}
        {!loading && lines.length === 0 && !error && (
          <div className="py-4 text-center text-slate-500">No recent log lines.</div>
        )}
      </div>
    </div>
  );
}

export function Drawer({
  target,
  snapshot,
  isAdmin,
  onClose,
  onSelectTarget,
  onTriggerAction,
}: Props) {
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [historyData, setHistoryData] = useState<{
    issues: IssueHistoryRecord[];
    ignores: HaIgnoreRecord[];
  }>({ issues: [], ignores: [] });
  const [expandedHaGroups, setExpandedHaGroups] = useState<Set<string>>(new Set());
  const [showIgnoredHa, setShowIgnoredHa] = useState(false);
  const [issueLogErrorsOnly, setIssueLogErrorsOnly] = useState(true);
  const loadSeqRef = useRef(0);

  const toggleHaGroup = (groupKey: string) => {
    setExpandedHaGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };

  const loadTargetData = async (
    current: DrawerTarget,
    errorsOnly = issueLogErrorsOnly
  ) => {
    const seq = ++loadSeqRef.current;
    const isStale = () => seq !== loadSeqRef.current;
    setLogs([]);
    setLogsError(null);
    if (current.kind === "node") {
      setLogsLoading(true);
      try {
        const res = await fetchLogsApi({ type: "systemd", host: current.nodeName, limit: 80 });
        if (!isStale()) setLogs(res.lines);
      } catch (err) {
        if (!isStale()) setLogsError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!isStale()) setLogsLoading(false);
      }
    } else if (current.kind === "pod") {
      setLogsLoading(true);
      try {
        const res = await fetchLogsApi({
          type: "pod",
          namespace: current.namespace,
          pod: current.podName,
          limit: 100,
        });
        if (!isStale()) setLogs(res.lines);
      } catch (err) {
        if (!isStale()) setLogsError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!isStale()) setLogsLoading(false);
      }
    } else if (current.kind === "logs" && current.event.logQuery) {
      setLogsLoading(true);
      try {
        const res = await fetchLogsApi({ ...current.event.logQuery, limit: 100 });
        if (!isStale()) setLogs(res.lines);
      } catch (err) {
        if (!isStale()) setLogsError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!isStale()) setLogsLoading(false);
      }
    } else if (current.kind === "issue" && current.issue.logQuery) {
      const lq = current.issue.logQuery;
      setLogsLoading(true);
      try {
        const res = await fetchLogsApi({
          ...lq,
          filter: errorsOnly ? lq.filter : undefined,
          limit: 100,
        });
        if (!isStale()) setLogs(res.lines);
      } catch (err) {
        if (!isStale()) setLogsError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!isStale()) setLogsLoading(false);
      }
    } else if (current.kind === "ha") {
      try {
        const hist = await fetchIssueHistoryApi();
        if (!isStale()) setHistoryData(hist);
      } catch {
        // ignore
      }
    } else if (current.kind === "audit") {
      try {
        const entries = await fetchAuditApi();
        if (!isStale()) setAuditEntries(entries);
      } catch {
        // ignore
      }
    } else if (current.kind === "history") {
      try {
        const hist = await fetchIssueHistoryApi();
        if (!isStale()) setHistoryData(hist);
      } catch {
        // ignore
      }
    }
  };

  useEffect(() => {
    if (!target) return;
    setIssueLogErrorsOnly(true);
    void loadTargetData(target, true);
  }, [target]);

  if (!target) return null;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-950/70 backdrop-blur-xs">
      <div className="flex h-full w-full max-w-2xl flex-col border-l border-slate-800 bg-slate-900 shadow-2xl">
        {/* Drawer Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="min-w-0">
            <div className="font-mono text-[11px] uppercase text-cyan-400">
              {target.kind}
            </div>
            <h2 className="truncate text-base font-bold text-slate-100">
              {target.kind === "node" && `Node: ${target.nodeName}`}
              {target.kind === "pod" && `${target.namespace}/${target.podName}`}
              {target.kind === "longhorn" && `Volume: ${target.volumeName}`}
              {target.kind === "ha" && "Home Assistant Management"}
              {target.kind === "issue" &&
                (snapshot.issues.find((i) => i.id === target.issue.id)?.title ||
                  snapshot.snoozedIssues.find((i) => i.id === target.issue.id)?.title ||
                  target.issue.title)}
              {target.kind === "logs" && `Logs: ${target.event.source}`}
              {target.kind === "audit" && "Admin Action Audit Log"}
              {target.kind === "history" && "Issue History"}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-sm">
          {target.kind === "node" && (() => {
            const node = snapshot.nodes.find((n) => n.name === target.nodeName);
            if (!node) return <p className="text-slate-400">Node not found.</p>;
            const nodePods = snapshot.kubernetes.pods.filter(
              (p) => p.nodeName === node.name
            );
            const nodeDrives = snapshot.storage.scrutinyDrives.filter(
              (d) => d.hostId === node.name
            );

            return (
              <>
                <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular-nums sm:grid-cols-6">
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">CPU</div>
                    <div className="mt-0.5 font-bold text-slate-100">{node.cpuPct}%</div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">RAM</div>
                    <div className="mt-0.5 font-bold text-slate-100">{node.memPct}%</div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">Disk</div>
                    <div className="mt-0.5 font-bold text-slate-100">{node.diskPct}%</div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">Temp</div>
                    <div className="mt-0.5 font-bold text-slate-100">
                      {node.tempC !== null ? `${node.tempC}°C` : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">Load</div>
                    <div className="mt-0.5 font-bold text-slate-100">{node.load1}</div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">Uptime</div>
                    <div className="mt-0.5 font-bold text-slate-100">
                      {formatUptime(node.uptimeSec)}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 font-mono text-xs tabular-nums sm:grid-cols-4">
                  <div className="rounded-lg bg-slate-950 p-2">
                    <div className="text-[10px] text-slate-500">IOwait</div>
                    <div className="mt-0.5 font-semibold text-slate-200">
                      {node.iowaitPct !== undefined ? `${node.iowaitPct.toFixed(1)}%` : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2">
                    <div className="text-[10px] text-slate-500">Swap</div>
                    <div className="mt-0.5 font-semibold text-slate-200">
                      {node.swapPct.toFixed(0)}%
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2">
                    <div className="text-[10px] text-slate-500">NIC Drop/Err</div>
                    <div className="mt-0.5 font-semibold text-slate-200">
                      {(node.netDropsPerMin ?? 0).toFixed(0)} / {(node.netErrorsPerMin ?? 0).toFixed(0)} /m
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2">
                    <div className="text-[10px] text-slate-500">
                      {node.isRemote ? "WG Handshake" : "Load (5m)"}
                    </div>
                    <div className="mt-0.5 font-semibold text-slate-200">
                      {node.isRemote
                        ? node.wgLastHandshakeAgeSec !== null &&
                          node.wgLastHandshakeAgeSec !== undefined
                          ? `${node.wgLastHandshakeAgeSec}s ago`
                          : "—"
                        : `${node.load5.toFixed(2)} (${node.cpuCores || 4}c)`}
                    </div>
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() =>
                        onTriggerAction(
                          actionHintToPending({
                            type: node.unschedulable
                              ? "k8s.node.uncordon"
                              : "k8s.node.cordon",
                            label: node.unschedulable ? "Uncordon" : "Cordon",
                            target: { node: node.name },
                          })
                        )
                      }
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                        node.unschedulable
                          ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                          : "border-amber-500/40 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                      }`}
                    >
                      {node.unschedulable ? "Uncordon Node" : "Cordon Node"}
                    </button>
                  </div>
                )}

                {nodeDrives.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 text-xs font-semibold uppercase text-slate-400">
                      Node S.M.A.R.T. Drives
                    </h4>
                    <div className="space-y-1">
                      {nodeDrives.map((d) => (
                        <div
                          key={d.wwn}
                          className="flex items-center justify-between rounded bg-slate-950 px-3 py-2 font-mono text-xs"
                        >
                          <span className="flex items-center gap-1.5">
                            {d.deviceName} · {d.model}
                            {d.stale && (
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                STALE
                              </span>
                            )}
                          </span>
                          <span
                            className={
                              d.status === "passed"
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }
                          >
                            {d.smartStatus} ({d.tempC ?? "—"}°C)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <h4 className="mb-1.5 text-xs font-semibold uppercase text-slate-400">
                    Pods on {node.name} ({nodePods.length})
                  </h4>
                  <div className="max-h-48 space-y-1 overflow-y-auto">
                    {nodePods.map((p) => (
                      <button
                        key={`${p.namespace}/${p.name}`}
                        onClick={() =>
                          onSelectTarget({
                            kind: "pod",
                            namespace: p.namespace,
                            podName: p.name,
                          })
                        }
                        className="flex w-full items-center justify-between rounded bg-slate-950 px-3 py-1.5 text-left font-mono text-xs hover:bg-slate-800"
                      >
                        <span className="truncate text-slate-200">
                          {p.namespace}/{p.name}
                        </span>
                        <span className="shrink-0 text-slate-400">
                          {p.memMiB} MiB · {p.cpuMillicores}m
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <LogViewer
                  lines={logs}
                  loading={logsLoading}
                  error={logsError}
                  onReload={() => void loadTargetData(target)}
                />
              </>
            );
          })()}

          {target.kind === "pod" && (() => {
            const pod = snapshot.kubernetes.pods.find(
              (p) => p.namespace === target.namespace && p.name === target.podName
            );
            if (!pod) return <p className="text-slate-400">Pod no longer exists.</p>;

            const matchingWorkload = snapshot.kubernetes.workloads.find(
              (w) =>
                w.namespace === pod.namespace &&
                (pod.name === `${w.name}-0` || pod.name.startsWith(`${w.name}-`))
            );

            return (
              <>
                <div className="grid grid-cols-2 gap-2 font-mono text-xs sm:grid-cols-4">
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">Phase</div>
                    <div className="mt-0.5 font-bold text-slate-100">{pod.phase}</div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">Node</div>
                    <div className="mt-0.5 font-bold text-slate-100">
                      {pod.nodeName || "—"}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">Memory</div>
                    <div className="mt-0.5 font-bold text-slate-100">
                      {pod.memMiB}
                      {pod.memLimitMiB ? ` / ${pod.memLimitMiB}` : ""} MiB
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-2.5">
                    <div className="text-slate-500">Restarts</div>
                    <div className="mt-0.5 font-bold text-slate-100">{pod.restarts}</div>
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() =>
                        onTriggerAction({
                          title: "Restart Pod",
                          description: `Delete pod ${pod.namespace}/${pod.name} so Kubernetes recreates it.`,
                          targetLabel: `${pod.namespace}/${pod.name}`,
                          endpoint: "/api/actions/k8s/pod/delete",
                          payload: { namespace: pod.namespace, pod: pod.name },
                        })
                      }
                      className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/25"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete / Restart Pod
                    </button>

                    {matchingWorkload && (
                      <button
                        onClick={() =>
                          onTriggerAction({
                            title: "Rollout Restart Workload",
                            description: `Rollout restart ${matchingWorkload.kind} ${matchingWorkload.namespace}/${matchingWorkload.name}.`,
                            targetLabel: `${matchingWorkload.kind} ${matchingWorkload.namespace}/${matchingWorkload.name}`,
                            endpoint: "/api/actions/k8s/workload/restart",
                            payload: {
                              kind: matchingWorkload.kind,
                              namespace: matchingWorkload.namespace,
                              name: matchingWorkload.name,
                            },
                          })
                        }
                        className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/25"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Rollout Restart{" "}
                        {matchingWorkload.name}
                      </button>
                    )}
                  </div>
                )}

                <div>
                  <h4 className="mb-1.5 text-xs font-semibold uppercase text-slate-400">
                    Containers
                  </h4>
                  <div className="space-y-1">
                    {pod.containers.map((c) => (
                      <div
                        key={c.name}
                        className="flex items-center justify-between rounded bg-slate-950 px-3 py-2 font-mono text-xs"
                      >
                        <span>{c.name}</span>
                        <span
                          className={
                            c.ready ? "text-emerald-400" : "text-amber-300"
                          }
                        >
                          {c.state}
                          {c.reason ? ` (${c.reason})` : ""} · {c.restarts} restarts
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <LogViewer
                  lines={logs}
                  loading={logsLoading}
                  error={logsError}
                  onReload={() => void loadTargetData(target)}
                />
              </>
            );
          })()}

          {target.kind === "longhorn" && (() => {
            const vol = snapshot.storage.longhornVolumes.find(
              (v) => v.name === target.volumeName
            );
            if (!vol) return <p className="text-slate-400">Volume not found.</p>;
            return (
              <>
                <div className="grid grid-cols-2 gap-2 font-mono text-xs">
                  <div className="rounded-lg bg-slate-950 p-3">
                    <div className="text-slate-500">PVC</div>
                    <div className="mt-1 font-semibold text-slate-100">
                      {vol.pvcNamespace}/{vol.pvcName || vol.name}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-3">
                    <div className="text-slate-500">State / Robustness</div>
                    <div className="mt-1 font-semibold text-slate-100">
                      {vol.state} · {vol.robustness}
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-3">
                    <div className="text-slate-500">Replicas</div>
                    <div className="mt-1 font-semibold text-slate-100">
                      {vol.replicasHealthy} / {vol.replicasTotal} healthy
                    </div>
                  </div>
                  <div className="rounded-lg bg-slate-950 p-3">
                    <div className="text-slate-500">Size</div>
                    <div className="mt-1 font-semibold text-slate-100">
                      {formatBytes(vol.actualSizeBytes)} / {formatBytes(vol.sizeBytes)}
                    </div>
                  </div>
                </div>

                {isAdmin && (() => {
                  const canRebuild = vol.state === "attached" && vol.replicasHealthy > 0;
                  return (
                    <div className="flex flex-wrap gap-2">
                      <button
                        disabled={!canRebuild}
                        title={
                          canRebuild
                            ? "Remove failed replicas so Longhorn schedules rebuilds"
                            : "Volume must be attached with at least 1 healthy replica to rebuild"
                        }
                        onClick={() =>
                          onTriggerAction(
                            actionHintToPending({
                              type: "longhorn.volume.rebuild",
                              label: "Rebuild Replicas",
                              target: { volume: vol.name },
                            })
                          )
                        }
                        className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/25 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        Rebuild Failed Replicas
                      </button>
                      <button
                        onClick={() =>
                          onTriggerAction(
                            actionHintToPending({
                              type: "longhorn.volume.salvage",
                              label: "Salvage Volume",
                              target: { volume: vol.name },
                            })
                          )
                        }
                        className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/25"
                      >
                        Salvage Volume
                      </button>
                    </div>
                  );
                })()}

                {(() => {
                  const safeLonghorn = safeExternalUrl(snapshot.deepLinks.longhorn);
                  if (!safeLonghorn) return null;
                  return (
                    <a
                      href={safeLonghorn}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs text-cyan-400 hover:underline"
                    >
                      Open Longhorn UI <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  );
                })()}
              </>
            );
          })()}

          {target.kind === "ha" && (() => {
            const ha = snapshot.homeAssistant;
            const activeUnavailCount = ha.unavailableEntities.filter((e) => !e.ignored).length;
            const ignoredUnavailCount = ha.unavailableEntities.length - activeUnavailCount;
            const visibleUnavail = showIgnoredHa
              ? ha.unavailableEntities
              : ha.unavailableEntities.filter((e) => !e.ignored);
            const groupsMap = new Map<
              string,
              {
                key: string;
                hasIntegration: boolean;
                domains: Set<string>;
                items: typeof ha.unavailableEntities;
                activeCount: number;
              }
            >();
            for (const ent of visibleUnavail) {
              const key = ent.integration || ent.domain;
              const grp = groupsMap.get(key) || {
                key,
                hasIntegration: Boolean(ent.integration),
                domains: new Set<string>(),
                items: [],
                activeCount: 0,
              };
              grp.domains.add(ent.domain);
              grp.items.push(ent);
              if (!ent.ignored) grp.activeCount += 1;
              groupsMap.set(key, grp);
            }
            const groups = Array.from(groupsMap.values()).sort(
              (a, b) => b.activeCount - a.activeCount || b.items.length - a.items.length
            );

            return (
              <>
                {isAdmin && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() =>
                        onTriggerAction(
                          actionHintToPending({
                            type: "ha.yaml.reload",
                            label: "Reload All YAML",
                            target: { domain: "all" },
                          })
                        )
                      }
                      className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-medium text-cyan-300 hover:bg-cyan-500/25"
                    >
                      Reload All YAML
                    </button>
                    <button
                      onClick={() =>
                        onTriggerAction(
                          actionHintToPending({
                            type: "ha.yaml.reload",
                            label: "Reload Automations",
                            target: { domain: "automation" },
                          })
                        )
                      }
                      className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      Reload Automations
                    </button>
                    <button
                      onClick={() =>
                        onTriggerAction(
                          actionHintToPending({
                            type: "ha.core.restart",
                            label: "Restart HA Core",
                            target: {},
                          })
                        )
                      }
                      className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/25"
                    >
                      Restart HA Core
                    </button>
                  </div>
                )}

                {ha.staleSensors && ha.staleSensors.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 text-xs font-semibold uppercase text-amber-300">
                      Frozen Core Energy Sensors ({ha.staleSensors.length})
                    </h4>
                    <div className="space-y-1">
                      {ha.staleSensors.map((s) => (
                        <div
                          key={s.entityId}
                          className="flex items-center justify-between rounded border border-amber-500/30 bg-slate-950 px-3 py-1.5 font-mono text-xs"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-slate-200">{s.friendlyName}</div>
                            <div className="truncate text-[10px] text-slate-500">
                              {s.entityId} · value {s.state}
                            </div>
                          </div>
                          <span className="shrink-0 text-amber-300">
                            {s.staleMinutes}m stale
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <h4 className="text-xs font-semibold uppercase text-slate-400">
                      Unavailable Entities by Integration ({activeUnavailCount} active
                      {showIgnoredHa ? ` / ${ha.unavailableEntities.length} total` : ""})
                    </h4>
                    {ignoredUnavailCount > 0 && (
                      <button
                        onClick={() => setShowIgnoredHa((prev) => !prev)}
                        className="flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
                      >
                        {showIgnoredHa ? (
                          <>
                            <EyeOff className="h-3 w-3" /> Hide ignored
                          </>
                        ) : (
                          <>
                            <Eye className="h-3 w-3" /> Show ignored ({ignoredUnavailCount})
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  <div className="max-h-72 space-y-1.5 overflow-y-auto">
                    {groups.length === 0 && (
                      <div className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-4 text-center text-xs text-slate-500">
                        No active unavailable entities.
                      </div>
                    )}
                    {groups.map((grp) => {
                      const isExpanded = expandedHaGroups.has(grp.key);
                      const singleDomain =
                        grp.domains.size === 1 ? Array.from(grp.domains)[0] : null;
                      return (
                        <div
                          key={grp.key}
                          className="rounded-lg border border-slate-800 bg-slate-950"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                            <button
                              onClick={() => toggleHaGroup(grp.key)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                              )}
                              <span className="truncate font-mono font-semibold text-slate-200">
                                {grp.key}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                                  grp.activeCount > 0
                                    ? "bg-amber-500/20 text-amber-300"
                                    : "bg-slate-800 text-slate-400"
                                }`}
                              >
                                {showIgnoredHa
                                  ? `${grp.activeCount} / ${grp.items.length}`
                                  : grp.activeCount}
                              </span>
                            </button>
                            {isAdmin && grp.activeCount > 0 && (
                              <div className="flex shrink-0 items-center gap-1">
                                {grp.hasIntegration && (
                                  <button
                                    onClick={() =>
                                      onTriggerAction(
                                        actionHintToPending({
                                          type: "ha.entity.ignore",
                                          label: `Ignore ${grp.key}`,
                                          target: {
                                            pattern: `integration:${grp.key}`,
                                          },
                                        })
                                      )
                                    }
                                    className="flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                                  >
                                    <EyeOff className="h-3 w-3" /> Ignore Integration
                                  </button>
                                )}
                                {singleDomain && (
                                  <button
                                    onClick={() =>
                                      onTriggerAction(
                                        actionHintToPending({
                                          type: "ha.entity.ignore",
                                          label: `Ignore ${singleDomain}.*`,
                                          target: {
                                            pattern: `^${singleDomain.replace(/\./g, "\\.")}\\..*$`,
                                          },
                                        })
                                      )
                                    }
                                    className="flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                                  >
                                    <EyeOff className="h-3 w-3" /> Ignore Domain
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {isExpanded && (
                            <div className="space-y-1 border-t border-slate-800/80 p-2">
                              {grp.items.map((ent) => (
                                <div
                                  key={ent.entityId}
                                  className="flex items-center justify-between gap-2 rounded bg-slate-900/70 px-2.5 py-1 text-xs"
                                >
                                  <div className="min-w-0">
                                    <div className="truncate font-mono text-[11px] text-slate-200">
                                      {ent.entityId}
                                      {ent.ignored && (
                                        <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                          ignored
                                        </span>
                                      )}
                                    </div>
                                    <div className="truncate text-[10px] text-slate-500">
                                      {ent.friendlyName} ({ent.domain})
                                    </div>
                                  </div>
                                  {isAdmin && !ent.ignored && (
                                    <button
                                      onClick={() =>
                                        onTriggerAction(
                                          actionHintToPending({
                                            type: "ha.entity.ignore",
                                            label: "Ignore",
                                            target: {
                                              pattern: `^${ent.entityId.replace(/\./g, "\\.")}$`,
                                            },
                                          })
                                        )
                                      }
                                      className="flex shrink-0 items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                                    >
                                      <EyeOff className="h-3 w-3" /> Ignore
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {historyData.ignores.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 text-xs font-semibold uppercase text-slate-400">
                      Saved UI Ignore Patterns
                    </h4>
                    <div className="space-y-1">
                      {historyData.ignores.map((ig) => (
                        <div
                          key={ig.pattern}
                          className="flex items-center justify-between rounded bg-slate-950 px-3 py-1.5 font-mono text-xs"
                        >
                          <span className="truncate text-slate-300">{ig.pattern}</span>
                          {isAdmin && (
                            <button
                              onClick={() =>
                                onTriggerAction({
                                  title: "Remove Ignore Pattern",
                                  description: `Stop ignoring entities matching ${ig.pattern}.`,
                                  targetLabel: ig.pattern,
                                  endpoint: "/api/actions/ha/ignore",
                                  payload: { pattern: ig.pattern, remove: true },
                                })
                              }
                              className="flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
                            >
                              <Eye className="h-3 w-3" /> Unignore
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <h4 className="mb-1.5 text-xs font-semibold uppercase text-slate-400">
                    HA System Log ({ha.systemLogs.length})
                  </h4>
                  <div className="max-h-48 space-y-1 overflow-y-auto font-mono text-[11px]">
                    {ha.systemLogs.map((l, idx) => (
                      <div key={idx} className="rounded bg-slate-950 p-2 text-slate-300">
                        <span className="mr-2 text-amber-300">[{l.level}]</span>
                        <span className="mr-2 text-cyan-400">{l.name}</span>
                        <span>{l.message}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            );
          })()}

          {target.kind === "issue" && (() => {
            const liveIssue =
              snapshot.issues.find((i) => i.id === target.issue.id) ||
              snapshot.snoozedIssues.find((i) => i.id === target.issue.id) ||
              target.issue;
            const safeIssueLink = safeExternalUrl(liveIssue.deepLink);
            return (
              <>
                <div className="rounded-lg border border-slate-800 bg-slate-950 p-4">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded border px-2 py-0.5 font-mono text-xs font-bold uppercase ${severityBadgeClass(liveIssue.severity)}`}
                    >
                      {liveIssue.severity}
                    </span>
                    <span className="font-mono text-xs text-slate-400">
                      {liveIssue.source}
                    </span>
                  </div>
                  <p className="mt-2 text-sm text-slate-200">{liveIssue.detail}</p>
                  <div className="mt-3 font-mono text-xs text-slate-400">
                    First seen: {formatRelativeTime(liveIssue.firstSeen)} · Last seen:{" "}
                    {formatRelativeTime(liveIssue.lastSeen)}
                  </div>
                </div>

                {liveIssue.groupedChildren && liveIssue.groupedChildren.length > 0 && (
                  <div>
                    <h4 className="mb-1.5 text-xs font-semibold uppercase text-slate-400">
                      Grouped Downstream Alerts ({liveIssue.groupedChildren.length})
                    </h4>
                    <div className="space-y-1.5">
                      {liveIssue.groupedChildren.map((child) => (
                        <div
                          key={child.id}
                          className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2 font-mono">
                            <span className="font-semibold text-slate-200">{child.title}</span>
                            <span className="text-[10px] uppercase text-slate-400">
                              {child.severity} · {child.source}
                            </span>
                          </div>
                          {child.detail && (
                            <div className="mt-0.5 text-[11px] text-slate-400">
                              {child.detail}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  {isAdmin && liveIssue.actionHint && (
                    <button
                      onClick={() => onTriggerAction(actionHintToPending(liveIssue.actionHint!))}
                      className="flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500"
                    >
                      <Wrench className="h-3.5 w-3.5" /> {liveIssue.actionHint.label}
                    </button>
                  )}
                  {safeIssueLink && (
                    <a
                      href={safeIssueLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                    >
                      {safeIssueLink.includes("/explore")
                        ? "Open in Grafana Explore"
                        : safeIssueLink.startsWith(snapshot.deepLinks.grafana)
                          ? "Open in Grafana"
                          : "Open Source"}{" "}
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>

                {liveIssue.logQuery && (
                  <div className="space-y-2">
                    {liveIssue.logQuery.filter && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-slate-400">
                          Source logs ({issueLogErrorsOnly ? "matching errors" : "all lines"})
                        </span>
                        <button
                          onClick={() => {
                            const next = !issueLogErrorsOnly;
                            setIssueLogErrorsOnly(next);
                            void loadTargetData(target, next);
                          }}
                          className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-700"
                        >
                          {issueLogErrorsOnly ? "Show all logs" : "Show matching error lines"}
                        </button>
                      </div>
                    )}
                    <LogViewer
                      lines={logs}
                      loading={logsLoading}
                      error={logsError}
                      onReload={() => void loadTargetData(target, issueLogErrorsOnly)}
                    />
                  </div>
                )}
              </>
            );
          })()}

          {target.kind === "logs" && (
            <>
              <div className="rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-300">
                {target.event.message}
              </div>
              <LogViewer
                lines={logs}
                loading={logsLoading}
                error={logsError}
                onReload={() => void loadTargetData(target)}
              />
            </>
          )}

          {target.kind === "audit" && (
            <div className="space-y-1.5">
              {auditEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2 font-mono">
                    <span className="font-semibold text-cyan-300">{entry.action}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                        entry.status === "success"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-rose-500/20 text-rose-300"
                      }`}
                    >
                      {entry.status}
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-300">
                    Target: {entry.target} · By: {entry.user}
                  </div>
                  <div className="mt-1 text-slate-400">{entry.details}</div>
                  <div className="mt-1 font-mono text-[10px] text-slate-500">
                    {entry.timestamp}
                  </div>
                </div>
              ))}
              {auditEntries.length === 0 && (
                <div className="py-8 text-center text-xs text-slate-500">
                  No admin actions recorded yet.
                </div>
              )}
            </div>
          )}

          {target.kind === "history" && (
            <div className="space-y-1.5">
              {historyData.issues.map((item) => (
                <div
                  key={item.id}
                  className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] uppercase ${severityBadgeClass(item.severity)}`}
                    >
                      {item.severity}
                    </span>
                    <span
                      className={`font-mono text-[10px] ${
                        item.resolvedAt ? "text-emerald-400" : "text-amber-300"
                      }`}
                    >
                      {item.resolvedAt
                        ? `Resolved ${formatRelativeTime(item.resolvedAt)}`
                        : "ACTIVE"}
                    </span>
                  </div>
                  <div className="mt-1.5 font-semibold text-slate-100">{item.title}</div>
                  <div className="mt-0.5 text-slate-400">{item.detail}</div>
                </div>
              ))}
              {historyData.issues.length === 0 && (
                <div className="py-8 text-center text-xs text-slate-500">
                  No historical incidents recorded yet.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
