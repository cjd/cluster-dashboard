import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { DeepLinks, Severity } from "@cluster-dashboard/shared";

export interface ThresholdConfig {
  nodeCpuWarnPct: number;
  nodeCpuCritPct: number;
  nodeMemWarnPct: number;
  nodeMemCritPct: number;
  nodeDiskWarnPct: number;
  nodeDiskCritPct: number;
  nodeTempWarnC: number;
  nodeTempCritC: number;
  nodeIowaitWarnPct: number;
  nodeIowaitCritPct: number;
  nodeSwapWarnPct: number;
  nodeSwapMemFloorPct: number;
  nodeLoadPerCoreWarn: number;
  nodeLoadPerCoreCrit: number;
  nodeNetErrorsWarnPerMin: number;
  nodeNetDropsWarnPerMin: number;
  nodeRebootWarnSec: number;
  wgHandshakeWarnSec: number;
  podRestartsWarn: number;
  podRestartWindowMin: number;
  podMemLimitWarnPct: number;
  podCpuLimitWarnPct: number;
  podPendingWarnSec: number;
  k8sEventWindowMin: number;
  k8sEventWarnCount: number;
  argoOutOfSyncWarnMin: number;
  certWarnDays: number;
  certCritDays: number;
  longhornVolFullWarnPct: number;
  longhornVolFullCritPct: number;
  longhornNodeDiskMinAvailWarnPct: number;
  longhornNodeDiskMinAvailCritPct: number;
  driveTempWarnC: number;
  driveNvmeTempWarnC: number;
  scrutinyStaleDays: number;
  traefik5xxWarnPct: number;
  traefik4xxWarnPct: number;
  traefikRouterMinRequests: number;
  traefikP95WarnMs: number;
  traefikP95MinRequests: number;
  corednsServfailWarnPct: number;
  corednsP95WarnMs: number;
  unifiChannelUtilWarnPct: number;
  unifiTxRetryWarnPct: number;
  unifiClientDropWarnPct: number;
  crowdsecBanSurgeWarn15m: number;
  lokiPodErrorsWarn15m: number;
  lokiSystemdErrorsWarn15m: number;
  frigateCoralWarnMs: number;
  frigateCoralCritMs: number;
  frigateCoralTempWarnC: number;
  frigateCoralTempCritC: number;
  frigateRecordingsWarnPct: number;
  frigateRecordingsCritPct: number;
  frigateShmWarnPct: number;
  frigateShmCritPct: number;
  frigateSkippedFpsWarn: number;
  frigateStallsWarn1h?: number;
  frigateReconnectsWarn1h?: number;
  z2mLowLqiWarn: number;
  haStaleCoreSensorMin: number;
  haBatteryLowPct: number;
  haBatterySocWarnPct: number;
  haBatterySocCritPct: number;
  haHouseLoadWarnW: number;
  haUnavailableWarnCount: number;
  haSystemLogMaxAgeMin?: number;
  upsBatteryWarnPct: number;
  upsLoadWarnPct: number;
  hysteresisSec: number;
}

export type NodeThresholdOverrides = Partial<
  Pick<
    ThresholdConfig,
    | "nodeCpuWarnPct"
    | "nodeCpuCritPct"
    | "nodeMemWarnPct"
    | "nodeMemCritPct"
    | "nodeDiskWarnPct"
    | "nodeDiskCritPct"
    | "nodeTempWarnC"
    | "nodeTempCritC"
    | "nodeIowaitWarnPct"
    | "nodeIowaitCritPct"
    | "nodeSwapWarnPct"
    | "nodeLoadPerCoreWarn"
    | "nodeLoadPerCoreCrit"
  >
>;

export interface NtfyConfig {
  enabled: boolean;
  url: string;
  topic: string;
  token: string;
  minSeverity: Severity;
  cooldownSeconds: number;
}

