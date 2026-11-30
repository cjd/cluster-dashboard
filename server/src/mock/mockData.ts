import type {
  BackupSummary,
  CronJobSummary,
  HaEcosystemState,
  HomeAssistantState,
  K8sEventItem,
  LokiErrorSummary,
  LonghornNodeDiskSummary,
  LonghornVolumeSummary,
  LogLine,
  NetworkState,
  NodeSparkPoint,
  NodeSummary,
  PodSummary,
  PvcSummary,
  ScrutinyDriveSummary,
  UpsSummary,
  WorkloadSummary,
  ZfsPoolSummary,
} from "@cluster-dashboard/shared";
import type { DashboardStore } from "../store.js";

function makeSpark(baseCpu: number, baseMem: number, baseTemp: number | null): NodeSparkPoint[] {
  const pts: NodeSparkPoint[] = [];
  const now = Date.now();
  for (let i = 29; i >= 0; i--) {
    const jitter = Math.sin(i * 0.7) * 4;
    pts.push({
      ts: new Date(now - i * 30_000).toISOString(),
      cpuPct: Number(Math.max(2, Math.min(99, baseCpu + jitter)).toFixed(1)),
      memPct: Number(Math.max(10, Math.min(99, baseMem + jitter * 0.4)).toFixed(1)),
      tempC: baseTemp !== null ? Number((baseTemp + jitter * 0.3).toFixed(1)) : null,
    });
  }
  return pts;
}

export class MockClusterSimulator {
  private readonly store: DashboardStore;
  private timer: NodeJS.Timeout | null = null;
  private tickCount = 0;

  private nodes: NodeSummary[];
  private pods: PodSummary[];
  private workloads: WorkloadSummary[];
  private cronJobs: CronJobSummary[];
  private events: K8sEventItem[];
  private argoApps = [
    {
      name: "k8s-services",
      namespace: "argocd",
      syncStatus: "Synced",
      healthStatus: "Healthy",
      outOfSyncSince: null,
      revision: "a4f9c2e1",
    },
  ];
  private certs = [
    {
      namespace: "default",
      name: "home-example-com",
      ready: true,
      notAfter: new Date(Date.now() + 58 * 86_400_000).toISOString(),
      daysRemaining: 58,
      dnsNames: ["*.example.com", "*.int.example.com"],
    },
  ];
  private pvcs: PvcSummary[];
  private longhornVolumes: LonghornVolumeSummary[];
  private longhornNodeDisks: LonghornNodeDiskSummary[];
  private scrutinyDrives: ScrutinyDriveSummary[];
  private backups: BackupSummary[];
  private zfsPools: ZfsPoolSummary[];
  private ups: UpsSummary[];
  private homeAssistant: HomeAssistantState;
  private haEcosystem: HaEcosystemState;
  private network: NetworkState;
  private loki: LokiErrorSummary;

