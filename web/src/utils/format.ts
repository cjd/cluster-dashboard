import type {
  ActionResult,
  AuditLogEntry,
  HaIgnoreRecord,
  HistoryResponse,
  IssueHistoryRecord,
  IssueLogFilter,
  LogsResponse,
  Severity,
} from "@cluster-dashboard/shared";

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let val = bytes;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function formatWatts(w: number | null): string {
  if (w === null || !Number.isFinite(w)) return "—";
  if (Math.abs(w) >= 1000) return `${(w / 1000).toFixed(2)} kW`;
  return `${Math.round(w)} W`;
}

export function formatUptime(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "—";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h`;
  const m = Math.floor((sec % 3600) / 60);
  return `${h}h ${m}m`;
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return "—";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}

export function pctBarColor(pct: number, warn = 80, crit = 90): string {
  if (pct >= crit) return "bg-rose-500";
  if (pct >= warn) return "bg-amber-400";
  return "bg-cyan-400";
}

export function severityBadgeClass(sev: Severity): string {
  if (sev === "critical") {
    return "bg-rose-500/20 text-rose-300 border-rose-500/40";
  }
  if (sev === "warning") {
    return "bg-amber-500/20 text-amber-300 border-amber-500/40";
  }
  return "bg-sky-500/20 text-sky-300 border-sky-500/40";
}

export function safeExternalUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return url;
    }
  } catch {
    // invalid URL
  }
  return null;
}

export async function postAction(
  endpoint: string,
  payload: Record<string, unknown> = {}
): Promise<ActionResult> {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Cluster-Pulse-Action": "1",
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<ActionResult> & {
    error?: string;
    message?: string;
  };
  if (!res.ok) {
    throw new Error(data.message || data.error || `HTTP ${res.status}`);
  }
  return data as ActionResult;
}

export async function fetchLogsApi(params: {
  type: "pod" | "systemd" | "ha";
  namespace?: string;
  pod?: string;
  container?: string;
  host?: string;
  unit?: string;
  filter?: IssueLogFilter;
  minutes?: number;
  limit?: number;
}): Promise<LogsResponse> {
  const sp = new URLSearchParams();
  sp.set("type", params.type);
  if (params.namespace) sp.set("namespace", params.namespace);
  if (params.pod) sp.set("pod", params.pod);
  if (params.container) sp.set("container", params.container);
  if (params.host) sp.set("host", params.host);
  if (params.unit) sp.set("unit", params.unit);
  if (params.filter) sp.set("filter", params.filter);
  if (params.minutes) sp.set("minutes", String(params.minutes));
  if (params.limit) sp.set("limit", String(params.limit));

  const res = await fetch(`/api/logs?${sp.toString()}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as LogsResponse;
}

export async function fetchHistoryApi(
  range: "1h" | "6h" | "24h"
): Promise<HistoryResponse> {
  const res = await fetch(`/api/metrics/history?range=${range}`);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return (await res.json()) as HistoryResponse;
}

export async function fetchAuditApi(): Promise<AuditLogEntry[]> {
  const res = await fetch("/api/audit?limit=150");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { entries: AuditLogEntry[] };
  return data.entries || [];
}

export async function fetchIssueHistoryApi(): Promise<{
  issues: IssueHistoryRecord[];
  ignores: HaIgnoreRecord[];
}> {
  const res = await fetch("/api/history?limit=150");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as {
    issues: IssueHistoryRecord[];
    ignores: HaIgnoreRecord[];
  };
}
