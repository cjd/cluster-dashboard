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
  podRestartsWarn: number;
  podRestartWindowMin: number;
  podMemLimitWarnPct: number;
  podPendingWarnSec: number;
  argoOutOfSyncWarnMin: number;
  certWarnDays: number;
  certCritDays: number;
  driveTempWarnC: number;
  traefik5xxWarnPct: number;
  traefikP95WarnMs: number;
  traefikP95MinRequests: number;
  lokiPodErrorsWarn15m: number;
  lokiSystemdErrorsWarn15m: number;
  frigateCoralWarnMs: number;
  frigateCoralCritMs: number;
  haBatteryLowPct: number;
  haUnavailableWarnCount: number;
  hysteresisSec: number;
}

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
  ntfy: NtfyConfig;
  thresholds: ThresholdConfig;
  haIgnorePatterns: string[];
  deepLinks: DeepLinks;
}

interface RawYamlConfig {
  adminUsers?: string[];
  thresholds?: Partial<ThresholdConfig>;
  haIgnorePatterns?: string[];
  deepLinks?: Partial<DeepLinks>;
  ntfy?: Partial<NtfyConfig>;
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
  podRestartsWarn: 3,
  podRestartWindowMin: 60,
  podMemLimitWarnPct: 85,
  podPendingWarnSec: 120,
  argoOutOfSyncWarnMin: 15,
  certWarnDays: 30,
  certCritDays: 14,
  driveTempWarnC: 55,
  traefik5xxWarnPct: 1.0,
  traefikP95WarnMs: 2000,
  traefikP95MinRequests: 10,
  lokiPodErrorsWarn15m: 25,
  lokiSystemdErrorsWarn15m: 25,
  frigateCoralWarnMs: 30,
  frigateCoralCritMs: 50,
  haBatteryLowPct: 20,
  haUnavailableWarnCount: 1,
  hysteresisSec: 90,
};

const DEFAULT_DEEP_LINKS: DeepLinks = {
  headlamp: "https://headlamp.example.com",
  grafana: "https://grafana.example.com",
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
    thresholds: {
      ...DEFAULT_THRESHOLDS,
      ...(fileCfg.thresholds || {}),
    },
    haIgnorePatterns: fileCfg.haIgnorePatterns ?? DEFAULT_HA_IGNORE_PATTERNS,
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