export interface AppConfig {
  port: number;
  dataDir: string;
  configPath: string | null;
  mockMode: boolean;
  mockUser: string;
  adminUsers: string[];
  influx: {
    url: string;
    org: string;
    token: string;
    telegrafBucket: string;
    unifiBucket: string;
    traefikBucket: string;
    corednsBucket: string;
  };
  loki: {
    url: string;
  };
  ha: {
    url: string;
    wsUrl: string;
    token: string;
  };
  frigate: {
    url: string;
  };
  esphome: {
    url: string;
  };
  mqtt: {
    url: string;
    username: string;
    password: string;
  };
  mariadb: {
    host: string;
    port: number;
    user: string;
    password: string;
    database: string;
  };
  scrutiny: {
    url: string;
  };
  longhorn: {
    apiUrl: string;
  };
  argocd: {
    url: string;
    token: string;
  };
  crowdsec: {
    url: string;
    bouncerKey: string;
  };
  nut: {
    enabled: boolean;
    host: string;
    port: number;
  };
  netalertx: {
    url: string;
    uiUrl: string;
    apiToken: string;
  };
  ntfy: NtfyConfig;
  probes: {
    registryProxyHost: string;
  };
  volsyncAnnotation: string;
  thresholds: ThresholdConfig;
  nodeOverrides: Record<string, NodeThresholdOverrides>;
  cronJobMaxAgeHours: Record<string, number>;
  haIgnorePatterns: string[];
  esphomeIgnoreDevices: string[];
  deepLinks: DeepLinks;
}

interface RawYamlConfig {
  adminUsers?: string[];
  thresholds?: Partial<ThresholdConfig>;
  nodeOverrides?: Record<string, NodeThresholdOverrides>;
  cronJobMaxAgeHours?: Record<string, number>;
  haIgnorePatterns?: string[];
  esphomeIgnoreDevices?: string[];
  deepLinks?: Partial<DeepLinks>;
  ntfy?: Partial<NtfyConfig>;
  probes?: {
    registryProxyHost?: string;
  };
  volsyncAnnotation?: string;
}

const DEFAULT_THRESHOLDS: ThresholdConfig = {
  nodeCpuWarnPct: 85,
  nodeCpuCritPct: 95,
  nodeMemWarnPct: 85,
  nodeMemCritPct: 92,
  nodeDiskWarnPct: 80,
  nodeDiskCritPct: 90,
  nodeTempWarnC: 75,
  nodeTempCritC: 85,
  nodeIowaitWarnPct: 25,
  nodeIowaitCritPct: 45,
  nodeSwapWarnPct: 80,
  nodeSwapMemFloorPct: 70,
  nodeLoadPerCoreWarn: 2.5,
  nodeLoadPerCoreCrit: 4.0,
  nodeNetErrorsWarnPerMin: 10,
  nodeNetDropsWarnPerMin: 100,
  nodeRebootWarnSec: 900,
  wgHandshakeWarnSec: 300,
  podRestartsWarn: 3,
  podRestartWindowMin: 60,
  podMemLimitWarnPct: 85,
  podCpuLimitWarnPct: 90,
  podPendingWarnSec: 120,
  k8sEventWindowMin: 30,
  k8sEventWarnCount: 3,
  argoOutOfSyncWarnMin: 15,
  certWarnDays: 30,
  certCritDays: 14,
  longhornVolFullWarnPct: 85,
  longhornVolFullCritPct: 95,
  longhornNodeDiskMinAvailWarnPct: 15,
  longhornNodeDiskMinAvailCritPct: 10,
  driveTempWarnC: 55,
  driveNvmeTempWarnC: 70,
  scrutinyStaleDays: 7,
  traefik5xxWarnPct: 1.0,
  traefik4xxWarnPct: 25,
  traefikRouterMinRequests: 15,
  traefikP95WarnMs: 2000,
  traefikP95MinRequests: 10,
  corednsServfailWarnPct: 2.0,
  corednsP95WarnMs: 100,
  unifiChannelUtilWarnPct: 75,
  unifiTxRetryWarnPct: 60,
  unifiClientDropWarnPct: 50,
  crowdsecBanSurgeWarn15m: 20,
  lokiPodErrorsWarn15m: 25,
  lokiSystemdErrorsWarn15m: 25,
  frigateCoralWarnMs: 30,
  frigateCoralCritMs: 50,
  frigateCoralTempWarnC: 75,
  frigateCoralTempCritC: 85,
  frigateRecordingsWarnPct: 85,
  frigateRecordingsCritPct: 93,
  frigateShmWarnPct: 85,
  frigateShmCritPct: 95,
  frigateSkippedFpsWarn: 2.0,
  frigateStallsWarn1h: 30,
  frigateReconnectsWarn1h: 5,
  z2mLowLqiWarn: 25,
  haStaleCoreSensorMin: 15,
  haBatteryLowPct: 20,
  haBatterySocWarnPct: 15,
  haBatterySocCritPct: 8,
  haHouseLoadWarnW: 7000,
  haUnavailableWarnCount: 1,
  haSystemLogMaxAgeMin: 60,
  upsBatteryWarnPct: 50,
  upsLoadWarnPct: 80,
  hysteresisSec: 90,
};

