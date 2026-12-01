import net from "node:net";
import type {
  NetAlertXState,
  SyntheticProbeSummary,
  UpsSummary,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

export function parseNutUpsVars(
  name: string,
  modelHint: string,
  rawVars: string
): UpsSummary {
  const vars = new Map<string, string>();
  for (const line of rawVars.split(/\r?\n/)) {
    const m = /^VAR\s+\S+\s+(\S+)\s+"(.*)"$/.exec(line.trim());
    if (m) {
      vars.set(m[1], m[2]);
    }
  }

  const num = (key: string): number | null => {
    const raw = vars.get(key);
    if (raw === undefined) return null;
    const val = Number(raw);
    return Number.isFinite(val) ? val : null;
  };

  const status = (vars.get("ups.status") || "UNKNOWN").trim();
  const tokens = status.split(/\s+/).filter(Boolean);
  const model = vars.get("ups.model") || vars.get("device.model") || modelHint || name;

  return {
    name,
    model,
    online: true,
    status,
    onBattery: tokens.includes("OB"),
    lowBattery: tokens.includes("LB"),
    replaceBattery: tokens.includes("RB"),
    chargePct: num("battery.charge"),
    loadPct: num("ups.load"),
    runtimeSec: num("battery.runtime"),
    inputVoltage: num("input.voltage"),
  };
}

export function parseNetAlertXMetrics(text: string): Partial<NetAlertXState> {
  const readGauge = (metricName: string): number | undefined => {
    const re = new RegExp(`^${metricName}\\s+([0-9.]+)`, "m");
    const m = re.exec(text);
    if (!m) return undefined;
    const val = Number(m[1]);
    return Number.isFinite(val) ? Math.round(val) : undefined;
  };

  const connectedDevices = readGauge("netalertx_connected_devices");
  const offlineDevices = readGauge("netalertx_offline_devices");
  const downDevices = readGauge("netalertx_down_devices");
  const newDevices = readGauge("netalertx_new_devices");

  if (
    connectedDevices === undefined &&
    offlineDevices === undefined &&
    downDevices === undefined &&
    newDevices === undefined
  ) {
    return { metricsAvailable: false };
  }

  return {
    metricsAvailable: true,
    connectedDevices: connectedDevices ?? 0,
    offlineDevices: offlineDevices ?? 0,
    downDevices: downDevices ?? 0,
    newDevices: newDevices ?? 0,
  };
}

const MAX_TCP_RESPONSE_BYTES = 256 * 1024;

function sendTcpCommand(
  host: string,
  port: number,
  payload: string,
  timeoutMs = 3000
): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let buf = "";
    let totalBytes = 0;
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(buf);
    };

    const timer = setTimeout(() => {
      finish(new Error(`TCP timeout to ${host}:${port}`));
    }, timeoutMs);
    timer.unref?.();

    socket.on("connect", () => {
      socket.write(payload);
    });
    socket.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_TCP_RESPONSE_BYTES) {
        finish(new Error("TCP response exceeded 256 KiB limit"));
        return;
      }
      buf += chunk.toString("utf8");
    });
    socket.on("end", () => finish());
    socket.on("error", (err) => finish(err));
  });
}

function probeTcp(
  host: string,
  port: number,
  timeoutMs = 3000
): Promise<{ ok: boolean; latencyMs: number; detail?: string }> {
  const start = Date.now();
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;

    const finish = (ok: boolean, detail?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ ok, latencyMs: Date.now() - start, detail });
    };

    const timer = setTimeout(() => {
      finish(false, `TCP timeout (${timeoutMs}ms)`);
    }, timeoutMs);
    timer.unref?.();

    socket.on("connect", () => finish(true, "TCP reachable"));
    socket.on("error", (err) => finish(false, err.message));
  });
}

