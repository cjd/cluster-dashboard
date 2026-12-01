import type { KubernetesCollector } from "../collectors/k8s.js";
import type { AppConfig } from "../config.js";
import type { MockClusterSimulator } from "../mock/mockData.js";
import { assertValidK8sName } from "./k8s-actions.js";

export async function longhornVolumeAction(
  k8sCollector: KubernetesCollector | null,
  mockSim: MockClusterSimulator | null,
  config: AppConfig,
  volumeName: string,
  operation: "salvage" | "rebuild"
): Promise<string> {
  assertValidK8sName(volumeName, "volume name");

  if (mockSim) {
    return mockSim.longhornAction(volumeName, operation);
  }

  const base = config.longhorn.apiUrl;
  const volUrl = `${base}/v1/volumes/${encodeURIComponent(volumeName)}`;

  if (operation === "salvage") {
    const volRes = await fetch(volUrl, { signal: AbortSignal.timeout(4000) });
    if (!volRes.ok) throw new Error(`Longhorn GET volume HTTP ${volRes.status}`);
    const volJson = (await volRes.json()) as {
      replicas?: Array<{ name: string }>;
    };
    const replicaNames = (volJson.replicas || []).map((r) => r.name).filter(Boolean);
    if (replicaNames.length === 0) {
      throw new Error(`No replicas found to salvage for ${volumeName}`);
    }
    const salvageRes = await fetch(`${volUrl}?action=salvage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ names: replicaNames }),
      signal: AbortSignal.timeout(6000),
    });
    if (!salvageRes.ok) {
      const txt = await salvageRes.text().catch(() => "");
      throw new Error(`Longhorn salvage HTTP ${salvageRes.status}: ${txt.slice(0, 120)}`);
    }
    void k8sCollector?.syncAll();
    return `Salvaged Longhorn volume ${volumeName} (${replicaNames.length} replicas)`;
  }

  // Trigger replica rebuild by deleting failed replica via Longhorn API so engine schedules fresh replica
  const volRes = await fetch(volUrl, { signal: AbortSignal.timeout(4000) });
  if (!volRes.ok) throw new Error(`Longhorn GET volume HTTP ${volRes.status}`);
  const volJson = (await volRes.json()) as {
    state?: string;
    replicas?: Array<{ name: string; failedAt?: string; running?: boolean }>;
  };
  if (volJson.state !== "attached") {
    throw new Error(
      `Refusing to rebuild ${volumeName}: volume is ${volJson.state || "detached"}, not attached`
    );
  }
  const replicas = volJson.replicas || [];
  const healthy = replicas.filter((r) => Boolean(r.running) && !r.failedAt);
  if (healthy.length === 0) {
    throw new Error(
      `Refusing to remove replicas on ${volumeName}: no healthy running replica exists (use salvage instead)`
    );
  }
  const failed = replicas.filter((r) => Boolean(r.failedAt) || !r.running);
  if (failed.length === 0) {
    return `Volume ${volumeName} has no failed replicas requiring cleanup/rebuild`;
  }
  for (const rep of failed) {
    const repRes = await fetch(`${volUrl}?action=replicaRemove`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: rep.name }),
      signal: AbortSignal.timeout(5000),
    });
    if (!repRes.ok) {
      throw new Error(`Longhorn replicaRemove HTTP ${repRes.status}`);
    }
  }
  void k8sCollector?.syncAll();
  return `Removed ${failed.length} failed replica(s) on ${volumeName} to trigger rebuild`;
}
