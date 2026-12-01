import { memo, useMemo } from "react";
import {
  Box,
  Clock,
  ExternalLink,
  GitBranch,
  Play,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type { DashboardSnapshot } from "@cluster-dashboard/shared";
import type { PendingAction } from "../../types";

interface Props {
  snapshot: DashboardSnapshot;
  isAdmin: boolean;
  onSelectPod: (namespace: string, podName: string) => void;
  onTriggerAction: (action: PendingAction) => void;
}

const NON_ERROR_REASONS = new Set([
  "Completed",
  "ContainerCreating",
  "PodInitializing",
]);

export const K8sCard = memo(function K8sCard({
  snapshot,
  isAdmin,
  onSelectPod,
  onTriggerAction,
}: Props) {
  const { pods, workloads, cronJobs, argoApps, certs } = snapshot.kubernetes;
  const { runningPods, pendingPods, failingPods, unhealthyWorkloads, topPods } =
    useMemo(() => {
      const running = pods.filter((p) => p.phase === "Running").length;
      const pending = pods.filter((p) => p.phase === "Pending").length;
      const failing = pods.filter(
        (p) =>
          p.phase !== "Succeeded" &&
          (p.phase === "Failed" ||
            p.containers.some(
              (c) => Boolean(c.reason) && !NON_ERROR_REASONS.has(c.reason!)
            ))
      ).length;
      const unhealthy = workloads.filter((w) => !w.healthy);
      const top = [...pods]
        .sort((a, b) => {
          const pctDiff = (b.memLimitPct ?? 0) - (a.memLimitPct ?? 0);
          if (Math.abs(pctDiff) > 5) return pctDiff;
          return b.memMiB - a.memMiB;
        })
        .slice(0, 6);
      return {
        runningPods: running,
        pendingPods: pending,
        failingPods: failing,
        unhealthyWorkloads: unhealthy,
        topPods: top,
      };
    }, [pods, workloads]);

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Box className="h-4 w-4 text-cyan-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Kubernetes & GitOps
          </h3>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <a
            href={snapshot.deepLinks.headlamp}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-slate-400 hover:text-cyan-300"
          >
            Headlamp <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* Summary Pills */}
      <div className="grid grid-cols-4 gap-2 text-center font-mono text-xs tabular-nums">
        <div className="rounded-lg bg-slate-950/80 p-2">
          <div className="text-lg font-bold text-emerald-400">{runningPods}</div>
          <div className="text-[10px] text-slate-400">Running</div>
        </div>
        <div className="rounded-lg bg-slate-950/80 p-2">
          <div
            className={`text-lg font-bold ${
              pendingPods > 0 ? "text-amber-400" : "text-slate-300"
            }`}
          >
            {pendingPods}
          </div>
          <div className="text-[10px] text-slate-400">Pending</div>
        </div>
        <div className="rounded-lg bg-slate-950/80 p-2">
          <div
            className={`text-lg font-bold ${
              failingPods > 0 ? "text-rose-400" : "text-slate-300"
            }`}
          >
            {failingPods}
          </div>
          <div className="text-[10px] text-slate-400">Failing</div>
        </div>
        <div className="rounded-lg bg-slate-950/80 p-2">
          <div
            className={`text-lg font-bold ${
              unhealthyWorkloads.length > 0 ? "text-amber-400" : "text-slate-300"
            }`}
          >
            {workloads.length - unhealthyWorkloads.length}/{workloads.length}
          </div>
          <div className="text-[10px] text-slate-400">Workloads</div>
        </div>
      </div>

      {/* ArgoCD & Certs */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {argoApps.map((app) => (
          <div
            key={app.name}
            className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-mono text-slate-200">
                <GitBranch className="h-3.5 w-3.5 text-cyan-400" />
                <span className="truncate">{app.name}</span>
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px]">
                <span
                  className={
                    app.syncStatus === "Synced"
                      ? "text-emerald-400"
                      : "text-amber-400"
                  }
                >
                  {app.syncStatus}
                </span>
                <span className="text-slate-600">·</span>
                <span
                  className={
                    app.healthStatus === "Healthy"
                      ? "text-emerald-400"
                      : "text-rose-400"
                  }
                >
                  {app.healthStatus}
                </span>
                {app.revision && (
                  <span className="text-slate-500">({app.revision})</span>
                )}
              </div>
            </div>
            {isAdmin && (
              <button
                onClick={() =>
                  onTriggerAction({
                    title: "Sync ArgoCD Application",
                    description: `Force ArgoCD refresh and sync on ${app.name}.`,
                    targetLabel: app.name,
                    endpoint: "/api/actions/argocd/sync",
                    payload: { name: app.name, namespace: app.namespace },
                  })
                }
                className="rounded bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700 hover:text-cyan-300"
                title="Sync ArgoCD app"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        ))}

        {certs.slice(0, 2).map((cert) => (
          <div
            key={`${cert.namespace}/${cert.name}`}
            className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-mono text-slate-200">
                <ShieldCheck
                  className={`h-3.5 w-3.5 ${
                    cert.ready ? "text-emerald-400" : "text-rose-400"
                  }`}
                />
                <span className="truncate">{cert.name}</span>
              </div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                TLS {cert.ready ? "Ready" : "NotReady"} ·{" "}
                {cert.daysRemaining !== null ? `${cert.daysRemaining}d left` : "—"}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Top Consumers */}
      <div>
        <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Top Consumers & Limit Headroom
        </div>
        <div className="space-y-1">
          {topPods.map((pod) => (
            <button
              key={`${pod.namespace}/${pod.name}`}
              onClick={() => onSelectPod(pod.namespace, pod.name)}
              className="flex w-full items-center justify-between rounded-lg bg-slate-950/60 px-2.5 py-1.5 text-left text-xs hover:bg-slate-800/80"
            >
              <div className="min-w-0 pr-2">
                <div className="truncate font-mono text-slate-200">
                  {pod.name}
                </div>
                <div className="font-mono text-[10px] text-slate-500">
                  {pod.namespace} · {pod.nodeName || "unscheduled"}
                  {pod.restarts > 0 && (
                    <span className="ml-1.5 text-amber-400">
                      ↻ {pod.restarts}
                    </span>
                  )}
                </div>
              </div>
              <div className="shrink-0 text-right font-mono text-[11px] tabular-nums">
                <div className="text-slate-200">
                  {pod.memMiB} MiB
                  {pod.memLimitPct !== null && (
                    <span
                      className={`ml-1 ${
                        pod.memLimitPct >= 85
                          ? "font-semibold text-amber-300"
                          : "text-slate-400"
                      }`}
                    >
                      ({pod.memLimitPct.toFixed(0)}%)
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-slate-500">
                  {pod.cpuMillicores}m CPU
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* CronJobs */}
      {cronJobs.length > 0 && (
        <div>
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            <Clock className="h-3 w-3" /> CronJobs
          </div>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {cronJobs.slice(0, 6).map((cj) => (
              <div
                key={`${cj.namespace}/${cj.name}`}
                className="flex items-center justify-between rounded bg-slate-950/60 px-2.5 py-1 text-xs"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      cj.lastRunStatus === "succeeded"
                        ? "bg-emerald-400"
                        : cj.lastRunStatus === "failed"
                          ? "bg-rose-500"
                          : cj.lastRunStatus === "running"
                            ? "bg-cyan-400 animate-pulse"
                            : "bg-slate-600"
                    }`}
                  />
                  <span className="truncate font-mono text-[11px] text-slate-300">
                    {cj.name}
                  </span>
                </div>
                {isAdmin && (
                  <button
                    onClick={() =>
                      onTriggerAction({
                        title: "Run CronJob Now",
                        description: `Create a manual Job from ${cj.namespace}/${cj.name}.`,
                        targetLabel: `${cj.namespace}/${cj.name}`,
                        endpoint: "/api/actions/k8s/cronjob/trigger",
                        payload: { namespace: cj.namespace, name: cj.name },
                      })
                    }
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-cyan-300"
                    title="Trigger CronJob now"
                  >
                    <Play className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
