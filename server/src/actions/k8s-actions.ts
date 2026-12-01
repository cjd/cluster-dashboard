import * as k8s from "@kubernetes/client-node";
import type { KubernetesCollector } from "../collectors/k8s.js";
import type { DashboardStore } from "../store.js";
import type { MockClusterSimulator } from "../mock/mockData.js";

const NAME_RE = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

export function assertValidK8sName(val: string, field: string): string {
  if (!val || val.length > 253 || !NAME_RE.test(val)) {
    throw new Error(`Invalid Kubernetes ${field}: "${val}"`);
  }
  return val;
}

export async function deletePodAction(
  k8sCollector: KubernetesCollector | null,
  mockSim: MockClusterSimulator | null,
  namespace: string,
  pod: string
): Promise<string> {
  assertValidK8sName(namespace, "namespace");
  assertValidK8sName(pod, "pod");

  if (mockSim) {
    return mockSim.deletePod(namespace, pod);
  }
  if (!k8sCollector) throw new Error("Kubernetes collector unavailable");

  await k8sCollector.coreApi.deleteNamespacedPod({ name: pod, namespace });
  void k8sCollector.syncAll();
  return `Deleted pod ${namespace}/${pod}`;
}

export async function rolloutRestartAction(
  k8sCollector: KubernetesCollector | null,
  mockSim: MockClusterSimulator | null,
  kind: "Deployment" | "StatefulSet" | "DaemonSet",
  namespace: string,
  name: string
): Promise<string> {
  assertValidK8sName(namespace, "namespace");
  assertValidK8sName(name, "workload name");

  if (mockSim) {
    return mockSim.restartWorkload(kind, namespace, name);
  }
  if (!k8sCollector) throw new Error("Kubernetes collector unavailable");

  const patchBody = {
    spec: {
      template: {
        metadata: {
          annotations: {
            "kubectl.kubernetes.io/restartedAt": new Date().toISOString(),
          },
        },
      },
    },
  };
  const opts = k8s.setHeaderOptions(
    "Content-Type",
    k8s.PatchStrategy.MergePatch
  );

  if (kind === "Deployment") {
    await k8sCollector.appsApi.patchNamespacedDeployment(
      { name, namespace, body: patchBody },
      opts
    );
  } else if (kind === "StatefulSet") {
    await k8sCollector.appsApi.patchNamespacedStatefulSet(
      { name, namespace, body: patchBody },
      opts
    );
  } else if (kind === "DaemonSet") {
    await k8sCollector.appsApi.patchNamespacedDaemonSet(
      { name, namespace, body: patchBody },
      opts
    );
  } else {
    throw new Error(`Unsupported workload kind: ${String(kind)}`);
  }

  void k8sCollector.syncAll();
  return `Triggered rollout restart on ${kind} ${namespace}/${name}`;
}

export async function triggerCronJobAction(
  k8sCollector: KubernetesCollector | null,
  mockSim: MockClusterSimulator | null,
  namespace: string,
  name: string
): Promise<string> {
  assertValidK8sName(namespace, "namespace");
  assertValidK8sName(name, "cronjob name");

  if (mockSim) {
    return mockSim.triggerCronJob(namespace, name);
  }
  if (!k8sCollector) throw new Error("Kubernetes collector unavailable");

  const cronJob = await k8sCollector.batchApi.readNamespacedCronJob({
    name,
    namespace,
  });
  const suffix = Date.now().toString(36).slice(-6);
  const baseName = name.slice(0, 48).replace(/[.-]+$/, "") || "job";
  const jobName = `${baseName}-manual-${suffix}`;

  const ownerRef: k8s.V1OwnerReference[] = cronJob.metadata?.uid
    ? [
        {
          apiVersion: "batch/v1",
          kind: "CronJob",
          name,
          uid: cronJob.metadata.uid,
          controller: true,
          blockOwnerDeletion: true,
        },
      ]
    : [];

  const templateMeta = cronJob.spec?.jobTemplate.metadata;
  const job: k8s.V1Job = {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: jobName,
      namespace,
      ...(templateMeta?.labels ? { labels: templateMeta.labels } : {}),
      annotations: {
        ...(templateMeta?.annotations || {}),
        "cronjob.kubernetes.io/instantiate": "manual",
      },
      ...(ownerRef.length > 0 ? { ownerReferences: ownerRef } : {}),
    },
    spec: cronJob.spec?.jobTemplate.spec,
  };

  await k8sCollector.batchApi.createNamespacedJob({ namespace, body: job });
  void k8sCollector.syncAll();
  return `Created manual Job ${namespace}/${jobName} from CronJob ${name}`;
}

export async function setNodeCordonAction(
  k8sCollector: KubernetesCollector | null,
  mockSim: MockClusterSimulator | null,
  store: DashboardStore,
  nodeName: string,
  unschedulable: boolean
): Promise<string> {
  assertValidK8sName(nodeName, "node name");

  const snap = store.getSnapshot();
  const targetNode = snap.nodes.find((n) => n.name === nodeName);
  if (!targetNode) {
    throw new Error(`Node ${nodeName} not found`);
  }

  if (unschedulable) {
    const isCp = targetNode.roles.some(
      (r) => r === "control-plane" || r === "master"
    );
    if (isCp) {
      const otherSchedulableCp = snap.nodes.filter(
        (n) =>
          n.name !== nodeName &&
          n.ready &&
          !n.unschedulable &&
          n.roles.some((r) => r === "control-plane" || r === "master")
      );
      if (otherSchedulableCp.length === 0) {
        throw new Error(
          `Refusing to cordon ${nodeName}: it is the last ready schedulable control-plane node`
        );
      }
    }
  }

  if (mockSim) {
    return mockSim.setNodeCordon(nodeName, unschedulable);
  }
  if (!k8sCollector) throw new Error("Kubernetes collector unavailable");

  const opts = k8s.setHeaderOptions(
    "Content-Type",
    k8s.PatchStrategy.MergePatch
  );
  await k8sCollector.coreApi.patchNode(
    { name: nodeName, body: { spec: { unschedulable } } },
    opts
  );
  void k8sCollector.syncAll();
  return `${unschedulable ? "Cordoned" : "Uncordoned"} node ${nodeName}`;
}
