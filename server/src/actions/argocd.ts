import * as k8s from "@kubernetes/client-node";
import type { KubernetesCollector } from "../collectors/k8s.js";
import type { AppConfig } from "../config.js";
import type { MockClusterSimulator } from "../mock/mockData.js";
import { assertValidK8sName } from "./k8s-actions.js";

export async function argoRefreshAction(
  k8sCollector: KubernetesCollector | null,
  mockSim: MockClusterSimulator | null,
  name: string,
  namespace = "argocd"
): Promise<string> {
  assertValidK8sName(name, "application name");
  assertValidK8sName(namespace, "namespace");

  if (mockSim) {
    return mockSim.syncArgo(name);
  }
  if (!k8sCollector) throw new Error("Kubernetes collector unavailable");

  const opts = k8s.setHeaderOptions(
    "Content-Type",
    k8s.PatchStrategy.MergePatch
  );
  await k8sCollector.customApi.patchNamespacedCustomObject(
    {
      group: "argoproj.io",
      version: "v1alpha1",
      namespace,
      plural: "applications",
      name,
      body: {
        metadata: {
          annotations: {
            "argocd.argoproj.io/refresh": "normal",
          },
        },
      },
    },
    opts
  );
  void k8sCollector.syncAll();
  return `Triggered ArgoCD refresh on ${namespace}/${name}`;
}

export async function argoSyncAction(
  k8sCollector: KubernetesCollector | null,
  mockSim: MockClusterSimulator | null,
  config: AppConfig,
  name: string,
  namespace = "argocd"
): Promise<string> {
  assertValidK8sName(name, "application name");
  assertValidK8sName(namespace, "namespace");

  if (mockSim) {
    return mockSim.syncArgo(name);
  }

  // Try ArgoCD REST API first (works when anonymous admin or ARGOCD_TOKEN is set),
  // falling back to CRD operation patch if needed.
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.argocd.token) {
    headers.Authorization = `Bearer ${config.argocd.token}`;
  }
  try {
    const res = await fetch(
      `${config.argocd.url}/api/v1/applications/${encodeURIComponent(name)}/sync`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ prune: false, dryRun: false }),
        signal: AbortSignal.timeout(5000),
      }
    );
    if (res.ok) {
      void k8sCollector?.syncAll();
      return `Triggered ArgoCD sync via API for ${name}`;
    }
  } catch {
    // Fallback to CRD operation patch
  }

  if (!k8sCollector) throw new Error("ArgoCD API unreachable and K8s client unavailable");

  const opts = k8s.setHeaderOptions(
    "Content-Type",
    k8s.PatchStrategy.MergePatch
  );
  await k8sCollector.customApi.patchNamespacedCustomObject(
    {
      group: "argoproj.io",
      version: "v1alpha1",
      namespace,
      plural: "applications",
      name,
      body: {
        operation: {
          initiatedBy: { username: "cluster-dashboard" },
          sync: { prune: false },
        },
      },
    },
    opts
  );
  void k8sCollector.syncAll();
  return `Triggered ArgoCD sync operation on ${namespace}/${name}`;
}