  constructor(store: DashboardStore) {
    this.store = store;

    for (const [name, domain] of [
      ["kubernetes", "kubernetes"],
      ["influxdb", "system"],
      ["loki", "system"],
      ["homeassistant", "homeassistant"],
      ["ha-ecosystem", "homeassistant"],
      ["scrutiny", "storage"],
      ["crowdsec", "network"],
      ["probes", "network"],
    ] as const) {
      this.store.registerCollector(name, domain);
      this.store.recordCollectorResult(name, domain, true, 18);
    }

    this.nodes = [
      {
        name: "node1",
        roles: ["control-plane", "etcd"],
        isRemote: false,
        ip: "10.0.0.10",
        ready: true,
        unschedulable: false,
        conditions: [{ type: "Ready", status: "True" }],
        podCount: 24,
        cpuCores: 4,
        cpuPct: 31.4,
        iowaitPct: 2.4,
        memPct: 58.2,
        memUsedGiB: 18.6,
        memTotalGiB: 32,
        swapPct: 2.1,
        diskPct: 48.0,
        diskUsedGiB: 440,
        diskTotalGiB: 916,
        tempC: 46.5,
        load1: 1.42,
        load5: 1.31,
        netRxMbps: 42.3,
        netTxMbps: 38.7,
        uptimeSec: 1_842_000,
        kubeletVersion: "v1.31.4+k3s1",
        history: makeSpark(31, 58, 46.5),
      },
      {
        name: "node2",
        roles: ["control-plane", "etcd"],
        isRemote: false,
        ip: "10.0.0.11",
        ready: true,
        unschedulable: false,
        conditions: [{ type: "Ready", status: "True" }],
        podCount: 19,
        cpuCores: 4,
        cpuPct: 26.8,
        iowaitPct: 4.1,
        memPct: 64.5,
        memUsedGiB: 20.6,
        memTotalGiB: 32,
        swapPct: 1.4,
        diskPct: 51.2,
        diskUsedGiB: 230,
        diskTotalGiB: 450,
        tempC: 49.0,
        load1: 1.15,
        load5: 1.08,
        netRxMbps: 18.4,
        netTxMbps: 14.9,
        uptimeSec: 1_841_200,
        kubeletVersion: "v1.31.4+k3s1",
        history: makeSpark(27, 64, 49.0),
      },
      {
        name: "node3",
        roles: ["control-plane", "etcd"],
        isRemote: false,
        ip: "10.0.0.13",
        ready: true,
        unschedulable: false,
        conditions: [{ type: "Ready", status: "True" }],
        podCount: 22,
        cpuCores: 4,
        cpuPct: 29.2,
        iowaitPct: 3.2,
        memPct: 61.0,
        memUsedGiB: 19.5,
        memTotalGiB: 32,
        swapPct: 0.8,
        diskPct: 44.5,
        diskUsedGiB: 200,
        diskTotalGiB: 450,
        tempC: 44.0,
        load1: 0.98,
        load5: 1.04,
        netRxMbps: 21.1,
        netTxMbps: 19.2,
        uptimeSec: 1_840_900,
        kubeletVersion: "v1.31.4+k3s1",
        history: makeSpark(29, 61, 44.0),
      },
      {
        name: "node4",
        roles: ["worker"],
        isRemote: false,
        ip: "10.0.0.12",
        ready: true,
        unschedulable: false,
        conditions: [{ type: "Ready", status: "True" }],
        podCount: 18,
        cpuCores: 4,
        cpuPct: 44.6,
        iowaitPct: 1.8,
        memPct: 79.2,
        memUsedGiB: 25.3,
        memTotalGiB: 32,
        swapPct: 4.5,
        diskPct: 63.8,
        diskUsedGiB: 580,
        diskTotalGiB: 910,
        tempC: 53.2,
        load1: 2.34,
        load5: 2.18,
        netRxMbps: 68.5,
        netTxMbps: 24.1,
        uptimeSec: 1_210_500,
        kubeletVersion: "v1.31.4+k3s1",
        history: makeSpark(45, 79, 53.2),
      },
      {
        name: "remote1",
        roles: ["worker"],
        isRemote: true,
        ip: "10.10.0.12",
        ready: true,
        unschedulable: false,
        conditions: [{ type: "Ready", status: "True" }],
        podCount: 6,
        cpuCores: 4,
        cpuPct: 14.5,
        iowaitPct: 0.2,
        memPct: 42.0,
        memUsedGiB: 6.7,
        memTotalGiB: 16,
        swapPct: 0.0,
        diskPct: 37.5,
        diskUsedGiB: 90,
        diskTotalGiB: 240,
        tempC: 58.4,
        load1: 0.41,
        load5: 0.39,
        netRxMbps: 5.2,
        netTxMbps: 4.8,
        wgLastHandshakeAgeSec: 18,
        uptimeSec: 940_200,
        kubeletVersion: "v1.31.4+k3s1",
        history: makeSpark(14, 42, 58.4),
      },
      {
        name: "cloud-1",
        roles: ["worker"],
        isRemote: true,
        ip: "10.10.0.11",
        ready: true,
        unschedulable: false,
        conditions: [{ type: "Ready", status: "True" }],
        podCount: 5,
        cpuCores: 16,
        cpuPct: 18.3,
        iowaitPct: 0.1,
        memPct: 47.4,
        memUsedGiB: 3.8,
        memTotalGiB: 8,
        swapPct: 0.0,
        diskPct: 41.0,
        diskUsedGiB: 41,
        diskTotalGiB: 100,
        tempC: null,
        load1: 0.36,
        load5: 0.34,
        netRxMbps: 8.7,
        netTxMbps: 7.4,
        wgLastHandshakeAgeSec: 22,
        uptimeSec: 2_310_000,
        kubeletVersion: "v1.31.4+k3s1",
        history: makeSpark(18, 47, null),
      },
    ];

    this.pods = [
      {
        namespace: "default",
        name: "frigate-0",
        nodeName: "node4",
        phase: "Running",
        readyContainers: 1,
        totalContainers: 1,
        restarts: 0,
        startedAt: new Date(Date.now() - 86_400_000 * 5).toISOString(),
        cpuMillicores: 1850,
        memMiB: 13620,
        cpuLimitMillicores: 4000,
        memLimitMiB: 15360,
        cpuLimitPct: 46.3,
        memLimitPct: 88.7,
        volsyncStatus: "healthy",
        containers: [{ name: "frigate", ready: true, restarts: 0, state: "running" }],
      },
      {
        namespace: "default",
        name: "homeassistant-0",
        nodeName: "node2",
        phase: "Running",
        readyContainers: 1,
        totalContainers: 1,
        restarts: 0,
        startedAt: new Date(Date.now() - 86_400_000 * 7).toISOString(),
        cpuMillicores: 320,
        memMiB: 1980,
        cpuLimitMillicores: 2000,
        memLimitMiB: 4500,
        cpuLimitPct: 16.0,
        memLimitPct: 44.0,
        volsyncStatus: "healthy",
        containers: [{ name: "homeassist", ready: true, restarts: 0, state: "running" }],
      },
      {
        namespace: "default",
        name: "ha-mariadb-12-0",
        nodeName: "node3",
        phase: "Running",
        readyContainers: 2,
        totalContainers: 2,
        restarts: 0,
        startedAt: new Date(Date.now() - 86_400_000 * 12).toISOString(),
        cpuMillicores: 140,
        memMiB: 1240,
        cpuLimitMillicores: 3000,
        memLimitMiB: 2560,
        cpuLimitPct: 4.7,
        memLimitPct: 48.4,
        volsyncStatus: "healthy",
        containers: [
          { name: "ha-mariadb", ready: true, restarts: 0, state: "running" },
          { name: "ha-mariadb-backup", ready: true, restarts: 0, state: "running" },
        ],
      },
      {
        namespace: "monitoring",
        name: "influxdb-0",
        nodeName: "node3",
        phase: "Running",
        readyContainers: 1,
        totalContainers: 1,
        restarts: 0,
        startedAt: new Date(Date.now() - 86_400_000 * 9).toISOString(),
        cpuMillicores: 280,
        memMiB: 2940,
        cpuLimitMillicores: 2500,
        memLimitMiB: 6144,
        cpuLimitPct: 11.2,
        memLimitPct: 47.9,
        volsyncStatus: "healthy",
        containers: [{ name: "influxdb", ready: true, restarts: 0, state: "running" }],
      },
      {
        namespace: "default",
        name: "immich-machine-learning-7c8d9-xk2pl",
        nodeName: "node4",
        phase: "Running",
        readyContainers: 1,
        totalContainers: 1,
        restarts: 4,
        recentRestarts1h: 4,
        lastRestartAt: new Date(Date.now() - 300_000).toISOString(),
        startedAt: new Date(Date.now() - 3_600_000 * 6).toISOString(),
        cpuMillicores: 640,
        memMiB: 1620,
        cpuLimitMillicores: 2000,
        memLimitMiB: 4096,
        cpuLimitPct: 32.0,
        memLimitPct: 39.6,
        containers: [
          {
            name: "immich-machine-learning",
            ready: true,
            restarts: 4,
            state: "running",
            lastTerminationReason: "OOMKilled",
            lastRestartAt: new Date(Date.now() - 300_000).toISOString(),
          },
        ],
      },
      {
        namespace: "default",
        name: "forgejo-0",
        nodeName: "remote1",
        phase: "Running",
        readyContainers: 1,
        totalContainers: 1,
        restarts: 0,
        startedAt: new Date(Date.now() - 86_400_000 * 14).toISOString(),
        cpuMillicores: 45,
        memMiB: 310,
        cpuLimitMillicores: 1000,
        memLimitMiB: 1024,
        cpuLimitPct: 4.5,
        memLimitPct: 30.3,
        containers: [{ name: "forgejo", ready: true, restarts: 0, state: "running" }],
      },
    ];

    this.workloads = [
      { kind: "StatefulSet", namespace: "default", name: "homeassistant", desired: 1, ready: 1, available: 1, updated: 1, healthy: true },
      { kind: "StatefulSet", namespace: "default", name: "frigate", desired: 1, ready: 1, available: 1, updated: 1, healthy: true },
      { kind: "StatefulSet", namespace: "default", name: "esphome", desired: 1, ready: 1, available: 1, updated: 1, healthy: true },
      { kind: "StatefulSet", namespace: "default", name: "esphome-builder-1", desired: 1, ready: 1, available: 1, updated: 1, healthy: true },
      { kind: "StatefulSet", namespace: "default", name: "esphome-builder-2", desired: 1, ready: 1, available: 1, updated: 1, healthy: true },
      { kind: "StatefulSet", namespace: "default", name: "esphome-builder-3", desired: 1, ready: 1, available: 1, updated: 1, healthy: true },
      { kind: "StatefulSet", namespace: "monitoring", name: "influxdb", desired: 1, ready: 1, available: 1, updated: 1, healthy: true },
      { kind: "Deployment", namespace: "default", name: "traefik", desired: 2, ready: 2, available: 2, updated: 2, healthy: true },
    ];

    this.cronJobs = [
      {
        namespace: "default",
        name: "backup-job",
        schedule: "30 3 * * *",
        suspend: false,
        active: 0,
        lastScheduleAt: new Date(Date.now() - 3_600_000 * 14).toISOString(),
        lastSuccessfulAt: new Date(Date.now() - 3_600_000 * 14).toISOString(),
        lastRunStatus: "succeeded",
      },
      {
        namespace: "default",
        name: "ghcr-proxy-gc",
        schedule: "0 3 * * 0",
        suspend: false,
        active: 0,
        lastScheduleAt: new Date(Date.now() - 3_600_000 * 14).toISOString(),
        lastSuccessfulAt: new Date(Date.now() - 3_600_000 * 14).toISOString(),
        lastRunStatus: "succeeded",
      },
      {
        namespace: "default",
        name: "renovate",
        schedule: "0 * * * *",
        suspend: false,
        active: 0,
        lastScheduleAt: new Date(Date.now() - 1_800_000).toISOString(),
        lastSuccessfulAt: new Date(Date.now() - 1_800_000).toISOString(),
        lastRunStatus: "succeeded",
      },
      {
        namespace: "default",
        name: "unifi-dns-sync",
        schedule: "*/15 * * * *",
        suspend: false,
        active: 0,
        lastScheduleAt: new Date(Date.now() - 420_000).toISOString(),
        lastSuccessfulAt: new Date(Date.now() - 420_000).toISOString(),
        lastRunStatus: "succeeded",
      },
    ];

    this.events = [
      {
        id: "ev-1",
        namespace: "default",
        involvedKind: "Pod",
        involvedName: "immich-machine-learning-7c8d9-xk2pl",
        type: "Warning",
        reason: "BackOff",
        message: "Previous container exited due to OOMKilled",
        count: 4,
        lastSeen: new Date(Date.now() - 240_000).toISOString(),
      },
      {
        id: "ev-2",
        namespace: "longhorn-system",
        involvedKind: "Volume",
        involvedName: "pvc-paperless-data",
        type: "Warning",
        reason: "Degraded",
        message: "Volume has 2/3 healthy replicas; rebuilding on node3",
        count: 1,
        lastSeen: new Date(Date.now() - 120_000).toISOString(),
      },
    ];

    this.pvcs = [
      {
        namespace: "default",
        name: "ha-mariadb-12-pvc",
        phase: "Bound",
        storageClass: "longhorn",
        capacity: "30Gi",
        createdAt: new Date(Date.now() - 86_400_000 * 16).toISOString(),
      },
      {
        namespace: "monitoring",
        name: "influxdb-pvc",
        phase: "Bound",
        storageClass: "longhorn",
        capacity: "40Gi",
        createdAt: new Date(Date.now() - 86_400_000 * 9).toISOString(),
      },
    ];

    this.longhornVolumes = [
      {
        name: "pvc-ha-mariadb-12",
        namespace: "longhorn-system",
        pvcName: "ha-mariadb-12-pvc",
        pvcNamespace: "default",
        state: "attached",
        robustness: "healthy",
        sizeBytes: 30 * 1024 ** 3,
        actualSizeBytes: 8.4 * 1024 ** 3,
        replicasHealthy: 3,
        replicasTotal: 3,
        nodeId: "node3",
      },
      {
        name: "pvc-influxdb",
        namespace: "longhorn-system",
        pvcName: "influxdb-pvc",
        pvcNamespace: "monitoring",
        state: "attached",
        robustness: "healthy",
        sizeBytes: 40 * 1024 ** 3,
        actualSizeBytes: 14.2 * 1024 ** 3,
        replicasHealthy: 3,
        replicasTotal: 3,
        nodeId: "node3",
      },
      {
        name: "pvc-paperless-data",
        namespace: "longhorn-system",
        pvcName: "paperless-pvc",
        pvcNamespace: "default",
        state: "attached",
        robustness: "degraded",
        sizeBytes: 20 * 1024 ** 3,
        actualSizeBytes: 5.1 * 1024 ** 3,
        replicasHealthy: 2,
        replicasTotal: 3,
        nodeId: "node1",
      },
    ];

    this.longhornNodeDisks = [
      {
        node: "node3",
        diskName: "default-disk",
        diskPath: "/k8s/longhorn",
        ready: true,
        schedulable: true,
        availableBytes: 248 * 1024 ** 3,
        maximumBytes: 489 * 1024 ** 3,
        scheduledBytes: 183 * 1024 ** 3,
        availablePct: 50.7,
      },
      {
        node: "node2",
        diskName: "default-disk",
        diskPath: "/k8s/longhorn",
        ready: true,
        schedulable: true,
        availableBytes: 307 * 1024 ** 3,
        maximumBytes: 936 * 1024 ** 3,
        scheduledBytes: 388 * 1024 ** 3,
        availablePct: 32.8,
      },
    ];

    this.zfsPools = [
      {
        host: "node1",
        pool: "tank",
        state: "ONLINE",
        healthy: true,
        arcHitPct: 95.4,
        arcSizeBytes: 3.4 * 1024 ** 3,
        errors: 0,
      },
    ];

    this.ups = [
      {
        name: "cyberpower",
        model: "Value2200E",
        online: true,
        status: "OL",
        onBattery: false,
        lowBattery: false,
        replaceBattery: false,
        chargePct: 100,
        loadPct: 10,
        runtimeSec: 3280,
        inputVoltage: 243,
      },
    ];

    this.scrutinyDrives = [
      {
        wwn: "0x5002538e4012a111",
        hostId: "node1",
        deviceName: "/dev/nvme0n1",
        model: "Samsung SSD 980 PRO 1TB",
        serial: "S5GXNG0R",
        protocol: "NVMe",
        capacityBytes: 1000 * 1000 ** 3,
        tempC: 41,
        status: "passed",
        smartStatus: "PASSED",
        powerOnHours: 14220,
        updatedAt: new Date().toISOString(),
      },
      {
        wwn: "0x5000c500c1118822",
        hostId: "node1",
        deviceName: "/dev/sda",
        model: "ST12000VN0008-2YS101",
        serial: "ZHZ5B1KL",
        protocol: "ATA",
        capacityBytes: 12000 * 1000 ** 3,
        tempC: 37,
        status: "passed",
        smartStatus: "PASSED",
        powerOnHours: 24800,
        updatedAt: new Date().toISOString(),
      },
      {
        wwn: "0x5002538e4099b333",
        hostId: "node2",
        deviceName: "/dev/nvme0n1",
        model: "WD Black SN850X 1TB",
        serial: "23401A",
        protocol: "NVMe",
        capacityBytes: 1000 * 1000 ** 3,
        tempC: 43,
        status: "passed",
        smartStatus: "PASSED",
        powerOnHours: 11105,
        updatedAt: new Date().toISOString(),
      },
      {
        wwn: "0x5002538e4088c444",
        hostId: "node4",
        deviceName: "/dev/nvme0n1",
        model: "Crucial P3 Plus 1TB",
        serial: "2338E8",
        protocol: "NVMe",
        capacityBytes: 1000 * 1000 ** 3,
        tempC: 45,
        status: "passed",
        smartStatus: "PASSED",
        powerOnHours: 9840,
        updatedAt: new Date().toISOString(),
      },
    ];

    this.backups = [
      {
        name: "backup-job",
        kind: "cronjob",
        namespace: "default",
        target: "node1 /backups",
        status: "healthy",
        lastRunAt: new Date(Date.now() - 3_600_000 * 14).toISOString(),
        detail: "Nightly ZFS snapshot 03:30",
      },
      {
        name: "default/homeassistant-0",
        kind: "volsync-sidecar",
        namespace: "default",
        target: "homeassist",
        status: "healthy",
        lastRunAt: new Date(Date.now() - 86_400_000 * 7).toISOString(),
        detail: "Sidecar restarts: 0",
      },
      {
        name: "default/ha-mariadb-12-0",
        kind: "volsync-sidecar",
        namespace: "default",
        target: "ha-mariadb-12",
        status: "healthy",
        lastRunAt: new Date(Date.now() - 86_400_000 * 12).toISOString(),
        detail: "Sidecar restarts: 0",
      },
      {
        name: "monitoring/influxdb-0",
        kind: "volsync-sidecar",
        namespace: "monitoring",
        target: "influxdb",
        status: "healthy",
        lastRunAt: new Date(Date.now() - 86_400_000 * 9).toISOString(),
        detail: "Sidecar restarts: 0",
      },
    ];

    this.homeAssistant = {
      connected: true,
      version: "2026.11.3",
      totalEntities: 1428,
      onlineEntities: 1425,
      unavailableEntities: [
        {
          entityId: "sensor.patio_temp_battery",
          friendlyName: "Patio Temp Battery",
          state: "unavailable",
          domain: "sensor",
          integration: "esphome",
          lastChanged: new Date(Date.now() - 1800_000).toISOString(),
          ignored: false,
        },
        {
          entityId: "media_player.living_room_tv",
          friendlyName: "Living Room TV",
          state: "unavailable",
          domain: "media_player",
          integration: "webostv",
          lastChanged: new Date(Date.now() - 7200_000).toISOString(),
          ignored: true,
        },
      ],
      staleSensors: [],
      integrations: [
        { entryId: "cfg-esphome", domain: "esphome", title: "ESPHome", state: "loaded" },
        { entryId: "cfg-mqtt", domain: "mqtt", title: "Mosquitto MQTT", state: "loaded" },
        { entryId: "cfg-unifi", domain: "unifi", title: "UniFi Network", state: "loaded" },
        {
          entryId: "cfg-tuya",
          domain: "tuya",
          title: "Tuya Cloud",
          state: "setup_retry",
          reason: "Authentication timeout",
        },
      ],
      failedIntegrations: [
        {
          entryId: "cfg-tuya",
          domain: "tuya",
          title: "Tuya Cloud",
          state: "setup_retry",
          reason: "Authentication timeout",
        },
      ],
      repairs: [],
      systemLogs: [
        {
          timestamp: new Date(Date.now() - 180_000).toISOString(),
          level: "WARNING",
          name: "homeassistant.components.tuya",
          message: "Retrying setup for Tuya Cloud in 60s",
          count: 3,
        },
      ],
      lowBatteries: [
        {
          entityId: "sensor.front_door_lock_battery",
          friendlyName: "Front Door Lock Battery",
          levelPct: 16,
          lastChanged: new Date(Date.now() - 3600_000).toISOString(),
        },
      ],
      energy: {
        solarW: 4120,
        batteryW: -1840, // negative = charging
        batterySocPct: 78,
        gridW: -410, // negative = exporting
        houseW: 1870,
        circuits: {
          lightsW: 185,
          powerpointsW: 940,
          acW: 420,
          ovenW: 0,
        },
        updatedAt: new Date().toISOString(),
      },
    };

    this.haEcosystem = {
      frigate: {
        online: true,
        coralInferenceMs: 11.4,
        coralTempC: 64.5,
        hasCoralDetector: true,
        detectorNames: ["coral_pci"],
        recordingsPct: 79.3,
        recordingsFreeGiB: 102.4,
        shmPct: 61.8,
        shmFreeMiB: 1172,
        memPct: 88.7,
        memUsedMiB: 13620,
        memLimitMiB: 15360,
        cameras: [
          { name: "front_door", fps: 15.0, detectionFps: 5.0, processFps: 5.0, skippedFps: 0.0, reconnects1h: 0, stalls1h: 0, connectionQuality: "excellent", capturePid: 112, offline: false },
          { name: "driveway", fps: 15.0, detectionFps: 5.0, processFps: 5.0, skippedFps: 0.0, reconnects1h: 0, stalls1h: 0, connectionQuality: "excellent", capturePid: 118, offline: false },
          { name: "backyard", fps: 14.9, detectionFps: 4.8, processFps: 4.8, skippedFps: 0.1, reconnects1h: 0, stalls1h: 0, connectionQuality: "good", capturePid: 124, offline: false },
        ],
      },
      esphome: {
        online: true,
        devicesTotal: 22,
        devicesOnline: 21,
        devicesOffline: ["patio-sensor"],
        updatesAvailable: 2,
        buildersReady: 3,
        buildersTotal: 3,
      },
      zigbee2mqtt: {
        online: true,
        bridgeState: "online",
        devicesTotal: 34,
        devicesOffline: [],
        lowLqiDevices: [{ name: "Side Door", lqi: 18 }],
      },
      mqtt: {
        online: true,
        clientsConnected: 46,
        messagesRatePerSec: 38.4,
      },
      mariadb: {
        online: true,
        connections: 14,
        threadsRunning: 2,
        backupSidecarHealthy: true,
        lastBackupAt: new Date(Date.now() - 7200_000).toISOString(),
      },
    };

    this.network = {
      unifi: {
        online: true,
        apsOnline: 3,
        apsTotal: 3,
        switchesOnline: 2,
        switchesTotal: 2,
        clientsTotal: 74,
        wanRxMbps: 84.2,
        wanTxMbps: 22.6,
        wanLatencyMs: 9.4,
        aps: [
          { name: "OfficeAP", clients: 44, uplinkUp: true, maxChannelUtilPct: 18, txRetryPct: 25.2, worstBand: "2.4" },
          { name: "GarageAP", clients: 31, uplinkUp: true, maxChannelUtilPct: 18, txRetryPct: 30.5, worstBand: "2.4" },
          { name: "HallwayAP", clients: 17, uplinkUp: true, maxChannelUtilPct: 28, txRetryPct: 52.1, worstBand: "2.4" },
        ],
        clientDropPct: 2.0,
      },
      traefik: {
        online: true,
        totalRps: 24.8,
        error5xxPct: 0.08,
        p95Ms: 42,
        routers: [
          { router: "homeassistant", requests: 2460, rps: 8.2, error4xxPct: 0.1, error5xxPct: 0.0, p95Ms: 18 },
          { router: "frigate", requests: 1620, rps: 5.4, error4xxPct: 0.0, error5xxPct: 0.0, p95Ms: 36 },
          { router: "immich-server", requests: 1230, rps: 4.1, error4xxPct: 0.2, error5xxPct: 0.0, p95Ms: 54 },
          { router: "grafana", requests: 690, rps: 2.3, error4xxPct: 0.0, error5xxPct: 0.0, p95Ms: 28 },
        ],
      },
      crowdsec: {
        online: true,
        activeBans: 14,
        newBans15m: 2,
        topScenarios: [
          { scenario: "crowdsecurity/http-probing", count: 8 },
          { scenario: "crowdsecurity/http-bad-user-agent", count: 4 },
          { scenario: "crowdsecurity/http-crawl-non_statics", count: 2 },
        ],
        recentDecisions: [
          {
            id: 901,
            origin: "crowdsec",
            type: "ban",
            value: "203.0.113.42",
            scenario: "crowdsecurity/http-probing",
            duration: "3h42m",
          },
        ],
      },
      coredns: {
        online: true,
        qps: 42.5,
        servfailCount5m: 1,
        servfailPct: 0.01,
        nxdomainPct: 18.2,
        p95Ms: 3.8,
        panics15m: 0,
        forwardBroken15m: 0,
        healthFailures15m: 0,
      },
      probes: [
        { id: "dex", name: "Dex OIDC", target: "http://dex.default.svc:5558/healthz", kind: "http", ok: true, latencyMs: 6, statusCode: 200, checkedAt: new Date().toISOString(), consecutiveFailures: 0 },
        { id: "traefik-sso", name: "Traefik SSO", target: "http://traefik-sso.default.svc:4181/", kind: "http", ok: true, latencyMs: 8, statusCode: 307, checkedAt: new Date().toISOString(), consecutiveFailures: 0 },
        { id: "ghcr-proxy-docker", name: "Registry Docker", target: "http://10.0.0.10:5000/v2/", kind: "http", ok: true, latencyMs: 4, statusCode: 200, checkedAt: new Date().toISOString(), consecutiveFailures: 0 },
        { id: "nas-ssh", name: "VolSync NAS SSH", target: "nas.default.svc:12000", kind: "tcp", ok: true, latencyMs: 3, checkedAt: new Date().toISOString(), consecutiveFailures: 0 },
        { id: "qbittorrent-privoxy", name: "qBit VPN Privoxy", target: "qbittorrent.default.svc:8118", kind: "tcp", ok: true, latencyMs: 5, checkedAt: new Date().toISOString(), consecutiveFailures: 0 },
      ],
      netalertx: {
        online: true,
        metricsAvailable: false,
        connectedDevices: 0,
        offlineDevices: 0,
        downDevices: 0,
        newDevices: 0,
      },
    };

    this.loki = {
      online: true,
      totalErrors15m: 14,
      podErrors: [
        {
          kind: "pod",
          namespace: "default",
          source: "immich-machine-learning-7c8d9-xk2pl",
          count15m: 6,
          sampleLine: "ERROR: Worker exited unexpectedly (signal 9)",
        },
        {
          kind: "pod",
          namespace: "default",
          source: "traefik-5f8d8c78b-92lkp",
          count15m: 5,
          sampleLine: 'level=error msg="Skipping service endpoints: connection refused"',
        },
      ],
      systemdErrors: [
        {
          kind: "systemd",
          host: "node1",
          source: "iscsid.service",
          count15m: 3,
          sampleLine: "iscsid: Connection to discovery portal timed out",
        },
      ],
    };
  }

