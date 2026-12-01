import { EventEmitter } from "node:events";
import type {
  ArgoAppSummary,
  BackupSummary,
  CertSummary,
  CollectorHealth,
  DashboardSnapshot,
  Domain,
  HaEcosystemState,
  HomeAssistantState,
  K8sEventItem,
  LiveEventItem,
  LokiErrorSummary,
  LonghornNodeDiskSummary,
  LonghornVolumeSummary,
  NetworkState,
  NodeSparkPoint,
  NodeSummary,
  PodSummary,
  PvcSummary,
  ScrutinyDriveSummary,
  UpsSummary,
  WorkloadSummary,
  CronJobSummary,
  ZfsPoolSummary,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "./config.js";
import type { DashboardDatabase } from "./db/database.js";
import { NtfyDispatcher } from "./engine/ntfy.js";
import {
  compileIgnoreMatchers,
  evaluateRules,
  HysteresisTracker,
  isEntityIgnored,
  type HaIgnoreMatcher,
} from "./engine/rules.js";

const MAX_SPARK_POINTS = 120; // ~30 min at 15s cadence

function createEmptyHaState(): HomeAssistantState {
  return {
    connected: false,
    version: null,
    totalEntities: 0,
    onlineEntities: 0,
    unavailableEntities: [],
    staleSensors: [],
    integrations: [],
    failedIntegrations: [],
    repairs: [],
    systemLogs: [],
    lowBatteries: [],
    energy: {
      solarW: null,
      batteryW: null,
      batterySocPct: null,
      gridW: null,
      houseW: null,
      circuits: { lightsW: null, powerpointsW: null, acW: null, ovenW: null },
      updatedAt: null,
    },
  };
}

function createEmptyEcosystemState(): HaEcosystemState {
  return {
    frigate: {
      online: false,
      coralInferenceMs: null,
      coralTempC: null,
      hasCoralDetector: undefined,
      detectorNames: [],
      recordingsPct: null,
      recordingsFreeGiB: null,
      shmPct: null,
      shmFreeMiB: null,
      memPct: null,
      memUsedMiB: null,
      memLimitMiB: null,
      cameras: [],
    },
    esphome: {
      online: false,
      devicesTotal: 0,
      devicesOnline: 0,
      devicesOffline: [],
      updatesAvailable: 0,
      buildersReady: 0,
      buildersTotal: 0,
    },
    zigbee2mqtt: {
      online: false,
      bridgeState: "unknown",
      devicesTotal: 0,
      devicesOffline: [],
      lowLqiDevices: [],
    },
    mqtt: { online: false, clientsConnected: null, messagesRatePerSec: null },
    mariadb: {
      online: false,
      connections: null,
      threadsRunning: null,
      backupSidecarHealthy: false,
      lastBackupAt: null,
    },
  };
}

function createEmptyNetworkState(): NetworkState {
  return {
    unifi: {
      online: false,
      apsOnline: 0,
      apsTotal: 0,
      switchesOnline: 0,
      switchesTotal: 0,
      clientsTotal: 0,
      wanRxMbps: 0,
      wanTxMbps: 0,
      wanLatencyMs: null,
      aps: [],
      clientDropPct: null,
    },
    traefik: {
      online: false,
      totalRps: 0,
      error5xxPct: 0,
      p95Ms: 0,
      routers: [],
    },
    crowdsec: {
      online: false,
      activeBans: 0,
      newBans15m: 0,
      topScenarios: [],
      recentDecisions: [],
    },
    coredns: {
      online: false,
      qps: 0,
      servfailCount5m: 0,
      servfailPct: 0,
      nxdomainPct: 0,
      p95Ms: 0,
      panics15m: 0,
      forwardBroken15m: 0,
      healthFailures15m: 0,
    },
    probes: [],
    netalertx: {
      online: false,
      metricsAvailable: false,
      connectedDevices: 0,
      offlineDevices: 0,
      downDevices: 0,
      newDevices: 0,
    },
  };
}

export class DashboardStore extends EventEmitter {
  private readonly db: DashboardDatabase;
  private readonly getConfig: () => AppConfig;
  private readonly hysteresis = new HysteresisTracker();
  private readonly ntfy: NtfyDispatcher;
  private readonly nodeHistory = new Map<string, NodeSparkPoint[]>();

  private collectors = new Map<string, CollectorHealth>();
  private nodes: NodeSummary[] = [];
  private pods: PodSummary[] = [];
  private workloads: WorkloadSummary[] = [];
  private cronJobs: CronJobSummary[] = [];
  private k8sEvents: K8sEventItem[] = [];
  private argoApps: ArgoAppSummary[] = [];
  private certs: CertSummary[] = [];
  private pvcs: PvcSummary[] = [];
  private pvcMounts = new Map<string, string>();
  private pvcFsUsage = new Map<string, { usedBytes: number; capacityBytes: number }>();
  private longhornVolumes: LonghornVolumeSummary[] = [];
  private longhornNodeDisks: LonghornNodeDiskSummary[] = [];
  private longhornCapacityPct: number | null = null;
  private longhornUsedBytes = 0;
  private longhornTotalBytes = 0;
  private scrutinyDrives: ScrutinyDriveSummary[] = [];
  private backups: BackupSummary[] = [];
  private zfsPools: ZfsPoolSummary[] = [];
  private ups: UpsSummary[] = [];
  private homeAssistant: HomeAssistantState = createEmptyHaState();
  private haEcosystem: HaEcosystemState = createEmptyEcosystemState();
  private network: NetworkState = createEmptyNetworkState();
  private loki: LokiErrorSummary = {
    online: false,
    totalErrors15m: 0,
    podErrors: [],
    systemdErrors: [],
    backupErrors: [],
    ddnsErrors: [],
  };

  private cachedIgnoreKey = "";
  private cachedIgnoreMatchers: ReturnType<typeof compileIgnoreMatchers> = [];
  private cachedSnapshot: DashboardSnapshot;
  private emitTimer: NodeJS.Timeout | null = null;

  constructor(db: DashboardDatabase, getConfig: () => AppConfig) {
    super();
    this.db = db;
    this.getConfig = getConfig;
    this.ntfy = new NtfyDispatcher(db, getConfig);
    this.cachedSnapshot = this.buildSnapshot();
  }

  registerCollector(name: string, domain: Domain): void {
    if (!this.collectors.has(name)) {
      this.collectors.set(name, {
        name,
        domain,
        status: "degraded",
        lastSuccessAt: null,
        lastError: null,
        durationMs: null,
      });
    }
  }

  recordCollectorResult(
    name: string,
    domain: Domain,
    ok: boolean,
    durationMs: number,
    errorMsg: string | null = null
  ): void {
    const prev = this.collectors.get(name);
    const status: CollectorHealth["status"] = ok
      ? "ok"
      : prev?.lastSuccessAt
        ? "degraded"
        : "down";
    this.collectors.set(name, {
      name,
      domain,
      status: !ok && prev?.status === "degraded" ? "down" : status,
      lastSuccessAt: ok ? new Date().toISOString() : prev?.lastSuccessAt ?? null,
      lastError: ok ? null : errorMsg || "Unknown collector error",
      durationMs,
    });
    this.scheduleRecompute();
  }

  setKubernetesState(data: {
    nodes: NodeSummary[];
    pods: PodSummary[];
    workloads: WorkloadSummary[];
    cronJobs: CronJobSummary[];
    events: K8sEventItem[];
    argoApps: ArgoAppSummary[];
    certs: CertSummary[];
    pvcs?: PvcSummary[];
    pvcMounts?: Map<string, string>;
    longhornVolumes: LonghornVolumeSummary[];
    longhornNodeDisks?: LonghornNodeDiskSummary[];
    longhornCapacityPct?: number | null;
    longhornUsedBytes?: number;
    longhornTotalBytes?: number;
    volsyncBackups: BackupSummary[];
  }): void {
    // Merge existing influx host metrics & history onto nodes
    const prevByName = new Map(this.nodes.map((n) => [n.name, n]));
    this.nodes = data.nodes.map((n) => {
      const prev = prevByName.get(n.name);
      return {
        ...n,
        cpuCores: n.cpuCores || prev?.cpuCores,
        cpuPct: prev && prev.cpuPct > 0 && n.cpuPct === 0 ? prev.cpuPct : n.cpuPct,
        iowaitPct: prev ? prev.iowaitPct : n.iowaitPct,
        memPct: prev && prev.memPct > 0 && n.memPct === 0 ? prev.memPct : n.memPct,
        memUsedGiB: prev ? prev.memUsedGiB || n.memUsedGiB : n.memUsedGiB,
        memTotalGiB: prev ? prev.memTotalGiB || n.memTotalGiB : n.memTotalGiB,
        swapPct: prev ? prev.swapPct : n.swapPct,
        swapUsedGiB: prev ? prev.swapUsedGiB : n.swapUsedGiB,
        swapTotalGiB: prev ? prev.swapTotalGiB : n.swapTotalGiB,
        diskPct: prev ? prev.diskPct : n.diskPct,
        diskUsedGiB: prev ? prev.diskUsedGiB : n.diskUsedGiB,
        diskTotalGiB: prev ? prev.diskTotalGiB : n.diskTotalGiB,
        tempC: prev ? prev.tempC : n.tempC,
        load1: prev ? prev.load1 : n.load1,
        load5: prev ? prev.load5 : n.load5,
        netRxMbps: prev ? prev.netRxMbps : n.netRxMbps,
        netTxMbps: prev ? prev.netTxMbps : n.netTxMbps,
        netDropsPerMin: prev ? prev.netDropsPerMin : n.netDropsPerMin,
        netErrorsPerMin: prev ? prev.netErrorsPerMin : n.netErrorsPerMin,
        wgLastHandshakeAgeSec: prev ? prev.wgLastHandshakeAgeSec : n.wgLastHandshakeAgeSec,
        uptimeSec: prev ? prev.uptimeSec : n.uptimeSec,
        history: this.nodeHistory.get(n.name) || n.history || [],
      };
    });

    this.pods = data.pods;
    this.workloads = data.workloads;
    this.cronJobs = data.cronJobs;
    this.k8sEvents = data.events;
    this.argoApps = data.argoApps;
    this.certs = data.certs;
    if (data.pvcMounts) {
      this.pvcMounts = data.pvcMounts;
    }
    if (data.pvcs) {
      this.pvcs = data.pvcs;
      const livePvcKeys = new Set(data.pvcs.map((p) => `${p.namespace}/${p.name}`));
      for (const key of this.pvcFsUsage.keys()) {
        if (!livePvcKeys.has(key)) {
          this.pvcFsUsage.delete(key);
        }
      }
    }
    if (data.longhornVolumes.length > 0) {
      this.longhornVolumes = data.longhornVolumes;
    }
    if (data.longhornNodeDisks) {
      this.longhornNodeDisks = data.longhornNodeDisks;
    }
    if (data.longhornCapacityPct !== undefined) {
      this.longhornCapacityPct = data.longhornCapacityPct;
    }
    if (data.longhornUsedBytes !== undefined) {
      this.longhornUsedBytes = data.longhornUsedBytes;
    }
    if (data.longhornTotalBytes !== undefined) {
      this.longhornTotalBytes = data.longhornTotalBytes;
    }
    this.applyFsUsageToStorageAndPvcs();

    const cronBackups: BackupSummary[] = data.cronJobs
      .filter((cj) => cj.name.includes("backup"))
      .map((cj) => ({
        name: cj.name,
        kind: "cronjob",
        namespace: cj.namespace,
        target: cj.name,
        status:
          cj.lastRunStatus === "failed"
            ? "failed"
            : cj.lastRunStatus === "running"
              ? "running"
              : "healthy",
        lastRunAt: cj.lastSuccessfulAt || cj.lastScheduleAt,
        detail: `Schedule ${cj.schedule}`,
      }));

    this.backups = [...cronBackups, ...data.volsyncBackups];
    this.scheduleRecompute();
  }

  mergeNodeInfluxMetrics(
    metricsByNode: Map<
      string,
      Partial<
        Pick<
          NodeSummary,
          | "cpuPct"
          | "iowaitPct"
          | "memPct"
          | "memUsedGiB"
          | "memTotalGiB"
          | "swapPct"
          | "swapUsedGiB"
          | "swapTotalGiB"
          | "diskPct"
          | "diskUsedGiB"
          | "diskTotalGiB"
          | "tempC"
          | "load1"
          | "load5"
          | "netRxMbps"
          | "netTxMbps"
          | "netDropsPerMin"
          | "netErrorsPerMin"
          | "uptimeSec"
        >
      >
    >
  ): void {
    const nowIso = new Date().toISOString();
    this.nodes = this.nodes.map((node) => {
      const m = metricsByNode.get(node.name);
      if (!m) return node;
      const merged: NodeSummary = {
        ...node,
        cpuPct: m.cpuPct ?? node.cpuPct,
        iowaitPct: m.iowaitPct ?? node.iowaitPct,
        memPct: m.memPct ?? node.memPct,
        memUsedGiB: m.memUsedGiB ?? node.memUsedGiB,
        memTotalGiB: m.memTotalGiB ?? node.memTotalGiB,
        swapPct: m.swapPct ?? node.swapPct,
        swapUsedGiB: m.swapUsedGiB ?? node.swapUsedGiB,
        swapTotalGiB: m.swapTotalGiB ?? node.swapTotalGiB,
        diskPct: m.diskPct ?? node.diskPct,
        diskUsedGiB: m.diskUsedGiB ?? node.diskUsedGiB,
        diskTotalGiB: m.diskTotalGiB ?? node.diskTotalGiB,
        tempC: m.tempC !== undefined ? m.tempC : node.tempC,
        load1: m.load1 ?? node.load1,
        load5: m.load5 ?? node.load5,
        netRxMbps: m.netRxMbps ?? node.netRxMbps,
        netTxMbps: m.netTxMbps ?? node.netTxMbps,
        netDropsPerMin: m.netDropsPerMin ?? node.netDropsPerMin,
        netErrorsPerMin: m.netErrorsPerMin ?? node.netErrorsPerMin,
        uptimeSec: m.uptimeSec !== undefined ? m.uptimeSec : node.uptimeSec,
      };
      const ring = this.nodeHistory.get(node.name) || [];
      ring.push({
        ts: nowIso,
        cpuPct: Number(merged.cpuPct.toFixed(1)),
        memPct: Number(merged.memPct.toFixed(1)),
        tempC: merged.tempC !== null ? Number(merged.tempC.toFixed(1)) : null,
      });
      if (ring.length > MAX_SPARK_POINTS) {
        ring.splice(0, ring.length - MAX_SPARK_POINTS);
      }
      this.nodeHistory.set(node.name, ring);
      merged.history = [...ring];
      return merged;
    });
    this.scheduleRecompute();
  }

  mergeNodeWireGuardHandshakes(ageByIp: Map<string, number>): void {
    if (ageByIp.size === 0) return;
    let changed = false;
    this.nodes = this.nodes.map((node) => {
      if (!node.ip) return node;
      const age = ageByIp.get(node.ip);
      if (age === undefined) return node;
      changed = true;
      return {
        ...node,
        wgLastHandshakeAgeSec: age,
      };
    });
    if (changed) this.scheduleRecompute();
  }

  mergePvcFsUsage(
    byPodVol: Map<string, { usedBytes: number; capacityBytes: number }>
  ): void {
    let updated = false;
    for (const [podVolKey, usage] of byPodVol.entries()) {
      if (usage.capacityBytes <= 0) continue;
      const pvcKey = this.pvcMounts.get(podVolKey);
      if (!pvcKey) continue;
      this.pvcFsUsage.set(pvcKey, usage);
      updated = true;
    }
    if (updated) {
      this.applyFsUsageToStorageAndPvcs();
      this.scheduleRecompute();
    }
  }

  private applyFsUsageToStorageAndPvcs(): void {
    if (this.pvcFsUsage.size === 0) return;
    this.longhornVolumes = this.longhornVolumes.map((v) => {
      if (!v.pvcNamespace || !v.pvcName) return v;
      const usage = this.pvcFsUsage.get(`${v.pvcNamespace}/${v.pvcName}`);
      if (!usage || usage.capacityBytes <= 0) return v;
      return {
        ...v,
        fsUsedBytes: usage.usedBytes,
        fsCapacityBytes: usage.capacityBytes,
      };
    });
    this.pvcs = this.pvcs.map((p) => {
      const usage = this.pvcFsUsage.get(`${p.namespace}/${p.name}`);
      if (!usage || usage.capacityBytes <= 0) return p;
      return {
        ...p,
        usedPct: Number(((usage.usedBytes / usage.capacityBytes) * 100).toFixed(1)),
      };
    });
  }

  setStorageState(data: {
    scrutinyDrives?: ScrutinyDriveSummary[];
    longhornVolumes?: LonghornVolumeSummary[];
    longhornNodeDisks?: LonghornNodeDiskSummary[];
    longhornCapacityPct?: number | null;
    longhornUsedBytes?: number;
    longhornTotalBytes?: number;
    zfsPools?: ZfsPoolSummary[];
  }): void {
    if (data.scrutinyDrives) this.scrutinyDrives = data.scrutinyDrives;
    if (data.longhornVolumes) {
      this.longhornVolumes = data.longhornVolumes;
      this.applyFsUsageToStorageAndPvcs();
    }
    if (data.longhornNodeDisks) this.longhornNodeDisks = data.longhornNodeDisks;
    if (data.longhornCapacityPct !== undefined) {
      this.longhornCapacityPct = data.longhornCapacityPct;
    }
    if (data.longhornUsedBytes !== undefined) {
      this.longhornUsedBytes = data.longhornUsedBytes;
    }
    if (data.longhornTotalBytes !== undefined) {
      this.longhornTotalBytes = data.longhornTotalBytes;
    }
    if (data.zfsPools) this.zfsPools = data.zfsPools;
    this.scheduleRecompute();
  }

  setUpsState(ups: UpsSummary[]): void {
    this.ups = ups;
    this.scheduleRecompute();
  }

  setHomeAssistantState(ha: HomeAssistantState): void {
    this.homeAssistant = ha;
    this.scheduleRecompute();
  }

  setHaEcosystemState(partial: Partial<HaEcosystemState>): void {
    this.haEcosystem = { ...this.haEcosystem, ...partial };
    this.scheduleRecompute();
  }

  setNetworkState(partial: Partial<NetworkState>): void {
    this.network = { ...this.network, ...partial };
    this.scheduleRecompute();
  }

  setLokiState(loki: LokiErrorSummary): void {
    this.loki = loki;
    this.scheduleRecompute();
  }

  /** Directly replace node array in mock mode where nodes already contain history. */
  setMockSnapshotParts(parts: {
    nodes: NodeSummary[];
    pods: PodSummary[];
    workloads: WorkloadSummary[];
    cronJobs: CronJobSummary[];
    events: K8sEventItem[];
    argoApps: ArgoAppSummary[];
    certs: CertSummary[];
    pvcs?: PvcSummary[];
    longhornVolumes: LonghornVolumeSummary[];
    longhornNodeDisks?: LonghornNodeDiskSummary[];
    longhornCapacityPct: number;
    longhornUsedBytes: number;
    longhornTotalBytes: number;
    scrutinyDrives: ScrutinyDriveSummary[];
    backups: BackupSummary[];
    zfsPools?: ZfsPoolSummary[];
    ups?: UpsSummary[];
    homeAssistant: HomeAssistantState;
    haEcosystem: HaEcosystemState;
    network: NetworkState;
    loki: LokiErrorSummary;
  }): void {
    this.nodes = parts.nodes;
    this.pods = parts.pods;
    this.workloads = parts.workloads;
    this.cronJobs = parts.cronJobs;
    this.k8sEvents = parts.events;
    this.argoApps = parts.argoApps;
    this.certs = parts.certs;
    this.pvcs = parts.pvcs || [];
    this.longhornVolumes = parts.longhornVolumes;
    this.longhornNodeDisks = parts.longhornNodeDisks || [];
    this.longhornCapacityPct = parts.longhornCapacityPct;
    this.longhornUsedBytes = parts.longhornUsedBytes;
    this.longhornTotalBytes = parts.longhornTotalBytes;
    this.scrutinyDrives = parts.scrutinyDrives;
    this.backups = parts.backups;
    this.zfsPools = parts.zfsPools || [];
    this.ups = parts.ups || [];
    this.homeAssistant = parts.homeAssistant;
    this.haEcosystem = parts.haEcosystem;
    this.network = parts.network;
    this.loki = parts.loki;
    this.recomputeNow();
  }

  getSnapshot(): DashboardSnapshot {
    return this.cachedSnapshot;
  }

  recomputeNow(): DashboardSnapshot {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.cachedSnapshot = this.buildSnapshot();
    this.emit("update", this.cachedSnapshot);
    return this.cachedSnapshot;
  }

  private scheduleRecompute(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.recomputeNow();
    }, 250);
    this.emitTimer.unref?.();
  }

  private buildSnapshot(): DashboardSnapshot {
    const config = this.getConfig();
    const dbIgnores = this.db.getHaIgnores().map((r) => r.pattern);
    const ignorePatterns = [...config.haIgnorePatterns, ...dbIgnores];
    const ignoreKey = JSON.stringify(ignorePatterns);
    if (ignoreKey !== this.cachedIgnoreKey) {
      this.cachedIgnoreMatchers = compileIgnoreMatchers(ignorePatterns);
      this.cachedIgnoreKey = ignoreKey;
    }
    const matchers = this.cachedIgnoreMatchers;

    const haWithIgnores: HomeAssistantState = {
      ...this.homeAssistant,
      unavailableEntities: this.homeAssistant.unavailableEntities.map((e) => ({
        ...e,
        ignored: isEntityIgnored(e.entityId, matchers, e.integration),
      })),
    };

    const collectors = Array.from(this.collectors.values());
    const { activeIssues, snoozedIssues } = evaluateRules(
      {
        collectors,
        nodes: this.nodes,
        pods: this.pods,
        workloads: this.workloads,
        cronJobs: this.cronJobs,
        events: this.k8sEvents,
        argoApps: this.argoApps,
        certs: this.certs,
        pvcs: this.pvcs,
        longhornVolumes: this.longhornVolumes,
        longhornNodeDisks: this.longhornNodeDisks,
        scrutinyDrives: this.scrutinyDrives,
        backups: this.backups,
        zfsPools: this.zfsPools,
        ups: this.ups,
        homeAssistant: haWithIgnores,
        haEcosystem: this.haEcosystem,
        network: this.network,
        loki: this.loki,
      },
      config,
      this.db,
      this.hysteresis
    );

    this.db.syncActiveIssues([...activeIssues, ...snoozedIssues]);
    void this.ntfy.dispatch(activeIssues);

    const hasCrit = activeIssues.some((i) => i.severity === "critical");
    const hasWarn = activeIssues.some((i) => i.severity === "warning");
    const overallStatus: DashboardSnapshot["overallStatus"] = hasCrit
      ? "critical"
      : hasWarn
        ? "degraded"
        : "nominal";

    // Build unified live error/event ticker
    const liveEvents: LiveEventItem[] = [];
    for (const ev of this.k8sEvents.slice(0, 25)) {
      liveEvents.push({
        id: `k8s:${ev.id}`,
        ts: ev.lastSeen,
        severity: ev.type === "Warning" ? "warning" : "info",
        domain: "kubernetes",
        source: `${ev.namespace}/${ev.involvedName}`,
        message: `[${ev.reason}] ${ev.message}`,
        logQuery:
          ev.involvedKind === "Pod"
            ? { type: "pod", namespace: ev.namespace, pod: ev.involvedName }
            : undefined,
      });
    }
    for (const log of haWithIgnores.systemLogs.slice(0, 15)) {
      liveEvents.push({
        id: `ha:${log.timestamp}:${log.name}`,
        ts: log.timestamp,
        severity: log.level === "CRITICAL" ? "critical" : "warning",
        domain: "homeassistant",
        source: `ha/${log.name}`,
        message: log.message,
        logQuery: { type: "ha" },
      });
    }
    for (const pe of this.loki.podErrors.slice(0, 10)) {
      liveEvents.push({
        id: `loki:pod:${pe.namespace || "default"}/${pe.source}`,
        ts: new Date().toISOString(),
        severity:
          pe.count15m >= config.thresholds.lokiPodErrorsWarn15m ? "warning" : "info",
        domain: "system",
        source: `${pe.namespace || "default"}/${pe.source}`,
        message: `${pe.count15m} error log(s) in 15m${pe.sampleLine ? `: ${pe.sampleLine}` : ""}`,
        logQuery: {
          type: "pod",
          namespace: pe.namespace || "default",
          pod: pe.source,
        },
      });
    }
    for (const se of this.loki.systemdErrors.slice(0, 10)) {
      liveEvents.push({
        id: `loki:sys:${se.host || "node"}/${se.source}`,
        ts: new Date().toISOString(),
        severity:
          se.count15m >= config.thresholds.lokiSystemdErrorsWarn15m ? "warning" : "info",
        domain: "system",
        source: `${se.host || "node"}/${se.source}`,
        message: `${se.count15m} systemd error(s) in 15m${se.sampleLine ? `: ${se.sampleLine}` : ""}`,
        logQuery: {
          type: "systemd",
          host: se.host,
          unit: se.source,
        },
      });
    }
    liveEvents.sort((a, b) => b.ts.localeCompare(a.ts));

    return {
      generatedAt: new Date().toISOString(),
      mockMode: config.mockMode,
      overallStatus,
      collectors,
      issues: activeIssues,
      snoozedIssues,
      nodes: this.nodes,
      kubernetes: {
        pods: this.pods,
        workloads: this.workloads,
        cronJobs: this.cronJobs,
        events: this.k8sEvents,
        argoApps: this.argoApps,
        certs: this.certs,
        pvcs: this.pvcs,
      },
      storage: {
        longhornVolumes: this.longhornVolumes,
        longhornNodeDisks: this.longhornNodeDisks,
        longhornCapacityPct: this.longhornCapacityPct,
        longhornUsedBytes: this.longhornUsedBytes,
        longhornTotalBytes: this.longhornTotalBytes,
        scrutinyDrives: this.scrutinyDrives,
        backups: this.backups,
        zfsPools: this.zfsPools,
      },
      ups: this.ups,
      homeAssistant: haWithIgnores,
      haEcosystem: this.haEcosystem,
      network: this.network,
      loki: this.loki,
      liveEvents: liveEvents.slice(0, 50),
      deepLinks: config.deepLinks,
    };
  }
}
