import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Issue } from "@cluster-dashboard/shared";
import { loadConfig } from "../src/config.js";
import { POD_ERROR_LOGQL } from "../src/collectors/loki.js";
import { DashboardDatabase } from "../src/db/database.js";
import {
  formatTraefikRouterName,
  parseFluxCsv,
  parseWireGuardHandshakeAgeSec,
  summarizeCoreDnsRows,
  summarizeCoreDnsWindowRows,
  summarizeTraefikRows,
} from "../src/collectors/influx.js";
import {
  parseNetAlertXMetrics,
  parseNutUpsVars,
} from "../src/collectors/probes.js";
import { classifyScrutinyStatus } from "../src/collectors/storage.js";
import {
  classifyVolsyncSidecarStatus,
  computePodLimitUsage,
} from "../src/collectors/k8s.js";
import { longhornVolumeAction } from "../src/actions/longhorn.js";
import { NtfyDispatcher } from "../src/engine/ntfy.js";
import { isUnavailableHaState } from "../src/collectors/homeassistant.js";
import {
  buildGrafanaExploreUrl,
  compileIgnoreMatchers,
  evaluateRules,
  HysteresisTracker,
  isEntityIgnored,
  validateIgnorePattern,
  type RulesInputState,
} from "../src/engine/rules.js";

function makeBaseState(): RulesInputState {
  return {
    collectors: [],
    nodes: [
      {
        name: "node1",
        roles: ["control-plane"],
        isRemote: false,
        ip: "10.0.0.10",
        ready: true,
        unschedulable: false,
        conditions: [{ type: "Ready", status: "True" }],
        podCount: 20,
        cpuCores: 4,
        cpuPct: 25,
        memPct: 50,
        memUsedGiB: 16,
        memTotalGiB: 32,
        swapPct: 0,
        diskPct: 40,
        diskUsedGiB: 100,
        diskTotalGiB: 250,
        tempC: 45,
        load1: 1,
        load5: 1,
        netRxMbps: 10,
        netTxMbps: 10,
        uptimeSec: 100_000,
        history: [],
      },
    ],
    pods: [],
    workloads: [],
    cronJobs: [],
    events: [],
    argoApps: [],
    certs: [],
    pvcs: [],
    longhornVolumes: [],
    longhornNodeDisks: [],
    scrutinyDrives: [],
    backups: [],
    zfsPools: [],
    ups: [],
    homeAssistant: {
      connected: true,
      version: "2026.11.3",
      totalEntities: 100,
      onlineEntities: 100,
      unavailableEntities: [],
      staleSensors: [],
      integrations: [],
      failedIntegrations: [],
      repairs: [],
      systemLogs: [],
      lowBatteries: [],
      energy: {
        solarW: 2000,
        batteryW: 0,
        batterySocPct: 80,
        gridW: 0,
        houseW: 2000,
        circuits: { lightsW: 100, powerpointsW: 500, acW: 0, ovenW: 0 },
        updatedAt: new Date().toISOString(),
      },
    },
    haEcosystem: {
      frigate: {
        online: true,
        coralInferenceMs: 12,
        coralTempC: 60,
        hasCoralDetector: true,
        detectorNames: ["coral_pci"],
        recordingsPct: 50,
        shmPct: 40,
        memPct: 50,
        memUsedMiB: 7000,
        memLimitMiB: 15000,
        cameras: [{ name: "front", fps: 15, detectionFps: 5, processFps: 5, skippedFps: 0, reconnects1h: 0, stalls1h: 0, capturePid: 1, offline: false }],
      },
      esphome: {
        online: true,
        devicesTotal: 10,
        devicesOnline: 10,
        devicesOffline: [],
        updatesAvailable: 0,
        buildersReady: 3,
        buildersTotal: 3,
      },
      zigbee2mqtt: { online: true, bridgeState: "online", devicesTotal: 10, devicesOffline: [], lowLqiDevices: [] },
      mqtt: { online: true, clientsConnected: 10, messagesRatePerSec: 10 },
      mariadb: { online: true, connections: 5, threadsRunning: 1, backupSidecarHealthy: true, lastBackupAt: null },
    },
    network: {
      unifi: {
        online: true,
        apsOnline: 3,
        apsTotal: 3,
        switchesOnline: 2,
        switchesTotal: 2,
        clientsTotal: 50,
        wanRxMbps: 50,
        wanTxMbps: 10,
        wanLatencyMs: 9,
        aps: [],
        clientDropPct: 0,
      },
      traefik: { online: true, totalRps: 10, error5xxPct: 0, p95Ms: 30, routers: [] },
      crowdsec: { online: true, activeBans: 0, newBans15m: 0, topScenarios: [], recentDecisions: [] },
      coredns: {
        online: true,
        qps: 15,
        servfailCount5m: 0,
        servfailPct: 0,
        nxdomainPct: 5,
        p95Ms: 4,
        panics15m: 0,
        forwardBroken15m: 0,
        healthFailures15m: 0,
      },
      probes: [],
      netalertx: {
        online: true,
        metricsAvailable: false,
        connectedDevices: 0,
        offlineDevices: 0,
        downDevices: 0,
        newDevices: 0,
      },
    },
    loki: { online: true, totalErrors15m: 0, podErrors: [], systemdErrors: [], backupErrors: [], ddnsErrors: [] },
  };
}

