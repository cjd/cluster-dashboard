import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ActionResult } from "@cluster-dashboard/shared";
import { createRequireAdmin, resolveUserContext } from "../auth.js";
import type { AppConfig } from "../config.js";
import type { DashboardDatabase } from "../db/database.js";
import type { DashboardStore } from "../store.js";
import type { KubernetesCollector } from "../collectors/k8s.js";
import type { HomeAssistantCollector } from "../collectors/homeassistant.js";
import type { MockClusterSimulator } from "../mock/mockData.js";
import {
  deletePodAction,
  rolloutRestartAction,
  setNodeCordonAction,
  triggerCronJobAction,
} from "./k8s-actions.js";
import { argoRefreshAction, argoSyncAction } from "./argocd.js";
import { longhornVolumeAction } from "./longhorn.js";
import {
  haReloadIntegrationAction,
  haReloadYamlAction,
  haRestartCoreAction,
} from "./ha-actions.js";
import { validateIgnorePattern } from "../engine/rules.js";

export interface ActionDependencies {
  getConfig: () => AppConfig;
  db: DashboardDatabase;
  store: DashboardStore;
  k8sCollector: KubernetesCollector | null;
  haCollector: HomeAssistantCollector | null;
  mockSim: MockClusterSimulator | null;
  refreshAll: () => Promise<void>;
}

