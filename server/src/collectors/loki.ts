import type {
  IssueLogFilter,
  LogLine,
  LokiErrorBucket,
  LokiErrorSummary,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

const SAFE_LABEL_RE = /^[a-zA-Z0-9._-]+$/;

export function isSafeLokiLabel(val: string | undefined): boolean {
  return Boolean(val && SAFE_LABEL_RE.test(val));
}

export const POD_ERROR_FILTER =
  '!= "caller=metrics.go" != "caller=engine.go" != "caller=roundtrip.go" |~ "(?i)\\\\b(error|fatal|panic|critical)\\\\b"';
export const BACKUP_ERROR_FILTER =
  '|~ "(?i)(error|fail|denied|refused|broken pipe|timed out)"';
export const MARIADB_BACKUP_ERROR_FILTER = '|~ "(?i)(error|fail|denied|cannot)"';
export const DDNS_ERROR_FILTER = '|~ "(?i)(error|fail|unauthorized|timeout)"';
export const POD_ERROR_LOGQL = `{job="podlogs"} ${POD_ERROR_FILTER}`;

function sanitizeLabel(val: string | undefined): string {
  if (!isSafeLokiLabel(val)) return "";
  return val as string;
}

function aggregatePodStreams(res: LokiQueryResult): LokiErrorBucket[] {
  const podMap = new Map<string, LokiErrorBucket>();
  for (const stream of res.data?.result || []) {
    const ns = stream.stream?.namespace || "default";
    const pod = stream.stream?.pod || "unknown";
    const container = stream.stream?.container || undefined;
    const values = stream.values || [];
    const key = `${ns}/${pod}`;
    const existing = podMap.get(key);
    const sample = values[0]?.[1];
    if (existing) {
      existing.count15m += values.length;
      if (existing.container !== container) {
        existing.container = undefined;
      }
    } else {
      podMap.set(key, {
        kind: "pod",
        namespace: ns,
        source: pod,
        container,
        count15m: values.length,
        sampleLine: sample,
      });
    }
  }
  return Array.from(podMap.values())
    .sort((a, b) => b.count15m - a.count15m)
    .slice(0, 20);
}

interface LokiQueryResult {
  status: string;
  data?: {
    resultType?: string;
    result?: Array<{
      stream?: Record<string, string>;
      values?: Array<[string, string]>;
    }>;
  };
}

export class LokiCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;
  private pollInFlight = false;

  constructor(store: DashboardStore, getConfig: () => AppConfig) {
    this.store = store;
    this.getConfig = getConfig;
    this.store.registerCollector("loki", "system");
  }

  start(): void {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), 30_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async queryRange(
    logql: string,
    minutesBack: number,
    limit: number
  ): Promise<LokiQueryResult> {
    const { url } = this.getConfig().loki;
    const endNs = BigInt(Date.now()) * 1_000_000n;
    const startNs = endNs - BigInt(minutesBack * 60) * 1_000_000_000n;
    const params = new URLSearchParams({
      query: logql,
      start: startNs.toString(),
      end: endNs.toString(),
      limit: String(limit),
      direction: "backward",
    });

    const res = await fetch(`${url}/loki/api/v1/query_range?${params.toString()}`, {
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) {
      throw new Error(`Loki HTTP ${res.status}`);
    }
    return (await res.json()) as LokiQueryResult;
  }

  async poll(): Promise<void> {
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    const start = Date.now();
    const emptyRes: LokiQueryResult = { status: "success", data: { result: [] } };
    try {
      const [podRes, sysRes, volsyncRes, mariadbRes, ddnsRes] = await Promise.all([
        this.queryRange(
          POD_ERROR_LOGQL,
          15,
          1000
        ),
        this.queryRange(
          '{job="systemd-journal", level=~"emerg|alert|critical|error"}',
          15,
          1000
        ),
        this.queryRange(
          `{job="podlogs", container="backupvolumes"} ${BACKUP_ERROR_FILTER}`,
          60,
          100
        ).catch(() => emptyRes),
        this.queryRange(
          `{job="podlogs", container="ha-mariadb-backup"} ${MARIADB_BACKUP_ERROR_FILTER}`,
          60,
          100
        ).catch(() => emptyRes),
        this.queryRange(
          `{job="podlogs", namespace="website"} ${DDNS_ERROR_FILTER}`,
          60,
          100
        ).catch(() => emptyRes),
      ]);

      const podErrors = aggregatePodStreams(podRes);
      const backupErrors = [
        ...aggregatePodStreams(volsyncRes),
        ...aggregatePodStreams(mariadbRes),
      ].slice(0, 15);
      const ddnsErrors = aggregatePodStreams(ddnsRes).slice(0, 10);

      const sysMap = new Map<string, LokiErrorBucket>();
      for (const stream of sysRes.data?.result || []) {
        const host = stream.stream?.host || "node";
        const unit = stream.stream?.unit || "journal";
        const values = stream.values || [];
        const key = `${host}/${unit}`;
        const existing = sysMap.get(key);
        const sample = values[0]?.[1];
        if (existing) {
          existing.count15m += values.length;
        } else {
          sysMap.set(key, {
            kind: "systemd",
            host,
            source: unit,
            count15m: values.length,
            sampleLine: sample,
          });
        }
      }

      const systemdErrors = Array.from(sysMap.values())
        .sort((a, b) => b.count15m - a.count15m)
        .slice(0, 20);

      const totalErrors15m =
        podErrors.reduce((s, e) => s + e.count15m, 0) +
        systemdErrors.reduce((s, e) => s + e.count15m, 0);

      const summary: LokiErrorSummary = {
        online: true,
        totalErrors15m,
        podErrors,
        systemdErrors,
        backupErrors,
        ddnsErrors,
      };
      this.store.setLokiState(summary);
      this.store.recordCollectorResult("loki", "system", true, Date.now() - start);
    } catch (err) {
      this.store.setLokiState({
        online: false,
        totalErrors15m: 0,
        podErrors: [],
        systemdErrors: [],
        backupErrors: [],
        ddnsErrors: [],
      });
      this.store.recordCollectorResult(
        "loki",
        "system",
        false,
        Date.now() - start,
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this.pollInFlight = false;
    }
  }

  async fetchLogs(opts: {
    type: "pod" | "systemd";
    namespace?: string;
    pod?: string;
    container?: string;
    host?: string;
    unit?: string;
    filter?: IssueLogFilter;
    minutes?: number;
    limit?: number;
  }): Promise<LogLine[]> {
    const selectors: string[] = [];
    let hasTarget = false;
    if (opts.type === "pod") {
      selectors.push('job="podlogs"');
      const ns = sanitizeLabel(opts.namespace);
      const pod = sanitizeLabel(opts.pod);
      const container = sanitizeLabel(opts.container);
      if (ns) selectors.push(`namespace="${ns}"`);
      if (pod) selectors.push(`pod="${pod}"`);
      if (container) selectors.push(`container="${container}"`);
      hasTarget = Boolean(ns || pod);
    } else {
      selectors.push('job="systemd-journal"');
      const host = sanitizeLabel(opts.host);
      const unit = sanitizeLabel(opts.unit);
      if (host) selectors.push(`host="${host}"`);
      if (unit) selectors.push(`unit="${unit}"`);
      if (opts.filter === "errors") {
        selectors.push('level=~"emerg|alert|critical|error"');
      }
      hasTarget = Boolean(host || unit);
    }

    if (!hasTarget) {
      throw new Error("At least one valid target selector is required");
    }

    let logql = `{${selectors.join(", ")}}`;
    if (opts.type === "pod" && opts.filter) {
      const filterSuffix =
        opts.filter === "backup"
          ? BACKUP_ERROR_FILTER
          : opts.filter === "mariadb-backup"
            ? MARIADB_BACKUP_ERROR_FILTER
            : opts.filter === "ddns"
              ? DDNS_ERROR_FILTER
              : POD_ERROR_FILTER;
      logql = `${logql} ${filterSuffix}`;
    }

    const minutesBack = Math.max(15, Math.min(180, opts.minutes || 60));
    const parsedLimit =
      opts.limit !== undefined && Number.isFinite(opts.limit) ? opts.limit : 100;
    const limit = Math.max(10, Math.min(300, Math.floor(parsedLimit)));
    const res = await this.queryRange(logql, minutesBack, limit);
    const lines: LogLine[] = [];
    for (const stream of res.data?.result || []) {
      const level = stream.stream?.level;
      for (const [nsStr, text] of stream.values || []) {
        try {
          const ms = Number(BigInt(nsStr) / 1_000_000n);
          if (!Number.isFinite(ms)) continue;
          const iso = new Date(ms).toISOString();
          lines.push({
            ts: iso,
            line: text,
            level,
          });
        } catch {
          // skip malformed Loki timestamp
        }
      }
    }
    lines.sort((a, b) => b.ts.localeCompare(a.ts));
    return lines.slice(0, limit);
  }
}
