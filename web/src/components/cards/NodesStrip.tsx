import { memo, useMemo } from "react";
import type {
  HistorySeries,
  Issue,
  NodeSummary,
} from "@cluster-dashboard/shared";
import { pctBarColor } from "../../utils/format";

interface Props {
  nodes: NodeSummary[];
  issues: Issue[];
  historySeries: HistorySeries[] | null;
  onSelectNode: (nodeName: string) => void;
}

function Sparkline({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) {
    return <div className="h-7 w-full rounded bg-slate-950/60" />;
  }
  const max = Math.max(100, ...values);
  const min = 0;
  const w = 160;
  const h = 28;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - ((v - min) / (max - min)) * (h - 4) - 2;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-7 w-full overflow-visible">
      <polyline
        fill="none"
        stroke={color}
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={pts}
      />
    </svg>
  );
}

export const NodesStrip = memo(function NodesStrip({
  nodes,
  issues,
  historySeries,
  onSelectNode,
}: Props) {
  const histByNode = useMemo(
    () => new Map((historySeries || []).map((s) => [s.node, s])),
    [historySeries]
  );

  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-400">
          Cluster Nodes ({nodes.filter((n) => n.ready).length}/{nodes.length} Ready)
        </h2>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {nodes.map((node) => {
          const nodeIssues = issues.filter((i) =>
            i.source.includes(`/${node.name}`) || i.id.includes(`:${node.name}`)
          );
          const hasCrit =
            !node.ready || nodeIssues.some((i) => i.severity === "critical");
          const hasWarn = nodeIssues.some((i) => i.severity === "warning");

          const hist = histByNode.get(node.name);
          const sparkValues = hist
            ? hist.cpu.map((p) => p.value)
            : node.history.map((p) => p.cpuPct);
          const isCp = node.roles.some(
            (r) => r === "control-plane" || r === "master"
          );

          return (
            <button
              key={node.name}
              onClick={() => onSelectNode(node.name)}
              className={`group flex flex-col justify-between rounded-xl border bg-slate-900/75 p-3 text-left transition hover:bg-slate-900 ${
                hasCrit
                  ? "border-rose-500/60 shadow-[0_0_20px_-6px_rgba(244,63,94,0.5)]"
                  : hasWarn
                    ? "border-amber-500/50"
                    : "border-slate-800 hover:border-slate-700"
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        node.ready ? "bg-emerald-400" : "bg-rose-500 animate-pulse"
                      }`}
                    />
                    <span className="font-mono text-sm font-bold text-slate-100 group-hover:text-cyan-300">
                      {node.name}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 font-mono text-[10px]">
                    {isCp && (
                      <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-indigo-300">
                        CP
                      </span>
                    )}
                    {node.isRemote && (
                      <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-purple-300">
                        WG
                      </span>
                    )}
                    {node.unschedulable && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                        CORDON
                      </span>
                    )}
                    {(node.iowaitPct ?? 0) >= 20 && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                        IO {node.iowaitPct?.toFixed(0)}%
                      </span>
                    )}
                    {node.uptimeSec !== null && node.uptimeSec > 0 && node.uptimeSec < 900 && (
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300">
                        REBOOT
                      </span>
                    )}
                    {node.isRemote && (node.wgLastHandshakeAgeSec ?? 0) > 300 && (
                      <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-rose-300">
                        WG STALE
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-1 flex items-center justify-between font-mono text-[11px] text-slate-400">
                  <span>{node.ip}</span>
                  <span>{node.podCount} pods</span>
                </div>

                <div className="mt-2.5 space-y-1.5 text-[11px] tabular-nums">
                  {[
                    { label: "CPU", val: node.cpuPct, warn: 85, crit: 95 },
                    { label: "RAM", val: node.memPct, warn: 85, crit: 92 },
                    { label: "DSK", val: node.diskPct, warn: 80, crit: 90 },
                  ].map((m) => (
                    <div key={m.label} className="flex items-center gap-2">
                      <span className="w-7 font-mono text-slate-400">{m.label}</span>
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                        <div
                          className={`h-full rounded-full ${pctBarColor(m.val, m.warn, m.crit)}`}
                          style={{ width: `${Math.min(100, Math.max(0, m.val))}%` }}
                        />
                      </div>
                      <span className="w-10 text-right font-mono text-slate-200">
                        {m.val.toFixed(0)}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="mt-2.5 border-t border-slate-800/80 pt-2">
                <Sparkline
                  values={sparkValues}
                  color={hasCrit ? "#fb7185" : hasWarn ? "#fbbf24" : "#22d3ee"}
                />
                <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums">
                  <span>load {node.load1.toFixed(2)}</span>
                  <span
                    className={
                      node.tempC !== null && node.tempC >= 75
                        ? "font-semibold text-amber-300"
                        : ""
                    }
                  >
                    {node.tempC !== null ? `${node.tempC.toFixed(0)}°C` : "—"}
                  </span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
});