const DEFAULT_CRONJOB_MAX_AGE_HOURS: Record<string, number> = {
  "backup-job": 26,
  "unifi-dns-sync": 1,
  renovate: 3,
  "ghcr-proxy-gc": 192,
  "longhorn-stale-replica-cleanup": 2,
  trimjob: 26,
};

const DEFAULT_DEEP_LINKS: DeepLinks = {
  headlamp: "https://headlamp.example.com",
  grafana: "https://grafana.example.com",
  grafanaLokiUid: "loki",
  grafanaSystemStatsPath: "/d/system-stats/system-stats",
  grafanaTraefikPath: "/d/traefik/traefik",
  argocd: "https://argocd.example.com",
  longhorn: "https://longhorn.example.com",
  scrutiny: "https://scrutiny.example.com",
  homeassistant: "https://ha.example.com",
  frigate: "https://frigate.example.com",
  esphome: "https://esphome.example.com",
  zigbee2mqtt: "https://z2m.example.com",
  traefik: "https://traefik.example.com",
  unifi: "https://unifi.example.com",
};

const DEFAULT_HA_IGNORE_PATTERNS: string[] = [
  "^sensor\\..*_last_boot$",
  "^update\\..*$",
  "^media_player\\..*$",
];

function parseNumber(val: string | undefined, fallback: number): number {
  if (!val) return fallback;
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function deriveWsUrl(httpUrl: string): string {
  if (httpUrl.startsWith("https://")) {
    return `wss://${httpUrl.slice("https://".length).replace(/\/$/, "")}/api/websocket`;
  }
  if (httpUrl.startsWith("http://")) {
    return `ws://${httpUrl.slice("http://".length).replace(/\/$/, "")}/api/websocket`;
  }
  return `${httpUrl.replace(/\/$/, "")}/api/websocket`;
}

function readYamlConfig(configPath: string | null): RawYamlConfig {
  if (!configPath) return {};
  try {
    if (!fs.existsSync(configPath)) return {};
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = yaml.load(raw);
    if (parsed && typeof parsed === "object") {
      return parsed as RawYamlConfig;
    }
  } catch (err) {
    console.warn(`[config] Failed to read YAML config at ${configPath}:`, err);
  }
  return {};
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const configPath = env.CONFIG_PATH?.trim() || null;
  const fileCfg = readYamlConfig(configPath);

  const envAdminUsers = env.ADMIN_USERS
    ? env.ADMIN_USERS.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

  const haUrl = (env.HA_URL || "http://homeassist.default:80").replace(/\/$/, "");
  const nutHost = (env.NUT_HOST || "").trim();

  return {
    port: parseNumber(env.PORT, 8080),
    dataDir: path.resolve(env.DATA_DIR || "./data"),
    configPath,
    mockMode: env.MOCK_MODE === "true",
    mockUser: env.MOCK_USER || "admin@example.com",
    adminUsers:
      envAdminUsers ??
      fileCfg.adminUsers ?? ["admin@example.com"],
    influx: {
      url: (env.INFLUX_URL || "http://influxdb.monitoring.svc:8086").replace(/\/$/, ""),
      org: env.INFLUX_ORG || "Home",
      token: env.INFLUX_TOKEN || "",
      telegrafBucket: env.INFLUX_TELEGRAF_BUCKET || "telegraf",
      unifiBucket: env.INFLUX_UNIFI_BUCKET || "unifi",
      traefikBucket: env.INFLUX_TRAEFIK_BUCKET || "traefik",
      corednsBucket: env.INFLUX_COREDNS_BUCKET || "coredns",
    },
    loki: {
      url: (env.LOKI_URL || "http://loki.monitoring.svc:3100").replace(/\/$/, ""),
    },
    ha: {
      url: haUrl,
      wsUrl: env.HA_WS_URL || deriveWsUrl(haUrl),
      token: env.HA_TOKEN || "",
    },
    frigate: {
      url: (env.FRIGATE_URL || "http://frigate.default.svc:5000").replace(/\/$/, ""),
    },
    esphome: {
      url: (env.ESPHOME_URL || "http://esphome.default.svc:6052").replace(/\/$/, ""),
    },
    mqtt: {
      url: env.MQTT_URL || "mqtt://mqtt.default.svc:1883",
      username: env.MQTT_USER || "",
      password: env.MQTT_PASSWORD || "",
    },
    mariadb: {
      host: env.MARIADB_HOST || "ha-mariadb.default.svc",
      port: parseNumber(env.MARIADB_PORT, 3306),
      user: env.MARIADB_USER || "",
      password: env.MARIADB_PASSWORD || "",
      database: env.MARIADB_DATABASE || "homeassistant",
    },
    scrutiny: {
      url: (env.SCRUTINY_URL || "http://scrutiny.monitoring.svc:8080").replace(/\/$/, ""),
    },
    longhorn: {
      apiUrl: (
        env.LONGHORN_API_URL || "http://longhorn-backend.longhorn-system.svc:9500"
      ).replace(/\/$/, ""),
    },
    argocd: {
      url: (env.ARGOCD_URL || "http://argocd-server.argocd.svc:80").replace(/\/$/, ""),
      token: env.ARGOCD_TOKEN || "",
    },
    crowdsec: {
      url: (
        env.CROWDSEC_URL || "http://crowdsec-service.default.svc.cluster.local:8080"
      ).replace(/\/$/, ""),
      bouncerKey: env.CROWDSEC_BOUNCER_KEY || "",
    },
    nut: {
      enabled: env.NUT_ENABLED !== "false" && Boolean(nutHost),
      host: nutHost,
      port: parseNumber(env.NUT_PORT, 3493),
    },
    netalertx: {
      url: (env.NETALERTX_URL || "http://netalertx.default.svc:20212").replace(/\/$/, ""),
      uiUrl: (env.NETALERTX_UI_URL || "http://netalertx.default.svc:20211").replace(/\/$/, ""),
      apiToken: env.NETALERTX_API_TOKEN || "",
    },
    ntfy: {
      enabled:
        env.NTFY_ENABLED !== undefined
          ? env.NTFY_ENABLED === "true"
          : Boolean(fileCfg.ntfy?.enabled ?? false),
      url: (env.NTFY_URL || fileCfg.ntfy?.url || "http://ntfy.default.svc:80").replace(
        /\/$/,
        ""
      ),
      topic: env.NTFY_TOPIC || fileCfg.ntfy?.topic || "cluster-alerts",
      token: env.NTFY_TOKEN || fileCfg.ntfy?.token || "",
      minSeverity:
        (env.NTFY_MIN_SEVERITY as Severity | undefined) ||
        fileCfg.ntfy?.minSeverity ||
        "critical",
      cooldownSeconds: parseNumber(
        env.NTFY_COOLDOWN_SECONDS,
        fileCfg.ntfy?.cooldownSeconds ?? 900
      ),
    },
    probes: {
      registryProxyHost: (
        env.REGISTRY_PROXY_HOST ||
        fileCfg.probes?.registryProxyHost ||
        ""
      ).trim(),
    },
    volsyncAnnotation: (
      env.VOLSYNC_ANNOTATION ||
      fileCfg.volsyncAnnotation ||
      "volsync.io/sync"
    ).trim(),
    thresholds: {
      ...DEFAULT_THRESHOLDS,
      ...(fileCfg.thresholds || {}),
    },
    nodeOverrides: fileCfg.nodeOverrides || {},
    cronJobMaxAgeHours: {
      ...DEFAULT_CRONJOB_MAX_AGE_HOURS,
      ...(fileCfg.cronJobMaxAgeHours || {}),
    },
    haIgnorePatterns: fileCfg.haIgnorePatterns ?? DEFAULT_HA_IGNORE_PATTERNS,
    esphomeIgnoreDevices: fileCfg.esphomeIgnoreDevices ?? [],
    deepLinks: {
      ...DEFAULT_DEEP_LINKS,
      ...(fileCfg.deepLinks || {}),
    },
  };
}

export function watchConfigFile(
  configPath: string | null,
  onReload: (cfg: AppConfig) => void
): () => void {
  if (!configPath) return () => {};
  const listener = () => {
    onReload(loadConfig());
  };
  fs.watchFile(configPath, { interval: 10_000, persistent: false }, listener);
  return () => {
    fs.unwatchFile(configPath, listener);
  };
}
