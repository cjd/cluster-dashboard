import { useState } from "react";
import {
  BellOff,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Search,
  Wrench,
} from "lucide-react";
import type { ActionHint, Domain, Issue, Severity } from "@cluster-dashboard/shared";
import { formatRelativeTime, safeExternalUrl, severityBadgeClass } from "../utils/format";

interface Props {
  issues: Issue[];
  snoozedIssues: Issue[];
  isAdmin: boolean;
  kiosk: boolean;
  onInspect: (issue: Issue) => void;
  onQuickAction: (hint: ActionHint) => void;
  onSnooze: (issueId: string, minutes: number) => void;
  onUnsnooze: (issueId: string) => void;
}

export function TriageStrip({
  issues,
  snoozedIssues,
  isAdmin,
  kiosk,
  onInspect,
  onQuickAction,
  onSnooze,
  onUnsnooze,
}: Props) {
  const [sevFilter, setSevFilter] = useState<"all" | Severity>("all");
  const [domainFilter, setDomainFilter] = useState<"all" | Domain>("all");
  const [showSnoozed, setShowSnoozed] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());

  const toggleGroup = (id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const activeList = showSnoozed ? snoozedIssues : issues;
  const filtered = activeList.filter((i) => {
    if (sevFilter !== "all" && i.severity !== sevFilter) return false;
    if (domainFilter !== "all" && i.domain !== domainFilter) return false;
    return true;
  });

  if (issues.length === 0 && !showSnoozed) {
    return (
      <div className="flex items-center justify-between rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
        <div className="flex items-center gap-2 font-medium">
          <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          <span>No active errors, warnings, or performance anomalies detected.</span>
        </div>
        {snoozedIssues.length > 0 && !kiosk && (
          <button
            onClick={() => setShowSnoozed(true)}
            className="rounded border border-slate-700 bg-slate-900/70 px-2 py-0.5 font-mono text-[11px] text-slate-300 hover:text-white"
          >
            {snoozedIssues.length} Snoozed
          </button>
        )}
      </div>
    );
  }

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 shadow-lg">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            {showSnoozed ? "Snoozed Issues" : "Active Problem Triage"}
          </h2>
          {!kiosk && (
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              {(["all", "critical", "warning", "info"] as const).map((sev) => (
                <button
                  key={sev}
                  onClick={() => setSevFilter(sev)}
                  className={`rounded-md px-2 py-0.5 font-medium capitalize ${
                    sevFilter === sev
                      ? "bg-slate-700 text-white"
                      : "bg-slate-950/60 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {sev}
                </button>
              ))}
              <select
                value={domainFilter}
                onChange={(e) => setDomainFilter(e.target.value as "all" | Domain)}
                className="ml-1 rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 text-[11px] text-slate-300"
              >
                <option value="all">All domains</option>
                <option value="kubernetes">Kubernetes</option>
                <option value="homeassistant">Home Assistant</option>
                <option value="storage">Storage</option>
                <option value="system">System & Logs</option>
                <option value="network">Network</option>
                <option value="backups">Backups</option>
              </select>
            </div>
          )}
        </div>

        {!kiosk && (
          <div className="flex items-center gap-2">
            {snoozedIssues.length > 0 && (
              <button
                onClick={() => setShowSnoozed((v) => !v)}
                className={`rounded-md border px-2 py-0.5 font-mono text-[11px] ${
                  showSnoozed
                    ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-200"
                    : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
                }`}
              >
                {showSnoozed
                  ? `Active (${issues.length})`
                  : `Snoozed (${snoozedIssues.length})`}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2 lg:grid-cols-2">
        {filtered.map((issue) => (
          <div
            key={issue.id}
            className={`flex flex-col justify-between gap-2 rounded-lg border bg-slate-950/80 p-3 ${
              issue.severity === "critical"
                ? "border-rose-500/40"
                : issue.severity === "warning"
                  ? "border-amber-500/35"
                  : "border-sky-500/30"
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${severityBadgeClass(issue.severity)}`}
                  >
                    {issue.severity}
                  </span>
                  <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] uppercase text-slate-400">
                    {issue.domain}
                  </span>
                  <span className="truncate font-mono text-[11px] text-slate-400">
                    {issue.source}
                  </span>
                  {issue.groupedChildren && issue.groupedChildren.length > 0 && !kiosk && (
                    <button
                      onClick={() => toggleGroup(issue.id)}
                      className="flex items-center gap-0.5 rounded bg-indigo-500/20 px-1.5 py-0.5 font-mono text-[10px] text-indigo-300 hover:bg-indigo-500/30"
                    >
                      +{issue.groupedChildren.length} grouped
                      {expandedGroups.has(issue.id) ? (
                        <ChevronUp className="h-3 w-3" />
                      ) : (
                        <ChevronDown className="h-3 w-3" />
                      )}
                    </button>
                  )}
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-100">
                  {issue.title}
                </div>
                <p className="mt-0.5 text-xs text-slate-400">{issue.detail}</p>
                {issue.groupedChildren &&
                  issue.groupedChildren.length > 0 &&
                  expandedGroups.has(issue.id) && (
                    <div className="mt-2 space-y-1 rounded border border-slate-800 bg-slate-900/80 p-2">
                      {issue.groupedChildren.map((child) => (
                        <div
                          key={child.id}
                          className="flex items-center justify-between gap-2 font-mono text-[11px]"
                        >
                          <span className="truncate text-slate-300">
                            <span
                              className={
                                child.severity === "critical"
                                  ? "text-rose-400"
                                  : "text-amber-300"
                              }
                            >
                              [{child.severity}]
                            </span>{" "}
                            {child.title}
                          </span>
                          <span className="shrink-0 text-[10px] text-slate-500">
                            {child.source}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
              <div className="shrink-0 text-right">
                {issue.metric && (
                  <div className="rounded bg-slate-900 px-2 py-0.5 font-mono text-xs font-semibold text-slate-200 tabular-nums">
                    {issue.metric}
                  </div>
                )}
                <div className="mt-1 font-mono text-[10px] text-slate-500">
                  {formatRelativeTime(issue.firstSeen)}
                </div>
              </div>
            </div>

            {!kiosk && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() => onInspect(issue)}
                    className="flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    <Search className="h-3 w-3" />
                    Inspect
                  </button>

                  {isAdmin && issue.actionHint && (
                    <button
                      onClick={() => onQuickAction(issue.actionHint!)}
                      className="flex items-center gap-1 rounded bg-cyan-500/20 px-2 py-1 font-medium text-cyan-300 hover:bg-cyan-500/30"
                    >
                      <Wrench className="h-3 w-3" />
                      {issue.actionHint.label}
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  {isAdmin &&
                    (showSnoozed ? (
                      <button
                        onClick={() => onUnsnooze(issue.id)}
                        className="rounded border border-slate-700 px-2 py-0.5 text-slate-300 hover:bg-slate-800"
                      >
                        Unsnooze
                      </button>
                    ) : (
                      <div className="flex items-center gap-1">
                        <BellOff className="h-3 w-3 text-slate-500" />
                        {[
                          { label: "15m", min: 15 },
                          { label: "1h", min: 60 },
                          { label: "24h", min: 1440 },
                        ].map((s) => (
                          <button
                            key={s.label}
                            onClick={() => onSnooze(issue.id, s.min)}
                            className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                            title={`Snooze for ${s.label}`}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    ))}
                  {(() => {
                    const safeHref = safeExternalUrl(issue.deepLink);
                    if (!safeHref) return null;
                    return (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={
                          safeHref.includes("/explore")
                            ? "Open matching logs in Grafana Explore"
                            : "Open source"
                        }
                        className="flex items-center gap-1 rounded bg-slate-900 px-2 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                      >
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
