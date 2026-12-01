import type { CrowdSecDecision } from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

export class SecurityCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private initialized = false;
  private seenDecisionFirstSeen = new Map<number, number>();

  constructor(store: DashboardStore, getConfig: () => AppConfig) {
    this.store = store;
    this.getConfig = getConfig;
    this.store.registerCollector("crowdsec", "network");
  }

  start(): void {
    void this.poll();
    this.timer = setInterval(() => void this.poll(), 30_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async poll(): Promise<void> {
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    const start = Date.now();
    const { url, bouncerKey } = this.getConfig().crowdsec;
    if (!bouncerKey) {
      this.store.recordCollectorResult(
        "crowdsec",
        "network",
        false,
        0,
        "CROWDSEC_BOUNCER_KEY not configured"
      );
      this.pollInFlight = false;
      return;
    }

    try {
      const res = await fetch(`${url}/v1/decisions`, {
        headers: { "X-Api-Key": bouncerKey },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) throw new Error(`CrowdSec HTTP ${res.status}`);
      const raw = (await res.json()) as CrowdSecDecision[] | null;
      const decisions = Array.isArray(raw) ? raw : [];

      const scenarioCounts = new Map<string, number>();
      const activeIds = new Set<number>();
      const nowMs = Date.now();
      const cutoffMs = nowMs - 15 * 60_000;

      for (const d of decisions) {
        const sc = d.scenario || "unknown";
        scenarioCounts.set(sc, (scenarioCounts.get(sc) || 0) + 1);
        activeIds.add(d.id);
        if (!this.seenDecisionFirstSeen.has(d.id)) {
          // Seed initial startup snapshot in the past so pre-existing bans do not trigger a surge alert
          this.seenDecisionFirstSeen.set(
            d.id,
            this.initialized ? nowMs : nowMs - 16 * 60_000
          );
        }
      }
      this.initialized = true;

      let newBans15m = 0;
      for (const [id, ts] of this.seenDecisionFirstSeen.entries()) {
        if (!activeIds.has(id)) {
          this.seenDecisionFirstSeen.delete(id);
        } else if (ts >= cutoffMs) {
          newBans15m += 1;
        }
      }

      const topScenarios = Array.from(scenarioCounts.entries())
        .map(([scenario, count]) => ({ scenario, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6);

      this.store.setNetworkState({
        crowdsec: {
          online: true,
          activeBans: decisions.length,
          newBans15m,
          topScenarios,
          recentDecisions: decisions.slice(0, 15),
        },
      });
      this.store.recordCollectorResult("crowdsec", "network", true, Date.now() - start);
    } catch (err) {
      this.store.recordCollectorResult(
        "crowdsec",
        "network",
        false,
        Date.now() - start,
        err instanceof Error ? err.message : String(err)
      );
    } finally {
      this.pollInFlight = false;
    }
  }
}