describe("evaluateRules", () => {
  let db: DashboardDatabase;
  let hysteresis: HysteresisTracker;

  beforeEach(() => {
    db = new DashboardDatabase(":memory:");
    hysteresis = new HysteresisTracker();
  });

  afterEach(() => {
    db.close();
  });

  it("reports zero issues when cluster is healthy", () => {
    const cfg = loadConfig({});
    const res = evaluateRules(makeBaseState(), cfg, db, hysteresis, 1000);
    expect(res.activeIssues).toHaveLength(0);
    expect(res.snoozedIssues).toHaveLength(0);
  });

  it("immediately raises critical issues across K8s, Storage, and HA", () => {
    const cfg = loadConfig({});
    const state = makeBaseState();
    state.nodes[0].ready = false;
    state.nodes.push({
      ...state.nodes[0],
      name: "node2",
      ip: "10.0.0.11",
      ready: true,
    });
    state.pods.push({
      namespace: "default",
      name: "bad-pod-0",
      nodeName: "node2",
      phase: "Running",
      readyContainers: 0,
      totalContainers: 1,
      restarts: 5,
      reason: "CrashLoopBackOff",
      startedAt: new Date().toISOString(),
      cpuMillicores: 10,
      memMiB: 50,
      cpuLimitMillicores: null,
      memLimitMiB: null,
      cpuLimitPct: null,
      memLimitPct: null,
      containers: [{ name: "app", ready: false, restarts: 5, state: "waiting", reason: "CrashLoopBackOff" }],
    });
    state.longhornVolumes.push({
      name: "vol-1",
      namespace: "longhorn-system",
      pvcName: "data-pvc",
      state: "detached",
      robustness: "faulted",
      sizeBytes: 1000,
      actualSizeBytes: 500,
      replicasHealthy: 0,
      replicasTotal: 3,
    });
    state.scrutinyDrives.push({
      wwn: "wwn-1",
      hostId: "node2",
      deviceName: "/dev/sdb",
      model: "Disk",
      serial: "123",
      protocol: "ATA",
      capacityBytes: 1000,
      tempC: 40,
      status: "failed",
      smartStatus: "FAILED",
      powerOnHours: 1000,
      updatedAt: null,
    });
    state.homeAssistant.connected = false;

    const res = evaluateRules(state, cfg, db, hysteresis, 5000);
    const ids = res.activeIssues.map((i) => i.id);
    expect(ids).toContain("node:notready:node1");
    expect(ids).toContain("pod:fail:default/bad-pod-0");
    expect(ids).toContain("longhorn:faulted:vol-1");
    expect(ids).toContain("scrutiny:failed:wwn-1");
    expect(ids).toContain("ha:disconnected");
    expect(res.activeIssues.filter((i) => i.severity === "critical").length).toBeGreaterThanOrEqual(5);
  });

  it("enforces hysteresis on sustained metric thresholds and clears on recovery", () => {
    const cfg = loadConfig({});
    cfg.thresholds.hysteresisSec = 60;
    const state = makeBaseState();
    state.nodes[0].cpuPct = 92; // > 85 warn

    // t=0: first breach, should NOT alert yet
    let res = evaluateRules(state, cfg, db, hysteresis, 100_000);
    expect(res.activeIssues.some((i) => i.id === "node:cpu:node1")).toBe(false);

    // t=30s: still below 60s sustain
    res = evaluateRules(state, cfg, db, hysteresis, 130_000);
    expect(res.activeIssues.some((i) => i.id === "node:cpu:node1")).toBe(false);

    // t=61s: sustained past 60s -> fires
    res = evaluateRules(state, cfg, db, hysteresis, 161_000);
    expect(res.activeIssues.some((i) => i.id === "node:cpu:node1")).toBe(true);

    // recovers -> clears immediately
    state.nodes[0].cpuPct = 35;
    res = evaluateRules(state, cfg, db, hysteresis, 170_000);
    expect(res.activeIssues.some((i) => i.id === "node:cpu:node1")).toBe(false);
  });

  it("moves snoozed issues out of activeIssues and honors HA ignore patterns", () => {
    const cfg = loadConfig({});
    const state = makeBaseState();
    state.homeAssistant.failedIntegrations.push({
      entryId: "entry1",
      domain: "tuya",
      title: "Tuya",
      state: "setup_retry",
    });

    const matchers = compileIgnoreMatchers(["^media_player\\..*$"]);
    expect(isEntityIgnored("media_player.tv", matchers)).toBe(true);
    expect(isEntityIgnored("sensor.office_temp", matchers)).toBe(false);

    const future = new Date(Date.now() + 600_000).toISOString();
    db.upsertSnooze("ha:integration:entry1", future, "admin");

    const res = evaluateRules(state, cfg, db, hysteresis, Date.now());
    expect(res.activeIssues.some((i) => i.id === "ha:integration:entry1")).toBe(false);
    expect(res.snoozedIssues.some((i) => i.id === "ha:integration:entry1")).toBe(true);
  });

  it("parses multi-table InfluxDB annotated CSV output", () => {
    const csv = `#group,false,false,true,true
#datatype,string,long,dateTime:RFC3339,double
#default,_result,,,
,result,table,_time,_value,host,_measurement,_field
,,0,2026-11-29T06:00:00Z,72.5,node1,cpu,usage_idle

#group,false,false,true,true
,result,table,_time,_value,host,_measurement,_field
,,1,2026-11-29T06:00:00Z,48.2,node2,mem,used_percent
`;
    const rows = parseFluxCsv(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0].host).toBe("node1");
    expect(rows[0]._value).toBe("72.5");
    expect(rows[1].host).toBe("node2");
    expect(rows[1]._measurement).toBe("mem");
  });

  it("cleans Traefik router names and aggregates dot-separated Influx metrics", () => {
    expect(
      formatTraefikRouterName("default-cluster-dashboard-993c8a2365c8e6869ecc@kubernetescrd")
    ).toBe("default-cluster-dashboard");
    expect(formatTraefikRouterName("api@internal")).toBe("api");

    const reqCsv = `,result,table,_value,code,router
,,0,290,200,default-dex-3ebc02298e53ef97081d@kubernetescrd
,,1,10,502,default-jellyfin-4a18194b4b01d014b856@kubernetescrd
`;
    const durCsv = `,result,table,_value,router
,,0,0.015,default-dex-3ebc02298e53ef97081d@kubernetescrd
,,1,0.042,default-jellyfin-4a18194b4b01d014b856@kubernetescrd
`;
    const summary = summarizeTraefikRows(
      parseFluxCsv(reqCsv),
      parseFluxCsv(durCsv),
      300
    );
    expect(summary.online).toBe(true);
    expect(summary.totalRequests).toBe(300);
    expect(summary.totalRps).toBe(1);
    expect(summary.error5xxPct).toBeCloseTo(3.33, 2);
    expect(summary.p95Ms).toBe(15);
    expect(summary.routers[0].router).toBe("default-jellyfin");
    expect(summary.routers[0].error5xxPct).toBe(100);
    expect(summary.routers[0].p95Ms).toBe(42);
    expect(summary.routers[1].router).toBe("default-dex");
    expect(summary.routers[1].p95Ms).toBe(15);
  });

  it("resists single-request outliers, filters non-HTTP protocols, and converts >60s durations", () => {
    const reqCsv = `,result,table,_value,code,router
,,0,250,200,default-qbittorrent-b39ceaab33b00f9dec58@kubernetescrd
,,1,1,200,default-cluster-dashboard-993c8a2365c8e6869ecc@kubernetescrd
`;
    const durCsv = `,result,table,_value,protocol,router
,,0,0.025,http,default-qbittorrent-b39ceaab33b00f9dec58@kubernetescrd
,,1,2.304,http,default-cluster-dashboard-993c8a2365c8e6869ecc@kubernetescrd
,,2,12545.4,websocket,default-musicassist-df741aad99e533aa34a5@kubernetescrd
,,3,45.0,sse,default-sample-mcp-00000000000000000000@kubernetescrd
`;
    const healthy = summarizeTraefikRows(
      parseFluxCsv(reqCsv),
      parseFluxCsv(durCsv),
      300
    );
    expect(healthy.totalRequests).toBe(251);
    expect(healthy.p95Ms).toBe(25);
    expect(
      healthy.routers.find((r) => r.router === "default-cluster-dashboard")?.p95Ms
    ).toBe(2304);
    expect(
      healthy.routers.some((r) => r.router === "default-musicassist")
    ).toBe(false);

    const degradedReqCsv = `,result,table,_value,code,router
,,0,90,200,default-qbittorrent-b39ceaab33b00f9dec58@kubernetescrd
,,1,10,200,default-nginx-5c416d39dc9f630f4c2d@kubernetescrd
`;
    const degradedDurCsv = `,result,table,_value,protocol,router
,,0,0.02,http,default-qbittorrent-b39ceaab33b00f9dec58@kubernetescrd
,,1,2.5,http,default-nginx-5c416d39dc9f630f4c2d@kubernetescrd
`;
    const degraded = summarizeTraefikRows(
      parseFluxCsv(degradedReqCsv),
      parseFluxCsv(degradedDurCsv),
      300
    );
    expect(degraded.p95Ms).toBeGreaterThanOrEqual(2500);

    const longHttpReqCsv = `,result,table,_value,code,router
,,0,20,200,default-forgejo-bc6105d94146292465d9@kubernetescrd
`;
    const longHttpDurCsv = `,result,table,_value,protocol,router
,,0,65.5,http,default-forgejo-bc6105d94146292465d9@kubernetescrd
`;
    const longHttp = summarizeTraefikRows(
      parseFluxCsv(longHttpReqCsv),
      parseFluxCsv(longHttpDurCsv),
      300
    );
    expect(longHttp.p95Ms).toBe(65500);
  });

  it("enforces min request volume for Traefik p95 alerts and includes slow routers", () => {
    const cfg = loadConfig({});
    cfg.thresholds.hysteresisSec = 60;
    cfg.thresholds.traefikP95WarnMs = 2000;
    cfg.thresholds.traefikP95MinRequests = 10;

    // Low traffic (< 10 requests): should NOT trigger even past hysteresis
    const lowVol = makeBaseState();
    lowVol.network.traefik = {
      online: true,
      totalRequests: 5,
      totalRps: 0.02,
      error5xxPct: 0,
      p95Ms: 2500,
      routers: [
        { router: "default-cluster-dashboard", requests: 5, rps: 0.02, error5xxPct: 0, p95Ms: 2500 },
      ],
    };
    evaluateRules(lowVol, cfg, db, hysteresis, 100_000);
    let res = evaluateRules(lowVol, cfg, db, hysteresis, 170_000);
    expect(res.activeIssues.some((i) => i.id === "net:traefik:p95")).toBe(false);

    // High enough traffic (>= 10 requests): fires after hysteresis with router details
    const highVol = makeBaseState();
    highVol.network.traefik = {
      online: true,
      totalRequests: 120,
      totalRps: 0.4,
      error5xxPct: 0,
      p95Ms: 2450,
      routers: [
        { router: "default-dex", requests: 100, rps: 0.33, error5xxPct: 0, p95Ms: 12 },
        { router: "default-nginx", requests: 15, rps: 0.05, error5xxPct: 0, p95Ms: 2450 },
        { router: "default-forgejo", requests: 5, rps: 0.02, error5xxPct: 0, p95Ms: 3100 },
      ],
    };
    evaluateRules(highVol, cfg, db, hysteresis, 200_000);
    res = evaluateRules(highVol, cfg, db, hysteresis, 270_000);
    const issue = res.activeIssues.find((i) => i.id === "net:traefik:p95");
    expect(issue).toBeDefined();
    expect(issue?.detail).toContain("default-forgejo (3100 ms)");
    expect(issue?.detail).toContain("default-nginx (2450 ms)");
  });

  it("ignores historical lifetime pod restarts and old OOMKilled terminations", () => {
    const cfg = loadConfig({});
    const now = 1_700_000_000_000;
    const twentyDaysAgo = new Date(now - 20 * 86_400_000).toISOString();
    const state = makeBaseState();
    state.pods.push({
      namespace: "monitoring",
      name: "promtail-abc",
      nodeName: "node1",
      phase: "Running",
      readyContainers: 1,
      totalContainers: 1,
      restarts: 16,
      recentRestarts1h: 0,
      lastRestartAt: twentyDaysAgo,
      startedAt: twentyDaysAgo,
      cpuMillicores: 20,
      memMiB: 80,
      cpuLimitMillicores: null,
      memLimitMiB: null,
      cpuLimitPct: null,
      memLimitPct: null,
      containers: [
        {
          name: "promtail",
          ready: true,
          restarts: 16,
          state: "running",
          lastTerminationReason: "OOMKilled",
          lastRestartAt: twentyDaysAgo,
        },
      ],
    });

    const res = evaluateRules(state, cfg, db, hysteresis, now);
    expect(res.activeIssues.some((i) => i.id.startsWith("pod:restarts:"))).toBe(false);
    expect(res.activeIssues.some((i) => i.id.startsWith("pod:fail:"))).toBe(false);
  });

  it("alerts on recent pod restarts, recent OOMKilled, and rolling 1h spikes", () => {
    const cfg = loadConfig({});
    const now = 1_700_000_000_000;
    const fiveMinAgo = new Date(now - 5 * 60_000).toISOString();
    const state = makeBaseState();

    state.pods.push({
      namespace: "default",
      name: "flapping-0",
      nodeName: "node2",
      phase: "Running",
      readyContainers: 1,
      totalContainers: 1,
      restarts: 5,
      recentRestarts1h: 0,
      lastRestartAt: fiveMinAgo,
      startedAt: fiveMinAgo,
      cpuMillicores: 20,
      memMiB: 80,
      cpuLimitMillicores: null,
      memLimitMiB: null,
      cpuLimitPct: null,
      memLimitPct: null,
      containers: [
        {
          name: "app",
          ready: true,
          restarts: 5,
          state: "running",
          lastTerminationReason: "OOMKilled",
          lastRestartAt: fiveMinAgo,
        },
      ],
    });

    state.pods.push({
      namespace: "default",
      name: "rolling-1",
      nodeName: "node3",
      phase: "Running",
      readyContainers: 1,
      totalContainers: 1,
      restarts: 3,
      recentRestarts1h: 3,
      lastRestartAt: null,
      startedAt: fiveMinAgo,
      cpuMillicores: 20,
      memMiB: 80,
      cpuLimitMillicores: null,
      memLimitMiB: null,
      cpuLimitPct: null,
      memLimitPct: null,
      containers: [{ name: "app", ready: true, restarts: 3, state: "running" }],
    });

    const res = evaluateRules(state, cfg, db, hysteresis, now);
    expect(res.activeIssues.some((i) => i.id === "pod:fail:default/flapping-0")).toBe(true);
    expect(res.activeIssues.some((i) => i.id === "pod:restarts:default/flapping-0")).toBe(true);
    const rollingIssue = res.activeIssues.find(
      (i) => i.id === "pod:restarts:default/rolling-1"
    );
    expect(rollingIssue?.metric).toBe("3/1h");
  });

  it("checks control-plane quorum and kube-vip DaemonSet health", () => {
    const cfg = loadConfig({});
    const state = makeBaseState();
    state.nodes.push(
      { ...state.nodes[0], name: "node2", ip: "10.0.0.11", ready: false },
      { ...state.nodes[0], name: "node3", ip: "10.0.0.13", ready: true }
    );
    state.workloads.push({
      kind: "DaemonSet",
      namespace: "kube-system",
      name: "kube-vip-ds",
      desired: 3,
      ready: 2,
      available: 2,
      updated: 3,
      healthy: false,
    });

    let res = evaluateRules(state, cfg, db, hysteresis, 1000);
    expect(res.activeIssues.find((i) => i.id === "k8s:control-plane:quorum")?.severity).toBe("warning");
    expect(res.activeIssues.find((i) => i.id === "k8s:kube-vip:degraded")?.severity).toBe("warning");

    // 2 of 3 masters down -> etcd quorum loss critical
    state.nodes[2].ready = false;
    res = evaluateRules(state, cfg, db, hysteresis, 2000);
    expect(res.activeIssues.find((i) => i.id === "k8s:control-plane:quorum")?.severity).toBe("critical");
  });

  it("alerts on overdue CronJobs, Pending/Lost PVCs, Longhorn fullness and node disk headroom", () => {
    const cfg = loadConfig({});
    const now = 1_700_000_000_000;
    const state = makeBaseState();
    state.cronJobs.push({
      namespace: "default",
      name: "backup-job",
      schedule: "30 3 * * *",
      suspend: false,
      active: 0,
      lastScheduleAt: new Date(now - 30 * 3_600_000).toISOString(),
      lastSuccessfulAt: new Date(now - 30 * 3_600_000).toISOString(),
      lastRunStatus: "succeeded",
    });
    state.pvcs = [
      {
        namespace: "default",
        name: "stuck-pvc",
        phase: "Pending",
        createdAt: new Date(now - 600_000).toISOString(),
      },
      {
        namespace: "default",
        name: "lost-pvc",
        phase: "Lost",
        createdAt: new Date(now - 600_000).toISOString(),
      },
    ];
    state.longhornVolumes.push({
      name: "vol-full",
      namespace: "longhorn-system",
      pvcName: "media-pvc",
      state: "attached",
      robustness: "healthy",
      sizeBytes: 1000,
      actualSizeBytes: 900,
      replicasHealthy: 3,
      replicasTotal: 3,
      nodeId: "node1",
    });
    state.longhornNodeDisks = [
      {
        node: "node1",
        diskName: "nvme",
        diskPath: "/k8s/longhorn",
        ready: true,
        schedulable: true,
        availableBytes: 90,
        maximumBytes: 1000,
        scheduledBytes: 800,
        availablePct: 9.0,
      },
    ];

    const res = evaluateRules(state, cfg, db, hysteresis, now);
    const ids = res.activeIssues.map((i) => i.id);
    expect(ids).toContain("cronjob:overdue:default/backup-job");
    expect(ids).toContain("pvc:status:default/stuck-pvc");
    expect(ids).toContain("pvc:status:default/lost-pvc");
    expect(ids).toContain("longhorn:full:vol-full");
    expect(ids).toContain("longhorn:disk:node1:nvme");
    expect(res.activeIssues.find((i) => i.id === "cronjob:overdue:default/backup-job")?.severity).toBe("critical");
    expect(res.activeIssues.find((i) => i.id === "longhorn:disk:node1:nvme")?.severity).toBe("critical");
  });

  it("applies per-node overrides, smart swap, normalized load, reboot & WireGuard staleness", () => {
    const cfg = loadConfig({});
    cfg.thresholds.hysteresisSec = 0;
    cfg.nodeOverrides = {
      node1: { nodeTempWarnC: 82, nodeTempCritC: 90, nodeLoadPerCoreWarn: 3.5 },
    };
    const state = makeBaseState();
    state.nodes[0].tempC = 80; // tolerated on node1 due to 82 override
    state.nodes[0].load5 = 12; // 12 / 4 = 3.0 < 3.5 override -> tolerated
    state.nodes[0].swapPct = 95;
    state.nodes[0].memPct = 45; // low RAM, < 2GiB swap -> tolerated
    state.nodes[0].swapUsedGiB = 0.8;

    state.nodes.push({
      ...state.nodes[0],
      name: "remote1",
      isRemote: true,
      ip: "10.10.0.12",
      tempC: 80, // > 75 default warn!
      iowaitPct: 30,
      load5: 11, // 11 / 4 = 2.75 >= 2.5 warn
      swapPct: 88,
      memPct: 78, // triggers swap pressure
      uptimeSec: 300, // reboot
      wgLastHandshakeAgeSec: 600, // > 300s stale
    });

    const res = evaluateRules(state, cfg, db, hysteresis, 5000);
    const ids = res.activeIssues.map((i) => i.id);
    expect(ids).not.toContain("node:temp:node1");
    expect(ids).not.toContain("node:load:node1");
    expect(ids).not.toContain("node:swap:node1");
    expect(ids).toContain("node:temp:remote1");
    expect(ids).toContain("node:iowait:remote1");
    expect(ids).toContain("node:load:remote1");
    expect(ids).toContain("node:swap:remote1");
    expect(ids).toContain("node:reboot:remote1");
    expect(ids).toContain("node:wg:remote1");
  });

  it("parses WireGuard handshakes and CoreDNS histogram deltas accurately", () => {
    const now = 1_796_001_000_000;
    expect(parseWireGuardHandshakeAgeSec("-6795364578871345152", now)).toBeNull();
    expect(parseWireGuardHandshakeAgeSec("1796000970000000000", now)).toBe(30);

    const respRows = [
      { rcode: "NOERROR", _value: "950" },
      { rcode: "SERVFAIL", _value: "50" },
    ];
    const durRows = [
      { _field: "0.004", _value: "500" },
      { _field: "0.064", _value: "900" },
      { _field: "0.256", _value: "1000" },
      { _field: "+Inf", _value: "1000" },
    ];
    const healthRows = [{ _measurement: "coredns_panics_total", _value: "1" }];
    const core = summarizeCoreDnsRows(respRows, durRows, healthRows, 300);
    expect(core.online).toBe(true);
    expect(core.servfailCount5m).toBe(50);
    expect(core.servfailPct).toBe(5);
    expect(core.p95Ms).toBeGreaterThan(100);
    expect(core.panics15m).toBe(1);

    const cfg = loadConfig({});
    cfg.thresholds.hysteresisSec = 0;
    const state = makeBaseState();
    state.network.coredns = core;
    const res = evaluateRules(state, cfg, db, hysteresis, 5000);
    expect(res.activeIssues.map((i) => i.id)).toContain("net:coredns:panics");
    expect(res.activeIssues.map((i) => i.id)).toContain("net:coredns:servfail");
    expect(res.activeIssues.map((i) => i.id)).toContain("net:coredns:latency");
  });

  it("alerts on UniFi AP radio issues, Traefik per-router 4xx/5xx, CrowdSec surges, ZFS, NUT UPS, and parses metrics", () => {
    const nut = parseNutUpsVars(
      "cyberpower",
      "CyberPower",
      `VAR cyberpower ups.status "OB LB"\nVAR cyberpower battery.charge "18"\nVAR cyberpower ups.load "85"\nVAR cyberpower ups.model "Value2200E"\n`
    );
    expect(nut.onBattery).toBe(true);
    expect(nut.lowBattery).toBe(true);
    expect(nut.chargePct).toBe(18);
    expect(nut.loadPct).toBe(85);

    const nax = parseNetAlertXMetrics(
      "netalertx_connected_devices 42\nnetalertx_down_devices 2\nnetalertx_new_devices 1\n"
    );
    expect(nax.metricsAvailable).toBe(true);
    expect(nax.downDevices).toBe(2);

    const cfg = loadConfig({});
    cfg.thresholds.hysteresisSec = 0;
    const state = makeBaseState();
    state.zfsPools = [
      { host: "node1", pool: "tank", state: "DEGRADED", healthy: false, arcHitPct: 92, arcSizeBytes: 1e9, errors: 2 },
    ];
    state.ups = [nut];
    state.network.unifi.aps = [
      { name: "GarageAP", clients: 10, uplinkUp: false, maxChannelUtilPct: 82, txRetryPct: 65, worstBand: "2.4" },
    ];
    state.network.unifi.clientDropPct = 60;
    state.network.traefik.routers = [
      { router: "default-broken", requests: 50, rps: 0.2, error4xxPct: 40, error5xxPct: 5, p95Ms: 50 },
    ];
    state.network.crowdsec.newBans15m = 25;
    state.network.netalertx = {
      online: true,
      metricsAvailable: true,
      connectedDevices: 42,
      offlineDevices: 3,
      downDevices: 2,
      newDevices: 1,
    };

    const res = evaluateRules(state, cfg, db, hysteresis, 5000);
    const ids = res.activeIssues.map((i) => i.id);
    expect(ids).toContain("storage:zfs:node1:tank");
    expect(ids).toContain("storage:zfs:errors:node1:tank");
    expect(ids).toContain("system:ups:on-battery:cyberpower");
    expect(ids).toContain("system:ups:low-battery:cyberpower");
    expect(ids).toContain("system:ups:high-load:cyberpower");
    expect(ids).toContain("net:unifi:uplink:GarageAP");
    expect(ids).toContain("net:unifi:chanutil:GarageAP");
    expect(ids).toContain("net:unifi:txretry:GarageAP");
    expect(ids).toContain("net:unifi:client-drop");
    expect(ids).toContain("net:traefik:router:5xx:default-broken");
    expect(ids).toContain("net:traefik:router:4xx:default-broken");
    expect(ids).toContain("net:crowdsec:surge");
    expect(ids).toContain("net:netalertx:down");
    expect(ids).toContain("net:netalertx:new");
  });

  it("ignores stale Scrutiny drives, distinguishes NVMe vs HDD temps, and monitors deep Frigate/Z2M/HA health", () => {
    const matchers = compileIgnoreMatchers(["integration:mobile_app"]);
    expect(isEntityIgnored("device_tracker.pixel", matchers, "mobile_app")).toBe(true);
    expect(isEntityIgnored("sensor.power", matchers, "modbus")).toBe(false);

    const cfg = loadConfig({});
    cfg.thresholds.hysteresisSec = 0;
    const state = makeBaseState();
    state.scrutinyDrives = [
      {
        wwn: "old-dead",
        hostId: "website",
        deviceName: "/dev/sda",
        model: "Old Disk",
        serial: "0",
        protocol: "ATA",
        capacityBytes: 100,
        tempC: 60,
        status: "failed",
        smartStatus: "FAILED",
        powerOnHours: 10,
        updatedAt: "2025-01-01T00:00:00Z",
        stale: true,
      },
      {
        wwn: "node3-nvme",
        hostId: "node3",
        deviceName: "nvme0",
        model: "NVMe",
        serial: "1",
        protocol: "NVMe",
        capacityBytes: 100,
        tempC: 64, // < 70 NVMe threshold -> OK!
        status: "passed",
        smartStatus: "PASSED",
        powerOnHours: 10,
        updatedAt: new Date().toISOString(),
      },
    ];
    state.homeAssistant.staleSensors = [
      {
        entityId: "sensor.my_house_power",
        friendlyName: "My House Power",
        state: "1500",
        lastUpdated: new Date(Date.now() - 25 * 60_000).toISOString(),
        staleMinutes: 25,
      },
    ];
    state.haEcosystem.frigate = {
      online: true,
      coralInferenceMs: 12,
      coralTempC: 80,
      hasCoralDetector: false,
      detectorNames: ["cpu1"],
      recordingsPct: 95,
      recordingsFreeGiB: 10,
      shmPct: 90,
      shmFreeMiB: 200,
      memPct: 50,
      memUsedMiB: 7000,
      memLimitMiB: 15000,
      cameras: [
        { name: "gate", fps: 15, detectionFps: 5, processFps: 5, skippedFps: 4.0, stalls1h: 4, reconnects1h: 1, capturePid: 1, offline: false },
      ],
    };
    state.haEcosystem.zigbee2mqtt.devicesOffline = ["HallwayMotion"];
    state.haEcosystem.zigbee2mqtt.lowLqiDevices = [{ name: "SideDoor", lqi: 12 }];

    const res = evaluateRules(state, cfg, db, hysteresis, 5000);
    const ids = res.activeIssues.map((i) => i.id);
    expect(ids).not.toContain("scrutiny:failed:old-dead");
    expect(ids).not.toContain("scrutiny:temp:node3-nvme");
    expect(ids).toContain("ha:stale-sensor:sensor.my_house_power");
    expect(ids).toContain("eco:frigate:coral-missing");
    expect(ids).toContain("eco:frigate:coral-temp");
    expect(ids).toContain("eco:frigate:recordings");
    expect(ids).toContain("eco:frigate:shm");
    expect(ids).toContain("eco:frigate:cam-quality:gate");
    expect(ids).toContain("eco:z2m:offline-devices");
    expect(ids).toContain("eco:z2m:low-lqi");
    expect(res.activeIssues.find((i) => i.id === "eco:z2m:low-lqi")?.severity).toBe("info");
  });

  it("groups downstream alerts on a NotReady node and offline HA under root cause (anti-storm)", () => {
    const cfg = loadConfig({});
    cfg.thresholds.hysteresisSec = 0;
    const state = makeBaseState();
    state.nodes[0].ready = false;
    state.nodes[0].cpuPct = 99;
    state.pods.push({
      namespace: "default",
      name: "app-0",
      nodeName: "node1",
      phase: "Running",
      readyContainers: 0,
      totalContainers: 1,
      restarts: 5,
      reason: "CrashLoopBackOff",
      startedAt: new Date().toISOString(),
      cpuMillicores: 10,
      memMiB: 50,
      cpuLimitMillicores: null,
      memLimitMiB: null,
      cpuLimitPct: null,
      memLimitPct: null,
      containers: [{ name: "app", ready: false, restarts: 5, state: "waiting", reason: "CrashLoopBackOff" }],
    });
    state.longhornVolumes.push({
      name: "vol-j",
      namespace: "longhorn-system",
      pvcName: "pvc-j",
      state: "detached",
      robustness: "faulted",
      sizeBytes: 1000,
      actualSizeBytes: 500,
      replicasHealthy: 0,
      replicasTotal: 3,
      nodeId: "node1",
    });
    state.scrutinyDrives.push({
      wwn: "wwn-j",
      hostId: "node1",
      deviceName: "/dev/sda",
      model: "Disk",
      serial: "1",
      protocol: "ATA",
      capacityBytes: 1000,
      tempC: 40,
      status: "failed",
      smartStatus: "FAILED",
      powerOnHours: 10,
      updatedAt: null,
    });
    state.homeAssistant.connected = false;
    state.homeAssistant.failedIntegrations = [
      { entryId: "e1", domain: "tuya", title: "Tuya", state: "setup_retry" },
    ];

    const res = evaluateRules(state, cfg, db, hysteresis, 5000);
    const nodeIssue = res.activeIssues.find((i) => i.id === "node:notready:node1");
    expect(nodeIssue).toBeDefined();
    expect(nodeIssue?.suppressedCount).toBe(4);
    expect(nodeIssue?.groupedChildren?.map((c) => c.id)).toEqual(
      expect.arrayContaining([
        "node:cpu:node1",
        "pod:fail:default/app-0",
        "longhorn:faulted:vol-j",
        "scrutiny:failed:wwn-j",
      ])
    );
    expect(res.activeIssues.some((i) => i.id === "pod:fail:default/app-0")).toBe(false);

    const haIssue = res.activeIssues.find((i) => i.id === "ha:disconnected");
    expect(haIssue?.suppressedCount).toBe(1);
    expect(res.activeIssues.some((i) => i.id === "ha:integration:e1")).toBe(false);
  });

  it("deduplicates oscillating CoreDNS replicas via windowed max", () => {
    // Replica A has 7.38M, Replica B has 8.33M in start window; B grows to 8.336M in end window
    const startResp = [
      { rcode: "NOERROR", _value: "2400000" },
      { rcode: "NOERROR", _value: "2450000" },
      { rcode: "NXDOMAIN", _value: "9100000" },
      { rcode: "NXDOMAIN", _value: "9160000" },
      { rcode: "SERVFAIL", _value: "6" },
      { rcode: "SERVFAIL", _value: "15" },
    ];
    const endResp = [
      { rcode: "NOERROR", _value: "2401000" },
      { rcode: "NOERROR", _value: "2452500" }, // +2500 on max replica
      { rcode: "NXDOMAIN", _value: "9102000" },
      { rcode: "NXDOMAIN", _value: "9163500" }, // +3500 on max replica
      { rcode: "SERVFAIL", _value: "6" },
      { rcode: "SERVFAIL", _value: "15" }, // +0 on max replica!
    ];
    const startDur = [
      { _field: "0.00025", _value: "7386000" },
      { _field: "0.00025", _value: "8333000" },
      { _field: "0.008", _value: "11500000" },
      { _field: "0.008", _value: "11550000" },
      { _field: "0.064", _value: "11600000" },
      { _field: "+Inf", _value: "11600000" },
    ];
    const endDur = [
      { _field: "0.00025", _value: "7387000" },
      { _field: "0.00025", _value: "8337500" }, // +4500 / 6000 total -> p95 falls in 0.00025..0.008!
      { _field: "0.008", _value: "11503000" },
      { _field: "0.008", _value: "11555900" }, // +5900 / 6000 total
      { _field: "0.064", _value: "11606000" }, // +6000
      { _field: "+Inf", _value: "11606000" }, // +6000
    ];

    const summary = summarizeCoreDnsWindowRows(
      startResp,
      endResp,
      startDur,
      endDur,
      [],
      [],
      300
    );
    expect(summary.online).toBe(true);
    expect(summary.qps).toBe(20);
    expect(summary.servfailCount5m).toBe(0);
    expect(summary.p95Ms).toBeGreaterThan(0);
    expect(summary.p95Ms).toBeLessThan(8);
  });

  it("prefers kubelet filesystem usage over Longhorn actualSizeBytes and suppresses settled Unhealthy events", () => {
    const cfg = loadConfig({});
    const now = 1_700_000_000_000;
    const state = makeBaseState();

    // influxdb-pvc: 85% actualSize (noise), but only 70% real FS -> should NOT alert
    state.longhornVolumes.push({
      name: "pvc-influx",
      namespace: "longhorn-system",
      pvcName: "influxdb-pvc",
      pvcNamespace: "monitoring",
      state: "attached",
      robustness: "healthy",
      sizeBytes: 1000,
      actualSizeBytes: 860,
      fsUsedBytes: 700,
      fsCapacityBytes: 1000,
      replicasHealthy: 3,
      replicasTotal: 3,
      nodeId: "node1",
    });

    // filebrowser-pvc: 93% real FS -> SHOULD alert
    state.longhornVolumes.push({
      name: "pvc-filebrowser",
      namespace: "longhorn-system",
      pvcName: "filebrowser-pvc",
      pvcNamespace: "default",
      state: "attached",
      robustness: "healthy",
      sizeBytes: 1000,
      actualSizeBytes: 940,
      fsUsedBytes: 930,
      fsCapacityBytes: 1000,
      replicasHealthy: 3,
      replicasTotal: 3,
      nodeId: "node1",
    });

    // Settled pod with old startup Unhealthy probe event vs still-unready pod with Unhealthy event
    state.pods.push(
      {
        namespace: "monitoring",
        name: "cluster-dashboard-0",
        nodeName: "node1",
        phase: "Running",
        readyContainers: 2,
        totalContainers: 2,
        restarts: 0,
        startedAt: new Date(now - 600_000).toISOString(),
        cpuMillicores: 20,
        memMiB: 100,
        cpuLimitMillicores: null,
        memLimitMiB: null,
        cpuLimitPct: null,
        memLimitPct: null,
        containers: [],
      },
      {
        namespace: "default",
        name: "flaky-0",
        nodeName: "node1",
        phase: "Running",
        readyContainers: 0,
        totalContainers: 1,
        restarts: 1,
        startedAt: new Date(now - 600_000).toISOString(),
        cpuMillicores: 10,
        memMiB: 50,
        cpuLimitMillicores: null,
        memLimitMiB: null,
        cpuLimitPct: null,
        memLimitPct: null,
        containers: [],
      }
    );

    state.events = [
      {
        id: "ev-settled",
        namespace: "monitoring",
        involvedKind: "Pod",
        involvedName: "cluster-dashboard-0",
        type: "Warning",
        reason: "Unhealthy",
        message: "Readiness probe failed",
        count: 3,
        lastSeen: new Date(now - 120_000).toISOString(),
      },
      {
        id: "ev-still-bad",
        namespace: "default",
        involvedKind: "Pod",
        involvedName: "flaky-0",
        type: "Warning",
        reason: "Unhealthy",
        message: "Liveness probe failed",
        count: 4,
        lastSeen: new Date(now - 60_000).toISOString(),
      },
    ];

    const res = evaluateRules(state, cfg, db, hysteresis, now);
    const ids = res.activeIssues.map((i) => i.id);
    expect(ids).not.toContain("longhorn:full:pvc-influx");
    expect(ids).toContain("longhorn:full:pvc-filebrowser");
    expect(ids).not.toContain("k8s:event:monitoring/cluster-dashboard-0:Unhealthy");
    expect(ids).toContain("k8s:event:default/flaky-0:Unhealthy");
  });

  it("only marks a running VolSync sidecar restarting when its last restart was recent", () => {
    const now = Date.UTC(2026, 10, 30, 5, 45, 0);
    const base = {
      name: "backupvolumes",
      image: "ghcr.io/cjd/k8s-volsync:2026.11.20",
      imageID: "",
      ready: true,
    };

    expect(
      classifyVolsyncSidecarStatus(
        {
          ...base,
          restartCount: 0,
          state: { running: { startedAt: new Date(now - 3600_000) } },
        },
        now
      )
    ).toBe("healthy");

    expect(
      classifyVolsyncSidecarStatus(
        {
          ...base,
          restartCount: 3,
          state: { running: { startedAt: new Date(now - 29 * 86_400_000) } },
          lastState: {
            terminated: {
              exitCode: 255,
              finishedAt: new Date(now - 29 * 86_400_000),
            },
          },
        },
        now
      )
    ).toBe("healthy");

    expect(
      classifyVolsyncSidecarStatus(
        {
          ...base,
          restartCount: 2,
          state: { running: { startedAt: new Date(now - 5 * 60_000) } },
          lastState: {
            terminated: {
              exitCode: 1,
              finishedAt: new Date(now - 5 * 60_000),
            },
          },
        },
        now
      )
    ).toBe("restarting");

    expect(
      classifyVolsyncSidecarStatus(
        {
          ...base,
          ready: false,
          restartCount: 4,
          state: { waiting: { reason: "CrashLoopBackOff" } },
        },
        now
      )
    ).toBe("error");
  });

  it("evaluates pod resource limits per limited container without charging unlimited sidecar usage", () => {
    const res = computePodLimitUsage(
      [
        {
          name: "loki",
          resources: { limits: { memory: "768Mi" } },
        },
        {
          name: "backupvolumes",
        },
      ],
      new Map([
        ["loki", { cpuMillicores: 40, memMiB: 500 }],
        ["backupvolumes", { cpuMillicores: 10, memMiB: 150 }],
      ])
    );

    expect(res.memLimitMiB).toBe(768);
    expect(res.memLimitedUsageMiB).toBe(500);
    expect(res.memLimitPct).toBe(65.1);

    const multi = computePodLimitUsage(
      [
        {
          name: "sidecar",
          resources: { limits: { memory: "256Mi", cpu: "500m" } },
        },
        {
          name: "app",
          resources: { limits: { memory: "512Mi", cpu: "200m" } },
        },
      ],
      new Map([
        ["sidecar", { cpuMillicores: 50, memMiB: 64 }],
        ["app", { cpuMillicores: 190, memMiB: 480 }],
      ])
    );

    expect(multi.memLimitMiB).toBe(512);
    expect(multi.memLimitedUsageMiB).toBe(480);
    expect(multi.memLimitPct).toBe(93.8);
    expect(multi.cpuLimitMillicores).toBe(200);
    expect(multi.cpuLimitedUsageMillicores).toBe(190);
    expect(multi.cpuLimitPct).toBe(95);
  });

  it("treats only 'unavailable' (not 'unknown') HA entity state as unavailable", () => {
    expect(isUnavailableHaState("unavailable")).toBe(true);
    expect(isUnavailableHaState("unknown")).toBe(false);
    expect(isUnavailableHaState("on")).toBe(false);
  });

  it("ignores stale HA system_log errors older than haSystemLogMaxAgeMin", () => {
    const cfg = loadConfig({});
    const now = Date.UTC(2026, 10, 30, 8, 30, 0);
    const state = makeBaseState();
    state.homeAssistant.systemLogs = [
      {
        timestamp: new Date(now - 90 * 60_000).toISOString(),
        level: "ERROR",
        name: "homeassistant.components.wled",
        message: "Old transient timeout",
        count: 1,
      },
    ];

    const oldOnly = evaluateRules(state, cfg, db, hysteresis, now);
    expect(oldOnly.activeIssues.map((i) => i.id)).not.toContain("ha:system-log-errors");

    state.homeAssistant.systemLogs.push({
      timestamp: new Date(now - 10 * 60_000).toISOString(),
      level: "ERROR",
      name: "homeassistant.components.wled",
      message: "Recent timeout",
      count: 1,
    });
    const withRecent = evaluateRules(state, cfg, db, hysteresis, now);
    expect(withRecent.activeIssues.map((i) => i.id)).toContain("ha:system-log-errors");
  });

  it("alerts on Frigate camera quality only when poor, high stalls/reconnects, or sustained skip", () => {
    const cfg = loadConfig({});
    cfg.thresholds.hysteresisSec = 0;
    const state = makeBaseState();
    state.haEcosystem.frigate = {
      online: true,
      coralInferenceMs: 9.5,
      hasCoralDetector: true,
      detectorNames: ["coral_pci"],
      cameras: [
        {
          name: "driveway",
          fps: 5,
          detectionFps: 1,
          processFps: 5,
          skippedFps: 0,
          stalls1h: 12,
          reconnects1h: 0,
          connectionQuality: "excellent",
          offline: false,
        },
        {
          name: "sideyard",
          fps: 3,
          detectionFps: 1,
          processFps: 3,
          skippedFps: 0,
          stalls1h: 35,
          reconnects1h: 0,
          connectionQuality: "fair",
          offline: false,
        },
        {
          name: "garage",
          fps: 5,
          detectionFps: 1,
          processFps: 5,
          skippedFps: 0,
          stalls1h: 2,
          reconnects1h: 0,
          connectionQuality: "poor",
          offline: false,
        },
      ],
    };

    const res = evaluateRules(state, cfg, db, hysteresis, 5000);
    const ids = res.activeIssues.map((i) => i.id);
    expect(ids).not.toContain("eco:frigate:cam-quality:driveway");
    expect(ids).toContain("eco:frigate:cam-quality:sideyard");
    expect(ids).toContain("eco:frigate:cam-quality:garage");
    const garage = res.activeIssues.find((i) => i.id === "eco:frigate:cam-quality:garage");
    expect(garage?.metric).toBe("poor");
    expect(garage?.detail).toContain("quality=poor");
  });

  it("filters allowlisted offline ESPHome devices via esphomeIgnoreDevices", () => {
    const cfg = {
      ...loadConfig({}),
      esphomeIgnoreDevices: ["holiday-lights", "WorkshopPlug"],
    };
    const state = makeBaseState();
    state.haEcosystem.esphome.devicesTotal = 10;
    state.haEcosystem.esphome.devicesOnline = 7;
    state.haEcosystem.esphome.devicesOffline = ["holiday-lights", "workshopplug", "patiolight"];

    const res1 = evaluateRules(state, cfg, db, hysteresis, 1000);
    const offline1 = res1.activeIssues.find((i) => i.id === "eco:esphome:offline");
    expect(offline1?.severity).toBe("warning");
    expect(offline1?.title).toBe("1 ESPHome device(s) offline");
    expect(offline1?.detail).toBe("patiolight");

    state.haEcosystem.esphome.devicesOnline = 8;
    state.haEcosystem.esphome.devicesOffline = ["holiday-lights", "workshopplug"];
    const res2 = evaluateRules(state, cfg, db, hysteresis, 2000);
    expect(res2.activeIssues.some((i) => i.id === "eco:esphome:offline")).toBe(false);
  });

  it("excludes Loki query-audit echo callers in POD_ERROR_LOGQL without invalid LogQL syntax", () => {
    expect(POD_ERROR_LOGQL).toContain('!= "caller=metrics.go"');
    expect(POD_ERROR_LOGQL).toContain('!= "caller=engine.go"');
    expect(POD_ERROR_LOGQL).toContain('!= "caller=roundtrip.go"');
    expect(POD_ERROR_LOGQL).not.toContain("|!=");
  });

  it("builds targeted source deep links and log queries for warnings and errors", () => {
    const exploreUrl = buildGrafanaExploreUrl(
      "https://grafana.example.com/",
      "loki",
      '{job="podlogs", pod="webdb"}',
      "now-1h"
    );
    expect(exploreUrl.startsWith("https://grafana.example.com/explore?schemaVersion=1&panes=")).toBe(true);
    const panesParam = JSON.parse(decodeURIComponent(exploreUrl.split("panes=")[1]));
    expect(panesParam.a.datasource).toBe("loki");
    expect(panesParam.a.queries[0].expr).toBe('{job="podlogs", pod="webdb"}');
    expect(panesParam.a.range).toEqual({ from: "now-1h", to: "now" });

    const cfg = loadConfig({});
    const state = makeBaseState();
    state.nodes[0].cpuPct = 95;
    state.workloads.push({
      kind: "Deployment",
      namespace: "default",
      name: "nginx",
      desired: 1,
      ready: 0,
      available: 0,
      updated: 1,
      healthy: false,
    });
    state.cronJobs.push({
      namespace: "default",
      name: "backup-job",
      schedule: "30 3 * * *",
      suspend: false,
      active: 0,
      lastScheduleAt: null,
      lastSuccessfulAt: null,
      lastRunStatus: "failed",
    });
    state.longhornVolumes.push({
      name: "pvc-1234",
      namespace: "default",
      pvcName: "lidarr-pvc",
      pvcNamespace: "default",
      state: "attached",
      robustness: "healthy",
      sizeBytes: 1000,
      actualSizeBytes: 900,
      fsUsedBytes: 900,
      fsCapacityBytes: 1000,
      replicasHealthy: 3,
      replicasTotal: 3,
    });
    state.scrutinyDrives.push({
      wwn: "0x5000000000000001",
      hostId: "remote1",
      deviceName: "sdb",
      model: "CT480BX500SSD1",
      serial: "2105",
      protocol: "ATA",
      capacityBytes: 480,
      tempC: 35,
      status: "failed",
      smartStatus: "failed",
      powerOnHours: 100,
      updatedAt: null,
    });
    state.homeAssistant.lowBatteries.push({
      entityId: "sensor.front_gate_battery",
      friendlyName: "Front Gate Battery",
      levelPct: 5,
    });
    state.haEcosystem.frigate.cameras[0].offline = true;
    state.haEcosystem.frigate.cameras[0].fps = 0;
    state.loki.backupErrors = [
      {
        kind: "pod",
        namespace: "default",
        source: "webdb",
        container: "backupvolumes",
        count15m: 1,
        sampleLine: "appdb/app_error_log.ibd",
      },
    ];
    state.loki.podErrors = [
      {
        kind: "pod",
        namespace: "default",
        source: "jellyfin",
        count15m: 50,
        sampleLine: "Error in Probe Provider",
      },
    ];
    state.loki.systemdErrors = [
      {
        kind: "systemd",
        host: "node3",
        source: "k3s.service",
        count15m: 40,
      },
    ];

    evaluateRules(state, cfg, db, hysteresis, 1_000);
    const res = evaluateRules(state, cfg, db, hysteresis, 100_000);
    const byId = (id: string) => res.activeIssues.find((i) => i.id === id);

    const backupIssue = byId("loki:backup:default/webdb");
    expect(backupIssue?.deepLink).toContain("/explore?schemaVersion=1&panes=");
    const backupPanes = JSON.parse(
      decodeURIComponent(backupIssue!.deepLink!.split("panes=")[1])
    );
    expect(backupPanes.a.queries[0].expr).toContain(
      '{job="podlogs", namespace="default", pod="webdb", container="backupvolumes"}'
    );
    expect(backupIssue?.logQuery).toEqual({
      type: "pod",
      namespace: "default",
      pod: "webdb",
      container: "backupvolumes",
      filter: "backup",
      minutes: 60,
    });

    const podLokiIssue = byId("loki:pod:default/jellyfin");
    expect(podLokiIssue?.deepLink).toContain("/explore?schemaVersion=1&panes=");
    expect(podLokiIssue?.logQuery?.filter).toBe("errors");

    const sysLokiIssue = byId("loki:systemd:node3/k3s.service");
    expect(sysLokiIssue?.deepLink).toContain("/explore?schemaVersion=1&panes=");
    expect(sysLokiIssue?.logQuery).toEqual({
      type: "systemd",
      host: "node3",
      unit: "k3s.service",
      filter: "errors",
      minutes: 30,
    });

    expect(byId("node:cpu:node1")?.deepLink).toBe(
      "https://grafana.example.com/d/system-stats/system-stats?var-server=node1"
    );
    expect(byId("workload:down:Deployment:default/nginx")?.deepLink).toBe(
      "https://headlamp.example.com/c/main/deployments/default/nginx"
    );
    expect(byId("cronjob:failed:default/backup-job")?.deepLink).toBe(
      "https://headlamp.example.com/c/main/cronjobs/default/backup-job"
    );
    expect(byId("longhorn:full:pvc-1234")?.deepLink).toBe(
      "https://longhorn.example.com/#/volume/pvc-1234"
    );
    expect(byId("scrutiny:failed:0x5000000000000001")?.deepLink).toBe(
      "https://scrutiny.example.com/web/device/0x5000000000000001"
    );
    expect(byId("ha:battery:sensor.front_gate_battery")?.deepLink).toBe(
      "https://ha.example.com/history?entity_id=sensor.front_gate_battery"
    );
    expect(byId("eco:frigate:cam:front")?.deepLink).toBe(
      "https://frigate.example.com/#front"
    );
  });

  it("uses neutral defaults unless homelab overrides are configured", () => {
    const defaults = loadConfig({});
    expect(defaults.probes.registryProxyHost).toBe("");
    expect(defaults.nut.enabled).toBe(false);
    expect(defaults.volsyncAnnotation).toBe("volsync.io/sync");
    expect(defaults.deepLinks.grafanaLokiUid).toBe("loki");

    const custom = loadConfig({
      NUT_HOST: "10.0.0.10",
      REGISTRY_PROXY_HOST: "10.0.0.10",
      VOLSYNC_ANNOTATION: "volsync.custom.io/sync",
    });
    expect(custom.nut.enabled).toBe(true);
    expect(custom.nut.host).toBe("10.0.0.10");
    expect(custom.probes.registryProxyHost).toBe("10.0.0.10");
    expect(custom.volsyncAnnotation).toBe("volsync.custom.io/sync");

    custom.deepLinks.grafanaSystemStatsPath = "/d/custom-stats/host-overview";
    custom.deepLinks.grafanaTraefikPath = "/d/custom-traefik/ingress";
    const state = makeBaseState();
    state.nodes[0].cpuPct = 95;
    state.zfsPools = [
      { host: "node1", pool: "tank", state: "DEGRADED", healthy: false, arcHitPct: 90, arcSizeBytes: 1000, errors: 0 },
    ];
    state.network.traefik.error5xxPct = 5.0;

    evaluateRules(state, custom, db, hysteresis, 1_000);
    const res = evaluateRules(state, custom, db, hysteresis, 100_000);
    const byId = (id: string) => res.activeIssues.find((i) => i.id === id);

    expect(byId("node:cpu:node1")?.deepLink).toBe(
      "https://grafana.example.com/d/custom-stats/host-overview?var-server=node1"
    );
    expect(byId("storage:zfs:node1:tank")?.deepLink).toBe(
      "https://grafana.example.com/d/custom-stats/host-overview?var-server=node1"
    );
    expect(byId("net:traefik:5xx")?.deepLink).toBe(
      "https://grafana.example.com/d/custom-traefik/ingress"
    );
  });

  it("validates ignore patterns against ReDoS while permitting production pattern shapes", () => {
    const validPatterns = [
      "^sensor\\..*_last_boot$",
      "^update\\..*$",
      "^media_player\\..*$",
      "integration:appliance_ws",
      "integration:mobile_app",
      "^switch\\.cloud_(alexa|google)",
      "^select\\..*_playlist$",
      "_segment_",
      "^[^.]+\\.node_sensor_",
      "^(light\\.pc_(fan_a|fan_b|case)|fan\\.pc_(rear|front)_fan)$",
      "^[^.]+\\.ac_unit_",
      "^([^.]+\\.(office_)?arm_|number\\.hand_servo_[1-6]_position$)",
    ];
    for (const p of validPatterns) {
      expect(validateIgnorePattern(p), `expected valid: ${p}`).toEqual({ ok: true });
    }

    const invalidPatterns = [
      "",
      "a".repeat(201),
      "integration:bad target!",
      "(a+)+$",
      "([a-z]+)*",
      "(a{1,5}){3}",
      "a{100}",
      "(a)\\1",
      "(?=a)+",
      "[unclosed",
    ];
    for (const p of invalidPatterns) {
      expect(validateIgnorePattern(p).ok, `expected invalid: ${p}`).toBe(false);
    }
  });

  it("classifies Scrutiny bitmask status accurately", () => {
    expect(classifyScrutinyStatus(0)).toBe("passed");
    expect(classifyScrutinyStatus(1)).toBe("failed");
    expect(classifyScrutinyStatus(2)).toBe("failed");
    expect(classifyScrutinyStatus(3)).toBe("failed");
    expect(classifyScrutinyStatus(4)).toBe("warn");
  });

  it("guards Longhorn replica rebuild unless attached with a healthy running replica", async () => {
    const cfg = loadConfig({ LONGHORN_URL: "http://longhorn.example.test" });

    // Detached volume rejected before any replicaRemove call
    const detachedFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          state: "detached",
          replicas: [{ name: "rep-1", running: false, failedAt: "2026-12-01T00:00:00Z" }],
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", detachedFetch);
    try {
      await expect(
        longhornVolumeAction(null, null, cfg, "pvc-1234", "rebuild")
      ).rejects.toThrow("not attached");
      expect(detachedFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }

    // Attached volume with 0 healthy replicas rejected before any replicaRemove call
    const noHealthyFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          state: "attached",
          replicas: [{ name: "rep-1", running: false, failedAt: "2026-12-01T00:00:00Z" }],
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", noHealthyFetch);
    try {
      await expect(
        longhornVolumeAction(null, null, cfg, "pvc-1234", "rebuild")
      ).rejects.toThrow("no healthy running replica");
      expect(noHealthyFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }

    // Attached volume with 1 healthy replica and 1 failed replica removes only the failed replica
    const validFetch = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.includes("action=replicaRemove")) {
        return new Response("{}", { status: 200 });
      }
      return new Response(
        JSON.stringify({
          state: "attached",
          replicas: [
            { name: "rep-good", running: true, failedAt: "" },
            { name: "rep-bad", running: false, failedAt: "2026-12-01T00:00:00Z" },
          ],
        }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", validFetch);
    try {
      const msg = await longhornVolumeAction(null, null, cfg, "pvc-1234", "rebuild");
      expect(msg).toContain("Removed 1 failed replica(s)");
      expect(validFetch).toHaveBeenCalledTimes(2);
      const [, removeInit] = validFetch.mock.calls[1] as [string, RequestInit];
      expect(JSON.parse(String(removeInit.body))).toEqual({ name: "rep-bad" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("dispatches ntfy notifications via UTF-8 JSON body with Unicode punctuation", async () => {
    const cfg = loadConfig({
      NTFY_ENABLED: "true",
      NTFY_URL: "https://ntfy.example.com/",
      NTFY_TOPIC: "cluster-alerts",
      NTFY_TOKEN: "test-token",
      NTFY_MIN_SEVERITY: "warning",
    });
    const dispatcher = new NtfyDispatcher(db, () => cfg);
    const nowMs = 1_700_000_000_000;
    const unicodeIssue: Issue = {
      id: "node:cpu:node1",
      severity: "critical",
      domain: "nodes",
      source: "node1",
      title: "High CPU — node1 • 96%",
      detail: "Sustained CPU — ≥ 95% threshold",
      metric: "96.2%",
      deepLink: "https://grafana.example.com/d/system-stats",
      firstSeen: new Date(nowMs).toISOString(),
      lastSeen: new Date(nowMs).toISOString(),
    };

    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const sent = await dispatcher.dispatch([unicodeIssue], nowMs);
      expect(sent).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://ntfy.example.com");
      expect(init.headers).toEqual({
        "Content-Type": "application/json",
        Authorization: "Bearer test-token",
      });
      const body = JSON.parse(String(init.body));
      expect(body).toEqual({
        topic: "cluster-alerts",
        title: "[CRITICAL] High CPU — node1 • 96%",
        message: "node1: Sustained CPU — ≥ 95% threshold (96.2%)",
        priority: 5,
        tags: ["rotating_light", "kubernetes"],
        click: "https://grafana.example.com/d/system-stats",
      });
      expect(db.shouldSendNtfy("node:cpu:node1", "critical", 900, nowMs + 10_000)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
