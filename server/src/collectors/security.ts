import type { CrowdSecDecision } from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

export class SecurityCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;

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
      for (const d of decisions) {
        const sc = d.scenario || "unknown";
        scenarioCounts.set(sc, (scenarioCounts.get(sc) || 0) + 1);
      }

      const topScenarios = Array.from(scenarioCounts.entries())
        .map(([scenario, count]) => ({ scenario, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 6);

      this.store.setNetworkState({
        crowdsec: {
          online: true,
          activeBans: decisions.length,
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
    }
  }
}
