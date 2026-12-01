import * as k8s from "@kubernetes/client-node";
import type {
  ArgoAppSummary,
  BackupSummary,
  CertSummary,
  CronJobSummary,
  K8sEventItem,
  LonghornNodeDiskSummary,
  LonghornVolumeSummary,
  NodeConditionSummary,
  NodeSummary,
  PodContainerSummary,
  PodSummary,
  PvcSummary,
  WorkloadSummary,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

export function parseCpuToMillicores(raw: string | undefined): number {
  if (!raw) return 0;
  const s = raw.trim();
  if (s.endsWith("n")) return Number(s.slice(0, -1)) / 1_000_000;
  if (s.endsWith("u")) return Number(s.slice(0, -1)) / 1_000;
  if (s.endsWith("m")) return Number(s.slice(0, -1));
  const cores = Number(s);
  return Number.isFinite(cores) ? cores * 1000 : 0;
}

export function parseMemoryToMiB(raw: string | undefined): number {
  if (!raw) return 0;
  const s = raw.trim();
  const units: Array<[string, number]> = [
    ["Ki", 1 / 1024],
    ["Mi", 1],
    ["Gi", 1024],
    ["Ti", 1024 * 1024],
    ["K", 1000 / (1024 * 1024)],
    ["M", 1_000_000 / (1024 * 1024)],
    ["G", 1_000_000_000 / (1024 * 1024)],
    ["T", 1_000_000_000_000 / (1024 * 1024)],
  ];
  for (const [suffix, mult] of units) {
    if (s.endsWith(suffix)) {
      const val = Number(s.slice(0, -suffix.length));
      return Number.isFinite(val) ? val * mult : 0;
    }
  }
  const bytes = Number(s);
  return Number.isFinite(bytes) ? bytes / (1024 * 1024) : 0;
}

export interface PodLimitUsageSummary {
  cpuLimitMillicores: number | null;
  memLimitMiB: number | null;
  cpuLimitedUsageMillicores: number | null;
  memLimitedUsageMiB: number | null;
  cpuLimitPct: number | null;
  memLimitPct: number | null;
}

export function computePodLimitUsage(
  specContainers: k8s.V1Container[],
  usageByContainer?: Map<string, { cpuMillicores: number; memMiB: number }>
): PodLimitUsageSummary {
  let cpuLimit: number | null = null;
  let cpuUsed: number | null = null;
  let cpuPct: number | null = null;

  let memLimit: number | null = null;
  let memUsed: number | null = null;
  let memPct: number | null = null;

  for (const c of specContainers) {
    const cu = usageByContainer?.get(c.name);
    if (c.resources?.limits?.cpu) {
      const limit = parseCpuToMillicores(c.resources.limits.cpu);
      if (limit > 0) {
        const used = cu?.cpuMillicores ?? 0;
        const pct = Number(((used / limit) * 100).toFixed(1));
        if (cpuPct === null || pct > cpuPct) {
          cpuLimit = Math.round(limit);
          cpuUsed = Math.round(used);
          cpuPct = pct;
        }
      }
    }
    if (c.resources?.limits?.memory) {
      const limit = parseMemoryToMiB(c.resources.limits.memory);
      if (limit > 0) {
        const used = cu?.memMiB ?? 0;
        const pct = Number(((used / limit) * 100).toFixed(1));
        if (memPct === null || pct > memPct) {
          memLimit = Math.round(limit);
          memUsed = Math.round(used);
          memPct = pct;
        }
      }
    }
  }

  return {
    cpuLimitMillicores: cpuLimit,
    memLimitMiB: memLimit,
    cpuLimitedUsageMillicores: cpuUsed,
    memLimitedUsageMiB: memUsed,
    cpuLimitPct: cpuPct,
    memLimitPct: memPct,
  };
}

function getContainerStateInfo(status?: k8s.V1ContainerStatus): {
  state: string;
  reason?: string;
} {
  if (!status?.state) return { state: "unknown" };
  if (status.state.running) return { state: "running" };
  if (status.state.waiting) {
    return { state: "waiting", reason: status.state.waiting.reason || "Waiting" };
  }
  if (status.state.terminated) {
    return {
      state: "terminated",
      reason: status.state.terminated.reason || "Terminated",
    };
  }
  return { state: "unknown" };
}

function toIso(val: Date | string | undefined): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(val);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export function classifyVolsyncSidecarStatus(
  volsyncInit: k8s.V1ContainerStatus,
  nowMs: number,
  recentWindowMs = 60 * 60 * 1000
): "healthy" | "restarting" | "error" {
  if (!volsyncInit.state?.running) return "error";
  const restarts = volsyncInit.restartCount || 0;
  if (restarts < 2) return "healthy";
  const lastRestartIso =
    toIso(volsyncInit.lastState?.terminated?.finishedAt) ||
    toIso(volsyncInit.state.running.startedAt);
  const lastRestartMs = lastRestartIso ? Date.parse(lastRestartIso) : NaN;
  if (Number.isFinite(lastRestartMs) && nowMs - lastRestartMs <= recentWindowMs) {
    return "restarting";
  }
  return "healthy";
}

export class KubernetesCollector {
  readonly kc: k8s.KubeConfig;
  readonly coreApi: k8s.CoreV1Api;
  readonly appsApi: k8s.AppsV1Api;
  readonly batchApi: k8s.BatchV1Api;
  readonly customApi: k8s.CustomObjectsApi;
  readonly metricsApi: k8s.Metrics;
  private readonly store: DashboardStore;
  private readonly getConfig?: () => AppConfig;
  private readonly watchControllers = new Map<string, AbortController>();
  private readonly restartHistory = new Map<
    string,
    Array<{ ts: number; restarts: number }>
  >();
  private syncTimer: NodeJS.Timeout | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private syncInFlight = false;
  private syncPending = false;
  private stopped = false;

  constructor(store: DashboardStore, getConfig?: () => AppConfig) {
    this.store = store;
    this.getConfig = getConfig;
    this.kc = new k8s.KubeConfig();
    this.kc.loadFromDefault();
    this.coreApi = this.kc.makeApiClient(k8s.CoreV1Api);
    this.appsApi = this.kc.makeApiClient(k8s.AppsV1Api);
    this.batchApi = this.kc.makeApiClient(k8s.BatchV1Api);
    this.customApi = this.kc.makeApiClient(k8s.CustomObjectsApi);
    this.metricsApi = new k8s.Metrics(this.kc);
    this.store.registerCollector("kubernetes", "kubernetes");
  }

  start(): void {
    void this.syncAll();
    this.syncTimer = setInterval(() => {
      void this.syncAll();
    }, 15_000);
    this.syncTimer.unref?.();

    this.startWatch("/api/v1/nodes");
    this.startWatch("/api/v1/pods");
    this.startWatch("/apis/apps/v1/deployments");
    this.startWatch("/apis/apps/v1/statefulsets");
    this.startWatch("/api/v1/events");
  }

  stop(): void {
    this.stopped = true;
    if (this.syncTimer) clearInterval(this.syncTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    for (const ctrl of this.watchControllers.values()) {
      ctrl.abort();
    }
    this.watchControllers.clear();
  }

  private scheduleSync(): void {
    if (this.stopped || this.debounceTimer) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.syncAll();
    }, 800);
    this.debounceTimer.unref?.();
  }

  private startWatch(path: string): void {
    const watch = new k8s.Watch(this.kc);
    const run = async () => {
      if (this.stopped) return;
      this.watchControllers.get(path)?.abort();
      this.watchControllers.delete(path);
      try {
        const ctrl = await watch.watch(
          path,
          {},
          () => {
            this.scheduleSync();
          },
          () => {
            if (this.watchControllers.get(path) === ctrl) {
              this.watchControllers.delete(path);
            }
            if (!this.stopped) {
              setTimeout(() => void run(), 5000).unref?.();
            }
          }
        );
        if (this.stopped) {
          ctrl.abort();
          return;
        }
        this.watchControllers.set(path, ctrl);
      } catch {
        if (!this.stopped) {
          setTimeout(() => void run(), 10_000).unref?.();
        }
      }
    };
    void run();
  }

  async syncAll(): Promise<void> {
    if (this.syncInFlight) {
      this.syncPending = true;
      return;
    }
    this.syncInFlight = true;
    const start = Date.now();
    try {
      const [
        nodeList,
        podList,
        depList,
        stsList,
        dsList,
        cjList,
        jobList,
        pvcList,
        eventList,
        nodeMetricsRes,
        podMetricsRes,
        argoApps,
        certs,
        longhornData,
      ] = await Promise.all([
        this.coreApi.listNode(),
        this.coreApi.listPodForAllNamespaces(),
        this.appsApi.listDeploymentForAllNamespaces(),
        this.appsApi.listStatefulSetForAllNamespaces(),
        this.appsApi.listDaemonSetForAllNamespaces(),
        this.batchApi.listCronJobForAllNamespaces(),
        this.batchApi.listJobForAllNamespaces(),
        this.coreApi
          .listPersistentVolumeClaimForAllNamespaces()
          .catch(() => ({ items: [] })),
        this.coreApi.listEventForAllNamespaces({ fieldSelector: "type=Warning" }),
        this.metricsApi.getNodeMetrics().catch(() => null),
        this.metricsApi.getPodMetrics().catch(() => null),
        this.fetchArgoApps(),
        this.fetchCertificates(),
        this.fetchLonghornData(),
      ]);

      const nodeUsageMap = new Map<string, { cpuMillicores: number; memMiB: number }>();
      for (const nm of nodeMetricsRes?.items || []) {
        nodeUsageMap.set(nm.metadata.name, {
          cpuMillicores: parseCpuToMillicores(nm.usage?.cpu),
          memMiB: parseMemoryToMiB(nm.usage?.memory),
        });
      }

      const podUsageMap = new Map<
        string,
        {
          cpuMillicores: number;
          memMiB: number;
          byContainer: Map<string, { cpuMillicores: number; memMiB: number }>;
        }
      >();
      for (const pm of podMetricsRes?.items || []) {
        let cpu = 0;
        let mem = 0;
        const byContainer = new Map<string, { cpuMillicores: number; memMiB: number }>();
        for (const c of pm.containers || []) {
          const cCpu = parseCpuToMillicores(c.usage?.cpu);
          const cMem = parseMemoryToMiB(c.usage?.memory);
          cpu += cCpu;
          mem += cMem;
          if (c.name) {
            byContainer.set(c.name, { cpuMillicores: cCpu, memMiB: cMem });
          }
        }
        podUsageMap.set(`${pm.metadata.namespace}/${pm.metadata.name}`, {
          cpuMillicores: Math.round(cpu),
          memMiB: Math.round(mem),
          byContainer,
        });
      }

      const podCountByNode = new Map<string, number>();
      const pvcMounts = new Map<string, string>();
      const volsyncBackups: BackupSummary[] = [];
      const nowMs = Date.now();
      const seenPods = new Set<string>();

      const pods: PodSummary[] = (podList.items || []).map((pod) => {
        const ns = pod.metadata?.namespace || "default";
        const name = pod.metadata?.name || "unknown";
        const podKey = `${ns}/${name}`;
        seenPods.add(podKey);
        for (const v of pod.spec?.volumes || []) {
          if (v.name && v.persistentVolumeClaim?.claimName) {
            pvcMounts.set(
              `${ns}/${name}/${v.name}`,
              `${ns}/${v.persistentVolumeClaim.claimName}`
            );
          }
        }
        const nodeName = pod.spec?.nodeName || "";
        if (nodeName && pod.status?.phase === "Running") {
          podCountByNode.set(nodeName, (podCountByNode.get(nodeName) || 0) + 1);
        }

        const statuses = pod.status?.containerStatuses || [];
        const containers: PodContainerSummary[] = statuses.map((cs) => {
          const st = getContainerStateInfo(cs);
          const count = cs.restartCount || 0;
          const lastRestartAt =
            toIso(cs.lastState?.terminated?.finishedAt) ||
            (count > 0 ? toIso(cs.state?.running?.startedAt) : null);
          return {
            name: cs.name,
            ready: Boolean(cs.ready),
            restarts: count,
            state: st.state,
            reason: st.reason,
            lastTerminationReason: cs.lastState?.terminated?.reason,
            lastRestartAt,
          };
        });

        const usage = podUsageMap.get(`${ns}/${name}`) || {
          cpuMillicores: 0,
          memMiB: 0,
          byContainer: new Map<string, { cpuMillicores: number; memMiB: number }>(),
        };
        const limitUsage = computePodLimitUsage(
          [...(pod.spec?.containers || []), ...(pod.spec?.initContainers || [])],
          usage.byContainer
        );

        // Check Kyverno-injected VolSync sidecar in initContainerStatuses
        let volsyncStatus: PodSummary["volsyncStatus"];
        const volsyncAnnotation =
          this.getConfig?.().volsyncAnnotation ||
          process.env.VOLSYNC_ANNOTATION ||
          "volsync.io/sync";
        const hasVolsyncAnnotation =
          pod.metadata?.annotations?.[volsyncAnnotation] === "true";
        const volsyncInit = (pod.status?.initContainerStatuses || []).find(
          (ic) => ic.name === "backupvolumes"
        );
        if (volsyncInit) {
          volsyncStatus = classifyVolsyncSidecarStatus(volsyncInit, nowMs);
          volsyncBackups.push({
            name: `${ns}/${name}`,
            kind: "volsync-sidecar",
            namespace: ns,
            target: pod.metadata?.labels?.app || name,
            status:
              volsyncStatus === "healthy"
                ? "healthy"
                : volsyncStatus === "restarting"
                  ? "warning"
                  : "failed",
            lastRunAt: volsyncInit.state?.running?.startedAt
              ? new Date(volsyncInit.state.running.startedAt).toISOString()
              : null,
            detail: `Sidecar restarts: ${volsyncInit.restartCount || 0}`,
          });
        } else if (hasVolsyncAnnotation && pod.status?.phase === "Running") {
          volsyncStatus = "missing";
        }

        const waitingReason =
          containers.find((c) => c.reason)?.reason || pod.status?.reason;
        const restarts = containers.reduce((acc, c) => acc + c.restarts, 0);
        const lastRestartAt = containers.reduce<string | null>((latest, c) => {
          if (!c.lastRestartAt) return latest;
          if (!latest || c.lastRestartAt > latest) return c.lastRestartAt;
          return latest;
        }, null);

        const cutoffMs = nowMs - 60 * 60 * 1000;
        const hist = (this.restartHistory.get(podKey) || []).filter(
          (entry) => entry.ts >= cutoffMs
        );
        hist.push({ ts: nowMs, restarts });
        this.restartHistory.set(podKey, hist);
        const recentRestarts1h = Math.max(0, restarts - hist[0].restarts);

        return {
          namespace: ns,
          name,
          nodeName,
          phase: pod.status?.phase || "Unknown",
          readyContainers: containers.filter((c) => c.ready).length,
          totalContainers: containers.length || pod.spec?.containers?.length || 0,
          restarts,
          recentRestarts1h,
          lastRestartAt,
          reason: waitingReason,
          startedAt: pod.status?.startTime
            ? new Date(pod.status.startTime).toISOString()
            : null,
          cpuMillicores: usage.cpuMillicores,
          memMiB: usage.memMiB,
          cpuLimitMillicores: limitUsage.cpuLimitMillicores,
          memLimitMiB: limitUsage.memLimitMiB,
          cpuLimitedUsageMillicores: limitUsage.cpuLimitedUsageMillicores,
          memLimitedUsageMiB: limitUsage.memLimitedUsageMiB,
          cpuLimitPct: limitUsage.cpuLimitPct,
          memLimitPct: limitUsage.memLimitPct,
          volsyncStatus,
          containers,
        };
      });

      for (const key of this.restartHistory.keys()) {
        if (!seenPods.has(key)) this.restartHistory.delete(key);
      }

      const nodes: NodeSummary[] = (nodeList.items || []).map((node) => {
        const name = node.metadata?.name || "unknown";
        const labels = node.metadata?.labels || {};
        const roles: string[] = [];
        for (const key of Object.keys(labels)) {
          if (key.startsWith("node-role.kubernetes.io/")) {
            roles.push(key.slice("node-role.kubernetes.io/".length) || "node");
          }
        }
        if (roles.length === 0) roles.push("worker");

        const isRemote = (node.spec?.taints || []).some(
          (t) => t.key === "site" && t.value === "remote"
        );
        const ip =
          node.status?.addresses?.find((a) => a.type === "InternalIP")?.address ||
          "";
        const conditions: NodeConditionSummary[] = (node.status?.conditions || []).map(
          (c) => ({
            type: c.type,
            status: c.status,
            reason: c.reason,
            message: c.message,
          })
        );
        const readyCond = conditions.find((c) => c.type === "Ready");
        const cpuCores = Math.max(
          1,
          Math.round(parseCpuToMillicores(node.status?.capacity?.cpu) / 1000)
        );
        const allocCpu = parseCpuToMillicores(node.status?.allocatable?.cpu);
        const allocMemGiB =
          parseMemoryToMiB(node.status?.allocatable?.memory) / 1024;
        const usage = nodeUsageMap.get(name);
        const cpuPct =
          usage && allocCpu > 0
            ? Math.min(100, (usage.cpuMillicores / allocCpu) * 100)
            : 0;
        const memUsedGiB = usage ? usage.memMiB / 1024 : 0;
        const memPct =
          usage && allocMemGiB > 0
            ? Math.min(100, (memUsedGiB / allocMemGiB) * 100)
            : 0;

        return {
          name,
          roles,
          isRemote,
          ip,
          ready: readyCond?.status === "True",
          unschedulable: Boolean(node.spec?.unschedulable),
          conditions,
          podCount: podCountByNode.get(name) || 0,
          cpuCores,
          cpuPct: Number(cpuPct.toFixed(1)),
          memPct: Number(memPct.toFixed(1)),
          memUsedGiB: Number(memUsedGiB.toFixed(2)),
          memTotalGiB: Number(allocMemGiB.toFixed(2)),
          swapPct: 0,
          diskPct: 0,
          diskUsedGiB: 0,
          diskTotalGiB: 0,
          tempC: null,
          load1: 0,
          load5: 0,
          netRxMbps: 0,
          netTxMbps: 0,
          uptimeSec: null,
          kubeletVersion: node.status?.nodeInfo?.kubeletVersion,
          history: [],
        };
      });

      const workloads: WorkloadSummary[] = [
        ...(depList.items || []).map((d) => {
          const desired = d.spec?.replicas ?? 0;
          const ready = d.status?.readyReplicas ?? 0;
          return {
            kind: "Deployment" as const,
            namespace: d.metadata?.namespace || "default",
            name: d.metadata?.name || "unknown",
            desired,
            ready,
            available: d.status?.availableReplicas ?? 0,
            updated: d.status?.updatedReplicas ?? 0,
            healthy: desired === 0 || ready >= desired,
          };
        }),
        ...(stsList.items || []).map((s) => {
          const desired = s.spec?.replicas ?? 0;
          const ready = s.status?.readyReplicas ?? 0;
          return {
            kind: "StatefulSet" as const,
            namespace: s.metadata?.namespace || "default",
            name: s.metadata?.name || "unknown",
            desired,
            ready,
            available: s.status?.availableReplicas ?? ready,
            updated: s.status?.updatedReplicas ?? 0,
            healthy: desired === 0 || ready >= desired,
          };
        }),
        ...(dsList.items || []).map((ds) => {
          const desired = ds.status?.desiredNumberScheduled ?? 0;
          const ready = ds.status?.numberReady ?? 0;
          return {
            kind: "DaemonSet" as const,
            namespace: ds.metadata?.namespace || "default",
            name: ds.metadata?.name || "unknown",
            desired,
            ready,
            available: ds.status?.numberAvailable ?? ready,
            updated: ds.status?.updatedNumberScheduled ?? 0,
            healthy: desired === 0 || ready >= desired,
          };
        }),
      ];

      // Map Jobs by owner CronJob UID
      const jobsByCronUid = new Map<string, k8s.V1Job[]>();
      for (const job of jobList.items || []) {
        for (const owner of job.metadata?.ownerReferences || []) {
          if (owner.kind === "CronJob" && owner.uid) {
            const arr = jobsByCronUid.get(owner.uid) || [];
            arr.push(job);
            jobsByCronUid.set(owner.uid, arr);
          }
        }
      }

      const cronJobs: CronJobSummary[] = (cjList.items || []).map((cj) => {
        const uid = cj.metadata?.uid || "";
        const jobs = (jobsByCronUid.get(uid) || []).sort((a, b) => {
          const at = a.metadata?.creationTimestamp
            ? new Date(a.metadata.creationTimestamp).getTime()
            : 0;
          const bt = b.metadata?.creationTimestamp
            ? new Date(b.metadata.creationTimestamp).getTime()
            : 0;
          return bt - at;
        });

        let lastRunStatus: CronJobSummary["lastRunStatus"] = "unknown";
        const latestJob = jobs[0];
        if ((cj.status?.active?.length || 0) > 0 || (latestJob?.status?.active || 0) > 0) {
          lastRunStatus = "running";
        } else if (latestJob) {
          if ((latestJob.status?.succeeded || 0) > 0) lastRunStatus = "succeeded";
          else if ((latestJob.status?.failed || 0) > 0) lastRunStatus = "failed";
        } else if (cj.status?.lastSuccessfulTime) {
          lastRunStatus = "succeeded";
        }

        return {
          namespace: cj.metadata?.namespace || "default",
          name: cj.metadata?.name || "unknown",
          schedule: cj.spec?.schedule || "",
          suspend: Boolean(cj.spec?.suspend),
          active: cj.status?.active?.length || 0,
          lastScheduleAt: cj.status?.lastScheduleTime
            ? new Date(cj.status.lastScheduleTime).toISOString()
            : null,
          lastSuccessfulAt: cj.status?.lastSuccessfulTime
            ? new Date(cj.status.lastSuccessfulTime).toISOString()
            : null,
          lastRunStatus,
        };
      });

      const events: K8sEventItem[] = (eventList.items || [])
        .map((ev) => {
          const ts =
            ev.lastTimestamp ||
            ev.eventTime ||
            ev.metadata?.creationTimestamp ||
            new Date();
          return {
            id: ev.metadata?.uid || `${ev.metadata?.namespace}/${ev.metadata?.name}`,
            namespace: ev.metadata?.namespace || "default",
            involvedKind: ev.involvedObject?.kind || "Object",
            involvedName: ev.involvedObject?.name || "unknown",
            type: (ev.type === "Warning" ? "Warning" : "Normal") as "Warning" | "Normal",
            reason: ev.reason || "Event",
            message: ev.message || "",
            count: ev.count || 1,
            lastSeen: new Date(ts).toISOString(),
          };
        })
        .sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))
        .slice(0, 60);

      const pvcs: PvcSummary[] = (pvcList.items || []).map((pvc) => ({
        namespace: pvc.metadata?.namespace || "default",
        name: pvc.metadata?.name || "unknown",
        phase: pvc.status?.phase || "Unknown",
        storageClass: pvc.spec?.storageClassName,
        capacity:
          pvc.status?.capacity?.storage ||
          pvc.spec?.resources?.requests?.storage,
        createdAt: toIso(pvc.metadata?.creationTimestamp),
      }));

      this.store.setKubernetesState({
        nodes,
        pods,
        workloads,
        cronJobs,
        events,
        argoApps,
        certs,
        pvcs,
        pvcMounts,
        longhornVolumes: longhornData.volumes,
        longhornNodeDisks: longhornData.nodeDisks,
        ...(longhornData.totalBytes > 0
          ? {
              longhornCapacityPct: Number(
                ((longhornData.usedBytes / longhornData.totalBytes) * 100).toFixed(1)
              ),
              longhornUsedBytes: longhornData.usedBytes,
              longhornTotalBytes: longhornData.totalBytes,
            }
          : {}),
        volsyncBackups,
      });

      this.store.recordCollectorResult(
        "kubernetes",
        "kubernetes",
        true,
        Date.now() - start
      );
    } catch (err) {
      this.store.recordCollectorResult(
        "kubernetes",
        "kubernetes",
        false,
        Date.now() - start,
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this.syncInFlight = false;
      if (this.syncPending) {
        this.syncPending = false;
        this.scheduleSync();
      }
    }
  }

  private async fetchArgoApps(): Promise<ArgoAppSummary[]> {
    try {
      const res = (await this.customApi.listNamespacedCustomObject({
        group: "argoproj.io",
        version: "v1alpha1",
        namespace: "argocd",
        plural: "applications",
      })) as { items?: any[] };

      return (res?.items || []).map((item) => {
        const syncStatus = item.status?.sync?.status || "Unknown";
        const healthStatus = item.status?.health?.status || "Unknown";
        const condMsg = item.status?.conditions?.[0]?.message;
        return {
          name: item.metadata?.name || "unknown",
          namespace: item.metadata?.namespace || "argocd",
          syncStatus,
          healthStatus,
          outOfSyncSince:
            syncStatus === "OutOfSync"
              ? item.status?.operationState?.finishedAt || null
              : null,
          revision: item.status?.sync?.revision?.slice(0, 8),
          message: condMsg || item.status?.health?.message,
        };
      });
    } catch {
      return [];
    }
  }

  private async fetchCertificates(): Promise<CertSummary[]> {
    try {
      const res = (await this.customApi.listCustomObjectForAllNamespaces({
        group: "cert-manager.io",
        version: "v1",
        plural: "certificates",
      })) as { items?: any[] };

      const now = Date.now();
      return (res?.items || []).map((item) => {
        const readyCond = (item.status?.conditions || []).find(
          (c: any) => c.type === "Ready"
        );
        const notAfter = item.status?.notAfter || null;
        const daysRemaining = notAfter
          ? Math.floor((Date.parse(notAfter) - now) / (1000 * 60 * 60 * 24))
          : null;
        return {
          namespace: item.metadata?.namespace || "default",
          name: item.metadata?.name || "unknown",
          ready: readyCond?.status === "True",
          notAfter,
          daysRemaining:
            daysRemaining !== null && Number.isFinite(daysRemaining)
              ? daysRemaining
              : null,
          dnsNames: item.spec?.dnsNames || [],
        };
      });
    } catch {
      return [];
    }
  }

  private async fetchLonghornData(): Promise<{
    volumes: LonghornVolumeSummary[];
    nodeDisks: LonghornNodeDiskSummary[];
    usedBytes: number;
    totalBytes: number;
  }> {
    try {
      const [volsRes, nodesRes, replicasRes] = await Promise.all([
        this.customApi.listNamespacedCustomObject({
          group: "longhorn.io",
          version: "v1beta2",
          namespace: "longhorn-system",
          plural: "volumes",
        }) as Promise<{ items?: any[] }>,
        this.customApi
          .listNamespacedCustomObject({
            group: "longhorn.io",
            version: "v1beta2",
            namespace: "longhorn-system",
            plural: "nodes",
          })
          .catch(() => ({ items: [] })) as Promise<{ items?: any[] }>,
        this.customApi
          .listNamespacedCustomObject({
            group: "longhorn.io",
            version: "v1beta2",
            namespace: "longhorn-system",
            plural: "replicas",
          })
          .catch(() => ({ items: [] })) as Promise<{ items?: any[] }>,
      ]);

      const replicaCounts = new Map<string, { healthy: number; total: number }>();
      for (const rep of replicasRes?.items || []) {
        const vol = rep.spec?.volumeName || rep.metadata?.labels?.longhornvolume;
        if (!vol) continue;
        const cur = replicaCounts.get(vol) || { healthy: 0, total: 0 };
        cur.total += 1;
        if (rep.status?.currentState === "running" && !rep.spec?.failedAt) {
          cur.healthy += 1;
        }
        replicaCounts.set(vol, cur);
      }

      const volumes: LonghornVolumeSummary[] = (volsRes?.items || []).map((v) => {
        const name = v.metadata?.name || "unknown";
        const rc = replicaCounts.get(name);
        const desiredReplicas = Number(v.spec?.numberOfReplicas || 0);
        return {
          name,
          namespace: v.metadata?.namespace || "longhorn-system",
          pvcName: v.status?.kubernetesStatus?.pvcName,
          pvcNamespace: v.status?.kubernetesStatus?.namespace,
          state: v.status?.state || "unknown",
          robustness: v.status?.robustness || "unknown",
          sizeBytes: Number(v.spec?.size || 0),
          actualSizeBytes: Number(v.status?.actualSize || 0),
          replicasHealthy: rc ? rc.healthy : desiredReplicas,
          replicasTotal: rc ? Math.max(rc.total, desiredReplicas) : desiredReplicas,
          nodeId: v.status?.currentNodeID || undefined,
        };
      });

      const nodeDisks: LonghornNodeDiskSummary[] = [];
      let usedBytes = 0;
      let totalBytes = 0;
      for (const ln of nodesRes?.items || []) {
        const nodeName = ln.metadata?.name || "unknown";
        const disks = ln.status?.diskStatus || {};
        for (const [diskKey, d] of Object.entries(disks) as Array<[string, any]>) {
          const max = Number(d?.storageMaximum || 0);
          const avail = Number(d?.storageAvailable || 0);
          const scheduled = Number(d?.storageScheduled || 0);
          const conditions = (d?.conditions || []) as Array<{
            type?: string;
            status?: string;
          }>;
          const readyCond = conditions.find((c) => c.type === "Ready");
          const schedCond = conditions.find((c) => c.type === "Schedulable");
          if (max > 0) {
            totalBytes += max;
            usedBytes += Math.max(0, max - avail);
          }
          nodeDisks.push({
            node: nodeName,
            diskName: d?.diskName || diskKey,
            diskPath: d?.diskPath || ln.spec?.disks?.[diskKey]?.path || "",
            ready: readyCond ? readyCond.status === "True" : true,
            schedulable: schedCond ? schedCond.status === "True" : true,
            availableBytes: avail,
            maximumBytes: max,
            scheduledBytes: scheduled,
            availablePct:
              max > 0 ? Number(((avail / max) * 100).toFixed(1)) : 100,
          });
        }
      }

      return { volumes, nodeDisks, usedBytes, totalBytes };
    } catch {
      return { volumes: [], nodeDisks: [], usedBytes: 0, totalBytes: 0 };
    }
  }
}
