import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Issue } from "@cluster-dashboard/shared";
import { DashboardDatabase } from "../src/db/database.js";

describe("DashboardDatabase", () => {
  let db: DashboardDatabase;

  beforeEach(() => {
    db = new DashboardDatabase(":memory:");
  });

  afterEach(() => {
    db.close();
  });

  it("persists and expires snoozes", () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    const future = new Date(Date.now() + 3_600_000).toISOString();

    db.upsertSnooze("issue-expired", past, "admin@example.com", "old");
    db.upsertSnooze("issue-active", future, "admin@example.com", "maintenance");

    const active = db.getActiveSnoozes();
    expect(active).toHaveLength(1);
    expect(active[0].issueId).toBe("issue-active");
    expect(active[0].reason).toBe("maintenance");

    expect(db.deleteSnooze("issue-active")).toBe(true);
    expect(db.getActiveSnoozes()).toHaveLength(0);
  });

  it("tracks HA entity ignore patterns and audit logs", () => {
    db.addHaIgnore("^sensor\\.test_.*$", "admin", "noisy test sensor");
    const ignores = db.getHaIgnores();
    expect(ignores).toHaveLength(1);
    expect(ignores[0].pattern).toBe("^sensor\\.test_.*$");

    const id = db.insertAuditLog({
      user: "admin@example.com",
      action: "ha.entity.ignore",
      target: "^sensor\\.test_.*$",
      status: "success",
      details: "Ignored pattern",
    });
    expect(id).toBeGreaterThan(0);

    const logs = db.getAuditLogs(10);
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe("ha.entity.ignore");
    expect(logs[0].status).toBe("success");

    expect(db.removeHaIgnore("^sensor\\.test_.*$")).toBe(true);
    expect(db.getHaIgnores()).toHaveLength(0);
  });

  it("opens and resolves issue history automatically", () => {
    const t1 = "2026-11-29T00:00:00.000Z";
    const t2 = "2026-11-29T00:05:00.000Z";
    const issue: Issue = {
      id: "pod:fail:default/test-0",
      severity: "critical",
      domain: "kubernetes",
      source: "pod/default/test-0",
      title: "Pod test-0 CrashLoopBackOff",
      detail: "Crashing",
      firstSeen: t1,
      lastSeen: t1,
    };

    db.syncActiveIssues([issue], t1);
    let hist = db.getIssueHistory(10);
    expect(hist).toHaveLength(1);
    expect(hist[0].resolvedAt).toBeNull();

    // Missing from active list -> resolved
    db.syncActiveIssues([], t2);
    hist = db.getIssueHistory(10);
    expect(hist).toHaveLength(1);
    expect(hist[0].resolvedAt).toBe(t2);
  });

  it("enforces ntfy cooldown and allows warning->critical escalation", () => {
    const base = 1_700_000_000_000;
    expect(db.shouldSendNtfy("node:cpu:node2", "warning", 900, base)).toBe(true);
    db.recordNtfySent("node:cpu:node2", "warning", new Date(base).toISOString());

    // Within cooldown for same severity -> blocked
    expect(db.shouldSendNtfy("node:cpu:node2", "warning", 900, base + 60_000)).toBe(false);
    // Escalation to critical -> bypasses cooldown
    expect(db.shouldSendNtfy("node:cpu:node2", "critical", 900, base + 60_000)).toBe(true);
    db.recordNtfySent("node:cpu:node2", "critical", new Date(base + 60_000).toISOString());

    // After cooldown expires -> allowed again
    expect(db.shouldSendNtfy("node:cpu:node2", "critical", 900, base + 1_000_000)).toBe(true);
  });

  it("handles non-finite query limits safely", () => {
    expect(db.getIssueHistory(Number.NaN)).toEqual([]);
    expect(db.getAuditLogs(Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it("throttles unchanged last_seen updates and flushes immediate severity or detail changes", () => {
    const t0 = "2026-11-29T00:00:00.000Z";
    const t1 = "2026-11-29T00:00:30.000Z"; // +30s (< 60s)
    const t2 = "2026-11-29T00:01:05.000Z"; // +65s (>= 60s)
    const t3 = "2026-11-29T00:01:15.000Z"; // +10s (< 60s), detail changed

    const baseIssue: Issue = {
      id: "node:mem:node1",
      severity: "warning",
      domain: "nodes",
      source: "node1",
      title: "High memory",
      detail: "Memory at 86%",
      firstSeen: t0,
      lastSeen: t0,
    };

    db.syncActiveIssues([baseIssue], t0);
    expect(db.getIssueHistory(10)[0].lastSeen).toBe(t0);

    // Unchanged within 60s -> DB lastSeen remains t0
    db.syncActiveIssues([{ ...baseIssue, lastSeen: t1 }], t1);
    expect(db.getIssueHistory(10)[0].lastSeen).toBe(t0);

    // Unchanged after >= 60s -> DB lastSeen updates to t2
    db.syncActiveIssues([{ ...baseIssue, lastSeen: t2 }], t2);
    expect(db.getIssueHistory(10)[0].lastSeen).toBe(t2);

    // Changed severity & detail within 60s -> written immediately
    db.syncActiveIssues(
      [{ ...baseIssue, severity: "critical", detail: "Memory at 94%", lastSeen: t3 }],
      t3
    );
    const updated = db.getIssueHistory(10)[0];
    expect(updated.lastSeen).toBe(t3);
    expect(updated.severity).toBe("critical");
    expect(updated.detail).toBe("Memory at 94%");
  });

  it("prunes aged resolved issues, audit logs, and ntfy logs while keeping active issues", () => {
    const nowMs = Date.now();
    const fortyDaysAgo = new Date(nowMs - 40 * 86_400_000).toISOString();
    const thirtyFiveDaysAgo = new Date(nowMs - 35 * 86_400_000).toISOString();
    const fiveDaysAgo = new Date(nowMs - 5 * 86_400_000).toISOString();

    const makeIssue = (id: string, firstSeen: string): Issue => ({
      id,
      severity: "warning",
      domain: "nodes",
      source: "node1",
      title: id,
      detail: "test",
      firstSeen,
      lastSeen: firstSeen,
    });

    // Open both old-resolved candidate and still-open old issue
    const oldResolved = makeIssue("old:resolved", fortyDaysAgo);
    const oldOpen = makeIssue("old:open", fortyDaysAgo);
    const recentResolved = makeIssue("recent:resolved", fiveDaysAgo);

    db.syncActiveIssues([oldResolved, oldOpen], fortyDaysAgo);
    // Resolve oldResolved at 35 days ago while keeping oldOpen open, plus open recentResolved
    db.syncActiveIssues([oldOpen, recentResolved], thirtyFiveDaysAgo);
    // Resolve recentResolved 5 days ago while keeping oldOpen active
    db.syncActiveIssues([oldOpen], fiveDaysAgo);

    db.recordNtfySent("ntfy:old", "warning", fortyDaysAgo);
    db.recordNtfySent("ntfy:recent", "warning", fiveDaysAgo);

    db.insertAuditLog({
      user: "admin@example.com",
      action: "collectors.refresh",
      target: "all",
      status: "success",
      details: "Refreshed",
    });

    db.pruneOldRecords(30, 90, 30, nowMs);

    const histIds = db.getIssueHistory(20).map((r) => r.issueId);
    expect(histIds).not.toContain("old:resolved");
    expect(histIds).toContain("old:open");
    expect(histIds).toContain("recent:resolved");

    // Old ntfy record pruned -> cooldown cleared; recent ntfy record retained -> still in cooldown
    expect(db.shouldSendNtfy("ntfy:old", "warning", 10_000_000, nowMs)).toBe(true);
    expect(db.shouldSendNtfy("ntfy:recent", "warning", 10_000_000, nowMs)).toBe(false);
    expect(db.getAuditLogs(10)).toHaveLength(1);

    // Advance 91 days -> audit log exceeds 90-day retention and is pruned
    db.pruneOldRecords(30, 90, 30, nowMs + 91 * 86_400_000);
    expect(db.getAuditLogs(10)).toHaveLength(0);
  });
});