async function probeHttp(
  url: string,
  isOk: (status: number) => boolean = (s) => s >= 200 && s < 400
): Promise<{ ok: boolean; latencyMs: number; statusCode: number | null; detail?: string }> {
  const start = Date.now();
  try {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
    });
    await res.body?.cancel().catch(() => null);
    const ok = isOk(res.status);
    return {
      ok,
      latencyMs: Date.now() - start,
      statusCode: res.status,
      detail: ok ? `HTTP ${res.status}` : `Unexpected HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      statusCode: null,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

export class ProbesCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private readonly failureCounts = new Map<string, number>();

  constructor(store: DashboardStore, getConfig: () => AppConfig) {
    this.store = store;
    this.getConfig = getConfig;
    this.store.registerCollector("probes", "network");
  }

  start(): void {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), 30_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private recordProbe(
    base: Omit<SyntheticProbeSummary, "consecutiveFailures" | "checkedAt">
  ): SyntheticProbeSummary {
    const prev = this.failureCounts.get(base.id) || 0;
    const consecutiveFailures = base.ok ? 0 : prev + 1;
    this.failureCounts.set(base.id, consecutiveFailures);
    return {
      ...base,
      checkedAt: new Date().toISOString(),
      consecutiveFailures,
    };
  }

  async poll(): Promise<void> {
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    const start = Date.now();
    const cfg = this.getConfig();
    try {
      const [probes, upsList] = await Promise.all([
        this.runSyntheticProbes(cfg),
        this.pollNutUps(cfg),
      ]);

      const netalertxProbe = probes.find((p) => p.id === "netalertx-ui");
      const netalertxState = await this.pollNetAlertX(
        cfg,
        Boolean(netalertxProbe?.ok)
      );

      this.store.setNetworkState({
        probes,
        netalertx: netalertxState,
      });
      if (upsList !== null) {
        this.store.setUpsState(upsList);
      }

      this.store.recordCollectorResult(
        "probes",
        "network",
        true,
        Date.now() - start
      );
    } catch (err) {
      this.store.recordCollectorResult(
        "probes",
        "network",
        false,
        Date.now() - start,
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this.pollInFlight = false;
    }
  }

  private async runSyntheticProbes(
    cfg: AppConfig
  ): Promise<SyntheticProbeSummary[]> {
    const specs: Array<{
      id: string;
      name: string;
      target: string;
      kind: "http" | "tcp";
      run: () => Promise<{
        ok: boolean;
        latencyMs: number;
        statusCode?: number | null;
        detail?: string;
      }>;
    }> = [
      {
        id: "dex",
        name: "Dex OIDC",
        target: "http://dex.default.svc:5558/healthz",
        kind: "http",
        run: () => probeHttp("http://dex.default.svc:5558/healthz", (s) => s === 200),
      },
      {
        id: "traefik-sso",
        name: "Traefik SSO",
        target: "http://traefik-sso.default.svc:4181/",
        kind: "http",
        run: () => probeHttp("http://traefik-sso.default.svc:4181/", (s) => s < 500),
      },
      {
        id: "nas-ssh",
        name: "VolSync NAS SSH",
        target: "nas.default.svc:12000",
        kind: "tcp",
        run: () => probeTcp("nas.default.svc", 12000),
      },
      {
        id: "qbittorrent-webui",
        name: "qBittorrent WebUI",
        target: "http://qbittorrent.default.svc:8080/",
        kind: "http",
        run: () => probeHttp("http://qbittorrent.default.svc:8080/", (s) => s < 500),
      },
      {
        id: "qbittorrent-privoxy",
        name: "qBit VPN Privoxy",
        target: "qbittorrent.default.svc:8118",
        kind: "tcp",
        run: () => probeTcp("qbittorrent.default.svc", 8118),
      },
      {
        id: "netalertx-ui",
        name: "NetAlertX UI",
        target: `${cfg.netalertx.uiUrl}/`,
        kind: "http",
        run: () => probeHttp(`${cfg.netalertx.uiUrl}/`, (s) => s < 500),
      },
    ];

    const proxyHost = cfg.probes.registryProxyHost
      .replace(/^https?:\/\//, "")
      .replace(/\/+$/, "");
    if (proxyHost) {
      specs.push(
        {
          id: "ghcr-proxy-docker",
          name: "Registry Docker",
          target: `http://${proxyHost}:5000/v2/`,
          kind: "http",
          run: () => probeHttp(`http://${proxyHost}:5000/v2/`, (s) => s === 200),
        },
        {
          id: "ghcr-proxy-ghcr",
          name: "Registry GHCR",
          target: `http://${proxyHost}:5001/v2/`,
          kind: "http",
          run: () => probeHttp(`http://${proxyHost}:5001/v2/`, (s) => s === 200),
        },
        {
          id: "ghcr-proxy-lscr",
          name: "Registry LSCR",
          target: `http://${proxyHost}:5002/v2/`,
          kind: "http",
          run: () => probeHttp(`http://${proxyHost}:5002/v2/`, (s) => s === 200),
        }
      );
    }

    const results = await Promise.all(
      specs.map(async (spec) => {
        const res = await spec.run();
        return this.recordProbe({
          id: spec.id,
          name: spec.name,
          target: spec.target,
          kind: spec.kind,
          ok: res.ok,
          latencyMs: res.latencyMs,
          statusCode: res.statusCode ?? null,
          detail: res.detail,
        });
      })
    );
    return results;
  }

  private async pollNutUps(cfg: AppConfig): Promise<UpsSummary[] | null> {
    if (!cfg.nut.enabled || !cfg.nut.host) return null;
    try {
      const listOut = await sendTcpCommand(
        cfg.nut.host,
        cfg.nut.port,
        "LIST UPS\nLOGOUT\n"
      );
      const upsDefs: Array<{ name: string; desc: string }> = [];
      for (const line of listOut.split(/\r?\n/)) {
        const m = /^UPS\s+(\S+)\s+"(.*)"$/.exec(line.trim());
        if (m) upsDefs.push({ name: m[1], desc: m[2] });
      }
      if (upsDefs.length === 0) {
        return [
          {
            name: "ups",
            model: "NUT UPS",
            online: false,
            status: "NO_UPS",
            onBattery: false,
            lowBattery: false,
            replaceBattery: false,
            chargePct: null,
            loadPct: null,
            runtimeSec: null,
            inputVoltage: null,
          },
        ];
      }

      const results = await Promise.all(
        upsDefs.map(async (u) => {
          const varsOut = await sendTcpCommand(
            cfg.nut.host,
            cfg.nut.port,
            `LIST VAR ${u.name}\nLOGOUT\n`
          );
          return parseNutUpsVars(u.name, u.desc, varsOut);
        })
      );
      return results;
    } catch {
      return [
        {
          name: "ups",
          model: `NUT (${cfg.nut.host}:${cfg.nut.port})`,
          online: false,
          status: "UNREACHABLE",
          onBattery: false,
          lowBattery: false,
          replaceBattery: false,
          chargePct: null,
          loadPct: null,
          runtimeSec: null,
          inputVoltage: null,
        },
      ];
    }
  }

  private async pollNetAlertX(
    cfg: AppConfig,
    uiOnline: boolean
  ): Promise<NetAlertXState> {
    const base: NetAlertXState = {
      online: uiOnline,
      metricsAvailable: false,
      connectedDevices: 0,
      offlineDevices: 0,
      downDevices: 0,
      newDevices: 0,
    };
    if (!cfg.netalertx.apiToken) {
      return base;
    }
    try {
      const res = await fetch(`${cfg.netalertx.url}/metrics`, {
        headers: {
          Authorization: `Bearer ${cfg.netalertx.apiToken}`,
        },
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return base;
      const text = await res.text();
      return {
        ...base,
        ...parseNetAlertXMetrics(text),
      };
    } catch {
      return base;
    }
  }
}
