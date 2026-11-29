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
  LonghornVolumeSummary,
  NetworkState,
  NodeSparkPoint,
  NodeSummary,
  PodSummary,
  ScrutinyDriveSummary,
  WorkloadSummary,
  CronJobSummary,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "./config.js";
import type { DashboardDatabase } from "./db/database.js";
import { NtfyDispatcher } from "./engine/ntfy.js";
import {
  compileIgnoreMatchers,
  evaluateRules,
  HysteresisTracker,
  isEntityIgnored,
} from "./engine/rules.js";

const MAX_SPARK_POINTS = 120; // ~30 min at 15s cadence

function createEmptyHaState(): HomeAssistantState {
  return {
    connected: false,
    version: null,
    totalEntities: 0,
    onlineEntities: 0,
    unavailableEntities: [],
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
      buildersTotal: 3,
    },
    zigbee2mqtt: {
      online: false,
      bridgeState: "unknown",
      devicesTotal: 0,
      devicesOffline: [],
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
      topScenarios: [],
      recentDecisions: [],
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
  private longhornVolumes: LonghornVolumeSummary[] = [];
  private longhornCapacityPct: number | null = null;
  private longhornUsedBytes = 0;
  private longhornTotalBytes = 0;
  private scrutinyDrives: ScrutinyDriveSummary[] = [];
  private backups: BackupSummary[] = [];
  private homeAssistant: HomeAssistantState = createEmptyHaState();
  private haEcosystem: HaEcosystemState = createEmptyEcosystemState();
  private network: NetworkState = createEmptyNetworkState();
  private loki: LokiErrorSummary = {
    online: false,
    totalErrors15m: 0,
    podErrors: [],
    systemdErrors: [],
  };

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
    longhornVolumes: LonghornVolumeSummary[];
    volsyncBackups: BackupSummary[];
  }): void {
    // Merge existing influx host metrics & history onto nodes
    const prevByName = new Map(this.nodes.map((n) => [n.name, n]));
    this.nodes = data.nodes.map((n) => {
      const prev = prevByName.get(n.name);
      return {
        ...n,
        cpuPct: prev && prev.cpuPct > 0 && n.cpuPct === 0 ? prev.cpuPct : n.cpuPct,
        memPct: prev && prev.memPct > 0 && n.memPct === 0 ? prev.memPct : n.memPct,
        memUsedGiB: prev ? prev.memUsedGiB || n.memUsedGiB : n.memUsedGiB,
        memTotalGiB: prev ? prev.memTotalGiB || n.memTotalGiB : n.memTotalGiB,
        swapPct: prev ? prev.swapPct : n.swapPct,
        diskPct: prev ? prev.diskPct : n.diskPct,
        diskUsedGiB: prev ? prev.diskUsedGiB : n.diskUsedGiB,
        diskTotalGiB: prev ? prev.diskTotalGiB : n.diskTotalGiB,
        tempC: prev ? prev.tempC : n.tempC,
        load1: prev ? prev.load1 : n.load1,
        load5: prev ? prev.load5 : n.load5,
        netRxMbps: prev ? prev.netRxMbps : n.netRxMbps,
        netTxMbps: prev ? prev.netTxMbps : n.netTxMbps,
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
    if (data.longhornVolumes.length > 0) {
      this.longhornVolumes = data.longhornVolumes;
    }

    const cronBackups: BackupSummary[] = data.cronJobs
      .filter((cj) => cj.name.includes("backup"))
      .map((cj) => ({
        name: cj.name,
        kind: "cronjob",
        namespace: cj.namespace,
        target: cj.name === "backup-job" ? "node1 /backups" : cj.name,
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
          | "memPct"
          | "memUsedGiB"
          | "memTotalGiB"
          | "swapPct"
          | "diskPct"
          | "diskUsedGiB"
          | "diskTotalGiB"
          | "tempC"
          | "load1"
          | "load5"
          | "netRxMbps"
          | "netTxMbps"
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
        memPct: m.memPct ?? node.memPct,
        memUsedGiB: m.memUsedGiB ?? node.memUsedGiB,
        memTotalGiB: m.memTotalGiB ?? node.memTotalGiB,
        swapPct: m.swapPct ?? node.swapPct,
        diskPct: m.diskPct ?? node.diskPct,
        diskUsedGiB: m.diskUsedGiB ?? node.diskUsedGiB,
        diskTotalGiB: m.diskTotalGiB ?? node.diskTotalGiB,
        tempC: m.tempC !== undefined ? m.tempC : node.tempC,
        load1: m.load1 ?? node.load1,
        load5: m.load5 ?? node.load5,
        netRxMbps: m.netRxMbps ?? node.netRxMbps,
        netTxMbps: m.netTxMbps ?? node.netTxMbps,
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

  setStorageState(data: {
    scrutinyDrives?: ScrutinyDriveSummary[];
    longhornVolumes?: LonghornVolumeSummary[];
    longhornCapacityPct?: number | null;
    longhornUsedBytes?: number;
    longhornTotalBytes?: number;
  }): void {
    if (data.scrutinyDrives) this.scrutinyDrives = data.scrutinyDrives;
    if (data.longhornVolumes) this.longhornVolumes = data.longhornVolumes;
    if (data.longhornCapacityPct !== undefined) {
      this.longhornCapacityPct = data.longhornCapacityPct;
    }
    if (data.longhornUsedBytes !== undefined) {
      this.longhornUsedBytes = data.longhornUsedBytes;
    }
    if (data.longhornTotalBytes !== undefined) {
      this.longhornTotalBytes = data.longhornTotalBytes;
    }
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
    longhornVolumes: LonghornVolumeSummary[];
    longhornCapacityPct: number;
    longhornUsedBytes: number;
    longhornTotalBytes: number;
    scrutinyDrives: ScrutinyDriveSummary[];
    backups: BackupSummary[];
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
    this.longhornVolumes = parts.longhornVolumes;
    this.longhornCapacityPct = parts.longhornCapacityPct;
    this.longhornUsedBytes = parts.longhornUsedBytes;
    this.longhornTotalBytes = parts.longhornTotalBytes;
    this.scrutinyDrives = parts.scrutinyDrives;
    this.backups = parts.backups;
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
    const matchers = compileIgnoreMatchers([
      ...config.haIgnorePatterns,
      ...dbIgnores,
    ]);

    const haWithIgnores: HomeAssistantState = {
      ...this.homeAssistant,
      unavailableEntities: this.homeAssistant.unavailableEntities.map((e) => ({
        ...e,
        ignored: isEntityIgnored(e.entityId, matchers),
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
        argoApps: this.argoApps,
        certs: this.certs,
        longhornVolumes: this.longhornVolumes,
        scrutinyDrives: this.scrutinyDrives,
        backups: this.backups,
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
      },
      storage: {
        longhornVolumes: this.longhornVolumes,
        longhornCapacityPct: this.longhornCapacityPct,
        longhornUsedBytes: this.longhornUsedBytes,
        longhornTotalBytes: this.longhornTotalBytes,
        scrutinyDrives: this.scrutinyDrives,
        backups: this.backups,
      },
      homeAssistant: haWithIgnores,
      haEcosystem: this.haEcosystem,
      network: this.network,
      loki: this.loki,
      liveEvents: liveEvents.slice(0, 50),
      deepLinks: config.deepLinks,
    };
  }
}
