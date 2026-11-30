import type {
  ArgoAppSummary,
  BackupSummary,
  CertSummary,
  CollectorHealth,
  CronJobSummary,
  HaEcosystemState,
  HomeAssistantState,
  Issue,
  LokiErrorSummary,
  LonghornVolumeSummary,
  NetworkState,
  NodeSummary,
  PodSummary,
  ScrutinyDriveSummary,
  Severity,
  WorkloadSummary,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardDatabase } from "../db/database.js";

export interface RulesInputState {
  collectors: CollectorHealth[];
  nodes: NodeSummary[];
  pods: PodSummary[];
  workloads: WorkloadSummary[];
  cronJobs: CronJobSummary[];
  argoApps: ArgoAppSummary[];
  certs: CertSummary[];
  longhornVolumes: LonghornVolumeSummary[];
  scrutinyDrives: ScrutinyDriveSummary[];
  backups: BackupSummary[];
  homeAssistant: HomeAssistantState;
  haEcosystem: HaEcosystemState;
  network: NetworkState;
  loki: LokiErrorSummary;
}

export class HysteresisTracker {
  private readonly firstBreach = new Map<string, number>();

  /**
   * Returns true if condition has held for at least `sustainSec`.
   * When condition is false, clears state immediately.
   */
  check(key: string, active: boolean, sustainSec: number, nowMs: number): boolean {
    if (!active) {
      this.firstBreach.delete(key);
      return false;
    }
    if (sustainSec <= 0) {
      if (!this.firstBreach.has(key)) this.firstBreach.set(key, nowMs);
      return true;
    }
    const start = this.firstBreach.get(key);
    if (start === undefined) {
      this.firstBreach.set(key, nowMs);
      return false;
    }
    return nowMs - start >= sustainSec * 1000;
  }

  getFirstSeenIso(key: string, fallbackIso: string): string {
    const start = this.firstBreach.get(key);
    return start !== undefined ? new Date(start).toISOString() : fallbackIso;
  }

  prune(seenKeys: Set<string>): void {
    for (const key of this.firstBreach.keys()) {
      if (!seenKeys.has(key)) {
        this.firstBreach.delete(key);
      }
    }
  }
}

export function compileIgnoreMatchers(patterns: string[]): Array<(id: string) => boolean> {
  return patterns
    .map((p) => p.trim())
    .filter(Boolean)
    .map((pattern) => {
      try {
        const re = new RegExp(pattern, "i");
        return (id: string) => re.test(id);
      } catch {
        const lower = pattern.toLowerCase();
        return (id: string) => id.toLowerCase() === lower;
      }
    });
}

export function isEntityIgnored(
  entityId: string,
  matchers: Array<(id: string) => boolean>
): boolean {
  return matchers.some((m) => m(entityId));
}

const CRITICAL_POD_REASONS = new Set([
  "CrashLoopBackOff",
  "ImagePullBackOff",
  "ErrImagePull",
  "OOMKilled",
  "CreateContainerConfigError",
  "CreateContainerError",
  "RunContainerError",
]);

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  warning: 1,
  info: 2,
};

