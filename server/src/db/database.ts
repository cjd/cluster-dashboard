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

interface CachedOpenIssue {
  id: number;
  severity: Severity;
  title: string;
  detail: string;
  lastWrittenMs: number;
}

const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const LAST_SEEN_THROTTLE_MS = 60_000;

export class DashboardDatabase {
  private readonly db: Database.Database;
  private pruneTimer: NodeJS.Timeout | null = null;
  private readonly openIssueCache = new Map<string, CachedOpenIssue>();

  private readonly stmtSelectSnoozes: Database.Statement;
  private readonly stmtDeleteExpiredSnoozes: Database.Statement;
  private readonly stmtUpsertSnooze: Database.Statement;
  private readonly stmtDeleteSnooze: Database.Statement;
  private readonly stmtSelectAcks: Database.Statement;
  private readonly stmtUpsertAck: Database.Statement;
  private readonly stmtDeleteAck: Database.Statement;
  private readonly stmtSelectIgnores: Database.Statement;
  private readonly stmtUpsertIgnore: Database.Statement;
  private readonly stmtDeleteIgnore: Database.Statement;
  private readonly stmtUpdateOpenIssue: Database.Statement;
  private readonly stmtInsertOpenIssue: Database.Statement;
  private readonly stmtResolveIssue: Database.Statement;
  private readonly stmtSelectIssueHistory: Database.Statement;
  private readonly stmtInsertAudit: Database.Statement;
  private readonly stmtSelectAudit: Database.Statement;
  private readonly stmtSelectNtfy: Database.Statement;
  private readonly stmtUpsertNtfy: Database.Statement;
  private readonly stmtPruneIssues: Database.Statement;
  private readonly stmtPruneAudit: Database.Statement;
  private readonly stmtPruneNtfy: Database.Statement;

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

