import { useEffect, useState } from "react";
import type {
  ActionHint,
  HistorySeries,
  Issue,
  LiveEventItem,
} from "@cluster-dashboard/shared";
import { useDashboardStream } from "./hooks/useStream";
import { CommandHeader, type TimeRange } from "./components/CommandHeader";
import { TriageStrip } from "./components/TriageStrip";
import { NodesStrip } from "./components/cards/NodesStrip";
import { K8sCard } from "./components/cards/K8sCard";
import { HomeAssistantCard } from "./components/cards/HomeAssistantCard";
import { StorageCard } from "./components/cards/StorageCard";
import { NetworkCard } from "./components/cards/NetworkCard";
import { LiveEventStream } from "./components/cards/LiveEventStream";
import { Drawer } from "./components/Drawer";
import { ConfirmActionModal } from "./components/ConfirmActionModal";
import { actionHintToPending, type DrawerTarget, type PendingAction } from "./types";
import { fetchHistoryApi, postAction } from "./utils/format";

export function App() {
  const { snapshot, userContext, streamStatus } = useDashboardStream();
  const [timeRange, setTimeRange] = useState<TimeRange>("live");
  const [historySeries, setHistorySeries] = useState<HistorySeries[] | null>(null);
  const [kiosk, setKiosk] = useState<boolean>(
    () => new URLSearchParams(window.location.search).get("kiosk") === "1"
  );
  const [drawerTarget, setDrawerTarget] = useState<DrawerTarget | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const isAdmin = userContext.role === "admin";

  const showToast = (ok: boolean, text: string) => {
    setToast({ ok, text });
    setTimeout(() => {
      setToast((cur) => (cur?.text === text ? null : cur));
    }, 4500);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (pendingAction) setPendingAction(null);
        else if (drawerTarget) setDrawerTarget(null);
        else if (kiosk) toggleKiosk(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pendingAction, drawerTarget, kiosk]);

  const toggleKiosk = (next?: boolean) => {
    const val = next ?? !kiosk;
    setKiosk(val);
    const url = new URL(window.location.href);
    if (val) url.searchParams.set("kiosk", "1");
    else url.searchParams.delete("kiosk");
    window.history.replaceState({}, "", url.toString());
  };

  const handleRangeChange = async (range: TimeRange) => {
    setTimeRange(range);
    if (range === "live") {
      setHistorySeries(null);
      return;
    }
    try {
      const res = await fetchHistoryApi(range);
      setHistorySeries(res.series);
    } catch (err) {
      showToast(
        false,
        `History unavailable: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleForceRefresh = async () => {
    setRefreshing(true);
    try {
      const res = await postAction("/api/actions/refresh");
      showToast(true, res.message);
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  const handleConfirmAction = async (action: PendingAction) => {
    setActionBusy(true);
    try {
      const res = await postAction(action.endpoint, action.payload);
      showToast(true, res.message);
    } finally {
      setActionBusy(false);
    }
  };

  const handleQuickAction = (hint: ActionHint) => {
    setPendingAction(actionHintToPending(hint));
  };

  const handleSnooze = async (issueId: string, minutes: number) => {
    try {
      const res = await postAction("/api/actions/issue/snooze", {
        issueId,
        minutes,
      });
      showToast(true, res.message);
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : String(err));
    }
  };

  const handleUnsnooze = async (issueId: string) => {
    try {
      const res = await postAction("/api/actions/issue/unsnooze", { issueId });
      showToast(true, res.message);
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : String(err));
    }
  };

  const handleIgnoreHa = async (pattern: string) => {
    try {
      const res = await postAction("/api/actions/ha/ignore", { pattern });
      showToast(true, res.message);
    } catch (err) {
      showToast(false, err instanceof Error ? err.message : String(err));
    }
  };

  const handleInspectIssue = (issue: Issue) => {
    if (issue.id === "ha:unavailable-entities") {
      setDrawerTarget({ kind: "ha" });
      return;
    }
    setDrawerTarget({ kind: "issue", issue });
  };

  const handleInspectEvent = (event: LiveEventItem) => {
    if (event.logQuery?.type === "ha") {
      setDrawerTarget({ kind: "ha" });
      return;
    }
    setDrawerTarget({ kind: "logs", event });
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <CommandHeader
        snapshot={snapshot}
        userContext={userContext}
        streamStatus={streamStatus}
        timeRange={timeRange}
        kiosk={kiosk}
        refreshing={refreshing}
        onChangeRange={handleRangeChange}
        onToggleKiosk={() => toggleKiosk()}
        onForceRefresh={handleForceRefresh}
        onOpenAudit={() => setDrawerTarget({ kind: "audit" })}
        onOpenHistory={() => setDrawerTarget({ kind: "history" })}
      />

      {!snapshot ? (
        <main className="mx-auto flex max-w-[1800px] items-center justify-center p-16">
          <div className="rounded-xl border border-slate-800 bg-slate-900 px-6 py-4 font-mono text-sm text-slate-300">
            Connecting to Cluster Pulse stream...
          </div>
        </main>
      ) : (
        <main className="mx-auto max-w-[1800px] space-y-4 p-4">
          <TriageStrip
            issues={snapshot.issues}
            snoozedIssues={snapshot.snoozedIssues}
            isAdmin={isAdmin}
            kiosk={kiosk}
            onInspect={handleInspectIssue}
            onQuickAction={handleQuickAction}
            onSnooze={handleSnooze}
            onUnsnooze={handleUnsnooze}
            onIgnoreHa={handleIgnoreHa}
          />

          <NodesStrip
            nodes={snapshot.nodes}
            issues={snapshot.issues}
            historySeries={historySeries}
            onSelectNode={(nodeName) => setDrawerTarget({ kind: "node", nodeName })}
          />

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <K8sCard
              snapshot={snapshot}
              isAdmin={isAdmin}
              onSelectPod={(namespace, podName) =>
                setDrawerTarget({ kind: "pod", namespace, podName })
              }
              onTriggerAction={setPendingAction}
            />

            <HomeAssistantCard
              snapshot={snapshot}
              isAdmin={isAdmin}
              onOpenHaDrawer={() => setDrawerTarget({ kind: "ha" })}
              onTriggerAction={setPendingAction}
            />

            <StorageCard
              snapshot={snapshot}
              onSelectVolume={(volumeName) =>
                setDrawerTarget({ kind: "longhorn", volumeName })
              }
            />

            <div className="flex flex-col gap-4">
              <NetworkCard snapshot={snapshot} />
              <LiveEventStream
                snapshot={snapshot}
                onInspectEvent={handleInspectEvent}
              />
            </div>
          </div>
        </main>
      )}

      {snapshot && (
        <Drawer
          target={drawerTarget}
          snapshot={snapshot}
          isAdmin={isAdmin}
          onClose={() => setDrawerTarget(null)}
          onSelectTarget={setDrawerTarget}
          onTriggerAction={setPendingAction}
        />
      )}

      <ConfirmActionModal
        action={pendingAction}
        busy={actionBusy}
        onClose={() => setPendingAction(null)}
        onConfirm={handleConfirmAction}
      />

      {toast && (
        <div
          className={`fixed bottom-4 right-4 z-50 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-xl ${
            toast.ok
              ? "border-emerald-500/40 bg-emerald-950/90 text-emerald-200"
              : "border-rose-500/40 bg-rose-950/90 text-rose-200"
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
export default App;
