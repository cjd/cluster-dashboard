import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import type {
  AuditLogEntry,
  HaIgnoreRecord,
  Issue,
  IssueHistoryRecord,
  Severity,
  SnoozeRecord,
} from "@cluster-dashboard/shared";

export class DashboardDatabase {
  private readonly db: Database.Database;

  constructor(dataDirOrMemory: string) {
    if (dataDirOrMemory === ":memory:") {
      this.db = new Database(":memory:");
    } else {
      fs.mkdirSync(dataDirOrMemory, { recursive: true });
      const dbPath = path.join(dataDirOrMemory, "dashboard.db");
      this.db = new Database(dbPath);
    }

    this.db.pragma("journal_mode = WAL");
    this.db.pragma("synchronous = NORMAL");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS snoozes (
        issue_id TEXT PRIMARY KEY,
        snoozed_until TEXT NOT NULL,
        reason TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS acknowledgements (
        issue_id TEXT PRIMARY KEY,
        ack_by TEXT NOT NULL,
        ack_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ha_entity_ignores (
        pattern TEXT PRIMARY KEY,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        note TEXT
      );

      CREATE TABLE IF NOT EXISTS issue_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        issue_id TEXT NOT NULL,
        severity TEXT NOT NULL,
        domain TEXT NOT NULL,
        source TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_issue_history_active
        ON issue_history (issue_id, resolved_at);

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        user TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        status TEXT NOT NULL,
        details TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_log_ts
        ON audit_log (id DESC);

      CREATE TABLE IF NOT EXISTS ntfy_log (
        issue_id TEXT PRIMARY KEY,
        severity TEXT NOT NULL,
        sent_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  getActiveSnoozes(nowIso = new Date().toISOString()): SnoozeRecord[] {
    this.db.prepare("DELETE FROM snoozes WHERE snoozed_until <= ?").run(nowIso);
    const rows = this.db
      .prepare(
        "SELECT issue_id, snoozed_until, reason, created_by, created_at FROM snoozes WHERE snoozed_until > ? ORDER BY snoozed_until ASC"
      )
      .all(nowIso) as Array<{
      issue_id: string;
      snoozed_until: string;
      reason: string | null;
      created_by: string;
      created_at: string;
    }>;

    return rows.map((r) => ({
      issueId: r.issue_id,
      snoozedUntil: r.snoozed_until,
      reason: r.reason,
      createdBy: r.created_by,
      createdAt: r.created_at,
    }));
  }

  upsertSnooze(
    issueId: string,
    snoozedUntil: string,
    createdBy: string,
    reason: string | null = null
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO snoozes (issue_id, snoozed_until, reason, created_by, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(issue_id) DO UPDATE SET
           snoozed_until = excluded.snoozed_until,
           reason = excluded.reason,
           created_by = excluded.created_by,
           created_at = excluded.created_at`
      )
      .run(issueId, snoozedUntil, reason, createdBy, now);
  }

  deleteSnooze(issueId: string): boolean {
    const res = this.db.prepare("DELETE FROM snoozes WHERE issue_id = ?").run(issueId);
    return res.changes > 0;
  }

  getAcknowledgements(): Set<string> {
    const rows = this.db
      .prepare("SELECT issue_id FROM acknowledgements")
      .all() as Array<{ issue_id: string }>;
    return new Set(rows.map((r) => r.issue_id));
  }

  setAcknowledgement(issueId: string, ackBy: string): void {
    this.db
      .prepare(
        `INSERT INTO acknowledgements (issue_id, ack_by, ack_at)
         VALUES (?, ?, ?)
         ON CONFLICT(issue_id) DO UPDATE SET ack_by = excluded.ack_by, ack_at = excluded.ack_at`
      )
      .run(issueId, ackBy, new Date().toISOString());
  }

  deleteAcknowledgement(issueId: string): void {
    this.db.prepare("DELETE FROM acknowledgements WHERE issue_id = ?").run(issueId);
  }

  getHaIgnores(): HaIgnoreRecord[] {
    const rows = this.db
      .prepare(
        "SELECT pattern, created_by, created_at, note FROM ha_entity_ignores ORDER BY created_at DESC"
      )
      .all() as Array<{
      pattern: string;
      created_by: string;
      created_at: string;
      note: string | null;
    }>;
    return rows.map((r) => ({
      pattern: r.pattern,
      createdBy: r.created_by,
      createdAt: r.created_at,
      note: r.note,
    }));
  }

  addHaIgnore(pattern: string, createdBy: string, note: string | null = null): void {
    this.db
      .prepare(
        `INSERT INTO ha_entity_ignores (pattern, created_by, created_at, note)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(pattern) DO UPDATE SET
           created_by = excluded.created_by,
           created_at = excluded.created_at,
           note = excluded.note`
      )
      .run(pattern, createdBy, new Date().toISOString(), note);
  }

  removeHaIgnore(pattern: string): boolean {
    const res = this.db
      .prepare("DELETE FROM ha_entity_ignores WHERE pattern = ?")
      .run(pattern);
    return res.changes > 0;
  }

  syncActiveIssues(issues: Issue[], nowIso = new Date().toISOString()): void {
    const tx = this.db.transaction((activeList: Issue[]) => {
      const selectOpen = this.db.prepare(
        "SELECT id FROM issue_history WHERE issue_id = ? AND resolved_at IS NULL LIMIT 1"
      );
      const updateOpen = this.db.prepare(
        "UPDATE issue_history SET severity = ?, title = ?, detail = ?, last_seen = ? WHERE id = ?"
      );
      const insertOpen = this.db.prepare(
        `INSERT INTO issue_history (issue_id, severity, domain, source, title, detail, first_seen, last_seen, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
      );

      const activeIds = new Set<string>();
      for (const issue of activeList) {
        activeIds.add(issue.id);
        const existing = selectOpen.get(issue.id) as { id: number } | undefined;
        if (existing) {
          updateOpen.run(issue.severity, issue.title, issue.detail, nowIso, existing.id);
        } else {
          insertOpen.run(
            issue.id,
            issue.severity,
            issue.domain,
            issue.source,
            issue.title,
            issue.detail,
            issue.firstSeen || nowIso,
            nowIso
          );
        }
      }

      const openRows = this.db
        .prepare("SELECT id, issue_id FROM issue_history WHERE resolved_at IS NULL")
        .all() as Array<{ id: number; issue_id: string }>;

      const markResolved = this.db.prepare(
        "UPDATE issue_history SET resolved_at = ? WHERE id = ?"
      );
      for (const row of openRows) {
        if (!activeIds.has(row.issue_id)) {
          markResolved.run(nowIso, row.id);
          this.db
            .prepare("DELETE FROM acknowledgements WHERE issue_id = ?")
            .run(row.issue_id);
        }
      }
    });

    tx(issues);
  }

  getIssueHistory(limit = 100): IssueHistoryRecord[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, issue_id, severity, domain, source, title, detail, first_seen, last_seen, resolved_at
         FROM issue_history ORDER BY id DESC LIMIT ?`
      )
      .all(safeLimit) as Array<{
      id: number;
      issue_id: string;
      severity: Severity;
      domain: IssueHistoryRecord["domain"];
      source: string;
      title: string;
      detail: string;
      first_seen: string;
      last_seen: string;
      resolved_at: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      issueId: r.issue_id,
      severity: r.severity,
      domain: r.domain,
      source: r.source,
      title: r.title,
      detail: r.detail,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
      resolvedAt: r.resolved_at,
    }));
  }

  insertAuditLog(entry: Omit<AuditLogEntry, "id" | "timestamp">): number {
    const res = this.db
      .prepare(
        `INSERT INTO audit_log (timestamp, user, action, target, status, details)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        new Date().toISOString(),
        entry.user,
        entry.action,
        entry.target,
        entry.status,
        entry.details
      );
    return Number(res.lastInsertRowid);
  }

  getAuditLogs(limit = 100): AuditLogEntry[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    return this.db
      .prepare(
        `SELECT id, timestamp, user, action, target, status, details
         FROM audit_log ORDER BY id DESC LIMIT ?`
      )
      .all(safeLimit) as AuditLogEntry[];
  }

  shouldSendNtfy(
    issueId: string,
    severity: Severity,
    cooldownSeconds: number,
    nowMs = Date.now()
  ): boolean {
    const row = this.db
      .prepare("SELECT severity, sent_at FROM ntfy_log WHERE issue_id = ?")
      .get(issueId) as { severity: Severity; sent_at: string } | undefined;

    if (!row) return true;
    // Escalating from warning -> critical bypasses cooldown
    if (row.severity !== "critical" && severity === "critical") return true;
    const sentMs = Date.parse(row.sent_at);
    if (!Number.isFinite(sentMs)) return true;
    return nowMs - sentMs >= cooldownSeconds * 1000;
  }

  recordNtfySent(issueId: string, severity: Severity, nowIso = new Date().toISOString()): void {
    this.db
      .prepare(
        `INSERT INTO ntfy_log (issue_id, severity, sent_at)
         VALUES (?, ?, ?)
         ON CONFLICT(issue_id) DO UPDATE SET
           severity = excluded.severity,
           sent_at = excluded.sent_at`
      )
      .run(issueId, severity, nowIso);
  }
}
