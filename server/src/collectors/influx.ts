import type {
  HistoryPoint,
  HistoryResponse,
  HistorySeries,
  NetworkState,
  NodeSummary,
  TraefikRouterStat,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

export interface FluxRow {
  [key: string]: string;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export function parseFluxCsv(csvText: string): FluxRow[] {
  const rows: FluxRow[] = [];
  let headers: string[] | null = null;
  for (const rawLine of csvText.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) {
      headers = null;
      continue;
    }
    if (line.startsWith("#")) continue;
    const cols = splitCsvLine(line);
    if (!headers) {
      headers = cols;
      continue;
    }
    if (cols.length === headers.length && cols[1] === "table") {
      // repeated header row inside multi-table CSV
      continue;
    }
    const row: FluxRow = {};
    for (let i = 0; i < headers.length; i++) {
      row[headers[i]] = cols[i] ?? "";
    }
    rows.push(row);
  }
  return rows;
}

type NodeMetricSlice = Partial<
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
>;

export function formatTraefikRouterName(raw: string): string {
  return (raw || "default")
    .replace(/@(kubernetescrd|kubernetes|internal|file|docker)$/i, "")
    .replace(/-[0-9a-f]{20}$/i, "");
}

export function summarizeTraefikRows(
  reqRows: FluxRow[],
  durRows: FluxRow[],
  windowSeconds = 300
): NetworkState["traefik"] {
  if (reqRows.length === 0 && durRows.length === 0) {
    return {
      online: false,
      totalRequests: 0,
      totalRps: 0,
      error5xxPct: 0,
      p95Ms: 0,
      routers: [],
    };
  }

  const routerStats = new Map<
    string,
    { total: number; err5xx: number; p95Ms: number; hasDuration: boolean }
  >();
  let totalCount = 0;
  let total5xx = 0;

  for (const r of reqRows) {
    const router = formatTraefikRouterName(r.router || "default");
    const val = Number(r._value);
    if (!Number.isFinite(val)) continue;
    const cur = routerStats.get(router) || {
      total: 0,
      err5xx: 0,
      p95Ms: 0,
      hasDuration: false,
    };
    cur.total += val;
    totalCount += val;
    if (r.code && r.code.startsWith("5")) {
      cur.err5xx += val;
      total5xx += val;
    }
    routerStats.set(router, cur);
  }

  for (const r of durRows) {
    if (r.protocol && r.protocol !== "http") continue;
    const router = formatTraefikRouterName(r.router || "default");
    const val = Number(r._value);
    if (!Number.isFinite(val) || val < 0) continue;
    const cur = routerStats.get(router) || {
      total: 0,
      err5xx: 0,
      p95Ms: 0,
      hasDuration: false,
    };
    const ms = val * 1000;
    cur.p95Ms = Math.max(cur.p95Ms, ms);
    cur.hasDuration = true;
    routerStats.set(router, cur);
  }

  let overallP95Ms = 0;
  const weighted = Array.from(routerStats.values())
    .filter((st) => st.hasDuration && st.total > 0)
    .sort((a, b) => a.p95Ms - b.p95Ms);
  if (weighted.length > 0) {
    const totalWeight = weighted.reduce((sum, st) => sum + st.total, 0);
    const target = totalWeight * 0.95;
    let cum = 0;
    overallP95Ms = weighted[weighted.length - 1].p95Ms;
    for (const st of weighted) {
      cum += st.total;
      if (cum >= target) {
        overallP95Ms = st.p95Ms;
        break;
      }
    }
  } else {
    const unweighted = Array.from(routerStats.values())
      .filter((st) => st.hasDuration)
      .sort((a, b) => a.p95Ms - b.p95Ms);
    if (unweighted.length > 0) {
      overallP95Ms =
        unweighted[
          Math.min(
            unweighted.length - 1,
            Math.ceil(unweighted.length * 0.95) - 1
          )
        ].p95Ms;
    }
  }

  const routers: TraefikRouterStat[] = Array.from(routerStats.entries())
    .map(([router, st]) => ({
      router,
      requests: Math.round(st.total),
      rps: Number((st.total / windowSeconds).toFixed(2)),
      error5xxPct:
        st.total > 0 ? Number(((st.err5xx / st.total) * 100).toFixed(2)) : 0,
      p95Ms: Math.round(st.p95Ms),
    }))
    .sort((a, b) => b.error5xxPct - a.error5xxPct || b.rps - a.rps)
    .slice(0, 12);

  return {
    online: true,
    totalRequests: Math.round(totalCount),
    totalRps: Number((totalCount / windowSeconds).toFixed(2)),
    error5xxPct:
      totalCount > 0 ? Number(((total5xx / totalCount) * 100).toFixed(2)) : 0,
    p95Ms: Math.round(overallP95Ms),
    routers,
  };
}

export class InfluxCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;
  private historyCache = new Map<
    string,
    { expiresAt: number; data: HistoryResponse }
  >();

  constructor(store: DashboardStore, getConfig: () => AppConfig) {
    this.store = store;
    this.getConfig = getConfig;
    this.store.registerCollector("influxdb", "system");
  }

  start(): void {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), 15_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async queryFlux(flux: string): Promise<FluxRow[]> {
    const { influx } = this.getConfig();
    if (!influx.token) {
      throw new Error("INFLUX_TOKEN not configured");
    }
    const url = `${influx.url}/api/v2/query?org=${encodeURIComponent(influx.org)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Token ${influx.token}`,
        "Content-Type": "application/vnd.flux",
        Accept: "application/csv",
      },
      body: flux,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      throw new Error(`InfluxDB HTTP ${res.status}: ${txt.slice(0, 120)}`);
    }
    return parseFluxCsv(await res.text());
  }

  async poll(): Promise<void> {
    const start = Date.now();
    try {
      const [nodeMetrics, unifiState, traefikState] = await Promise.all([
        this.pollTelegraf(),
        this.pollUnifi().catch(() => null),
        this.pollTraefik().catch(() => null),
      ]);

      if (nodeMetrics.size > 0) {
        this.store.mergeNodeInfluxMetrics(nodeMetrics);
      }

      const netPartial: Partial<NetworkState> = {};
      if (unifiState) netPartial.unifi = unifiState;
      if (traefikState) netPartial.traefik = traefikState;
      if (Object.keys(netPartial).length > 0) {
        this.store.setNetworkState(netPartial);
      }

      this.store.recordCollectorResult("influxdb", "system", true, Date.now() - start);
    } catch (err) {
      this.store.recordCollectorResult(
        "influxdb",
        "system",
        false,
        Date.now() - start,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private async pollTelegraf(): Promise<Map<string, NodeMetricSlice>> {
    const { telegrafBucket } = this.getConfig().influx;
    const byNode = new Map<string, NodeMetricSlice>();
    const ensure = (host: string): NodeMetricSlice => {
      let cur = byNode.get(host);
      if (!cur) {
        cur = {};
        byNode.set(host, cur);
      }
      return cur;
    };

    const scalarFlux = `
from(bucket: "${telegrafBucket}")
  |> range(start: -5m)
  |> filter(fn: (r) =>
    (r._measurement == "cpu" and r.cpu == "cpu-total" and r._field == "usage_idle") or
    (r._measurement == "mem" and (r._field == "used_percent" or r._field == "used" or r._field == "total")) or
    (r._measurement == "swap" and r._field == "used_percent") or
    (r._measurement == "system" and (r._field == "load1" or r._field == "load5" or r._field == "uptime")) or
    (r._measurement == "disk" and (r.path == "/" or r.path == "/rootfs") and (r._field == "used_percent" or r._field == "used" or r._field == "total")) or
    (r._measurement == "temp" and r._field == "temp")
  )
  |> last()
`;
    const rows = await this.queryFlux(scalarFlux);
    for (const r of rows) {
      const host = r.host;
      if (!host) continue;
      const val = Number(r._value);
      if (!Number.isFinite(val)) continue;
      const m = ensure(host);
      const meas = r._measurement;
      const field = r._field;

      if (meas === "cpu" && field === "usage_idle") {
        m.cpuPct = Number(Math.max(0, Math.min(100, 100 - val)).toFixed(1));
      } else if (meas === "mem" && field === "used_percent") {
        m.memPct = Number(val.toFixed(1));
      } else if (meas === "mem" && field === "used") {
        m.memUsedGiB = Number((val / 1024 ** 3).toFixed(2));
      } else if (meas === "mem" && field === "total") {
        m.memTotalGiB = Number((val / 1024 ** 3).toFixed(2));
      } else if (meas === "swap" && field === "used_percent") {
        m.swapPct = Number(val.toFixed(1));
      } else if (meas === "system" && field === "load1") {
        m.load1 = Number(val.toFixed(2));
      } else if (meas === "system" && field === "load5") {
        m.load5 = Number(val.toFixed(2));
      } else if (meas === "system" && field === "uptime") {
        m.uptimeSec = Math.round(val);
      } else if (meas === "disk" && field === "used_percent") {
        m.diskPct = Number(Math.max(m.diskPct ?? 0, val).toFixed(1));
      } else if (meas === "disk" && field === "used") {
        m.diskUsedGiB = Number((val / 1024 ** 3).toFixed(1));
      } else if (meas === "disk" && field === "total") {
        m.diskTotalGiB = Number((val / 1024 ** 3).toFixed(1));
      } else if (meas === "temp" && field === "temp") {
        if (val > 0 && val < 140) {
          m.tempC =
            m.tempC === undefined || m.tempC === null
              ? Number(val.toFixed(1))
              : Number(Math.max(m.tempC, val).toFixed(1));
        }
      }
    }

    // Network throughput (sum across physical interfaces excluding lo)
    try {
      const netFlux = `
from(bucket: "${telegrafBucket}")
  |> range(start: -3m)
  |> filter(fn: (r) => r._measurement == "net" and r.interface != "lo" and (r._field == "bytes_recv" or r._field == "bytes_sent"))
  |> derivative(unit: 1s, nonNegative: true)
  |> last()
  |> group(columns: ["host", "_field"])
  |> sum()
`;
      const netRows = await this.queryFlux(netFlux);
      for (const r of netRows) {
        const host = r.host;
        const val = Number(r._value);
        if (!host || !Number.isFinite(val)) continue;
        const m = ensure(host);
        const mbps = Number(((val * 8) / 1_000_000).toFixed(2));
        if (r._field === "bytes_recv") m.netRxMbps = mbps;
        if (r._field === "bytes_sent") m.netTxMbps = mbps;
      }
    } catch {
      // Optional derivative query failure shouldn't fail host metrics
    }

    return byNode;
  }

  private async pollUnifi(): Promise<NetworkState["unifi"]> {
    const { unifiBucket } = this.getConfig().influx;
    const flux = `
from(bucket: "${unifiBucket}")
  |> range(start: -5m)
  |> filter(fn: (r) =>
    (r._measurement == "uap" and r._field == "num_sta") or
    (r._measurement == "usw" and r._field == "uptime") or
    (r._measurement == "clients" and r._field == "rx_bytes") or
    (r._measurement == "subsystems" and (r._field == "num_ap" or r._field == "num_sw" or r._field == "num_user" or r._field == "rx_bytes-r" or r._field == "tx_bytes-r" or r._field == "latency"))
  )
  |> last()
`;
    const rows = await this.queryFlux(flux);
    if (rows.length === 0) {
      return {
        online: false,
        apsOnline: 0,
        apsTotal: 0,
        switchesOnline: 0,
        switchesTotal: 0,
        clientsTotal: 0,
        wanRxMbps: 0,
        wanTxMbps: 0,
        wanLatencyMs: null,
      };
    }

    const aps = new Set<string>();
    const switches = new Set<string>();
    const clients = new Set<string>();
    let subAps = 0;
    let subSw = 0;
    let subUsers = 0;
    let wanRx = 0;
    let wanTx = 0;
    let wanLat: number | null = null;

    for (const r of rows) {
      const val = Number(r._value);
      if (r._measurement === "uap" && r.name) aps.add(r.name);
      if (r._measurement === "usw" && r.name) switches.add(r.name);
      if (r._measurement === "clients" && (r.mac || r.name)) {
        clients.add(r.mac || r.name);
      }
      if (r._measurement === "subsystems" && Number.isFinite(val)) {
        if (r._field === "num_ap") subAps = Math.max(subAps, val);
        if (r._field === "num_sw") subSw = Math.max(subSw, val);
        if (r._field === "num_user") subUsers = Math.max(subUsers, val);
        if (r._field === "rx_bytes-r") wanRx = Number(((val * 8) / 1e6).toFixed(2));
        if (r._field === "tx_bytes-r") wanTx = Number(((val * 8) / 1e6).toFixed(2));
        if (r._field === "latency") wanLat = Number(val.toFixed(1));
      }
    }

    const apsOnline = subAps || aps.size;
    const swOnline = subSw || switches.size;

    return {
      online: true,
      apsOnline,
      apsTotal: Math.max(apsOnline, aps.size),
      switchesOnline: swOnline,
      switchesTotal: Math.max(swOnline, switches.size),
      clientsTotal: subUsers || clients.size,
      wanRxMbps: wanRx,
      wanTxMbps: wanTx,
      wanLatencyMs: wanLat,
    };
  }

  private async pollTraefik(): Promise<NetworkState["traefik"]> {
    const { traefikBucket } = this.getConfig().influx;
    const reqFlux = `
from(bucket: "${traefikBucket}")
  |> range(start: -5m)
  |> filter(fn: (r) => r._measurement == "traefik.router.requests.total" and r._field == "count")
  |> group(columns: ["router", "code"])
  |> sum()
`;
    const durFlux = `
from(bucket: "${traefikBucket}")
  |> range(start: -5m)
  |> filter(fn: (r) => r._measurement == "traefik.router.request.duration" and r._field == "p95" and r.protocol == "http")
  |> group(columns: ["router"])
  |> mean()
`;
    const [reqRows, durRows] = await Promise.all([
      this.queryFlux(reqFlux),
      this.queryFlux(durFlux),
    ]);
    return summarizeTraefikRows(reqRows, durRows, 300);
  }

  async queryHistory(range: "1h" | "6h" | "24h"): Promise<HistoryResponse> {
    const cached = this.historyCache.get(range);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    const window = range === "1h" ? "1m" : range === "6h" ? "5m" : "15m";
    const { telegrafBucket } = this.getConfig().influx;
    const flux = `
from(bucket: "${telegrafBucket}")
  |> range(start: -${range})
  |> filter(fn: (r) =>
    (r._measurement == "cpu" and r.cpu == "cpu-total" and r._field == "usage_idle") or
    (r._measurement == "mem" and r._field == "used_percent") or
    (r._measurement == "temp" and r._field == "temp")
  )
  |> aggregateWindow(every: ${window}, fn: mean, createEmpty: false)
`;

    const rows = await this.queryFlux(flux);
    const byNode = new Map<string, HistorySeries>();
    const ensure = (node: string): HistorySeries => {
      let s = byNode.get(node);
      if (!s) {
        s = { node, cpu: [], mem: [], temp: [] };
        byNode.set(node, s);
      }
      return s;
    };

    for (const r of rows) {
      const host = r.host;
      const ts = r._time;
      const val = Number(r._value);
      if (!host || !ts || !Number.isFinite(val)) continue;
      const s = ensure(host);
      if (r._measurement === "cpu") {
        s.cpu.push({ ts, value: Number((100 - val).toFixed(1)) });
      } else if (r._measurement === "mem") {
        s.mem.push({ ts, value: Number(val.toFixed(1)) });
      } else if (r._measurement === "temp" && val > 0 && val < 140) {
        s.temp.push({ ts, value: Number(val.toFixed(1)) });
      }
    }

    const result: HistoryResponse = {
      range,
      series: Array.from(byNode.values()),
      traefikRps: [] as HistoryPoint[],
    };

    this.historyCache.set(range, { expiresAt: Date.now() + 30_000, data: result });
    return result;
  }
}