export function registerActionRoutes(
  app: FastifyInstance,
  deps: ActionDependencies
): void {
  const requireAdmin = createRequireAdmin(deps.getConfig);

  async function executeAudited(
    req: FastifyRequest,
    action: string,
    target: string,
    fn: () => Promise<string>
  ): Promise<ActionResult> {
    const user = resolveUserContext(req.headers, deps.getConfig()).user;
    try {
      const message = await fn();
      const auditId = deps.db.insertAuditLog({
        user,
        action,
        target,
        status: "success",
        details: message,
      });
      return { ok: true, action, target, message, auditId };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      deps.db.insertAuditLog({
        user,
        action,
        target,
        status: "failed",
        details: message,
      });
      throw Object.assign(new Error(message), { statusCode: 400 });
    }
  }

  app.post(
    "/api/actions/k8s/pod/delete",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as { namespace?: string; pod?: string };
      const ns = body.namespace || "";
      const pod = body.pod || "";
      return executeAudited(req, "k8s.pod.delete", `${ns}/${pod}`, () =>
        deletePodAction(deps.k8sCollector, deps.mockSim, ns, pod)
      );
    }
  );

  app.post(
    "/api/actions/k8s/workload/restart",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as {
        kind?: "Deployment" | "StatefulSet" | "DaemonSet";
        namespace?: string;
        name?: string;
      };
      const kind = body.kind || "Deployment";
      const ns = body.namespace || "";
      const name = body.name || "";
      return executeAudited(
        req,
        "k8s.workload.restart",
        `${kind}/${ns}/${name}`,
        () => rolloutRestartAction(deps.k8sCollector, deps.mockSim, kind, ns, name)
      );
    }
  );

  app.post(
    "/api/actions/k8s/cronjob/trigger",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as { namespace?: string; name?: string };
      const ns = body.namespace || "";
      const name = body.name || "";
      return executeAudited(req, "k8s.cronjob.trigger", `${ns}/${name}`, () =>
        triggerCronJobAction(deps.k8sCollector, deps.mockSim, ns, name)
      );
    }
  );

  app.post(
    "/api/actions/k8s/node/cordon",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as { node?: string; unschedulable?: boolean };
      const node = body.node || "";
      const unschedulable = Boolean(body.unschedulable);
      return executeAudited(
        req,
        unschedulable ? "k8s.node.cordon" : "k8s.node.uncordon",
        node,
        () =>
          setNodeCordonAction(
            deps.k8sCollector,
            deps.mockSim,
            deps.store,
            node,
            unschedulable
          )
      );
    }
  );

  app.post(
    "/api/actions/argocd/refresh",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as { name?: string; namespace?: string };
      const name = body.name || "k8s-services";
      const ns = body.namespace || "argocd";
      return executeAudited(req, "argocd.app.refresh", `${ns}/${name}`, () =>
        argoRefreshAction(deps.k8sCollector, deps.mockSim, name, ns)
      );
    }
  );

  app.post(
    "/api/actions/argocd/sync",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as { name?: string; namespace?: string };
      const name = body.name || "k8s-services";
      const ns = body.namespace || "argocd";
      return executeAudited(req, "argocd.app.sync", `${ns}/${name}`, () =>
        argoSyncAction(deps.k8sCollector, deps.mockSim, deps.getConfig(), name, ns)
      );
    }
  );

  app.post(
    "/api/actions/longhorn/volume",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as {
        volume?: string;
        operation?: "salvage" | "rebuild";
      };
      const volume = body.volume || "";
      const operation = body.operation === "salvage" ? "salvage" : "rebuild";
      return executeAudited(
        req,
        `longhorn.volume.${operation}`,
        volume,
        () =>
          longhornVolumeAction(
            deps.k8sCollector,
            deps.mockSim,
            deps.getConfig(),
            volume,
            operation
          )
      );
    }
  );

  app.post(
    "/api/actions/ha/integration/reload",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as { entryId?: string; title?: string };
      const entryId = body.entryId || "";
      const label = body.title ? `${body.title} (${entryId})` : entryId;
      return executeAudited(req, "ha.integration.reload", label, () =>
        haReloadIntegrationAction(
          deps.haCollector,
          deps.mockSim,
          deps.getConfig(),
          entryId
        )
      );
    }
  );

  app.post(
    "/api/actions/ha/yaml/reload",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as {
        domain?: string;
      };
      const domain = body.domain || "all";
      return executeAudited(req, "ha.yaml.reload", domain, () =>
        haReloadYamlAction(deps.haCollector, deps.mockSim, deps.getConfig(), domain)
      );
    }
  );

  app.post(
    "/api/actions/ha/core/restart",
    { preHandler: requireAdmin },
    async (req) => {
      return executeAudited(req, "ha.core.restart", "homeassistant", () =>
        haRestartCoreAction(deps.mockSim, deps.getConfig())
      );
    }
  );

  app.post(
    "/api/actions/issue/snooze",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as {
        issueId?: string;
        minutes?: number;
        reason?: string;
      };
      const issueId = (body.issueId || "").trim();
      const minutes = Math.max(1, Math.min(10080, Number(body.minutes || 60)));
      if (!issueId) {
        throw Object.assign(new Error("issueId is required"), { statusCode: 400 });
      }
      const user = resolveUserContext(req.headers, deps.getConfig()).user;
      const until = new Date(Date.now() + minutes * 60_000).toISOString();
      return executeAudited(req, "issue.snooze", issueId, async () => {
        deps.db.upsertSnooze(issueId, until, user, body.reason || null);
        deps.store.recomputeNow();
        return `Snoozed ${issueId} for ${minutes}m`;
      });
    }
  );

  app.post(
    "/api/actions/issue/unsnooze",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as { issueId?: string };
      const issueId = (body.issueId || "").trim();
      if (!issueId) {
        throw Object.assign(new Error("issueId is required"), { statusCode: 400 });
      }
      return executeAudited(req, "issue.unsnooze", issueId, async () => {
        deps.db.deleteSnooze(issueId);
        deps.store.recomputeNow();
        return `Unsnoozed ${issueId}`;
      });
    }
  );

  app.post(
    "/api/actions/issue/ack",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as { issueId?: string; ack?: boolean };
      const issueId = (body.issueId || "").trim();
      if (!issueId) {
        throw Object.assign(new Error("issueId is required"), { statusCode: 400 });
      }
      const user = resolveUserContext(req.headers, deps.getConfig()).user;
      const ack = body.ack !== false;
      return executeAudited(req, "issue.ack", issueId, async () => {
        if (ack) deps.db.setAcknowledgement(issueId, user);
        else deps.db.deleteAcknowledgement(issueId);
        deps.store.recomputeNow();
        return `${ack ? "Acknowledged" : "Unacknowledged"} ${issueId}`;
      });
    }
  );

  app.post(
    "/api/actions/ha/ignore",
    { preHandler: requireAdmin },
    async (req) => {
      const body = (req.body || {}) as {
        pattern?: string;
        remove?: boolean;
        note?: string;
      };
      const pattern = (body.pattern || "").trim();
      if (!pattern) {
        throw Object.assign(new Error("pattern is required"), { statusCode: 400 });
      }
      if (!body.remove) {
        const validation = validateIgnorePattern(pattern);
        if (!validation.ok) {
          throw Object.assign(new Error(validation.error), { statusCode: 400 });
        }
      }
      const user = resolveUserContext(req.headers, deps.getConfig()).user;
      return executeAudited(
        req,
        body.remove ? "ha.entity.unignore" : "ha.entity.ignore",
        pattern,
        async () => {
          if (body.remove) {
            deps.db.removeHaIgnore(pattern);
          } else {
            deps.db.addHaIgnore(pattern, user, body.note || null);
          }
          deps.store.recomputeNow();
          return `${body.remove ? "Removed ignore pattern" : "Ignored HA entity pattern"}: ${pattern}`;
        }
      );
    }
  );

  app.post(
    "/api/actions/refresh",
    { preHandler: requireAdmin },
    async (req) => {
      return executeAudited(req, "collectors.refresh", "all", async () => {
        await deps.refreshAll();
        return "Refreshed all cluster collectors";
      });
    }
  );
}
