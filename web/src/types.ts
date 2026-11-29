import type {
  ActionHint,
  Issue,
  LiveEventItem,
  LonghornVolumeSummary,
  NodeSummary,
  PodSummary,
} from "@cluster-dashboard/shared";

export interface PendingAction {
  title: string;
  description: string;
  targetLabel: string;
  endpoint: string;
  payload: Record<string, unknown>;
  dangerous?: boolean;
  confirmPhrase?: string;
}

export type DrawerTarget =
  | { kind: "node"; nodeName: string }
  | { kind: "pod"; namespace: string; podName: string }
  | { kind: "longhorn"; volumeName: string }
  | { kind: "ha" }
  | { kind: "issue"; issue: Issue }
  | { kind: "logs"; event: LiveEventItem }
  | { kind: "audit" }
  | { kind: "history" };

export function actionHintToPending(hint: ActionHint): PendingAction {
  switch (hint.type) {
    case "k8s.pod.delete":
      return {
        title: "Restart Pod",
        description: `Delete pod ${hint.target.namespace}/${hint.target.pod} so its controller recreates it cleanly.`,
        targetLabel: `${hint.target.namespace}/${hint.target.pod}`,
        endpoint: "/api/actions/k8s/pod/delete",
        payload: { namespace: hint.target.namespace, pod: hint.target.pod },
      };
    case "k8s.workload.restart":
      return {
        title: "Rollout Restart Workload",
        description: `Perform a rolling restart on ${hint.target.kind} ${hint.target.namespace}/${hint.target.name}.`,
        targetLabel: `${hint.target.kind} ${hint.target.namespace}/${hint.target.name}`,
        endpoint: "/api/actions/k8s/workload/restart",
        payload: {
          kind: hint.target.kind,
          namespace: hint.target.namespace,
          name: hint.target.name,
        },
      };
    case "k8s.cronjob.trigger":
      return {
        title: "Trigger CronJob Now",
        description: `Create a one-off Job from CronJob ${hint.target.namespace}/${hint.target.name}.`,
        targetLabel: `${hint.target.namespace}/${hint.target.name}`,
        endpoint: "/api/actions/k8s/cronjob/trigger",
        payload: { namespace: hint.target.namespace, name: hint.target.name },
      };
    case "k8s.node.cordon":
      return {
        title: "Cordon Node",
        description: `Mark node ${hint.target.node} unschedulable so new pods are not placed on it.`,
        targetLabel: hint.target.node,
        endpoint: "/api/actions/k8s/node/cordon",
        payload: { node: hint.target.node, unschedulable: true },
        dangerous: true,
        confirmPhrase: hint.target.node,
      };
    case "k8s.node.uncordon":
      return {
        title: "Uncordon Node",
        description: `Mark node ${hint.target.node} schedulable again.`,
        targetLabel: hint.target.node,
        endpoint: "/api/actions/k8s/node/cordon",
        payload: { node: hint.target.node, unschedulable: false },
      };
    case "argocd.app.sync":
      return {
        title: "Sync ArgoCD Application",
        description: `Trigger reconciliation and sync for ArgoCD app ${hint.target.name}.`,
        targetLabel: hint.target.name,
        endpoint: "/api/actions/argocd/sync",
        payload: {
          name: hint.target.name,
          namespace: hint.target.namespace || "argocd",
        },
      };
    case "argocd.app.refresh":
      return {
        title: "Refresh ArgoCD Application",
        description: `Force ArgoCD to re-read manifests from Forgejo for ${hint.target.name}.`,
        targetLabel: hint.target.name,
        endpoint: "/api/actions/argocd/refresh",
        payload: {
          name: hint.target.name,
          namespace: hint.target.namespace || "argocd",
        },
      };
    case "longhorn.volume.salvage":
      return {
        title: "Salvage Longhorn Volume",
        description: `Attempt Longhorn salvage across replicas for faulted volume ${hint.target.volume}.`,
        targetLabel: hint.target.volume,
        endpoint: "/api/actions/longhorn/volume",
        payload: { volume: hint.target.volume, operation: "salvage" },
        dangerous: true,
        confirmPhrase: "SALVAGE",
      };
    case "longhorn.volume.rebuild":
      return {
        title: "Rebuild Degraded Longhorn Replicas",
        description: `Remove failed replicas on ${hint.target.volume} so Longhorn schedules clean rebuilds.`,
        targetLabel: hint.target.volume,
        endpoint: "/api/actions/longhorn/volume",
        payload: { volume: hint.target.volume, operation: "rebuild" },
      };
    case "ha.integration.reload":
      return {
        title: "Reload Home Assistant Integration",
        description: `Reload config entry "${hint.target.title || hint.target.entryId}".`,
        targetLabel: hint.target.title || hint.target.entryId,
        endpoint: "/api/actions/ha/integration/reload",
        payload: {
          entryId: hint.target.entryId,
          title: hint.target.title,
        },
      };
    case "ha.yaml.reload":
      return {
        title: "Reload Home Assistant YAML",
        description: `Reload Home Assistant ${hint.target.domain || "all"} YAML configuration.`,
        targetLabel: hint.target.domain || "all",
        endpoint: "/api/actions/ha/yaml/reload",
        payload: { domain: hint.target.domain || "all" },
      };
    case "ha.core.restart":
      return {
        title: "Restart Home Assistant Core",
        description: "Restart the Home Assistant Core service. Automations and UI will be briefly unavailable.",
        targetLabel: "homeassistant-0",
        endpoint: "/api/actions/ha/core/restart",
        payload: {},
        dangerous: true,
        confirmPhrase: "RESTART",
      };
    case "ha.entity.ignore":
      return {
        title: "Ignore Unavailable HA Entity Pattern",
        description: `Add ignore regex pattern "${hint.target.pattern}" so this entity stops raising unavailable warnings.`,
        targetLabel: hint.target.pattern,
        endpoint: "/api/actions/ha/ignore",
        payload: { pattern: hint.target.pattern, note: "Ignored from dashboard" },
      };
  }
}

export type { NodeSummary, PodSummary, LonghornVolumeSummary };
