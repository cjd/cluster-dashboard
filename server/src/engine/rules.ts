import type {
  ArgoAppSummary,
  BackupSummary,
  CertSummary,
  CollectorHealth,
  CronJobSummary,
  GroupedIssueChild,
  HaEcosystemState,
  HomeAssistantState,
  Issue,
  IssueLogQuery,
  K8sEventItem,
  LokiErrorSummary,
  LonghornNodeDiskSummary,
  LonghornVolumeSummary,
  NetworkState,
  NodeSummary,
  PodSummary,
  PvcSummary,
  ScrutinyDriveSummary,
  Severity,
  UpsSummary,
  WorkloadSummary,
  ZfsPoolSummary,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import {
  BACKUP_ERROR_FILTER,
  DDNS_ERROR_FILTER,
  MARIADB_BACKUP_ERROR_FILTER,
  POD_ERROR_FILTER,
} from "../collectors/loki.js";
import type { DashboardDatabase } from "../db/database.js";

function escapeLogql(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function normalizeLokiPodLabel(podName: string): string {
  return podName
    .replace(/-[a-z0-9]{8,10}-[a-z0-9]{5}$/, "")
    .replace(/-\d+$/, "");
}

function buildSystemStatsUrl(
  grafanaBaseUrl: string,
  host: string,
  systemStatsPath = "/d/system-stats/system-stats"
): string {
  const base = grafanaBaseUrl.replace(/\/+$/, "");
  const dashPath = systemStatsPath.startsWith("/") ? systemStatsPath : `/${systemStatsPath}`;
  return `${base}${dashPath}?var-server=${encodeURIComponent(host)}`;
}

export function buildGrafanaExploreUrl(
  grafanaBaseUrl: string,
  lokiUid: string,
  expr: string,
  from = "now-1h"
): string {
  const base = grafanaBaseUrl.replace(/\/+$/, "");
  const panes = {
    a: {
      datasource: lokiUid,
      queries: [
        {
          refId: "A",
          expr,
          queryType: "range",
          datasource: { type: "loki", uid: lokiUid },
        },
      ],
      range: { from, to: "now" },
    },
  };
  return `${base}/explore?schemaVersion=1&panes=${encodeURIComponent(JSON.stringify(panes))}`;
}

export interface RulesInputState {
  collectors: CollectorHealth[];
  nodes: NodeSummary[];
  pods: PodSummary[];
  workloads: WorkloadSummary[];
  cronJobs: CronJobSummary[];
  events?: K8sEventItem[];
  argoApps: ArgoAppSummary[];
  certs: CertSummary[];
  pvcs?: PvcSummary[];
  longhornVolumes: LonghornVolumeSummary[];
  longhornNodeDisks?: LonghornNodeDiskSummary[];
  scrutinyDrives: ScrutinyDriveSummary[];
  backups: BackupSummary[];
  zfsPools?: ZfsPoolSummary[];
  ups?: UpsSummary[];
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

export type HaIgnoreMatcher = (id: string, integration?: string) => boolean;

const INTEGRATION_TARGET_RE = /^[a-z0-9_.-]+$/i;
const QUANTIFIER_BOUND_RE = /\{(\d+)(?:,(\d*))?\}/g;

export function validateIgnorePattern(
  pattern: string
): { ok: true } | { ok: false; error: string } {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return { ok: false, error: "Ignore pattern cannot be empty" };
  }
  if (trimmed.length > 200) {
    return { ok: false, error: "Ignore pattern exceeds maximum length (200)" };
  }

  if (trimmed.toLowerCase().startsWith("integration:")) {
    const target = trimmed.slice("integration:".length).trim();
    if (!target || !INTEGRATION_TARGET_RE.test(target)) {
      return { ok: false, error: "Invalid integration ignore target" };
    }
    return { ok: true };
  }

  // Reject backreferences (\1..\9)
  for (let i = 0; i < trimmed.length - 1; i++) {
    if (trimmed[i] === "\\") {
      if (trimmed[i + 1] >= "1" && trimmed[i + 1] <= "9") {
        return { ok: false, error: "Backreferences are not allowed in ignore patterns" };
      }
      i++;
    }
  }

  // Scan balanced groups outside [...] to catch nested quantifiers like (a+)+ and quantified lookarounds
  let inCharClass = false;
  const groupStack: Array<{ hasRepetition: boolean; isLookaround: boolean }> = [];

  const isRepetitionAt = (idx: number): number => {
    const ch = trimmed[idx];
    if (ch === "+" || ch === "*") return 1;
    if (ch === "{") {
      const m = /^\{\s*(\d+)\s*(?:,\s*(\d*)\s*)?\}/.exec(trimmed.slice(idx));
      if (m) return m[0].length;
    }
    return 0;
  };

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (inCharClass) {
      if (ch === "]") inCharClass = false;
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      continue;
    }
    if (ch === "(") {
      let isLookaround = false;
      if (trimmed[i + 1] === "?") {
        const afterQ = trimmed.slice(i + 2, i + 4);
        if (
          afterQ.startsWith("=") ||
          afterQ.startsWith("!") ||
          afterQ.startsWith("<=") ||
          afterQ.startsWith("<!")
        ) {
          isLookaround = true;
        }
      }
      groupStack.push({ hasRepetition: false, isLookaround });
      continue;
    }
    if (ch === ")") {
      const grp = groupStack.pop();
      if (!grp) {
        return { ok: false, error: "Unbalanced parentheses in ignore pattern" };
      }
      const next = trimmed[i + 1];
      const hasOuterQuantifier =
        next === "+" ||
        next === "*" ||
        next === "?" ||
        (next === "{" && isRepetitionAt(i + 1) > 0);
      if (grp.isLookaround && hasOuterQuantifier) {
        return { ok: false, error: "Quantified lookarounds are not allowed in ignore patterns" };
      }
      if (grp.hasRepetition && hasOuterQuantifier) {
        return { ok: false, error: "Nested quantifiers are not allowed in ignore patterns" };
      }
      continue;
    }

    const repLen = isRepetitionAt(i);
    if (repLen > 0) {
      // Avoid confusing lazy/possessive '?' or '(?:...)'? - only mark repetition tokens
      for (const grp of groupStack) {
        grp.hasRepetition = true;
      }
      if (repLen > 1) {
        QUANTIFIER_BOUND_RE.lastIndex = 0;
        const m = QUANTIFIER_BOUND_RE.exec(trimmed.slice(i, i + repLen));
        if (m) {
          const low = Number(m[1]);
          const high = m[2] ? Number(m[2]) : low;
          if (low > 50 || (Number.isFinite(high) && high > 50)) {
            return { ok: false, error: "Quantifier bound exceeds maximum (50)" };
          }
        }
        i += repLen - 1;
      }
    }
  }

  if (inCharClass || groupStack.length > 0) {
    return { ok: false, error: "Unbalanced regex syntax in ignore pattern" };
  }

  try {
    new RegExp(trimmed, "i");
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid regex: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function compileIgnoreMatchers(patterns: string[]): HaIgnoreMatcher[] {
  return patterns
    .map((p) => p.trim())
    .filter(Boolean)
    .map((pattern) => {
      if (pattern.toLowerCase().startsWith("integration:")) {
        const target = pattern.slice("integration:".length).trim().toLowerCase();
        return (_id: string, integration?: string) =>
          Boolean(integration && integration.toLowerCase() === target);
      }
      if (!validateIgnorePattern(pattern).ok) {
        const lower = pattern.toLowerCase();
        return (id: string) => id.toLowerCase() === lower;
      }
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
  matchers: HaIgnoreMatcher[],
  integration?: string
): boolean {
  return matchers.some((m) => m(entityId, integration));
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

const TRACKED_EVENT_REASONS = new Set([
  "FailedScheduling",
  "FailedMount",
  "FailedAttachVolume",
  "Evicted",
  "Unhealthy",
  "FailedCreatePodSandBox",
  "VolumeConditionAbnormal",
]);

const IMMEDIATE_EVENT_REASONS = new Set(["Evicted", "FailedAttachVolume"]);
const CRITICAL_PROBES = new Set(["dex", "traefik-sso", "nas-ssh"]);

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
  const lokiUid = links.grafanaLokiUid || "loki";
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
    opts?: Partial<
      Pick<Issue, "metric" | "deepLink" | "logQuery" | "actionHint" | "firstSeen">
    >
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
      logQuery: opts?.logQuery,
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

  // 2. Nodes & Control-Plane Quorum
  const cpNodes = state.nodes.filter((n) =>
    n.roles.some((r) => r === "control-plane" || r === "master")
  );
  if (cpNodes.length >= 3) {
    const readyCp = cpNodes.filter((n) => n.ready).length;
    if (readyCp < cpNodes.length) {
      const quorumLost = readyCp <= Math.floor(cpNodes.length / 2);
      const downCpNames = cpNodes
        .filter((n) => !n.ready)
        .map((n) => n.name)
        .join(", ");
      addIssue(
        "k8s:control-plane:quorum",
        quorumLost ? "critical" : "warning",
        "kubernetes",
        "control-plane",
        quorumLost
          ? `Control-plane etcd quorum at risk (${readyCp}/${cpNodes.length})`
          : `Control-plane degraded (${readyCp}/${cpNodes.length} masters ready)`,
        `Control-plane node(s) NotReady: ${downCpNames}`,
        {
          metric: `${readyCp}/${cpNodes.length}`,
          deepLink: `${links.headlamp}/c/main/nodes`,
        }
      );
    }
  }

  const kubeVipDs = state.workloads.find(
    (w) =>
      w.kind === "DaemonSet" &&
      w.namespace === "kube-system" &&
      w.name === "kube-vip-ds"
  );
  if (kubeVipDs && kubeVipDs.desired > 0 && kubeVipDs.ready < kubeVipDs.desired) {
    addIssue(
      "k8s:kube-vip:degraded",
      kubeVipDs.ready === 0 ? "critical" : "warning",
      "kubernetes",
      "daemonset/kube-system/kube-vip-ds",
      `kube-vip API VIP degraded (${kubeVipDs.ready}/${kubeVipDs.desired})`,
      "HA control-plane virtual IP DaemonSet has unready replicas",
      {
        metric: `${kubeVipDs.ready}/${kubeVipDs.desired}`,
        deepLink: links.headlamp,
      }
    );
  }

  for (const node of state.nodes) {
    const nt = { ...t, ...(config.nodeOverrides?.[node.name] || {}) };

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

    const nodeStatsUrl = buildSystemStatsUrl(
      links.grafana,
      node.name,
      links.grafanaSystemStatsPath
    );

    if (checkSustained(`node:cpu:${node.name}`, node.cpuPct >= nt.nodeCpuWarnPct)) {
      const crit = node.cpuPct >= nt.nodeCpuCritPct;
      addIssue(
        `node:cpu:${node.name}`,
        crit ? "critical" : "warning",
        "system",
        `node/${node.name}`,
        `High CPU on ${node.name}`,
        `Sustained CPU utilization at ${node.cpuPct.toFixed(1)}%`,
        { metric: `${node.cpuPct.toFixed(1)}%`, deepLink: nodeStatsUrl }
      );
    }

    if (
      node.iowaitPct !== undefined &&
      checkSustained(`node:iowait:${node.name}`, node.iowaitPct >= nt.nodeIowaitWarnPct)
    ) {
      const crit = node.iowaitPct >= nt.nodeIowaitCritPct;
      addIssue(
        `node:iowait:${node.name}`,
        crit ? "critical" : "warning",
        "system",
        `node/${node.name}`,
        `High disk I/O wait on ${node.name}`,
        `Sustained CPU iowait at ${node.iowaitPct.toFixed(1)}%`,
        { metric: `${node.iowaitPct.toFixed(1)}% iowait`, deepLink: nodeStatsUrl }
      );
    }

    if (checkSustained(`node:mem:${node.name}`, node.memPct >= nt.nodeMemWarnPct)) {
      const crit = node.memPct >= nt.nodeMemCritPct;
      addIssue(
        `node:mem:${node.name}`,
        crit ? "critical" : "warning",
        "system",
        `node/${node.name}`,
        `High memory on ${node.name}`,
        `Memory usage ${node.memPct.toFixed(1)}% (${node.memUsedGiB.toFixed(1)} / ${node.memTotalGiB.toFixed(1)} GiB)`,
        { metric: `${node.memPct.toFixed(1)}%`, deepLink: nodeStatsUrl }
      );
    }

    const swapPressured =
      node.swapPct >= nt.nodeSwapWarnPct &&
      (node.memPct >= t.nodeSwapMemFloorPct || (node.swapUsedGiB ?? 0) >= 2);
    if (checkSustained(`node:swap:${node.name}`, swapPressured)) {
      addIssue(
        `node:swap:${node.name}`,
        "warning",
        "system",
        `node/${node.name}`,
        `Swap pressure on ${node.name}`,
        `Swap at ${node.swapPct.toFixed(0)}% while RAM is at ${node.memPct.toFixed(1)}%`,
        { metric: `${node.swapPct.toFixed(0)}% swap`, deepLink: nodeStatsUrl }
      );
    }

    const cores = node.cpuCores || 4;
    const loadPerCore = node.load5 / cores;
    if (
      checkSustained(
        `node:load:${node.name}`,
        loadPerCore >= nt.nodeLoadPerCoreWarn
      )
    ) {
      const crit = loadPerCore >= nt.nodeLoadPerCoreCrit;
      addIssue(
        `node:load:${node.name}`,
        crit ? "critical" : "warning",
        "system",
        `node/${node.name}`,
        `High load average on ${node.name}`,
        `5m load ${node.load5.toFixed(2)} across ${cores} cores (${loadPerCore.toFixed(2)}/core)`,
        { metric: `load ${node.load5.toFixed(1)}`, deepLink: nodeStatsUrl }
      );
    }

    if (checkSustained(`node:disk:${node.name}`, node.diskPct >= nt.nodeDiskWarnPct)) {
      const crit = node.diskPct >= nt.nodeDiskCritPct;
      addIssue(
        `node:disk:${node.name}`,
        crit ? "critical" : "warning",
        "storage",
        `node/${node.name}`,
        `Disk space low on ${node.name}`,
        `Root/data filesystem at ${node.diskPct.toFixed(1)}%`,
        { metric: `${node.diskPct.toFixed(1)}%`, deepLink: nodeStatsUrl }
      );
    }

    if (
      node.tempC !== null &&
      checkSustained(`node:temp:${node.name}`, node.tempC >= nt.nodeTempWarnC)
    ) {
      const crit = node.tempC >= nt.nodeTempCritC;
      addIssue(
        `node:temp:${node.name}`,
        crit ? "critical" : "warning",
        "system",
        `node/${node.name}`,
        `High temperature on ${node.name}`,
        `System temperature at ${node.tempC.toFixed(1)}°C`,
        { metric: `${node.tempC.toFixed(1)}°C`, deepLink: nodeStatsUrl }
      );
    }

    const netErrs = node.netErrorsPerMin ?? 0;
    const netDrops = node.netDropsPerMin ?? 0;
    if (
      checkSustained(
        `node:net:${node.name}`,
        netErrs >= t.nodeNetErrorsWarnPerMin || netDrops >= t.nodeNetDropsWarnPerMin
      )
    ) {
      addIssue(
        `node:net:${node.name}`,
        "warning",
        "network",
        `node/${node.name}`,
        `NIC drops/errors on ${node.name}`,
        `${netErrs.toFixed(0)} errors/min, ${netDrops.toFixed(0)} drops/min across host NICs`,
        {
          metric: `${Math.round(netErrs + netDrops)}/min`,
          deepLink: nodeStatsUrl,
        }
      );
    }

    if (
      node.uptimeSec !== null &&
      node.uptimeSec > 0 &&
      node.uptimeSec < t.nodeRebootWarnSec
    ) {
      addIssue(
        `node:reboot:${node.name}`,
        "warning",
        "system",
        `node/${node.name}`,
        `Recent reboot on ${node.name}`,
        `Node booted ${Math.max(1, Math.round(node.uptimeSec / 60))}m ago`,
        { metric: `${Math.max(1, Math.round(node.uptimeSec / 60))}m up`, deepLink: nodeStatsUrl }
      );
    }

    if (
      node.isRemote &&
      node.wgLastHandshakeAgeSec !== undefined &&
      node.wgLastHandshakeAgeSec !== null &&
      node.wgLastHandshakeAgeSec > t.wgHandshakeWarnSec
    ) {
      addIssue(
        `node:wg:${node.name}`,
        "warning",
        "network",
        `node/${node.name}`,
        `Stale WireGuard handshake on ${node.name}`,
        `Last router wg0 handshake ${Math.round(node.wgLastHandshakeAgeSec / 60)}m ago (${node.ip})`,
        {
          metric: `${Math.round(node.wgLastHandshakeAgeSec / 60)}m stale`,
          deepLink: nodeStatsUrl,
        }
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

    const lokiPodName = normalizeLokiPodLabel(pod.name);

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
          logQuery: {
            type: "pod",
            namespace: pod.namespace,
            pod: lokiPodName,
            minutes: 30,
          },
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
          logQuery: {
            type: "pod",
            namespace: pod.namespace,
            pod: lokiPodName,
            minutes: 30,
          },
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
      const memUsed = pod.memLimitedUsageMiB ?? pod.memMiB;
      addIssue(
        `pod:memlimit:${ref}`,
        "warning",
        "kubernetes",
        `pod/${ref}`,
        `${pod.name} near memory limit`,
        `Using ${memUsed}MiB of ${pod.memLimitMiB}MiB limit (${pod.memLimitPct.toFixed(0)}%)`,
        {
          metric: `${pod.memLimitPct.toFixed(0)}%`,
          deepLink: `${links.headlamp}/c/main/pods/${pod.namespace}/${pod.name}`,
        }
      );
    }

    if (
      pod.cpuLimitPct !== null &&
      checkSustained(`pod:cpulimit:${ref}`, pod.cpuLimitPct >= t.podCpuLimitWarnPct)
    ) {
      const cpuUsed = pod.cpuLimitedUsageMillicores ?? pod.cpuMillicores;
      addIssue(
        `pod:cpulimit:${ref}`,
        "warning",
        "kubernetes",
        `pod/${ref}`,
        `${pod.name} near CPU limit`,
        `Using ${cpuUsed}m of ${pod.cpuLimitMillicores}m limit (${pod.cpuLimitPct.toFixed(0)}%)`,
        {
          metric: `${pod.cpuLimitPct.toFixed(0)}% CPU`,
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
        {
          metric: pod.volsyncStatus,
          deepLink: `${links.headlamp}/c/main/pods/${pod.namespace}/${pod.name}`,
          logQuery: {
            type: "pod",
            namespace: pod.namespace,
            pod: lokiPodName,
            container: "backupvolumes",
            minutes: 60,
          },
        }
      );
    }
  }

  for (const wl of state.workloads) {
    const workloadUrl = `${links.headlamp}/c/main/${wl.kind.toLowerCase()}s/${wl.namespace}/${wl.name}`;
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
          deepLink: workloadUrl,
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
        { metric: `${wl.ready}/${wl.desired}`, deepLink: workloadUrl }
      );
    }
  }

  // 4. CronJobs, PVCs, Events & Backups
  for (const cj of state.cronJobs) {
    if (cj.suspend) continue;
    const isBackup = cj.name.includes("backup");
    const cronJobUrl = `${links.headlamp}/c/main/cronjobs/${cj.namespace}/${cj.name}`;
    if (cj.lastRunStatus === "failed") {
      addIssue(
        `cronjob:failed:${cj.namespace}/${cj.name}`,
        isBackup ? "critical" : "warning",
        isBackup ? "backups" : "kubernetes",
        `cronjob/${cj.namespace}/${cj.name}`,
        `CronJob ${cj.name} last run failed`,
        `Latest scheduled execution failed in ${cj.namespace}`,
        {
          metric: "Failed",
          deepLink: cronJobUrl,
          actionHint: {
            type: "k8s.cronjob.trigger",
            label: "Trigger Now",
            target: { namespace: cj.namespace, name: cj.name },
          },
        }
      );
    }

    const maxAgeHours = config.cronJobMaxAgeHours?.[cj.name];
    if (maxAgeHours && maxAgeHours > 0 && cj.lastRunStatus !== "running" && cj.lastSuccessfulAt) {
      const ageHours = (nowMs - Date.parse(cj.lastSuccessfulAt)) / 3_600_000;
      if (Number.isFinite(ageHours) && ageHours > maxAgeHours) {
        addIssue(
          `cronjob:overdue:${cj.namespace}/${cj.name}`,
          isBackup ? "critical" : "warning",
          isBackup ? "backups" : "kubernetes",
          `cronjob/${cj.namespace}/${cj.name}`,
          `CronJob ${cj.name} overdue`,
          `Last succeeded ${Math.round(ageHours)}h ago (expected <= ${maxAgeHours}h, schedule ${cj.schedule})`,
          {
            metric: `${Math.round(ageHours)}h ago`,
            deepLink: cronJobUrl,
            actionHint: {
              type: "k8s.cronjob.trigger",
              label: "Trigger Now",
              target: { namespace: cj.namespace, name: cj.name },
            },
          }
        );
      }
    }
  }

  for (const pvc of state.pvcs || []) {
    const pvcUrl = `${links.headlamp}/c/main/persistentvolumeclaims/${pvc.namespace}/${pvc.name}`;
    if (pvc.phase === "Lost") {
      addIssue(
        `pvc:status:${pvc.namespace}/${pvc.name}`,
        "critical",
        "storage",
        `pvc/${pvc.namespace}/${pvc.name}`,
        `PVC ${pvc.name} is Lost`,
        `PersistentVolumeClaim in ${pvc.namespace} is in Lost phase`,
        { metric: "Lost", deepLink: pvcUrl }
      );
    } else if (pvc.phase === "Pending" && pvc.createdAt) {
      const ageSec = (nowMs - Date.parse(pvc.createdAt)) / 1000;
      if (Number.isFinite(ageSec) && ageSec >= t.podPendingWarnSec) {
        addIssue(
          `pvc:status:${pvc.namespace}/${pvc.name}`,
          "warning",
          "storage",
          `pvc/${pvc.namespace}/${pvc.name}`,
          `PVC ${pvc.name} stuck Pending`,
          `PVC in ${pvc.namespace} pending for ${Math.round(ageSec / 60)}m`,
          { metric: "Pending", deepLink: pvcUrl }
        );
      }
    }
  }

  const failingPodRefs = new Set(
    rawIssues
      .filter((i) => i.id.startsWith("pod:fail:"))
      .map((i) => i.id.slice("pod:fail:".length))
  );
  const healthyPodRefs = new Set(
    state.pods
      .filter(
        (p) =>
          p.phase === "Running" &&
          p.totalContainers > 0 &&
          p.readyContainers >= p.totalContainers
      )
      .map((p) => `${p.namespace}/${p.name}`)
  );
  const seenEventIds = new Set<string>();
  const eventWindowMs = t.k8sEventWindowMin * 60_000;
  for (const ev of state.events || []) {
    if (!TRACKED_EVENT_REASONS.has(ev.reason)) continue;
    const evMs = Date.parse(ev.lastSeen);
    if (!Number.isFinite(evMs) || nowMs - evMs > eventWindowMs) continue;
    const minCount = IMMEDIATE_EVENT_REASONS.has(ev.reason)
      ? 1
      : t.k8sEventWarnCount;
    if (ev.count < minCount) continue;
    if (ev.involvedKind === "Pod") {
      const podRef = `${ev.namespace}/${ev.involvedName}`;
      if (failingPodRefs.has(podRef)) continue;
      if (ev.reason === "Unhealthy" && healthyPodRefs.has(podRef)) continue;
    }
    const id = `k8s:event:${ev.namespace}/${ev.involvedName}:${ev.reason}`;
    if (seenEventIds.has(id)) continue;
    seenEventIds.add(id);
    const eventUrl =
      ev.involvedKind === "Pod"
        ? `${links.headlamp}/c/main/pods/${ev.namespace}/${ev.involvedName}`
        : ev.involvedKind === "Node"
          ? `${links.headlamp}/c/main/nodes/${ev.involvedName}`
          : `${links.headlamp}/c/main/events`;
    addIssue(
      id,
      "warning",
      "kubernetes",
      `${ev.namespace}/${ev.involvedName}`,
      `K8s ${ev.reason}: ${ev.involvedName}`,
      `${ev.message.slice(0, 160)} (${ev.count}x)`,
      { metric: `${ev.count}x`, deepLink: eventUrl }
    );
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
    const certUrl = `${links.headlamp}/c/main/namespaces/${cert.namespace}`;
    if (!cert.ready) {
      addIssue(
        `cert:notready:${cert.namespace}/${cert.name}`,
        "critical",
        "kubernetes",
        `cert/${cert.namespace}/${cert.name}`,
        `TLS certificate ${cert.name} not ready`,
        `Domains: ${cert.dnsNames.join(", ")}`,
        { metric: "NotReady", deepLink: certUrl }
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
        { metric: `${cert.daysRemaining}d left`, deepLink: certUrl }
      );
    }
  }

  // 6. Longhorn, ZFS, UPS & Scrutiny Storage
  for (const vol of state.longhornVolumes) {
    const volUrl = `${links.longhorn}/#/volume/${encodeURIComponent(vol.name)}`;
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
          deepLink: volUrl,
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
          deepLink: volUrl,
          actionHint: {
            type: "longhorn.volume.rebuild",
            label: "Rebuild Replicas",
            target: { volume: vol.name },
          },
        }
      );
    }

    const hasFs = Boolean(
      vol.fsCapacityBytes &&
        vol.fsCapacityBytes > 0 &&
        vol.fsUsedBytes !== undefined
    );
    const totalVolBytes = hasFs ? (vol.fsCapacityBytes as number) : vol.sizeBytes;
    const usedVolBytes = hasFs ? (vol.fsUsedBytes as number) : vol.actualSizeBytes;

    if (totalVolBytes > 0) {
      const fullPct = (usedVolBytes / totalVolBytes) * 100;
      if (fullPct >= t.longhornVolFullWarnPct) {
        const crit = fullPct >= t.longhornVolFullCritPct;
        addIssue(
          `longhorn:full:${vol.name}`,
          crit ? "critical" : "warning",
          "storage",
          `longhorn/${vol.pvcName || vol.name}`,
          `Longhorn volume ${vol.pvcName || vol.name} nearly full`,
          hasFs
            ? `Filesystem at ${fullPct.toFixed(0)}% used`
            : `Actual footprint at ${fullPct.toFixed(0)}% of provisioned size`,
          { metric: `${fullPct.toFixed(0)}%`, deepLink: volUrl }
        );
      }
    }
  }

  for (const disk of state.longhornNodeDisks || []) {
    const diskId = `longhorn:disk:${disk.node}:${disk.diskName}`;
    const longhornNodeUrl = `${links.longhorn}/#/node`;
    if (!disk.ready) {
      addIssue(
        diskId,
        "critical",
        "storage",
        `longhorn/${disk.node}`,
        `Longhorn disk unready on ${disk.node}`,
        `${disk.diskPath || disk.diskName} is reporting Ready=False`,
        { metric: "NotReady", deepLink: longhornNodeUrl }
      );
    } else if (!disk.schedulable) {
      addIssue(
        diskId,
        "warning",
        "storage",
        `longhorn/${disk.node}`,
        `Longhorn disk unschedulable on ${disk.node}`,
        `${disk.diskPath || disk.diskName} (${disk.availablePct.toFixed(1)}% free) cannot schedule new replicas`,
        { metric: `${disk.availablePct.toFixed(0)}% free`, deepLink: longhornNodeUrl }
      );
    } else if (disk.availablePct <= t.longhornNodeDiskMinAvailWarnPct) {
      const crit = disk.availablePct <= t.longhornNodeDiskMinAvailCritPct;
      addIssue(
        diskId,
        crit ? "critical" : "warning",
        "storage",
        `longhorn/${disk.node}`,
        `Longhorn disk headroom low on ${disk.node}`,
        `${disk.diskPath || disk.diskName} has only ${disk.availablePct.toFixed(1)}% available`,
        { metric: `${disk.availablePct.toFixed(1)}% free`, deepLink: longhornNodeUrl }
      );
    }
  }

  for (const pool of state.zfsPools || []) {
    const poolStatsUrl = buildSystemStatsUrl(
      links.grafana,
      pool.host,
      links.grafanaSystemStatsPath
    );
    if (!pool.healthy) {
      addIssue(
        `storage:zfs:${pool.host}:${pool.pool}`,
        "critical",
        "storage",
        `zfs/${pool.host}/${pool.pool}`,
        `ZFS pool ${pool.pool} is ${pool.state} on ${pool.host}`,
        `ZFS pool state on ${pool.host} requires immediate inspection`,
        { metric: pool.state, deepLink: poolStatsUrl }
      );
    }
    if (pool.errors > 0) {
      addIssue(
        `storage:zfs:errors:${pool.host}:${pool.pool}`,
        "warning",
        "storage",
        `zfs/${pool.host}/${pool.pool}`,
        `ZFS errors on ${pool.host}:${pool.pool}`,
        `Reported ${pool.errors} transaction/ZIL errors`,
        { metric: `${pool.errors} errs`, deepLink: poolStatsUrl }
      );
    }
  }

  for (const u of state.ups || []) {
    if (!u.online) {
      addIssue(
        `system:ups:offline:${u.name}`,
        "warning",
        "system",
        `ups/${u.name}`,
        `UPS daemon ${u.name} unreachable`,
        `${u.model} status ${u.status}`,
        { metric: u.status }
      );
      continue;
    }
    if (u.onBattery) {
      addIssue(
        `system:ups:on-battery:${u.name}`,
        "critical",
        "system",
        `ups/${u.name}`,
        `UPS ${u.name} ON BATTERY`,
        `${u.model} running on battery (${u.chargePct ?? "?"}% charge, ${u.runtimeSec ? `${Math.round(u.runtimeSec / 60)}m` : "?"} est.)`,
        { metric: `${u.chargePct ?? "?"}% OB` }
      );
    }
    if (u.lowBattery || (u.chargePct !== null && u.chargePct < t.upsBatteryWarnPct)) {
      addIssue(
        `system:ups:low-battery:${u.name}`,
        "critical",
        "system",
        `ups/${u.name}`,
        `UPS ${u.name} low battery`,
        `${u.model} charge at ${u.chargePct ?? "?"}%`,
        { metric: `${u.chargePct ?? "?"}%` }
      );
    }
    if (u.replaceBattery) {
      addIssue(
        `system:ups:replace-battery:${u.name}`,
        "warning",
        "system",
        `ups/${u.name}`,
        `UPS ${u.name} replace battery flag`,
        `${u.model} reported RB (Replace Battery)`,
        { metric: "RB" }
      );
    }
    if (u.loadPct !== null && u.loadPct >= t.upsLoadWarnPct) {
      addIssue(
        `system:ups:high-load:${u.name}`,
        "warning",
        "system",
        `ups/${u.name}`,
        `UPS ${u.name} high load`,
        `${u.model} load at ${u.loadPct}%`,
        { metric: `${u.loadPct}%` }
      );
    }
  }

  for (const drive of state.scrutinyDrives) {
    if (drive.stale) continue;
    const driveUrl = `${links.scrutiny}/web/device/${encodeURIComponent(drive.wwn)}`;
    if (drive.status === "failed") {
      addIssue(
        `scrutiny:failed:${drive.wwn}`,
        "critical",
        "storage",
        `disk/${drive.hostId}:${drive.deviceName}`,
        `S.M.A.R.T. FAILED: ${drive.hostId} ${drive.deviceName}`,
        `${drive.model} (${drive.serial}) reports SMART failure`,
        { metric: "FAILED", deepLink: driveUrl }
      );
    } else if (drive.status === "warn") {
      addIssue(
        `scrutiny:warn:${drive.wwn}`,
        "warning",
        "storage",
        `disk/${drive.hostId}:${drive.deviceName}`,
        `S.M.A.R.T. warning: ${drive.hostId} ${drive.deviceName}`,
        `${drive.model} has SMART attribute warnings`,
        { metric: "WARN", deepLink: driveUrl }
      );
    }
    const isNvme =
      drive.protocol.toLowerCase().includes("nvme") ||
      drive.deviceName.toLowerCase().includes("nvme");
    const driveWarnC = isNvme ? t.driveNvmeTempWarnC : t.driveTempWarnC;
    if (
      drive.tempC !== null &&
      checkSustained(`scrutiny:temp:${drive.wwn}`, drive.tempC >= driveWarnC)
    ) {
      addIssue(
        `scrutiny:temp:${drive.wwn}`,
        "warning",
        "storage",
        `disk/${drive.hostId}:${drive.deviceName}`,
        `Drive hot on ${drive.hostId} (${drive.deviceName})`,
        `Drive temperature ${drive.tempC}°C (${drive.model})`,
        { metric: `${drive.tempC}°C`, deepLink: driveUrl }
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
        deepLink: `${links.homeassistant}/config/entities`,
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

  const sysLogMaxAgeMs = (t.haSystemLogMaxAgeMin ?? 60) * 60_000;
  const haErrors = ha.systemLogs.filter((l) => {
    if (l.level !== "ERROR" && l.level !== "CRITICAL") return false;
    if (!l.timestamp) return true;
    const tsMs = Date.parse(l.timestamp);
    return Number.isFinite(tsMs) && nowMs - tsMs <= sysLogMaxAgeMs;
  });
  if (haErrors.length > 0) {
    const latest = haErrors[0];
    addIssue(
      "ha:system-log-errors",
      "warning",
      "homeassistant",
      `ha/${latest.name}`,
      `${haErrors.length} HA system log error${haErrors.length === 1 ? "" : "s"}`,
      latest.message.slice(0, 180),
      {
        metric: `${haErrors.length} errs`,
        deepLink: `${links.homeassistant}/config/logs`,
        logQuery: { type: "ha" },
      }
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
        {
          metric: `${bat.levelPct}%`,
          deepLink: `${links.homeassistant}/history?entity_id=${encodeURIComponent(bat.entityId)}`,
        }
      );
    }
  }

  for (const stale of ha.staleSensors || []) {
    if (stale.staleMinutes >= t.haStaleCoreSensorMin) {
      addIssue(
        `ha:stale-sensor:${stale.entityId}`,
        "warning",
        "homeassistant",
        `ha/${stale.entityId}`,
        `Frozen HA sensor: ${stale.friendlyName}`,
        `${stale.entityId} unchanged at "${stale.state}" for ${stale.staleMinutes}m`,
        {
          metric: `${stale.staleMinutes}m stale`,
          deepLink: `${links.homeassistant}/history?entity_id=${encodeURIComponent(stale.entityId)}`,
        }
      );
    }
  }

  if (
    ha.energy.batterySocPct !== null &&
    checkSustained(
      "ha:energy:low-soc",
      ha.energy.batterySocPct < t.haBatterySocWarnPct
    )
  ) {
    const crit = ha.energy.batterySocPct < t.haBatterySocCritPct;
    addIssue(
      "ha:energy:low-soc",
      crit ? "critical" : "warning",
      "homeassistant",
      "ha/energy",
      `Home battery SoC low (${ha.energy.batterySocPct}%)`,
      `Battery state of charge dropped to ${ha.energy.batterySocPct}%`,
      { metric: `${ha.energy.batterySocPct}% SoC`, deepLink: `${links.homeassistant}/energy` }
    );
  }

  if (
    ha.energy.houseW !== null &&
    checkSustained(
      "ha:energy:high-load",
      ha.energy.houseW >= t.haHouseLoadWarnW,
      300
    )
  ) {
    addIssue(
      "ha:energy:high-load",
      "warning",
      "homeassistant",
      "ha/energy",
      `Sustained high house power draw`,
      `House consumption sustained at ${(ha.energy.houseW / 1000).toFixed(2)} kW`,
      {
        metric: `${(ha.energy.houseW / 1000).toFixed(1)} kW`,
        deepLink: `${links.homeassistant}/energy`,
      }
    );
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
    const frigateSystemUrl = `${links.frigate}/system`;
    if (
      eco.frigate.hasCoralDetector === false &&
      (eco.frigate.detectorNames?.length ?? 0) > 0
    ) {
      addIssue(
        "eco:frigate:coral-missing",
        "critical",
        "homeassistant",
        "frigate/coral",
        "Frigate Coral TPU detector missing",
        `Active detectors [${eco.frigate.detectorNames?.join(", ")}] do not include Coral TPU`,
        { metric: "No Coral", deepLink: frigateSystemUrl }
      );
    }

    if (
      eco.frigate.coralTempC !== undefined &&
      eco.frigate.coralTempC !== null &&
      checkSustained(
        "eco:frigate:coral-temp",
        eco.frigate.coralTempC >= t.frigateCoralTempWarnC
      )
    ) {
      const crit = eco.frigate.coralTempC >= t.frigateCoralTempCritC;
      addIssue(
        "eco:frigate:coral-temp",
        crit ? "critical" : "warning",
        "homeassistant",
        "frigate/coral",
        `Frigate Coral TPU temperature high`,
        `Coral PCI detector at ${eco.frigate.coralTempC.toFixed(1)}°C`,
        { metric: `${eco.frigate.coralTempC.toFixed(1)}°C`, deepLink: frigateSystemUrl }
      );
    }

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
          deepLink: frigateSystemUrl,
        }
      );
    }

    if (
      eco.frigate.recordingsPct !== undefined &&
      eco.frigate.recordingsPct !== null &&
      eco.frigate.recordingsPct >= t.frigateRecordingsWarnPct
    ) {
      const crit = eco.frigate.recordingsPct >= t.frigateRecordingsCritPct;
      addIssue(
        "eco:frigate:recordings",
        crit ? "critical" : "warning",
        "storage",
        "frigate/recordings",
        `Frigate recordings storage high`,
        `/media/frigate/recordings at ${eco.frigate.recordingsPct.toFixed(1)}% (${eco.frigate.recordingsFreeGiB ?? "?"} GiB free)`,
        { metric: `${eco.frigate.recordingsPct.toFixed(0)}%`, deepLink: frigateSystemUrl }
      );
    }

    if (
      eco.frigate.shmPct !== undefined &&
      eco.frigate.shmPct !== null &&
      eco.frigate.shmPct >= t.frigateShmWarnPct
    ) {
      const crit = eco.frigate.shmPct >= t.frigateShmCritPct;
      addIssue(
        "eco:frigate:shm",
        crit ? "critical" : "warning",
        "homeassistant",
        "frigate/shm",
        `Frigate /dev/shm nearly full`,
        `Shared memory at ${eco.frigate.shmPct.toFixed(1)}% (${eco.frigate.shmFreeMiB ?? "?"} MiB free)`,
        { metric: `${eco.frigate.shmPct.toFixed(0)}% shm`, deepLink: frigateSystemUrl }
      );
    }

    for (const cam of eco.frigate.cameras) {
      const camUrl = `${links.frigate}/#${encodeURIComponent(cam.name)}`;
      if (cam.offline || cam.fps <= 0) {
        addIssue(
          `eco:frigate:cam:${cam.name}`,
          "critical",
          "homeassistant",
          `frigate/${cam.name}`,
          `Camera ${cam.name} at 0 FPS`,
          "Frigate camera stream offline or stalled",
          { metric: "0 FPS", deepLink: camUrl }
        );
      } else {
        const highSkip = (cam.skippedFps ?? 0) >= t.frigateSkippedFpsWarn;
        const skipSustained = checkSustained(
          `eco:frigate:cam-skip:${cam.name}`,
          highSkip
        );
        const poorQuality =
          cam.connectionQuality === "poor" || cam.connectionQuality === "unusable";
        const unstable =
          poorQuality ||
          (cam.stalls1h ?? 0) >= (t.frigateStallsWarn1h ?? 30) ||
          (cam.reconnects1h ?? 0) >= (t.frigateReconnectsWarn1h ?? 5);
        if (skipSustained || unstable) {
          const qualityNote = poorQuality ? `, quality=${cam.connectionQuality}` : "";
          addIssue(
            `eco:frigate:cam-quality:${cam.name}`,
            "warning",
            "homeassistant",
            `frigate/${cam.name}`,
            `Camera ${cam.name} stream degraded`,
            `skipped=${(cam.skippedFps ?? 0).toFixed(1)} fps, stalls=${cam.stalls1h ?? 0}/1h, reconnects=${cam.reconnects1h ?? 0}/1h${qualityNote}`,
            {
              metric: highSkip
                ? `${(cam.skippedFps ?? 0).toFixed(1)} skip`
                : poorQuality
                  ? String(cam.connectionQuality)
                  : `${cam.stalls1h ?? 0}st/${cam.reconnects1h ?? 0}rc`,
              deepLink: camUrl,
            }
          );
        }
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
  } else {
    if (eco.zigbee2mqtt.devicesOffline.length > 0) {
      addIssue(
        "eco:z2m:offline-devices",
        "warning",
        "homeassistant",
        "zigbee2mqtt",
        `${eco.zigbee2mqtt.devicesOffline.length} Zigbee device(s) offline`,
        eco.zigbee2mqtt.devicesOffline.slice(0, 5).join(", "),
        {
          metric: `${eco.zigbee2mqtt.devicesOffline.length} offline`,
          deepLink: links.zigbee2mqtt,
        }
      );
    }
    const lowLqi = eco.zigbee2mqtt.lowLqiDevices || [];
    if (lowLqi.length > 0) {
      addIssue(
        "eco:z2m:low-lqi",
        "info",
        "homeassistant",
        "zigbee2mqtt",
        `${lowLqi.length} Zigbee device(s) weak LQI`,
        lowLqi
          .slice(0, 4)
          .map((d) => `${d.name} (${d.lqi})`)
          .join(", "),
        { metric: `min LQI ${lowLqi[0].lqi}`, deepLink: links.zigbee2mqtt }
      );
    }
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

  const esphomeIgnored = new Set(
    (config.esphomeIgnoreDevices || []).map((name) => name.toLowerCase())
  );
  const esphomeOffline = eco.esphome.devicesOffline.filter(
    (name) => !esphomeIgnored.has(name.toLowerCase())
  );
  if (esphomeOffline.length > 0) {
    addIssue(
      "eco:esphome:offline",
      "warning",
      "homeassistant",
      "esphome",
      `${esphomeOffline.length} ESPHome device(s) offline`,
      esphomeOffline.slice(0, 5).join(", "),
      { metric: `${esphomeOffline.length} offline`, deepLink: links.esphome }
    );
  }
  if (eco.esphome.updatesAvailable > 0) {
    addIssue(
      "eco:esphome:updates",
      "info",
      "homeassistant",
      "esphome",
      `${eco.esphome.updatesAvailable} ESPHome firmware update(s)`,
      `Devices awaiting OTA build/flash`,
      { metric: `${eco.esphome.updatesAvailable} upd`, deepLink: links.esphome }
    );
  }
  if (
    eco.esphome.buildersTotal > 0 &&
    eco.esphome.buildersReady < eco.esphome.buildersTotal
  ) {
    addIssue(
      "eco:esphome:builders",
      "warning",
      "homeassistant",
      "esphome",
      `ESPHome builders degraded (${eco.esphome.buildersReady}/${eco.esphome.buildersTotal})`,
      "Distributed ESPHome compiler workers not all ready",
      {
        metric: `${eco.esphome.buildersReady}/${eco.esphome.buildersTotal}`,
        deepLink: links.esphome,
      }
    );
  }

  // 8. Network & Logs
  const traefik = state.network.traefik;
  const traefikPath = (links.grafanaTraefikPath || "/d/traefik/traefik").replace(/^\/?/, "/");
  const traefikDashUrl = `${links.grafana.replace(/\/+$/, "")}${traefikPath}`;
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
      { metric: `${traefik.error5xxPct.toFixed(2)}%`, deepLink: traefikDashUrl }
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
      { metric: `${traefik.p95Ms.toFixed(0)} ms`, deepLink: traefikDashUrl }
    );
  }

  // Per-router Traefik 5xx / 4xx rules
  for (const r of traefik.routers) {
    const reqs = r.requests ?? 0;
    const routerUrl = `${links.traefik}/dashboard/#/http/routers/${encodeURIComponent(r.router)}`;
    if (
      reqs >= t.traefikRouterMinRequests &&
      checkSustained(
        `net:traefik:router:5xx:${r.router}`,
        r.error5xxPct > t.traefik5xxWarnPct
      )
    ) {
      addIssue(
        `net:traefik:router:5xx:${r.router}`,
        "warning",
        "network",
        `traefik/${r.router}`,
        `Traefik 5xx errors on ${r.router}`,
        `${r.error5xxPct.toFixed(1)}% 5xx across ${reqs} requests in 5m`,
        { metric: `${r.error5xxPct.toFixed(1)}% 5xx`, deepLink: routerUrl }
      );
    }
    if (
      reqs >= 30 &&
      checkSustained(
        `net:traefik:router:4xx:${r.router}`,
        (r.error4xxPct ?? 0) > t.traefik4xxWarnPct
      )
    ) {
      addIssue(
        `net:traefik:router:4xx:${r.router}`,
        "warning",
        "network",
        `traefik/${r.router}`,
        `Traefik 4xx spike on ${r.router}`,
        `${(r.error4xxPct ?? 0).toFixed(1)}% 4xx across ${reqs} requests in 5m`,
        { metric: `${(r.error4xxPct ?? 0).toFixed(0)}% 4xx`, deepLink: routerUrl }
      );
    }
  }

  // CoreDNS
  const coredns = state.network.coredns;
  if (coredns?.online) {
    const coreDnsErrUrl = buildGrafanaExploreUrl(
      links.grafana,
      lokiUid,
      `{job="podlogs", namespace="kube-system", pod="coredns"} ${POD_ERROR_FILTER}`,
      "now-30m"
    );
    const coreDnsAllUrl = buildGrafanaExploreUrl(
      links.grafana,
      lokiUid,
      '{job="podlogs", namespace="kube-system", pod="coredns"}',
      "now-30m"
    );
    const coreDnsErrQuery: IssueLogQuery = {
      type: "pod",
      namespace: "kube-system",
      pod: "coredns",
      filter: "errors",
      minutes: 30,
    };
    const coreDnsAllQuery: IssueLogQuery = {
      type: "pod",
      namespace: "kube-system",
      pod: "coredns",
      minutes: 30,
    };

    if (coredns.panics15m > 0) {
      addIssue(
        "net:coredns:panics",
        "critical",
        "network",
        "coredns",
        `CoreDNS panics detected (${coredns.panics15m})`,
        `CoreDNS recorded ${coredns.panics15m} panic(s) in the last 15m`,
        {
          metric: `${coredns.panics15m} panics`,
          deepLink: coreDnsErrUrl,
          logQuery: coreDnsErrQuery,
        }
      );
    }
    if (coredns.forwardBroken15m > 0 || coredns.healthFailures15m > 0) {
      addIssue(
        "net:coredns:health",
        "warning",
        "network",
        "coredns",
        `CoreDNS upstream/healthcheck failures`,
        `forwardBroken=${coredns.forwardBroken15m}, healthFailures=${coredns.healthFailures15m} in 15m`,
        {
          metric: `${coredns.forwardBroken15m + coredns.healthFailures15m} fails`,
          deepLink: coreDnsErrUrl,
          logQuery: coreDnsErrQuery,
        }
      );
    }
    if (
      checkSustained(
        "net:coredns:servfail",
        coredns.servfailCount5m >= 5 && coredns.servfailPct > t.corednsServfailWarnPct
      )
    ) {
      addIssue(
        "net:coredns:servfail",
        "warning",
        "network",
        "coredns",
        `CoreDNS SERVFAIL spike`,
        `${coredns.servfailCount5m} SERVFAIL responses (${coredns.servfailPct.toFixed(1)}%) in 5m`,
        {
          metric: `${coredns.servfailPct.toFixed(1)}% SERVFAIL`,
          deepLink: coreDnsAllUrl,
          logQuery: coreDnsAllQuery,
        }
      );
    }
    if (
      checkSustained("net:coredns:latency", coredns.p95Ms > t.corednsP95WarnMs)
    ) {
      addIssue(
        "net:coredns:latency",
        "warning",
        "network",
        "coredns",
        `CoreDNS high p95 latency`,
        `DNS lookup p95 at ${coredns.p95Ms.toFixed(0)} ms`,
        {
          metric: `${coredns.p95Ms.toFixed(0)} ms`,
          deepLink: coreDnsAllUrl,
          logQuery: coreDnsAllQuery,
        }
      );
    }
  }

  // UniFi APs & Client Drop
  const unifi = state.network.unifi;
  if (unifi.online && unifi.apsTotal > 0 && unifi.apsOnline < unifi.apsTotal) {
    const downCount = unifi.apsTotal - unifi.apsOnline;
    addIssue(
      "net:unifi:ap",
      "warning",
      "network",
      "unifi",
      `${downCount} UniFi AP(s) offline`,
      `${unifi.apsOnline}/${unifi.apsTotal} access points online`,
      {
        metric: `${unifi.apsOnline}/${unifi.apsTotal}`,
        deepLink: links.unifi,
      }
    );
  }
  if (unifi.online) {
    for (const ap of unifi.aps || []) {
      if (!ap.uplinkUp) {
        addIssue(
          `net:unifi:uplink:${ap.name}`,
          "critical",
          "network",
          `unifi/${ap.name}`,
          `UniFi AP ${ap.name} uplink down`,
          `Access point ${ap.name} reporting wired uplink down`,
          { metric: "Uplink Down", deepLink: links.unifi }
        );
      }
      if (
        ap.maxChannelUtilPct !== null &&
        checkSustained(
          `net:unifi:chanutil:${ap.name}`,
          ap.maxChannelUtilPct >= t.unifiChannelUtilWarnPct
        )
      ) {
        addIssue(
          `net:unifi:chanutil:${ap.name}`,
          "warning",
          "network",
          `unifi/${ap.name}`,
          `WiFi channel congestion on ${ap.name}`,
          `Channel utilization at ${ap.maxChannelUtilPct}% (${ap.worstBand || "radio"})`,
          { metric: `${ap.maxChannelUtilPct}% util`, deepLink: links.unifi }
        );
      }
      if (
        ap.txRetryPct !== null &&
        checkSustained(
          `net:unifi:txretry:${ap.name}`,
          ap.txRetryPct >= t.unifiTxRetryWarnPct
        )
      ) {
        addIssue(
          `net:unifi:txretry:${ap.name}`,
          "warning",
          "network",
          `unifi/${ap.name}`,
          `High WiFi TX retries on ${ap.name}`,
          `TX retry rate at ${ap.txRetryPct.toFixed(1)}%`,
          { metric: `${ap.txRetryPct.toFixed(0)}% retry`, deepLink: links.unifi }
        );
      }
    }

    if (
      unifi.clientDropPct !== undefined &&
      unifi.clientDropPct !== null &&
      unifi.clientDropPct >= t.unifiClientDropWarnPct
    ) {
      addIssue(
        "net:unifi:client-drop",
        "warning",
        "network",
        "unifi",
        `Sudden WiFi client drop (-${unifi.clientDropPct.toFixed(0)}%)`,
        `Associated clients dropped sharply within 15m (now ${unifi.clientsTotal})`,
        { metric: `-${unifi.clientDropPct.toFixed(0)}%`, deepLink: links.unifi }
      );
    }
  }

  // CrowdSec ban surge
  if ((state.network.crowdsec.newBans15m ?? 0) >= t.crowdsecBanSurgeWarn15m) {
    addIssue(
      "net:crowdsec:surge",
      "warning",
      "network",
      "crowdsec",
      `CrowdSec ban surge (${state.network.crowdsec.newBans15m} new in 15m)`,
      `Top scenario: ${state.network.crowdsec.topScenarios[0]?.scenario || "multiple"}`,
      { metric: `+${state.network.crowdsec.newBans15m}/15m` }
    );
  }

  // Synthetic probes & NetAlertX
  for (const probe of state.network.probes || []) {
    if (!probe.ok && probe.consecutiveFailures >= 2) {
      addIssue(
        `probe:down:${probe.id}`,
        CRITICAL_PROBES.has(probe.id) ? "critical" : "warning",
        "network",
        `probe/${probe.id}`,
        `Synthetic probe failed: ${probe.name}`,
        `${probe.target} failing (${probe.detail || "unreachable"})`,
        { metric: `${probe.consecutiveFailures} fails` }
      );
    }
  }

  const nax = state.network.netalertx;
  if (nax?.metricsAvailable) {
    if (nax.downDevices > 0) {
      addIssue(
        "net:netalertx:down",
        "warning",
        "network",
        "netalertx",
        `${nax.downDevices} LAN device(s) marked down`,
        `NetAlertX reports ${nax.downDevices} down (${nax.connectedDevices} online)`,
        { metric: `${nax.downDevices} down` }
      );
    }
    if (nax.newDevices > 0) {
      addIssue(
        "net:netalertx:new",
        "info",
        "network",
        "netalertx",
        `${nax.newDevices} new LAN device(s) discovered`,
        `New device(s) awaiting acknowledgment in NetAlertX`,
        { metric: `${nax.newDevices} new` }
      );
    }
  }

  for (const podErr of state.loki.podErrors) {
    const ns = podErr.namespace || "default";
    const key = `loki:pod:${ns}/${podErr.source}`;
    if (checkSustained(key, podErr.count15m >= t.lokiPodErrorsWarn15m, 0)) {
      const containerClause = podErr.container
        ? `, container="${escapeLogql(podErr.container)}"`
        : "";
      const expr = `{job="podlogs", namespace="${escapeLogql(ns)}", pod="${escapeLogql(podErr.source)}"${containerClause}} ${POD_ERROR_FILTER}`;
      addIssue(
        key,
        "warning",
        "system",
        `loki/${ns}/${podErr.source}`,
        `Error log spike in ${podErr.source}`,
        `${podErr.count15m} error logs in 15m${podErr.sampleLine ? ` — ${podErr.sampleLine.slice(0, 110)}` : ""}`,
        {
          metric: `${podErr.count15m} errs/15m`,
          deepLink: buildGrafanaExploreUrl(links.grafana, lokiUid, expr, "now-30m"),
          logQuery: {
            type: "pod",
            namespace: ns,
            pod: podErr.source,
            container: podErr.container,
            filter: "errors",
            minutes: 30,
          },
        }
      );
    }
  }

  for (const unitErr of state.loki.systemdErrors) {
    const host = unitErr.host || "node";
    const key = `loki:systemd:${host}/${unitErr.source}`;
    if (checkSustained(key, unitErr.count15m >= t.lokiSystemdErrorsWarn15m, 0)) {
      const expr = `{job="systemd-journal", host="${escapeLogql(host)}", unit="${escapeLogql(unitErr.source)}", level=~"emerg|alert|critical|error"}`;
      addIssue(
        key,
        "warning",
        "system",
        `systemd/${host}/${unitErr.source}`,
        `Systemd errors in ${unitErr.source} (${host})`,
        `${unitErr.count15m} error logs in 15m`,
        {
          metric: `${unitErr.count15m} errs/15m`,
          deepLink: buildGrafanaExploreUrl(links.grafana, lokiUid, expr, "now-30m"),
          logQuery: {
            type: "systemd",
            host,
            unit: unitErr.source,
            filter: "errors",
            minutes: 30,
          },
        }
      );
    }
  }

  for (const be of state.loki.backupErrors || []) {
    if (be.count15m > 0) {
      const ns = be.namespace || "default";
      const container = be.container || "backupvolumes";
      const isMariaDb = container === "ha-mariadb-backup";
      const filter = isMariaDb ? "mariadb-backup" : "backup";
      const filterExpr = isMariaDb
        ? MARIADB_BACKUP_ERROR_FILTER
        : BACKUP_ERROR_FILTER;
      const expr = `{job="podlogs", namespace="${escapeLogql(ns)}", pod="${escapeLogql(be.source)}", container="${escapeLogql(container)}"} ${filterExpr}`;
      addIssue(
        `loki:backup:${ns}/${be.source}`,
        "warning",
        "backups",
        `loki/${ns}/${be.source}`,
        `Backup log errors in ${be.source}`,
        `${be.count15m} error log(s) in 60m${be.sampleLine ? ` — ${be.sampleLine.slice(0, 110)}` : ""}`,
        {
          metric: `${be.count15m} errs`,
          deepLink: buildGrafanaExploreUrl(links.grafana, lokiUid, expr, "now-1h"),
          logQuery: {
            type: "pod",
            namespace: ns,
            pod: be.source,
            container,
            filter,
            minutes: 60,
          },
        }
      );
    }
  }

  for (const de of state.loki.ddnsErrors || []) {
    if (de.count15m > 0) {
      const ns = de.namespace || "website";
      const expr = `{job="podlogs", namespace="${escapeLogql(ns)}", pod="${escapeLogql(de.source)}"} ${DDNS_ERROR_FILTER}`;
      addIssue(
        `loki:ddns:${ns}/${de.source}`,
        "warning",
        "network",
        `loki/${ns}/${de.source}`,
        `Website DDNS log errors in ${de.source}`,
        `${de.count15m} error log(s) in 60m${de.sampleLine ? ` — ${de.sampleLine.slice(0, 110)}` : ""}`,
        {
          metric: `${de.count15m} errs`,
          deepLink: buildGrafanaExploreUrl(links.grafana, lokiUid, expr, "now-1h"),
          logQuery: {
            type: "pod",
            namespace: ns,
            pod: de.source,
            filter: "ddns",
            minutes: 60,
          },
        }
      );
    }
  }

  hysteresis.prune(seenHysteresisKeys);

  // 9. Root-Cause Grouping (Anti-Storm)
  const downNodes = new Set(
    state.nodes.filter((n) => !n.ready).map((n) => n.name)
  );
  const podNodeMap = new Map(
    state.pods.map((p) => [`${p.namespace}/${p.name}`, p.nodeName])
  );
  const volNodeMap = new Map(
    state.longhornVolumes.map((v) => [v.name, v.nodeId || ""])
  );
  const driveHostMap = new Map(
    state.scrutinyDrives.map((d) => [d.wwn, d.hostId])
  );

  const parentByNode = new Map<string, Issue>();
  for (const issue of rawIssues) {
    if (issue.id.startsWith("node:notready:")) {
      parentByNode.set(issue.id.slice("node:notready:".length), issue);
    }
  }
  const haParent = !ha.connected
    ? rawIssues.find((i) => i.id === "ha:disconnected")
    : undefined;

  const resolveAffectedNode = (issue: Issue): string | undefined => {
    if (issue.id.startsWith("node:") && !issue.id.startsWith("node:notready:")) {
      return issue.source.startsWith("node/")
        ? issue.source.slice("node/".length)
        : issue.id.split(":")[2];
    }
    if (issue.id.startsWith("pod:") && issue.source.startsWith("pod/")) {
      return podNodeMap.get(issue.source.slice("pod/".length));
    }
    if (issue.id.startsWith("volsync:sidecar:")) {
      return podNodeMap.get(issue.id.slice("volsync:sidecar:".length));
    }
    if (issue.id.startsWith("k8s:event:")) {
      const rest = issue.id.slice("k8s:event:".length);
      const podRef = rest.slice(0, rest.lastIndexOf(":"));
      return podNodeMap.get(podRef);
    }
    if (
      issue.id.startsWith("longhorn:faulted:") ||
      issue.id.startsWith("longhorn:degraded:") ||
      issue.id.startsWith("longhorn:full:")
    ) {
      return volNodeMap.get(issue.id.split(":")[2]);
    }
    if (issue.id.startsWith("longhorn:disk:")) {
      return issue.id.split(":")[2];
    }
    if (issue.id.startsWith("scrutiny:")) {
      return driveHostMap.get(issue.id.split(":")[2]);
    }
    if (issue.id.startsWith("storage:zfs:errors:")) {
      return issue.id.split(":")[3];
    }
    if (issue.id.startsWith("storage:zfs:")) {
      return issue.id.split(":")[2];
    }
    if (issue.id.startsWith("loki:pod:") || issue.id.startsWith("loki:backup:")) {
      const ref = issue.id.split(":").slice(2).join(":");
      return podNodeMap.get(ref);
    }
    if (issue.id.startsWith("loki:systemd:")) {
      return issue.id.split(":")[2].split("/")[0];
    }
    return undefined;
  };

  const toChild = (issue: Issue): GroupedIssueChild => ({
    id: issue.id,
    title: issue.title,
    source: issue.source,
    severity: issue.severity,
    detail: issue.detail,
  });

  const groupedIssues: Issue[] = [];
  for (const issue of rawIssues) {
    if (
      issue.id === "k8s:control-plane:quorum" ||
      issue.id.startsWith("node:notready:") ||
      issue.id === "ha:disconnected"
    ) {
      groupedIssues.push(issue);
      continue;
    }

    const nodeName = resolveAffectedNode(issue);
    if (nodeName && downNodes.has(nodeName)) {
      const parent = parentByNode.get(nodeName);
      if (parent) {
        parent.groupedChildren = parent.groupedChildren || [];
        parent.groupedChildren.push(toChild(issue));
        continue;
      }
    }

    if (
      haParent &&
      (issue.id.startsWith("ha:integration:") ||
        issue.id === "ha:unavailable-entities" ||
        issue.id.startsWith("ha:stale-sensor:"))
    ) {
      haParent.groupedChildren = haParent.groupedChildren || [];
      haParent.groupedChildren.push(toChild(issue));
      continue;
    }

    groupedIssues.push(issue);
  }

  for (const issue of groupedIssues) {
    if (issue.groupedChildren && issue.groupedChildren.length > 0) {
      issue.suppressedCount = issue.groupedChildren.length;
      issue.detail = `${issue.detail} (+${issue.suppressedCount} related alert${issue.suppressedCount === 1 ? "" : "s"} grouped)`;
    }
  }

  // Merge SQLite snoozes & acknowledgements
  const snoozes = new Map(db.getActiveSnoozes(nowIso).map((s) => [s.issueId, s]));
  const acks = db.getAcknowledgements();

  const activeIssues: Issue[] = [];
  const snoozedIssues: Issue[] = [];

  for (const issue of groupedIssues) {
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
