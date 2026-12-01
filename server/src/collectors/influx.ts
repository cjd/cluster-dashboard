import type {
  CoreDnsState,
  HistoryPoint,
  HistoryResponse,
  HistorySeries,
  NetworkState,
  NodeSummary,
  TraefikRouterStat,
  UnifiApStat,
  ZfsPoolSummary,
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
>;

export function parseWireGuardHandshakeAgeSec(
  rawValue: string | number,
  nowMs = Date.now()
): number | null {
  const s = String(rawValue).trim();
  if (!s) return null;
  let sec: number;
  if (/^-?\d+$/.test(s)) {
    const ns = BigInt(s);
    if (ns <= 0n) return null;
    sec = Number(ns / 1_000_000_000n);
  } else {
    const num = Number(s);
    if (!Number.isFinite(num) || num <= 0) return null;
    sec = Math.floor(num / 1e9);
  }
  if (sec < 1_577_836_800) return null;
  return Math.max(0, Math.round(nowMs / 1000 - sec));
}

export function summarizeCoreDnsRows(
  respRows: FluxRow[],
  durDeltaRows: FluxRow[],
  healthRows: FluxRow[],
  windowSeconds = 300
): CoreDnsState {
  if (
    respRows.length === 0 &&
    durDeltaRows.length === 0 &&
    healthRows.length === 0
  ) {
    return {
      online: false,
      qps: 0,
      servfailCount5m: 0,
      servfailPct: 0,
      nxdomainPct: 0,
      p95Ms: 0,
      panics15m: 0,
      forwardBroken15m: 0,
      healthFailures15m: 0,
    };
  }

  let totalResp = 0;
  let servfail = 0;
  let nxdomain = 0;

  for (const r of respRows) {
    const val = Number(r._value);
    if (!Number.isFinite(val) || val < 0) continue;
    totalResp += val;
    const code = (r.rcode || "").toUpperCase();
    if (code === "SERVFAIL") servfail += val;
    else if (code === "NXDOMAIN") nxdomain += val;
  }

  // Reconstruct cumulative histogram quantile (p95) from bucket upper bounds
  let infTotal = 0;
  const numericBuckets: Array<{ le: number; count: number }> = [];
  for (const r of durDeltaRows) {
    const count = Number(r._value);
    const field = (r._field || "").trim();
    if (!Number.isFinite(count) || count < 0 || !field) continue;
    if (field === "+Inf") {
      infTotal += count;
    } else {
      const le = Number(field);
      if (Number.isFinite(le)) {
        numericBuckets.push({ le, count });
      }
    }
  }
  numericBuckets.sort((a, b) => a.le - b.le);
  let runningCount = 0;
  for (const b of numericBuckets) {
    runningCount = Math.max(runningCount, b.count);
    b.count = runningCount;
  }

  let p95Ms = 0;
  const histTotal = Math.max(infTotal, runningCount);
  if (histTotal > 0 && numericBuckets.length > 0) {
    const target = histTotal * 0.95;
    let prevLe = 0;
    let prevCount = 0;
    p95Ms = numericBuckets[numericBuckets.length - 1].le * 1000;
    for (const b of numericBuckets) {
      if (b.count >= target) {
        const span = b.count - prevCount;
        const frac = span > 0 ? Math.max(0, Math.min(1, (target - prevCount) / span)) : 0;
        const sec = prevLe + (b.le - prevLe) * frac;
        p95Ms = Number((sec * 1000).toFixed(1));
        break;
      }
      prevLe = b.le;
      prevCount = b.count;
    }
  }

  let panics15m = 0;
  let forwardBroken15m = 0;
  let healthFailures15m = 0;
  for (const r of healthRows) {
    const val = Number(r._value);
    if (!Number.isFinite(val) || val < 0) continue;
    if (r._measurement === "coredns_panics_total") panics15m += val;
    else if (r._measurement === "coredns_forward_healthcheck_broken_total") {
      forwardBroken15m += val;
    } else if (r._measurement === "coredns_health_request_failures_total") {
      healthFailures15m += val;
    }
  }

  const denom = totalResp > 0 ? totalResp : histTotal;
  return {
    online: true,
    qps: Number((denom / windowSeconds).toFixed(2)),
    servfailCount5m: Math.round(servfail),
    servfailPct:
      totalResp > 0 ? Number(((servfail / totalResp) * 100).toFixed(2)) : 0,
    nxdomainPct:
      totalResp > 0 ? Number(((nxdomain / totalResp) * 100).toFixed(1)) : 0,
    p95Ms,
    panics15m: Math.round(panics15m),
    forwardBroken15m: Math.round(forwardBroken15m),
    healthFailures15m: Math.round(healthFailures15m),
  };
}

export function summarizeCoreDnsWindowRows(
  startResp: FluxRow[],
  endResp: FluxRow[],
  startDur: FluxRow[],
  endDur: FluxRow[],
  startHealth: FluxRow[],
  endHealth: FluxRow[],
  windowSeconds = 300
): CoreDnsState {
  if (endResp.length === 0 && endDur.length === 0) {
    return summarizeCoreDnsRows([], [], [], windowSeconds);
  }

  const maxByKey = (rows: FluxRow[], keyFn: (r: FluxRow) => string) => {
    const map = new Map<string, number>();
    for (const r of rows) {
      const key = keyFn(r);
      const val = Number(r._value);
      if (!key || !Number.isFinite(val) || val < 0) continue;
      map.set(key, Math.max(map.get(key) ?? 0, val));
    }
    return map;
  };

  const sResp = maxByKey(startResp, (r) => r.rcode || "");
  const eResp = maxByKey(endResp, (r) => r.rcode || "");
  const deltaResp: FluxRow[] = Array.from(eResp.entries()).map(([rcode, endVal]) => {
    const base = sResp.size > 0 ? (sResp.get(rcode) ?? 0) : endVal;
    return { rcode, _value: String(endVal >= base ? endVal - base : 0) };
  });

  const sDur = maxByKey(startDur, (r) => (r._field || "").trim());
  const eDur = maxByKey(endDur, (r) => (r._field || "").trim());
  const deltaDur: FluxRow[] = Array.from(eDur.entries()).map(([field, endVal]) => {
    const base = sDur.size > 0 ? (sDur.get(field) ?? 0) : endVal;
    return { _field: field, _value: String(endVal >= base ? endVal - base : 0) };
  });

  const sHealth = maxByKey(startHealth, (r) => r._measurement || "");
  const eHealth = maxByKey(endHealth, (r) => r._measurement || "");
  const deltaHealth: FluxRow[] = Array.from(eHealth.entries()).map(([meas, endVal]) => {
    const base = sHealth.size > 0 ? (sHealth.get(meas) ?? 0) : endVal;
    return { _measurement: meas, _value: String(endVal >= base ? endVal - base : 0) };
  });

  return summarizeCoreDnsRows(deltaResp, deltaDur, deltaHealth, windowSeconds);
}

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
    { total: number; err4xx: number; err5xx: number; p95Ms: number; hasDuration: boolean }
  >();
  let totalCount = 0;
  let total5xx = 0;

  for (const r of reqRows) {
    const router = formatTraefikRouterName(r.router || "default");
    const val = Number(r._value);
    if (!Number.isFinite(val)) continue;
    const cur = routerStats.get(router) || {
      total: 0,
      err4xx: 0,
      err5xx: 0,
      p95Ms: 0,
      hasDuration: false,
    };
    cur.total += val;
    totalCount += val;
    if (r.code && r.code.startsWith("5")) {
      cur.err5xx += val;
      total5xx += val;
    } else if (r.code && r.code.startsWith("4")) {
      cur.err4xx += val;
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
      err4xx: 0,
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
      error4xxPct:
        st.total > 0 ? Number(((st.err4xx / st.total) * 100).toFixed(2)) : 0,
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

function escapeFluxString(val: string): string {
  return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]/g, "");
}

export class InfluxCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private pollCount = 0;
  private unifiClientHistory: Array<{ ts: number; clients: number }> = [];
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
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    const start = Date.now();
    const runSlow = this.pollCount % 3 === 0;
    this.pollCount += 1;
    try {
      const [
        nodeMetrics,
        wgAgeByIp,
        zfsPools,
        podVolumes,
        unifiState,
        traefikState,
        coreDnsState,
      ] = await Promise.all([
        this.pollTelegraf(),
        runSlow ? this.pollWireGuardPeers().catch(() => null) : Promise.resolve(null),
        runSlow ? this.pollZfs().catch(() => null) : Promise.resolve(null),
        runSlow ? this.pollPodVolumes().catch(() => null) : Promise.resolve(null),
        this.pollUnifi().catch(() => null),
        this.pollTraefik().catch(() => null),
        this.pollCoreDns().catch(() => null),
      ]);

      if (nodeMetrics.size > 0) {
        this.store.mergeNodeInfluxMetrics(nodeMetrics);
      }
      if (wgAgeByIp && wgAgeByIp.size > 0) {
        this.store.mergeNodeWireGuardHandshakes(wgAgeByIp);
      }
      if (zfsPools && zfsPools.length > 0) {
        this.store.setStorageState({ zfsPools });
      }
      if (podVolumes && podVolumes.size > 0) {
        this.store.mergePvcFsUsage(podVolumes);
      }

      const netPartial: Partial<NetworkState> = {};
      if (unifiState) netPartial.unifi = unifiState;
      if (traefikState) netPartial.traefik = traefikState;
      if (coreDnsState) netPartial.coredns = coreDnsState;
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
    } finally {
      this.pollInFlight = false;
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
from(bucket: "${escapeFluxString(telegrafBucket)}")
  |> range(start: -5m)
  |> filter(fn: (r) =>
    (r._measurement == "cpu" and r.cpu == "cpu-total" and (r._field == "usage_idle" or r._field == "usage_iowait")) or
    (r._measurement == "mem" and (r._field == "used_percent" or r._field == "used" or r._field == "total")) or
    (r._measurement == "swap" and (r._field == "used_percent" or r._field == "used" or r._field == "total")) or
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
      } else if (meas === "cpu" && field === "usage_iowait") {
        m.iowaitPct = Number(Math.max(0, Math.min(100, val)).toFixed(1));
      } else if (meas === "mem" && field === "used_percent") {
        m.memPct = Number(val.toFixed(1));
      } else if (meas === "mem" && field === "used") {
        m.memUsedGiB = Number((val / 1024 ** 3).toFixed(2));
      } else if (meas === "mem" && field === "total") {
        m.memTotalGiB = Number((val / 1024 ** 3).toFixed(2));
      } else if (meas === "swap" && field === "used_percent") {
        m.swapPct = Number(val.toFixed(1));
      } else if (meas === "swap" && field === "used") {
        m.swapUsedGiB = Number((val / 1024 ** 3).toFixed(2));
      } else if (meas === "swap" && field === "total") {
        m.swapTotalGiB = Number((val / 1024 ** 3).toFixed(2));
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

    // Network throughput & packet drops/errors (sum across physical interfaces excluding lo)
    try {
      const netFlux = `
from(bucket: "${escapeFluxString(telegrafBucket)}")
  |> range(start: -3m)
  |> filter(fn: (r) => r._measurement == "net" and r.interface != "lo" and (r._field == "bytes_recv" or r._field == "bytes_sent"))
  |> derivative(unit: 1s, nonNegative: true)
  |> last()
  |> group(columns: ["host", "_field"])
  |> sum()
`;
      const netErrFlux = `
from(bucket: "${escapeFluxString(telegrafBucket)}")
  |> range(start: -3m)
  |> filter(fn: (r) => r._measurement == "net" and r.interface != "lo" and (r._field == "drop_in" or r._field == "drop_out" or r._field == "err_in" or r._field == "err_out"))
  |> derivative(unit: 1m, nonNegative: true)
  |> last()
  |> group(columns: ["host", "_field"])
  |> sum()
`;
      const [netRows, errRows] = await Promise.all([
        this.queryFlux(netFlux),
        this.queryFlux(netErrFlux).catch(() => [] as FluxRow[]),
      ]);
      for (const r of netRows) {
        const host = r.host;
        const val = Number(r._value);
        if (!host || !Number.isFinite(val)) continue;
        const m = ensure(host);
        const mbps = Number(((val * 8) / 1_000_000).toFixed(2));
        if (r._field === "bytes_recv") m.netRxMbps = mbps;
        if (r._field === "bytes_sent") m.netTxMbps = mbps;
      }
      for (const r of errRows) {
        const host = r.host;
        const val = Number(r._value);
        if (!host || !Number.isFinite(val) || val < 0) continue;
        const m = ensure(host);
        if (r._field === "drop_in" || r._field === "drop_out") {
          m.netDropsPerMin = Number(((m.netDropsPerMin ?? 0) + val).toFixed(1));
        } else if (r._field === "err_in" || r._field === "err_out") {
          m.netErrorsPerMin = Number(((m.netErrorsPerMin ?? 0) + val).toFixed(1));
        }
      }
    } catch {
      // Optional derivative query failure shouldn't fail host metrics
    }

    return byNode;
  }

  private async pollWireGuardPeers(): Promise<Map<string, number>> {
    const { telegrafBucket } = this.getConfig().influx;
    const flux = `
from(bucket: "${escapeFluxString(telegrafBucket)}")
  |> range(start: -15m)
  |> filter(fn: (r) => r._measurement == "wireguard_peer" and (r._field == "allowed_peer_cidr" or r._field == "last_handshake_time_ns"))
  |> last()
`;
    const rows = await this.queryFlux(flux);
    const peers = new Map<string, { ip?: string; ageSec?: number }>();
    const nowMs = Date.now();
    for (const r of rows) {
      const key = `${r.host || ""}|${r.device || ""}|${r.public_key || ""}`;
      if (!r.public_key) continue;
      const cur = peers.get(key) || {};
      if (r._field === "allowed_peer_cidr") {
        const ip = String(r._value || "").split("/")[0].trim();
        if (ip) cur.ip = ip;
      } else if (r._field === "last_handshake_time_ns") {
        const age = parseWireGuardHandshakeAgeSec(r._value, nowMs);
        if (age !== null) cur.ageSec = age;
      }
      peers.set(key, cur);
    }

    const ageByIp = new Map<string, number>();
    for (const peer of peers.values()) {
      if (!peer.ip || peer.ageSec === undefined) continue;
      const existing = ageByIp.get(peer.ip);
      if (existing === undefined || peer.ageSec < existing) {
        ageByIp.set(peer.ip, peer.ageSec);
      }
    }
    return ageByIp;
  }

  private async pollZfs(): Promise<ZfsPoolSummary[]> {
    const { telegrafBucket } = this.getConfig().influx;
    const flux = `
from(bucket: "${escapeFluxString(telegrafBucket)}")
  |> range(start: -5m)
  |> filter(fn: (r) =>
    (r._measurement == "zfs_pool_health" and (r._field == "state" or r._field == "healthy")) or
    (r._measurement == "zfs" and (r._field == "arcstats_hits" or r._field == "arcstats_misses" or r._field == "arcstats_size" or r._field == "dmu_tx_error" or r._field == "zil_commit_error_count"))
  )
  |> last()
`;
    const rows = await this.queryFlux(flux);
    if (rows.length === 0) return [];

    const hostArc = new Map<
      string,
      { hits: number; misses: number; size: number | null; errors: number }
    >();
    const poolMap = new Map<string, { host: string; pool: string; state: string; healthy: boolean }>();

    for (const r of rows) {
      const host = r.host || "storage";
      if (r._measurement === "zfs") {
        const val = Number(r._value);
        if (!Number.isFinite(val)) continue;
        const arc = hostArc.get(host) || { hits: 0, misses: 0, size: null, errors: 0 };
        if (r._field === "arcstats_hits") arc.hits = val;
        else if (r._field === "arcstats_misses") arc.misses = val;
        else if (r._field === "arcstats_size") arc.size = val;
        else if (r._field === "dmu_tx_error" || r._field === "zil_commit_error_count") {
          arc.errors += val;
        }
        hostArc.set(host, arc);
      } else if (r._measurement === "zfs_pool_health") {
        const pool = r.pool || "tank";
        const key = `${host}|${pool}`;
        const cur = poolMap.get(key) || { host, pool, state: "UNKNOWN", healthy: true };
        if (r._field === "state") {
          cur.state = String(r._value || "UNKNOWN").trim().toUpperCase();
          cur.healthy = cur.state === "ONLINE";
        } else if (r._field === "healthy") {
          cur.healthy = Number(r._value) === 1;
        }
        poolMap.set(key, cur);
      }
    }

    return Array.from(poolMap.values()).map((p) => {
      const arc = hostArc.get(p.host);
      const total = arc ? arc.hits + arc.misses : 0;
      const arcHitPct =
        arc && total > 0 ? Number(((arc.hits / total) * 100).toFixed(1)) : null;
      return {
        host: p.host,
        pool: p.pool,
        state: p.state,
        healthy: p.healthy,
        arcHitPct,
        arcSizeBytes: arc?.size ?? null,
        errors: arc?.errors ?? 0,
      };
    });
  }

  private async pollPodVolumes(): Promise<
    Map<string, { usedBytes: number; capacityBytes: number }>
  > {
    const { telegrafBucket } = this.getConfig().influx;
    const flux = `
from(bucket: "${escapeFluxString(telegrafBucket)}")
  |> range(start: -5m)
  |> filter(fn: (r) => r._measurement == "kubernetes_pod_volume" and (r._field == "used_bytes" or r._field == "capacity_bytes"))
  |> last()
`;
    const rows = await this.queryFlux(flux);
    const map = new Map<string, { usedBytes: number; capacityBytes: number }>();
    for (const r of rows) {
      const ns = r.namespace;
      const pod = r.pod_name;
      const vol = r.volume_name;
      const val = Number(r._value);
      if (!ns || !pod || !vol || !Number.isFinite(val) || val < 0) continue;
      const key = `${ns}/${pod}/${vol}`;
      const cur = map.get(key) || { usedBytes: 0, capacityBytes: 0 };
      if (r._field === "used_bytes") cur.usedBytes = val;
      else if (r._field === "capacity_bytes") cur.capacityBytes = val;
      map.set(key, cur);
    }
    return map;
  }

  private async pollCoreDns(): Promise<CoreDnsState> {
    const { corednsBucket } = this.getConfig().influx;
    const buildRespFlux = (range: string) => `
from(bucket: "${escapeFluxString(corednsBucket)}")
  |> ${range}
  |> filter(fn: (r) => r._measurement == "coredns_dns_responses_total" and r._field == "counter")
  |> group(columns: ["rcode"])
  |> max()
`;
    const buildDurFlux = (range: string) => `
from(bucket: "${escapeFluxString(corednsBucket)}")
  |> ${range}
  |> filter(fn: (r) => r._measurement == "coredns_dns_request_duration_seconds")
  |> group(columns: ["_field"])
  |> max()
`;
    const buildHealthFlux = (range: string) => `
from(bucket: "${escapeFluxString(corednsBucket)}")
  |> ${range}
  |> filter(fn: (r) =>
    r._measurement == "coredns_panics_total" or
    r._measurement == "coredns_forward_healthcheck_broken_total" or
    r._measurement == "coredns_health_request_failures_total"
  )
  |> group(columns: ["_measurement"])
  |> max()
`;
    const [startResp, endResp, startDur, endDur, startHealth, endHealth] =
      await Promise.all([
        this.queryFlux(buildRespFlux("range(start: -6m, stop: -5m)")),
        this.queryFlux(buildRespFlux("range(start: -1m)")),
        this.queryFlux(buildDurFlux("range(start: -6m, stop: -5m)")),
        this.queryFlux(buildDurFlux("range(start: -1m)")),
        this.queryFlux(buildHealthFlux("range(start: -16m, stop: -15m)")).catch(
          () => [] as FluxRow[]
        ),
        this.queryFlux(buildHealthFlux("range(start: -1m)")).catch(
          () => [] as FluxRow[]
        ),
      ]);
    return summarizeCoreDnsWindowRows(
      startResp,
      endResp,
      startDur,
      endDur,
      startHealth,
      endHealth,
      300
    );
  }

  private async pollUnifi(): Promise<NetworkState["unifi"]> {
    const { unifiBucket } = this.getConfig().influx;
    const flux = `
from(bucket: "${escapeFluxString(unifiBucket)}")
  |> range(start: -5m)
  |> filter(fn: (r) =>
    (r._measurement == "uap" and (r._field == "num_sta" or r._field == "uplink_up")) or
    (r._measurement == "uap_radios" and (r._field == "cu_total" or r._field == "tx_retries" or r._field == "tx_packets" or r._field == "num_sta")) or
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
        aps: [],
        clientDropPct: null,
      };
    }

    const aps = new Set<string>();
    const switches = new Set<string>();
    const clients = new Set<string>();
    const apStatsMap = new Map<
      string,
      {
        clients: number;
        uplinkUp: boolean;
        maxChannelUtilPct: number | null;
        worstBand?: string;
        radios: Map<string, { packets: number; retries: number; band?: string }>;
      }
    >();
    const ensureAp = (name: string) => {
      let cur = apStatsMap.get(name);
      if (!cur) {
        cur = {
          clients: 0,
          uplinkUp: true,
          maxChannelUtilPct: null,
          radios: new Map(),
        };
        apStatsMap.set(name, cur);
      }
      return cur;
    };

    let subAps = 0;
    let subSw = 0;
    let subUsers = 0;
    let wanRx = 0;
    let wanTx = 0;
    let wanLat: number | null = null;

    for (const r of rows) {
      const val = Number(r._value);
      if (r._measurement === "uap" && r.name) {
        aps.add(r.name);
        const ap = ensureAp(r.name);
        if (r._field === "num_sta" && Number.isFinite(val)) {
          ap.clients = Math.round(val);
        } else if (r._field === "uplink_up") {
          const s = String(r._value).toLowerCase().trim();
          ap.uplinkUp = s === "true" || s === "1";
        }
      } else if (r._measurement === "uap_radios" && r.device_name && Number.isFinite(val)) {
        aps.add(r.device_name);
        const ap = ensureAp(r.device_name);
        const radioKey = `${r.radio || ""}|${r.band || ""}|${r.channel || ""}`;
        const radio = ap.radios.get(radioKey) || { packets: 0, retries: 0, band: r.band };
        if (r._field === "cu_total") {
          if (ap.maxChannelUtilPct === null || val > ap.maxChannelUtilPct) {
            ap.maxChannelUtilPct = Math.round(val);
            ap.worstBand = r.band || r.radio;
          }
        } else if (r._field === "tx_packets") {
          radio.packets = val;
        } else if (r._field === "tx_retries") {
          radio.retries = val;
        }
        ap.radios.set(radioKey, radio);
      } else if (r._measurement === "usw" && r.name) {
        switches.add(r.name);
      } else if (r._measurement === "clients" && (r.mac || r.name)) {
        clients.add(r.mac || r.name);
      } else if (r._measurement === "subsystems" && Number.isFinite(val)) {
        if (r._field === "num_ap") subAps = Math.max(subAps, val);
        if (r._field === "num_sw") subSw = Math.max(subSw, val);
        if (r._field === "num_user") subUsers = Math.max(subUsers, val);
        if (r._field === "rx_bytes-r") wanRx = Number(((val * 8) / 1e6).toFixed(2));
        if (r._field === "tx_bytes-r") wanTx = Number(((val * 8) / 1e6).toFixed(2));
        if (r._field === "latency") wanLat = Number(val.toFixed(1));
      }
    }

    const apList: UnifiApStat[] = Array.from(apStatsMap.entries())
      .map(([name, st]) => {
        let maxRetryPct: number | null = null;
        for (const rad of st.radios.values()) {
          if (rad.packets >= 500) {
            const pct = Math.min(100, (rad.retries / rad.packets) * 100);
            if (maxRetryPct === null || pct > maxRetryPct) {
              maxRetryPct = Number(pct.toFixed(1));
            }
          }
        }
        return {
          name,
          clients: st.clients,
          uplinkUp: st.uplinkUp,
          maxChannelUtilPct: st.maxChannelUtilPct,
          txRetryPct: maxRetryPct,
          worstBand: st.worstBand,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));

    const apsOnline = subAps || aps.size;
    const swOnline = subSw || switches.size;
    const clientsTotal = subUsers || clients.size;

    const nowMs = Date.now();
    this.unifiClientHistory = this.unifiClientHistory.filter(
      (p) => nowMs - p.ts <= 15 * 60_000
    );
    this.unifiClientHistory.push({ ts: nowMs, clients: clientsTotal });
    const peakClients = Math.max(...this.unifiClientHistory.map((p) => p.clients));
    const clientDropPct =
      this.unifiClientHistory.length >= 2 && peakClients >= 20
        ? Number(Math.max(0, ((peakClients - clientsTotal) / peakClients) * 100).toFixed(1))
        : null;

    return {
      online: true,
      apsOnline,
      apsTotal: Math.max(apsOnline, aps.size),
      switchesOnline: swOnline,
      switchesTotal: Math.max(swOnline, switches.size),
      clientsTotal,
      wanRxMbps: wanRx,
      wanTxMbps: wanTx,
      wanLatencyMs: wanLat,
      aps: apList,
      clientDropPct,
    };
  }

  private async pollTraefik(): Promise<NetworkState["traefik"]> {
    const { traefikBucket } = this.getConfig().influx;
    const reqFlux = `
from(bucket: "${escapeFluxString(traefikBucket)}")
  |> range(start: -5m)
  |> filter(fn: (r) => r._measurement == "traefik.router.requests.total" and r._field == "count")
  |> group(columns: ["router", "code"])
  |> sum()
`;
    const durFlux = `
from(bucket: "${escapeFluxString(traefikBucket)}")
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
from(bucket: "${escapeFluxString(telegrafBucket)}")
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