  start(): void {
    this.pushState();
    this.timer = setInterval(() => {
      this.tick();
    }, 5000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  tick(): void {
    this.tickCount += 1;
    const nowIso = new Date().toISOString();
    const wave = Math.sin(this.tickCount * 0.6);

    this.nodes = this.nodes.map((n, idx) => {
      const delta = Math.sin(this.tickCount * 0.5 + idx) * 2.5;
      const cpuPct = Number(Math.max(4, Math.min(96, n.cpuPct + delta * 0.6)).toFixed(1));
      const memPct = Number(Math.max(15, Math.min(96, n.memPct + delta * 0.15)).toFixed(1));
      const tempC =
        n.tempC !== null ? Number((n.tempC + delta * 0.2).toFixed(1)) : null;
      const history = [
        ...n.history.slice(-119),
        { ts: nowIso, cpuPct, memPct, tempC },
      ];
      return { ...n, cpuPct, memPct, tempC, history };
    });

    const solar = Math.max(0, Math.round(4120 + wave * 320));
    const house = Math.max(450, Math.round(1870 + Math.cos(this.tickCount * 0.4) * 220));
    const battery = -Math.round((solar - house) * 0.8);
    const grid = house + battery - solar;

    this.homeAssistant = {
      ...this.homeAssistant,
      energy: {
        ...this.homeAssistant.energy,
        solarW: solar,
        houseW: house,
        batteryW: battery,
        gridW: grid,
        updatedAt: nowIso,
      },
    };

    this.network = {
      ...this.network,
      traefik: {
        ...this.network.traefik,
        totalRps: Number((24.8 + wave * 3.1).toFixed(1)),
      },
    };

    this.pushState();
  }

  pushState(): void {
    this.store.setMockSnapshotParts({
      nodes: this.nodes,
      pods: this.pods,
      workloads: this.workloads,
      cronJobs: this.cronJobs,
      events: this.events,
      argoApps: this.argoApps,
      certs: this.certs,
      pvcs: this.pvcs,
      longhornVolumes: this.longhornVolumes,
      longhornNodeDisks: this.longhornNodeDisks,
      longhornCapacityPct: 42.6,
      longhornUsedBytes: 184 * 1024 ** 3,
      longhornTotalBytes: 432 * 1024 ** 3,
      scrutinyDrives: this.scrutinyDrives,
      backups: this.backups,
      zfsPools: this.zfsPools,
      ups: this.ups,
      homeAssistant: this.homeAssistant,
      haEcosystem: this.haEcosystem,
      network: this.network,
      loki: this.loki,
    });
  }

  getMockLogs(target: string): LogLine[] {
    const now = Date.now();
    return [
      { ts: new Date(now - 5000).toISOString(), level: "info", line: `[${target}] Heartbeat ok; worker pool active` },
      { ts: new Date(now - 25_000).toISOString(), level: "warning", line: `[${target}] Transient upstream timeout, retrying in 2s` },
      { ts: new Date(now - 45_000).toISOString(), level: "error", line: `[${target}] Mock error sample: upstream dial tcp timeout` },
      { ts: new Date(now - 90_000).toISOString(), level: "info", line: `[${target}] Configuration reloaded successfully` },
    ];
  }

  // Stateful mock action handlers
  deletePod(namespace: string, pod: string): string {
    this.pods = this.pods.map((p) =>
      p.namespace === namespace && p.name === pod
        ? { ...p, restarts: 0, phase: "Running", reason: undefined }
        : p
    );
    this.pushState();
    return `Deleted mock pod ${namespace}/${pod} (recreated cleanly)`;
  }

  restartWorkload(kind: string, namespace: string, name: string): string {
    this.workloads = this.workloads.map((w) =>
      w.kind === kind && w.namespace === namespace && w.name === name
        ? { ...w, ready: w.desired, healthy: true }
        : w
    );
    this.pushState();
    return `Triggered rollout restart for mock ${kind} ${namespace}/${name}`;
  }

  triggerCronJob(namespace: string, name: string): string {
    this.cronJobs = this.cronJobs.map((c) =>
      c.namespace === namespace && c.name === name
        ? { ...c, lastScheduleAt: new Date().toISOString(), lastRunStatus: "succeeded" }
        : c
    );
    this.pushState();
    return `Triggered mock CronJob ${namespace}/${name}`;
  }

  setNodeCordon(node: string, unschedulable: boolean): string {
    this.nodes = this.nodes.map((n) =>
      n.name === node ? { ...n, unschedulable } : n
    );
    this.pushState();
    return `${unschedulable ? "Cordoned" : "Uncordoned"} mock node ${node}`;
  }

  syncArgo(name: string): string {
    this.argoApps = this.argoApps.map((a) =>
      a.name === name ? { ...a, syncStatus: "Synced", healthStatus: "Healthy" } : a
    );
    this.pushState();
    return `Synced mock ArgoCD app ${name}`;
  }

  longhornAction(volume: string, op: "salvage" | "rebuild"): string {
    this.longhornVolumes = this.longhornVolumes.map((v) =>
      v.name === volume ? { ...v, robustness: "healthy", replicasHealthy: v.replicasTotal } : v
    );
    this.pushState();
    return `Executed mock Longhorn ${op} on ${volume}`;
  }

  reloadHaIntegration(entryId: string): string {
    this.homeAssistant = {
      ...this.homeAssistant,
      integrations: this.homeAssistant.integrations.map((i) =>
        i.entryId === entryId ? { ...i, state: "loaded", reason: undefined } : i
      ),
      failedIntegrations: this.homeAssistant.failedIntegrations.filter(
        (i) => i.entryId !== entryId
      ),
    };
    this.pushState();
    return `Reloaded mock HA config entry ${entryId}`;
  }
}