export function evaluateRules(
  state: RulesInputState,
  config: AppConfig,
  db: DashboardDatabase,
  hysteresis: HysteresisTracker,
  nowMs = Date.now()
): { activeIssues: Issue[]; snoozedIssues: Issue[] } {
  const nowIso = new Date(nowMs).toISOString();
  const t = config.thresholds;
  const links = config.deepLinks;
  const sustain = t.hysteresisSec;
  const seenHysteresisKeys = new Set<string>();
  const rawIssues: Issue[] = [];

  const checkSustained = (key: string, cond: boolean, sec = sustain): boolean => {
    seenHysteresisKeys.add(key);
    return hysteresis.check(key, cond, sec, nowMs);
  };

  const addIssue = (
    id: string,
    severity: Severity,
    domain: Issue["domain"],
    source: string,
    title: string,
    detail: string,
    opts?: Partial<Pick<Issue, "metric" | "deepLink" | "actionHint" | "firstSeen">>
  ) => {
    rawIssues.push({
      id,
      severity,
      domain,
      source,
      title,
      detail,
      metric: opts?.metric,
      deepLink: opts?.deepLink,
      actionHint: opts?.actionHint,
      firstSeen: opts?.firstSeen || hysteresis.getFirstSeenIso(id, nowIso),
      lastSeen: nowIso,
    });
  };

  // 1. Collector health
  for (const col of state.collectors) {
    const key = `collector:${col.name}`;
    if (checkSustained(key, col.status === "down", 30)) {
      addIssue(
        key,
        "warning",
        col.domain,
        `collector/${col.name}`,
        `Collector ${col.name} unreachable`,
        col.lastError || "Collector has failed consecutive checks",
        { metric: col.status }
      );
    }
  }

  // 2. Nodes
  for (const node of state.nodes) {
    if (!node.ready) {
      addIssue(
        `node:notready:${node.name}`,
        "critical",
        "kubernetes",
        `node/${node.name}`,
        `Node ${node.name} is NotReady`,
        node.isRemote
          ? "Remote WireGuard node is not reporting Ready"
          : "Kubernetes node is reporting NotReady condition",
        {
          deepLink: `${links.headlamp}/c/main/nodes/${node.name}`,
          metric: "NotReady",
        }
      );
    }

    for (const cond of node.conditions) {
      if (
        (cond.type === "DiskPressure" ||
          cond.type === "MemoryPressure" ||
          cond.type === "PIDPressure") &&
        cond.status === "True"
      ) {
        addIssue(
          `node:pressure:${node.name}:${cond.type}`,
          "critical",
          "kubernetes",
          `node/${node.name}`,
          `${node.name}: ${cond.type}`,
          cond.message || `${cond.type} condition is True`,
          { deepLink: `${links.headlamp}/c/main/nodes/${node.name}`, metric: cond.type }
        );
      }
    }

    if (node.unschedulable) {
      addIssue(
        `node:cordoned:${node.name}`,
        "info",
        "kubernetes",
        `node/${node.name}`,
        `Node ${node.name} is cordoned`,
        "Node is marked unschedulable (SchedulingDisabled)",
        {
          deepLink: `${links.headlamp}/c/main/nodes/${node.name}`,
          actionHint: {
            type: "k8s.node.uncordon",
            label: "Uncordon",
            target: { node: node.name },
          },
        }
      );
    }

    if (checkSustained(`node:cpu:${node.name}`, node.cpuPct >= t.nodeCpuWarnPct)) {
      const crit = node.cpuPct >= t.nodeCpuCritPct;
      addIssue(
        `node:cpu:${node.name}`,
        crit ? "critical" : "warning",
        "system",
        `node/${node.name}`,
        `High CPU on ${node.name}`,
        `Sustained CPU utilization at ${node.cpuPct.toFixed(1)}%`,
        { metric: `${node.cpuPct.toFixed(1)}%`, deepLink: links.grafana }
      );
    }

    if (checkSustained(`node:mem:${node.name}`, node.memPct >= t.nodeMemWarnPct)) {
      const crit = node.memPct >= t.nodeMemCritPct;
      addIssue(
        `node:mem:${node.name}`,
        crit ? "critical" : "warning",
        "system",
        `node/${node.name}`,
        `High memory on ${node.name}`,
        `Memory usage ${node.memPct.toFixed(1)}% (${node.memUsedGiB.toFixed(1)} / ${node.memTotalGiB.toFixed(1)} GiB)`,
        { metric: `${node.memPct.toFixed(1)}%`, deepLink: links.grafana }
      );
    }

    if (checkSustained(`node:disk:${node.name}`, node.diskPct >= t.nodeDiskWarnPct)) {
      const crit = node.diskPct >= t.nodeDiskCritPct;
      addIssue(
        `node:disk:${node.name}`,
        crit ? "critical" : "warning",
        "storage",
        `node/${node.name}`,
        `Disk space low on ${node.name}`,
        `Root/data filesystem at ${node.diskPct.toFixed(1)}%`,
        { metric: `${node.diskPct.toFixed(1)}%`, deepLink: links.grafana }
      );
    }

    if (
      node.tempC !== null &&
      checkSustained(`node:temp:${node.name}`, node.tempC >= t.nodeTempWarnC)
    ) {
      const crit = node.tempC >= t.nodeTempCritC;
      addIssue(
        `node:temp:${node.name}`,
        crit ? "critical" : "warning",
        "system",
        `node/${node.name}`,
        `High temperature on ${node.name}`,
        `System temperature at ${node.tempC.toFixed(1)}°C`,
        { metric: `${node.tempC.toFixed(1)}°C`, deepLink: links.grafana }
      );
    }
  }

  // 3. Pods & Workloads
  const restartWindowMs = t.podRestartWindowMin * 60 * 1000;
  const isRecentRestart = (iso: string | null | undefined): boolean => {
    if (!iso) return false;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && nowMs - ms <= restartWindowMs;
  };

  for (const pod of state.pods) {
    const ref = `${pod.namespace}/${pod.name}`;
    const failingContainer = pod.containers.find(
      (c) =>
        CRITICAL_POD_REASONS.has(c.reason || "") ||
        (CRITICAL_POD_REASONS.has(c.lastTerminationReason || "") &&
          (!c.ready || isRecentRestart(c.lastRestartAt || pod.lastRestartAt)))
    );
    const activePodReason = CRITICAL_POD_REASONS.has(pod.reason || "")
      ? pod.reason || ""
      : "";
    const reason =
      activePodReason ||
      failingContainer?.reason ||
      failingContainer?.lastTerminationReason ||
      "";

    if (CRITICAL_POD_REASONS.has(reason) || pod.phase === "Failed") {
      addIssue(
        `pod:fail:${ref}`,
        "critical",
        "kubernetes",
        `pod/${ref}`,
        `Pod ${pod.name} ${reason || pod.phase}`,
        `Pod in ${pod.namespace} on ${pod.nodeName || "unscheduled"} is failing (${reason || pod.phase})`,
        {
          metric: reason || pod.phase,
          deepLink: `${links.headlamp}/c/main/pods/${pod.namespace}/${pod.name}`,
          actionHint: {
            type: "k8s.pod.delete",
            label: "Restart Pod",
            target: { namespace: pod.namespace, pod: pod.name },
          },
        }
      );
    }

    if (pod.phase === "Pending" && pod.startedAt) {
      const ageSec = (nowMs - Date.parse(pod.startedAt)) / 1000;
      if (Number.isFinite(ageSec) && ageSec >= t.podPendingWarnSec) {
        addIssue(
          `pod:pending:${ref}`,
          "warning",
          "kubernetes",
          `pod/${ref}`,
          `Pod ${pod.name} stuck Pending`,
          `Pod in ${pod.namespace} pending for ${Math.round(ageSec / 60)}m`,
          {
            metric: `${Math.round(ageSec)}s`,
            deepLink: `${links.headlamp}/c/main/pods/${pod.namespace}/${pod.name}`,
          }
        );
      }
    }

    const recent1h = pod.recentRestarts1h ?? 0;
    const hasRecentSpike =
      recent1h >= t.podRestartsWarn ||
      (pod.restarts >= t.podRestartsWarn && isRecentRestart(pod.lastRestartAt));

    if (hasRecentSpike) {
      const detail =
        recent1h >= t.podRestartsWarn
          ? `${recent1h} restarts in 1h (${pod.restarts} total) on ${pod.nodeName}`
          : `Restarted recently (${pod.restarts} lifetime restarts) on ${pod.nodeName}`;
      const metric =
        recent1h >= t.podRestartsWarn
          ? `${recent1h}/1h`
          : `${pod.restarts} restarts`;

      addIssue(
        `pod:restarts:${ref}`,
        "warning",
        "kubernetes",
        `pod/${ref}`,
        `Pod ${pod.name} restart spike`,
        detail,
        {
          metric,
          deepLink: `${links.headlamp}/c/main/pods/${pod.namespace}/${pod.name}`,
          actionHint: {
            type: "k8s.pod.delete",
            label: "Restart Pod",
            target: { namespace: pod.namespace, pod: pod.name },
          },
        }
      );
    }

    if (
      pod.memLimitPct !== null &&
      checkSustained(`pod:memlimit:${ref}`, pod.memLimitPct >= t.podMemLimitWarnPct)
    ) {
      addIssue(
        `pod:memlimit:${ref}`,
        "warning",
        "kubernetes",
        `pod/${ref}`,
        `${pod.name} near memory limit`,
        `Using ${pod.memMiB}MiB of ${pod.memLimitMiB}MiB limit (${pod.memLimitPct.toFixed(0)}%)`,
        {
          metric: `${pod.memLimitPct.toFixed(0)}%`,
          deepLink: `${links.headlamp}/c/main/pods/${pod.namespace}/${pod.name}`,
        }
      );
    }

    if (pod.volsyncStatus === "error" || pod.volsyncStatus === "restarting") {
      addIssue(
        `volsync:sidecar:${ref}`,
        "warning",
        "backups",
        `volsync/${ref}`,
        `VolSync sidecar unhealthy on ${pod.name}`,
        `backupvolumes sidecar status: ${pod.volsyncStatus}`,
        { metric: pod.volsyncStatus }
      );
    }
  }

  for (const wl of state.workloads) {
    if (wl.desired > 0 && wl.ready === 0) {
      addIssue(
        `workload:down:${wl.kind}:${wl.namespace}/${wl.name}`,
        "critical",
        "kubernetes",
        `${wl.kind.toLowerCase()}/${wl.namespace}/${wl.name}`,
        `${wl.kind} ${wl.name} has 0/${wl.desired} ready`,
        `No ready pods in namespace ${wl.namespace}`,
        {
          metric: `0/${wl.desired}`,
          deepLink: links.headlamp,
          actionHint: {
            type: "k8s.workload.restart",
            label: "Rollout Restart",
            target: { kind: wl.kind, namespace: wl.namespace, name: wl.name },
          },
        }
      );
    } else if (!wl.healthy) {
      addIssue(
        `workload:degraded:${wl.kind}:${wl.namespace}/${wl.name}`,
        "warning",
        "kubernetes",
        `${wl.kind.toLowerCase()}/${wl.namespace}/${wl.name}`,
        `${wl.kind} ${wl.name} degraded (${wl.ready}/${wl.desired})`,
        `Only ${wl.ready} of ${wl.desired} replicas ready in ${wl.namespace}`,
        { metric: `${wl.ready}/${wl.desired}`, deepLink: links.headlamp }
      );
    }
  }

  // 4. CronJobs & Backups
  for (const cj of state.cronJobs) {
    if (!cj.suspend && cj.lastRunStatus === "failed") {
      const isBackup = cj.name.includes("backup");
      addIssue(
        `cronjob:failed:${cj.namespace}/${cj.name}`,
        isBackup ? "critical" : "warning",
        isBackup ? "backups" : "kubernetes",
        `cronjob/${cj.namespace}/${cj.name}`,
        `CronJob ${cj.name} last run failed`,
        `Latest scheduled execution failed in ${cj.namespace}`,
        {
          metric: "Failed",
          deepLink: links.headlamp,
          actionHint: {
            type: "k8s.cronjob.trigger",
            label: "Trigger Now",
            target: { namespace: cj.namespace, name: cj.name },
          },
        }
      );
    }
  }

  // 5. ArgoCD & Cert-Manager
  for (const app of state.argoApps) {
    if (app.healthStatus === "Degraded" || app.healthStatus === "Missing") {
      addIssue(
        `argocd:degraded:${app.name}`,
        "critical",
        "kubernetes",
        `argocd/${app.name}`,
        `ArgoCD ${app.name} is ${app.healthStatus}`,
        app.message || `Sync status: ${app.syncStatus}`,
        {
          metric: app.healthStatus,
          deepLink: `${links.argocd}/applications/${app.name}`,
          actionHint: {
            type: "argocd.app.sync",
            label: "Sync App",
            target: { name: app.name, namespace: app.namespace },
          },
        }
      );
    } else if (app.syncStatus === "OutOfSync") {
      const outMin = app.outOfSyncSince
        ? (nowMs - Date.parse(app.outOfSyncSince)) / 60000
        : t.argoOutOfSyncWarnMin;
      if (outMin >= t.argoOutOfSyncWarnMin) {
        addIssue(
          `argocd:outofsync:${app.name}`,
          "warning",
          "kubernetes",
          `argocd/${app.name}`,
          `ArgoCD ${app.name} OutOfSync`,
          `Application out of sync with Forgejo (${Math.round(outMin)}m)`,
          {
            metric: "OutOfSync",
            deepLink: `${links.argocd}/applications/${app.name}`,
            actionHint: {
              type: "argocd.app.sync",
              label: "Sync App",
              target: { name: app.name, namespace: app.namespace },
            },
          }
        );
      }
    }
  }

  for (const cert of state.certs) {
    if (!cert.ready) {
      addIssue(
        `cert:notready:${cert.namespace}/${cert.name}`,
        "critical",
        "kubernetes",
        `cert/${cert.namespace}/${cert.name}`,
        `TLS certificate ${cert.name} not ready`,
        `Domains: ${cert.dnsNames.join(", ")}`,
        { metric: "NotReady", deepLink: links.headlamp }
      );
    } else if (cert.daysRemaining !== null && cert.daysRemaining < t.certWarnDays) {
      const crit = cert.daysRemaining < t.certCritDays;
      addIssue(
        `cert:expiry:${cert.namespace}/${cert.name}`,
        crit ? "critical" : "warning",
        "kubernetes",
        `cert/${cert.namespace}/${cert.name}`,
        `TLS cert ${cert.name} expires in ${cert.daysRemaining}d`,
        `Renewal should be triggered via cert-manager`,
        { metric: `${cert.daysRemaining}d left` }
      );
    }
  }

  // 6. Longhorn & Scrutiny Storage
  for (const vol of state.longhornVolumes) {
    const rob = vol.robustness.toLowerCase();
    if (rob === "faulted") {
      addIssue(
        `longhorn:faulted:${vol.name}`,
        "critical",
        "storage",
        `longhorn/${vol.pvcName || vol.name}`,
        `Longhorn volume ${vol.pvcName || vol.name} FAULTED`,
        `All replicas unavailable (${vol.replicasHealthy}/${vol.replicasTotal})`,
        {
          metric: "faulted",
          deepLink: links.longhorn,
          actionHint: {
            type: "longhorn.volume.salvage",
            label: "Salvage Volume",
            target: { volume: vol.name },
            dangerous: true,
          },
        }
      );
    } else if (rob === "degraded") {
      addIssue(
        `longhorn:degraded:${vol.name}`,
        "warning",
        "storage",
        `longhorn/${vol.pvcName || vol.name}`,
        `Longhorn volume ${vol.pvcName || vol.name} degraded`,
        `Healthy replicas: ${vol.replicasHealthy}/${vol.replicasTotal}`,
        {
          metric: `${vol.replicasHealthy}/${vol.replicasTotal}`,
          deepLink: links.longhorn,
          actionHint: {
            type: "longhorn.volume.rebuild",
            label: "Rebuild Replicas",
            target: { volume: vol.name },
          },
        }
      );
    }
  }

  for (const drive of state.scrutinyDrives) {
    if (drive.status === "failed") {
      addIssue(
        `scrutiny:failed:${drive.wwn}`,
        "critical",
        "storage",
        `disk/${drive.hostId}:${drive.deviceName}`,
        `S.M.A.R.T. FAILED: ${drive.hostId} ${drive.deviceName}`,
        `${drive.model} (${drive.serial}) reports SMART failure`,
        { metric: "FAILED", deepLink: links.scrutiny }
      );
    } else if (drive.status === "warn") {
      addIssue(
        `scrutiny:warn:${drive.wwn}`,
        "warning",
        "storage",
        `disk/${drive.hostId}:${drive.deviceName}`,
        `S.M.A.R.T. warning: ${drive.hostId} ${drive.deviceName}`,
        `${drive.model} has SMART attribute warnings`,
        { metric: "WARN", deepLink: links.scrutiny }
      );
    }
    if (
      drive.tempC !== null &&
      checkSustained(`scrutiny:temp:${drive.wwn}`, drive.tempC >= t.driveTempWarnC)
    ) {
      addIssue(
        `scrutiny:temp:${drive.wwn}`,
        "warning",
        "storage",
        `disk/${drive.hostId}:${drive.deviceName}`,
        `Drive hot on ${drive.hostId} (${drive.deviceName})`,
        `Drive temperature ${drive.tempC}°C (${drive.model})`,
        { metric: `${drive.tempC}°C`, deepLink: links.scrutiny }
      );
    }
  }

  // 7. Home Assistant & Ecosystem
  const ha = state.homeAssistant;
  if (!ha.connected) {
    addIssue(
      "ha:disconnected",
      "critical",
      "homeassistant",
      "homeassistant",
      "Home Assistant unreachable",
      "WebSocket connection to Home Assistant core is disconnected",
      { metric: "Offline", deepLink: links.homeassistant }
    );
  }

  for (const integ of ha.failedIntegrations) {
    addIssue(
      `ha:integration:${integ.entryId}`,
      "warning",
      "homeassistant",
      `ha/${integ.domain}`,
      `HA integration failed: ${integ.title}`,
      `${integ.domain} state: ${integ.state}${integ.reason ? ` (${integ.reason})` : ""}`,
      {
        metric: integ.state,
        deepLink: `${links.homeassistant}/config/integrations`,
        actionHint: {
          type: "ha.integration.reload",
          label: "Reload Integration",
          target: { entryId: integ.entryId, title: integ.title },
        },
      }
    );
  }

  for (const repair of ha.repairs) {
    if (repair.ignored) continue;
    addIssue(
      `ha:repair:${repair.domain}:${repair.issueId}`,
      repair.severity === "critical" ? "critical" : "warning",
      "homeassistant",
      `ha/${repair.domain}`,
      `HA Repair: ${repair.domain} (${repair.issueId})`,
      repair.detail || "Active Home Assistant repair issue requires attention",
      {
        metric: repair.severity,
        deepLink: `${links.homeassistant}/config/repairs`,
      }
    );
  }

  const activeUnavailable = ha.unavailableEntities.filter((e) => !e.ignored);
  if (activeUnavailable.length >= t.haUnavailableWarnCount) {
    const sample = activeUnavailable
      .slice(0, 4)
      .map((e) => e.entityId)
      .join(", ");
    addIssue(
      "ha:unavailable-entities",
      "warning",
      "homeassistant",
      "ha/entities",
      `${activeUnavailable.length} unavailable HA ${activeUnavailable.length === 1 ? "entity" : "entities"}`,
      `${sample}${activeUnavailable.length > 4 ? ` (+${activeUnavailable.length - 4} more)` : ""}`,
      {
        metric: `${activeUnavailable.length} unavail`,
        deepLink: links.homeassistant,
        actionHint:
          activeUnavailable.length === 1
            ? {
                type: "ha.entity.ignore",
                label: "Ignore Entity",
                target: { pattern: `^${activeUnavailable[0].entityId.replace(/\./g, "\\.")}$` },
              }
            : undefined,
      }
    );
  }

  const haErrors = ha.systemLogs.filter(
    (l) => l.level === "ERROR" || l.level === "CRITICAL"
  );
  if (haErrors.length > 0) {
    const latest = haErrors[0];
    addIssue(
      "ha:system-log-errors",
      "warning",
      "homeassistant",
      `ha/${latest.name}`,
      `${haErrors.length} HA system log error${haErrors.length === 1 ? "" : "s"}`,
      latest.message.slice(0, 180),
      { metric: `${haErrors.length} errs`, deepLink: `${links.homeassistant}/config/logs` }
    );
  }

  for (const bat of ha.lowBatteries) {
    if (bat.levelPct < t.haBatteryLowPct) {
      addIssue(
        `ha:battery:${bat.entityId}`,
        "warning",
        "homeassistant",
        `ha/${bat.entityId}`,
        `Low battery: ${bat.friendlyName}`,
        `${bat.entityId} battery at ${bat.levelPct}%`,
        { metric: `${bat.levelPct}%`, deepLink: links.homeassistant }
      );
    }
  }

  const eco = state.haEcosystem;
  if (!eco.frigate.online) {
    addIssue(
      "eco:frigate:down",
      "critical",
      "homeassistant",
      "frigate",
      "Frigate NVR unreachable",
      "Frigate /api/stats failed to respond",
      { metric: "Offline", deepLink: links.frigate }
    );
  } else {
    if (
      eco.frigate.coralInferenceMs !== null &&
      checkSustained(
        "eco:frigate:coral",
        eco.frigate.coralInferenceMs >= t.frigateCoralWarnMs
      )
    ) {
      const crit = eco.frigate.coralInferenceMs >= t.frigateCoralCritMs;
      addIssue(
        "eco:frigate:coral",
        crit ? "critical" : "warning",
        "homeassistant",
        "frigate/coral",
        `Frigate Coral TPU latency high`,
        `Inference speed ${eco.frigate.coralInferenceMs.toFixed(1)} ms`,
        {
          metric: `${eco.frigate.coralInferenceMs.toFixed(1)} ms`,
          deepLink: links.frigate,
        }
      );
    }
    for (const cam of eco.frigate.cameras) {
      if (cam.offline || cam.fps <= 0) {
        addIssue(
          `eco:frigate:cam:${cam.name}`,
          "critical",
          "homeassistant",
          `frigate/${cam.name}`,
          `Camera ${cam.name} at 0 FPS`,
          "Frigate camera stream offline or stalled",
          { metric: "0 FPS", deepLink: links.frigate }
        );
      }
    }
  }

  if (!eco.mqtt.online) {
    addIssue(
      "eco:mqtt:down",
      "critical",
      "homeassistant",
      "mqtt",
      "Mosquitto MQTT broker down",
      "Unable to connect to mqtt.default:1883",
      { metric: "Offline" }
    );
  }

  if (!eco.zigbee2mqtt.online || eco.zigbee2mqtt.bridgeState === "offline") {
    addIssue(
      "eco:z2m:down",
      "critical",
      "homeassistant",
      "zigbee2mqtt",
      "Zigbee2MQTT bridge offline",
      `Bridge state: ${eco.zigbee2mqtt.bridgeState}`,
      { metric: "Offline", deepLink: links.zigbee2mqtt }
    );
  }

  if (!eco.mariadb.online) {
    addIssue(
      "eco:mariadb:down",
      "critical",
      "homeassistant",
      "ha-mariadb-12",
      "HA MariaDB database down",
      "ha-mariadb-12 is not ready or unreachable",
      { metric: "Offline" }
    );
  } else if (!eco.mariadb.backupSidecarHealthy) {
    addIssue(
      "eco:mariadb:backup",
      "warning",
      "backups",
      "ha-mariadb-backup",
      "HA MariaDB backup sidecar unhealthy",
      "ha-mariadb-backup sidecar is not ready",
      { metric: "Unhealthy" }
    );
  }

  if (eco.esphome.devicesOffline.length > 0) {
    addIssue(
      "eco:esphome:offline",
      "warning",
      "homeassistant",
      "esphome",
      `${eco.esphome.devicesOffline.length} ESPHome device(s) offline`,
      eco.esphome.devicesOffline.slice(0, 5).join(", "),
      { metric: `${eco.esphome.devicesOffline.length} offline`, deepLink: links.esphome }
    );
  }

  // 8. Network & Logs
  const traefik = state.network.traefik;
  if (
    traefik.online &&
    checkSustained("net:traefik:5xx", traefik.error5xxPct > t.traefik5xxWarnPct)
  ) {
    addIssue(
      "net:traefik:5xx",
      "warning",
      "network",
      "traefik",
      `Traefik 5xx error spike`,
      `5xx error rate at ${traefik.error5xxPct.toFixed(2)}% across ingress routes`,
      { metric: `${traefik.error5xxPct.toFixed(2)}%`, deepLink: links.traefik }
    );
  }
  const traefikTotalRequests =
    traefik.totalRequests ?? Math.round(traefik.totalRps * 300);
  if (
    traefik.online &&
    checkSustained(
      "net:traefik:p95",
      traefikTotalRequests >= t.traefikP95MinRequests &&
        traefik.p95Ms > t.traefikP95WarnMs
    )
  ) {
    const slowRouters = [...traefik.routers]
      .filter((r) => r.p95Ms > t.traefikP95WarnMs)
      .sort((a, b) => b.p95Ms - a.p95Ms)
      .slice(0, 3)
      .map((r) => `${r.router} (${r.p95Ms} ms)`);
    const detail =
      slowRouters.length > 0
        ? `Ingress p95 response latency at ${traefik.p95Ms.toFixed(0)} ms — slowest: ${slowRouters.join(", ")}`
        : `Ingress p95 response latency at ${traefik.p95Ms.toFixed(0)} ms`;
    addIssue(
      "net:traefik:p95",
      "warning",
      "network",
      "traefik",
      `Traefik high p95 latency`,
      detail,
      { metric: `${traefik.p95Ms.toFixed(0)} ms`, deepLink: links.traefik }
    );
  }

  if (
    state.network.unifi.online &&
    state.network.unifi.apsTotal > 0 &&
    state.network.unifi.apsOnline < state.network.unifi.apsTotal
  ) {
    const downCount = state.network.unifi.apsTotal - state.network.unifi.apsOnline;
    addIssue(
      "net:unifi:ap",
      "warning",
      "network",
      "unifi",
      `${downCount} UniFi AP(s) offline`,
      `${state.network.unifi.apsOnline}/${state.network.unifi.apsTotal} access points online`,
      {
        metric: `${state.network.unifi.apsOnline}/${state.network.unifi.apsTotal}`,
        deepLink: links.unifi,
      }
    );
  }

  for (const podErr of state.loki.podErrors) {
    const key = `loki:pod:${podErr.namespace || "default"}/${podErr.source}`;
    if (checkSustained(key, podErr.count15m >= t.lokiPodErrorsWarn15m, 0)) {
      addIssue(
        key,
        "warning",
        "system",
        `loki/${podErr.namespace || "default"}/${podErr.source}`,
        `Error log spike in ${podErr.source}`,
        `${podErr.count15m} error logs in 15m${podErr.sampleLine ? ` — ${podErr.sampleLine.slice(0, 110)}` : ""}`,
        { metric: `${podErr.count15m} errs/15m`, deepLink: links.grafana }
      );
    }
  }

  for (const unitErr of state.loki.systemdErrors) {
    const key = `loki:systemd:${unitErr.host || "node"}/${unitErr.source}`;
    if (checkSustained(key, unitErr.count15m >= t.lokiSystemdErrorsWarn15m, 0)) {
      addIssue(
        key,
        "warning",
        "system",
        `systemd/${unitErr.host || "node"}/${unitErr.source}`,
        `Systemd errors in ${unitErr.source} (${unitErr.host || "host"})`,
        `${unitErr.count15m} error logs in 15m`,
        { metric: `${unitErr.count15m} errs/15m`, deepLink: links.grafana }
      );
    }
  }

  hysteresis.prune(seenHysteresisKeys);

  // Merge SQLite snoozes & acknowledgements
  const snoozes = new Map(db.getActiveSnoozes(nowIso).map((s) => [s.issueId, s]));
  const acks = db.getAcknowledgements();

  const activeIssues: Issue[] = [];
  const snoozedIssues: Issue[] = [];

  for (const issue of rawIssues) {
    const snooze = snoozes.get(issue.id);
    const enriched: Issue = {
      ...issue,
      acknowledged: acks.has(issue.id),
      snoozedUntil: snooze?.snoozedUntil,
    };
    if (snooze) {
      snoozedIssues.push(enriched);
    } else {
      activeIssues.push(enriched);
    }
  }

  const sortIssues = (a: Issue, b: Issue) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return b.lastSeen.localeCompare(a.lastSeen);
  };

  activeIssues.sort(sortIssues);
  snoozedIssues.sort(sortIssues);

  return { activeIssues, snoozedIssues };
}
