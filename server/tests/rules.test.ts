import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadConfig } from "../src/config.js";
import { DashboardDatabase } from "../src/db/database.js";
import {
  formatTraefikRouterName,
  parseFluxCsv,
  summarizeTraefikRows,
} from "../src/collectors/influx.js";
import {
  compileIgnoreMatchers,
  evaluateRules,
  HysteresisTracker,
  isEntityIgnored,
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
    argoApps: [],
    certs: [],
    longhornVolumes: [],
    scrutinyDrives: [],
    backups: [],
    homeAssistant: {
      connected: true,
      version: "2026.11.3",
      totalEntities: 100,
      onlineEntities: 100,
      unavailableEntities: [],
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
        memPct: 50,
        memUsedMiB: 7000,
        memLimitMiB: 15000,
        cameras: [{ name: "front", fps: 15, detectionFps: 5, processFps: 5, capturePid: 1, offline: false }],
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
      zigbee2mqtt: { online: true, bridgeState: "online", devicesTotal: 10, devicesOffline: [] },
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
      },
      traefik: { online: true, totalRps: 10, error5xxPct: 0, p95Ms: 30, routers: [] },
      crowdsec: { online: true, activeBans: 0, topScenarios: [], recentDecisions: [] },
    },
    loki: { online: true, totalErrors15m: 0, podErrors: [], systemdErrors: [] },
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
    state.pods.push({
      namespace: "default",
      name: "bad-pod-0",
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
      hostId: "node1",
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
});
