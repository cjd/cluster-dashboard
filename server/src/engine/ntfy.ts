import type { Issue } from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardDatabase } from "../db/database.js";

const SEVERITY_RANK: Record<string, number> = {
  info: 1,
  warning: 2,
  critical: 3,
};

export class NtfyDispatcher {
  private readonly db: DashboardDatabase;
  private readonly getConfig: () => AppConfig;

  constructor(db: DashboardDatabase, getConfig: () => AppConfig) {
    this.db = db;
    this.getConfig = getConfig;
  }

  async dispatch(issues: Issue[], nowMs = Date.now()): Promise<number> {
    const cfg = this.getConfig().ntfy;
    if (!cfg.enabled || !cfg.url || !cfg.topic) return 0;

    const minRank = SEVERITY_RANK[cfg.minSeverity] ?? 3;
    const eligible = issues.filter(
      (i) => !i.snoozedUntil && (SEVERITY_RANK[i.severity] ?? 0) >= minRank
    );
    if (eligible.length === 0) return 0;

    let sent = 0;
    for (const issue of eligible) {
      if (!this.db.shouldSendNtfy(issue.id, issue.severity, cfg.cooldownSeconds, nowMs)) {
        continue;
      }

      const headers: Record<string, string> = {
        Title: `[${issue.severity.toUpperCase()}] ${issue.title}`,
        Priority: issue.severity === "critical" ? "urgent" : "high",
        Tags: issue.severity === "critical" ? "rotating_light,kubernetes" : "warning",
      };
      if (cfg.token) {
        headers.Authorization = `Bearer ${cfg.token}`;
      }
      if (issue.deepLink) {
        headers.Click = issue.deepLink;
      }

      const body = `${issue.source}: ${issue.detail}${issue.metric ? ` (${issue.metric})` : ""}`;
      try {
        const res = await fetch(`${cfg.url}/${encodeURIComponent(cfg.topic)}`, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          this.db.recordNtfySent(issue.id, issue.severity, new Date(nowMs).toISOString());
          sent += 1;
        }
      } catch (err) {
        console.warn(`[ntfy] Failed to dispatch alert for ${issue.id}:`, err);
      }
    }
    return sent;
  }
}
