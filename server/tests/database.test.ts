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
});
