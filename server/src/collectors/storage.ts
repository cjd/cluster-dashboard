import type { ScrutinyDriveSummary } from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

export function classifyScrutinyStatus(
  rawStatus: number
): ScrutinyDriveSummary["status"] {
  // Scrutiny bitmask: 0 = passed, 1 = failed SMART, 2 = failed Scrutiny, 3 = both
  if (rawStatus === 0) return "passed";
  if ((rawStatus & 3) !== 0) return "failed";
  return "warn";
}

export class StorageCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;
  private pollInFlight = false;

  constructor(store: DashboardStore, getConfig: () => AppConfig) {
    this.store = store;
    this.getConfig = getConfig;
    this.store.registerCollector("scrutiny", "storage");
  }

  start(): void {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async poll(): Promise<void> {
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    const start = Date.now();
    try {
      const res = await fetch(`${this.getConfig().scrutiny.url}/api/summary`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`Scrutiny HTTP ${res.status}`);
      const json = (await res.json()) as {
        data?: { summary?: Record<string, any> };
      };
      const staleDays = this.getConfig().thresholds.scrutinyStaleDays;
      const nowMs = Date.now();
      const summary = json.data?.summary || {};
      const drives: ScrutinyDriveSummary[] = Object.entries(summary).map(
        ([wwn, entry]: [string, any]) => {
          const dev = entry.device || {};
          const smart = entry.smart || {};
          const rawStatus = Number(dev.device_status ?? 0);
          const status = classifyScrutinyStatus(rawStatus);
          const updatedAt =
            smart.collector_date || dev.UpdatedAt || dev.updated_at || null;
          const archived = Boolean(dev.archived);
          const updatedMs = updatedAt ? Date.parse(updatedAt) : NaN;
          const stale =
            archived ||
            (Number.isFinite(updatedMs) &&
              nowMs - updatedMs > staleDays * 86_400_000);

          return {
            wwn,
            hostId: dev.host_id || "unknown",
            deviceName: dev.device_name || wwn.slice(0, 12),
            model: dev.model_name || "Unknown Drive",
            serial: dev.serial_number || "",
            protocol: dev.device_protocol || "ATA",
            capacityBytes: Number(dev.capacity || 0),
            tempC: Number.isFinite(Number(smart.temp)) ? Number(smart.temp) : null,
            status,
            smartStatus: status.toUpperCase(),
            powerOnHours: Number.isFinite(Number(smart.power_on_hours))
              ? Number(smart.power_on_hours)
              : null,
            updatedAt,
            archived,
            stale,
          };
        }
      );

      drives.sort(
        (a, b) =>
          Number(Boolean(a.stale)) - Number(Boolean(b.stale)) ||
          a.hostId.localeCompare(b.hostId) ||
          a.deviceName.localeCompare(b.deviceName)
      );

      this.store.setStorageState({ scrutinyDrives: drives });
      this.store.recordCollectorResult("scrutiny", "storage", true, Date.now() - start);
    } catch (err) {
      this.store.recordCollectorResult(
        "scrutiny",
        "storage",
        false,
        Date.now() - start,
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this.pollInFlight = false;
    }
  }
}