    this.stmtSelectSnoozes = this.db.prepare(
      "SELECT issue_id, snoozed_until, reason, created_by, created_at FROM snoozes ORDER BY snoozed_until ASC"
    );
    this.stmtDeleteExpiredSnoozes = this.db.prepare(
      "DELETE FROM snoozes WHERE snoozed_until <= ?"
    );
    this.stmtUpsertSnooze = this.db.prepare(
      `INSERT INTO snoozes (issue_id, snoozed_until, reason, created_by, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(issue_id) DO UPDATE SET
         snoozed_until = excluded.snoozed_until,
         reason = excluded.reason,
         created_by = excluded.created_by,
         created_at = excluded.created_at`
    );
    this.stmtDeleteSnooze = this.db.prepare(
      "DELETE FROM snoozes WHERE issue_id = ?"
    );
    this.stmtSelectAcks = this.db.prepare("SELECT issue_id FROM acknowledgements");
    this.stmtUpsertAck = this.db.prepare(
      `INSERT INTO acknowledgements (issue_id, ack_by, ack_at)
       VALUES (?, ?, ?)
       ON CONFLICT(issue_id) DO UPDATE SET ack_by = excluded.ack_by, ack_at = excluded.ack_at`
    );
    this.stmtDeleteAck = this.db.prepare(
      "DELETE FROM acknowledgements WHERE issue_id = ?"
    );
    this.stmtSelectIgnores = this.db.prepare(
      "SELECT pattern, created_by, created_at, note FROM ha_entity_ignores ORDER BY created_at DESC"
    );
    this.stmtUpsertIgnore = this.db.prepare(
      `INSERT INTO ha_entity_ignores (pattern, created_by, created_at, note)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(pattern) DO UPDATE SET
         created_by = excluded.created_by,
         created_at = excluded.created_at,
         note = excluded.note`
    );
    this.stmtDeleteIgnore = this.db.prepare(
      "DELETE FROM ha_entity_ignores WHERE pattern = ?"
    );
    this.stmtUpdateOpenIssue = this.db.prepare(
      "UPDATE issue_history SET severity = ?, title = ?, detail = ?, last_seen = ? WHERE id = ?"
    );
    this.stmtInsertOpenIssue = this.db.prepare(
      `INSERT INTO issue_history (issue_id, severity, domain, source, title, detail, first_seen, last_seen, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`
    );
    this.stmtResolveIssue = this.db.prepare(
      "UPDATE issue_history SET resolved_at = ? WHERE id = ?"
    );
    this.stmtSelectIssueHistory = this.db.prepare(
      `SELECT id, issue_id, severity, domain, source, title, detail, first_seen, last_seen, resolved_at
       FROM issue_history ORDER BY id DESC LIMIT ?`
    );
    this.stmtInsertAudit = this.db.prepare(
      `INSERT INTO audit_log (timestamp, user, action, target, status, details)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    this.stmtSelectAudit = this.db.prepare(
      `SELECT id, timestamp, user, action, target, status, details
       FROM audit_log ORDER BY id DESC LIMIT ?`
    );
    this.stmtSelectNtfy = this.db.prepare(
      "SELECT severity, sent_at FROM ntfy_log WHERE issue_id = ?"
    );
    this.stmtUpsertNtfy = this.db.prepare(
      `INSERT INTO ntfy_log (issue_id, severity, sent_at)
       VALUES (?, ?, ?)
       ON CONFLICT(issue_id) DO UPDATE SET
         severity = excluded.severity,
         sent_at = excluded.sent_at`
    );
    this.stmtPruneIssues = this.db.prepare(
      "DELETE FROM issue_history WHERE resolved_at IS NOT NULL AND resolved_at < ?"
    );
    this.stmtPruneAudit = this.db.prepare(
      "DELETE FROM audit_log WHERE timestamp < ?"
    );
    this.stmtPruneNtfy = this.db.prepare(
      "DELETE FROM ntfy_log WHERE sent_at < ?"
    );

    this.loadOpenIssueCache();
    this.pruneOldRecords();
    this.pruneTimer = setInterval(() => {
      try {
        this.pruneOldRecords();
      } catch (err) {
        console.warn("[db] Periodic retention prune failed:", err);
      }
    }, PRUNE_INTERVAL_MS);
    this.pruneTimer.unref?.();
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

  private loadOpenIssueCache(): void {
    const rows = this.db
      .prepare(
        "SELECT id, issue_id, severity, title, detail, last_seen FROM issue_history WHERE resolved_at IS NULL"
      )
      .all() as Array<{
      id: number;
      issue_id: string;
      severity: Severity;
      title: string;
      detail: string;
      last_seen: string;
    }>;

    this.openIssueCache.clear();
    for (const r of rows) {
      const ms = Date.parse(r.last_seen);
      this.openIssueCache.set(r.issue_id, {
        id: r.id,
        severity: r.severity,
        title: r.title,
        detail: r.detail,
        lastWrittenMs: Number.isFinite(ms) ? ms : 0,
      });
    }
  }

  close(): void {
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    this.db.close();
  }

  pruneOldRecords(
    issueRetentionDays = 30,
    auditRetentionDays = 90,
    ntfyRetentionDays = 30,
    nowMs = Date.now()
  ): void {
    const issueCutoff = new Date(nowMs - issueRetentionDays * 86_400_000).toISOString();
    const auditCutoff = new Date(nowMs - auditRetentionDays * 86_400_000).toISOString();
    const ntfyCutoff = new Date(nowMs - ntfyRetentionDays * 86_400_000).toISOString();

    this.db.transaction(() => {
      this.stmtPruneIssues.run(issueCutoff);
      this.stmtPruneAudit.run(auditCutoff);
      this.stmtPruneNtfy.run(ntfyCutoff);
    })();
  }

  getActiveSnoozes(nowIso = new Date().toISOString()): SnoozeRecord[] {
    const allRows = this.stmtSelectSnoozes.all() as Array<{
      issue_id: string;
      snoozed_until: string;
      reason: string | null;
      created_by: string;
      created_at: string;
    }>;

    let hasExpired = false;
    const active: SnoozeRecord[] = [];
    for (const r of allRows) {
      if (r.snoozed_until <= nowIso) {
        hasExpired = true;
      } else {
        active.push({
          issueId: r.issue_id,
          snoozedUntil: r.snoozed_until,
          reason: r.reason,
          createdBy: r.created_by,
          createdAt: r.created_at,
        });
      }
    }

    if (hasExpired) {
      this.stmtDeleteExpiredSnoozes.run(nowIso);
    }

    return active;
  }

  upsertSnooze(
    issueId: string,
    snoozedUntil: string,
    createdBy: string,
    reason: string | null = null
  ): void {
    const now = new Date().toISOString();
    this.stmtUpsertSnooze.run(issueId, snoozedUntil, reason, createdBy, now);
  }

  deleteSnooze(issueId: string): boolean {
    const res = this.stmtDeleteSnooze.run(issueId);
    return res.changes > 0;
  }

  getAcknowledgements(): Set<string> {
    const rows = this.stmtSelectAcks.all() as Array<{ issue_id: string }>;
    return new Set(rows.map((r) => r.issue_id));
  }

  setAcknowledgement(issueId: string, ackBy: string): void {
    this.stmtUpsertAck.run(issueId, ackBy, new Date().toISOString());
  }

  deleteAcknowledgement(issueId: string): void {
    this.stmtDeleteAck.run(issueId);
  }

  getHaIgnores(): HaIgnoreRecord[] {
    const rows = this.stmtSelectIgnores.all() as Array<{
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
    this.stmtUpsertIgnore.run(pattern, createdBy, new Date().toISOString(), note);
  }

  removeHaIgnore(pattern: string): boolean {
    const res = this.stmtDeleteIgnore.run(pattern);
    return res.changes > 0;
  }

  syncActiveIssues(issues: Issue[], nowIso = new Date().toISOString()): void {
    const parsedNow = Date.parse(nowIso);
    const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();

    const activeIds = new Set<string>();
    const toInsert: Issue[] = [];
    const toUpdate: Array<{ issue: Issue; cached: CachedOpenIssue }> = [];

    for (const issue of issues) {
      if (activeIds.has(issue.id)) continue;
      activeIds.add(issue.id);
      const cached = this.openIssueCache.get(issue.id);
      if (!cached) {
        toInsert.push(issue);
      } else if (
        cached.severity !== issue.severity ||
        cached.title !== issue.title ||
        cached.detail !== issue.detail ||
        nowMs - cached.lastWrittenMs >= LAST_SEEN_THROTTLE_MS
      ) {
        toUpdate.push({ issue, cached });
      }
    }

    const toResolve: Array<{ issueId: string; id: number }> = [];
    for (const [issueId, cached] of this.openIssueCache.entries()) {
      if (!activeIds.has(issueId)) {
        toResolve.push({ issueId, id: cached.id });
      }
    }

    if (toInsert.length === 0 && toUpdate.length === 0 && toResolve.length === 0) {
      return;
    }

    this.db.transaction(() => {
      for (const issue of toInsert) {
        const res = this.stmtInsertOpenIssue.run(
          issue.id,
          issue.severity,
          issue.domain,
          issue.source,
          issue.title,
          issue.detail,
          issue.firstSeen || nowIso,
          nowIso
        );
        this.openIssueCache.set(issue.id, {
          id: Number(res.lastInsertRowid),
          severity: issue.severity,
          title: issue.title,
          detail: issue.detail,
          lastWrittenMs: nowMs,
        });
      }

      for (const { issue, cached } of toUpdate) {
        this.stmtUpdateOpenIssue.run(
          issue.severity,
          issue.title,
          issue.detail,
          nowIso,
          cached.id
        );
        cached.severity = issue.severity;
        cached.title = issue.title;
        cached.detail = issue.detail;
        cached.lastWrittenMs = nowMs;
      }

      for (const { issueId, id } of toResolve) {
        this.stmtResolveIssue.run(nowIso, id);
        this.stmtDeleteAck.run(issueId);
        this.openIssueCache.delete(issueId);
      }
    })();
  }

  getIssueHistory(limit = 100): IssueHistoryRecord[] {
    const safeLimit = Number.isFinite(limit)
      ? Math.max(1, Math.min(500, Math.floor(limit)))
      : 100;
    const rows = this.stmtSelectIssueHistory.all(safeLimit) as Array<{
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
    const res = this.stmtInsertAudit.run(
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
    const safeLimit = Number.isFinite(limit)
      ? Math.max(1, Math.min(500, Math.floor(limit)))
      : 100;
    return this.stmtSelectAudit.all(safeLimit) as AuditLogEntry[];
  }

  shouldSendNtfy(
    issueId: string,
    severity: Severity,
    cooldownSeconds: number,
    nowMs = Date.now()
  ): boolean {
    const row = this.stmtSelectNtfy.get(issueId) as
      | { severity: Severity; sent_at: string }
      | undefined;

    if (!row) return true;
    // Escalating from warning -> critical bypasses cooldown
    if (row.severity !== "critical" && severity === "critical") return true;
    const sentMs = Date.parse(row.sent_at);
    if (!Number.isFinite(sentMs)) return true;
    return nowMs - sentMs >= cooldownSeconds * 1000;
  }

  recordNtfySent(issueId: string, severity: Severity, nowIso = new Date().toISOString()): void {
    this.stmtUpsertNtfy.run(issueId, severity, nowIso);
  }
}
