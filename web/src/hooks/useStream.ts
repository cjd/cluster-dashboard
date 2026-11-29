import { useEffect, useState } from "react";
import type { DashboardSnapshot, UserContext } from "@cluster-dashboard/shared";

export type StreamStatus = "connecting" | "live" | "disconnected";

export function useDashboardStream() {
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [userContext, setUserContext] = useState<UserContext>({
    user: "loading",
    role: "viewer",
  });
  const [streamStatus, setStreamStatus] = useState<StreamStatus>("connecting");

  useEffect(() => {
    let active = true;
    fetch("/api/me")
      .then((r) => r.json())
      .then((ctx: UserContext) => {
        if (active) setUserContext(ctx);
      })
      .catch(() => null);

    fetch("/api/snapshot")
      .then((r) => r.json())
      .then((snap: DashboardSnapshot) => {
        if (active) setSnapshot((prev) => prev ?? snap);
      })
      .catch(() => null);

    const es = new EventSource("/api/stream");
    es.onopen = () => {
      if (active) setStreamStatus("live");
    };
    es.onerror = () => {
      if (active) {
        setStreamStatus(
          es.readyState === EventSource.CONNECTING ? "connecting" : "disconnected"
        );
      }
    };
    const onSnap = (ev: MessageEvent) => {
      if (!active) return;
      try {
        const data = JSON.parse(ev.data) as DashboardSnapshot;
        setSnapshot(data);
        setStreamStatus("live");
      } catch {
        // ignore malformed frame
      }
    };

    es.addEventListener("snapshot", onSnap);
    es.addEventListener("update", onSnap);

    return () => {
      active = false;
      es.close();
    };
  }, []);

  return { snapshot, userContext, streamStatus };
}
