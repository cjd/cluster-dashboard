import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import type {
  DashboardSnapshot,
  HistoryResponse,
  IssueLogFilter,
  LogsResponse,
} from "@cluster-dashboard/shared";
import { loadConfig, watchConfigFile, type AppConfig } from "./config.js";
import { DashboardDatabase } from "./db/database.js";
import { resolveUserContext } from "./auth.js";
import { DashboardStore } from "./store.js";
import { KubernetesCollector } from "./collectors/k8s.js";
import { InfluxCollector } from "./collectors/influx.js";
import { LokiCollector } from "./collectors/loki.js";
import { HomeAssistantCollector } from "./collectors/homeassistant.js";
import { HaEcosystemCollector } from "./collectors/ha-ecosystem.js";
import { StorageCollector } from "./collectors/storage.js";
import { SecurityCollector } from "./collectors/security.js";
import { ProbesCollector } from "./collectors/probes.js";
import { MockClusterSimulator } from "./mock/mockData.js";
import { registerActionRoutes } from "./actions/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface CreatedApp {
  app: FastifyInstance;
  store: DashboardStore;
  db: DashboardDatabase;
  mockSim: MockClusterSimulator | null;
  stop: () => Promise<void>;
}

export async function createApp(opts?: {
  config?: AppConfig;
  dbPath?: string;
  disableCollectors?: boolean;
}): Promise<CreatedApp> {
  let config = opts?.config ?? loadConfig();
  const getConfig = () => config;
  const db = new DashboardDatabase(opts?.dbPath ?? config.dataDir);
  const store = new DashboardStore(db, getConfig);

  let mockSim: MockClusterSimulator | null = null;
  let k8sCollector: KubernetesCollector | null = null;
  let influxCollector: InfluxCollector | null = null;
  let lokiCollector: LokiCollector | null = null;
  let haCollector: HomeAssistantCollector | null = null;
  let ecoCollector: HaEcosystemCollector | null = null;
  let storageCollector: StorageCollector | null = null;
  let securityCollector: SecurityCollector | null = null;
  let probesCollector: ProbesCollector | null = null;
  let unwatchConfig = () => {};

  if (!opts?.disableCollectors) {
    unwatchConfig = watchConfigFile(config.configPath, (next) => {
      config = next;
      store.recomputeNow();
    });

    if (config.mockMode) {
      mockSim = new MockClusterSimulator(store);
      mockSim.start();
    } else {
      k8sCollector = new KubernetesCollector(store, getConfig);
      influxCollector = new InfluxCollector(store, getConfig);
      lokiCollector = new LokiCollector(store, getConfig);
      haCollector = new HomeAssistantCollector(store, getConfig);
      ecoCollector = new HaEcosystemCollector(store, getConfig);
      storageCollector = new StorageCollector(store, getConfig);
      securityCollector = new SecurityCollector(store, getConfig);
      probesCollector = new ProbesCollector(store, getConfig);

      k8sCollector.start();
      influxCollector.start();
      lokiCollector.start();
      haCollector.start();
      ecoCollector.start();
      storageCollector.start();
      securityCollector.start();
      probesCollector.start();
    }
  }

  const refreshAll = async () => {
    if (mockSim) {
      mockSim.tick();
      return;
    }
    await Promise.all([
      k8sCollector?.syncAll(),
      influxCollector?.poll(),
      lokiCollector?.poll(),
      haCollector?.refreshNow(),
      ecoCollector?.poll(),
      storageCollector?.poll(),
      securityCollector?.poll(),
      probesCollector?.poll(),
    ]);
  };

  const app = Fastify({ logger: false });
  const startedAt = Date.now();

  app.get("/healthz", async () => {
    const snap = store.getSnapshot();
    return {
      status: "ok",
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      mockMode: config.mockMode,
      overallStatus: snap.overallStatus,
      collectors: snap.collectors,
    };
  });

  app.get("/api/me", async (req) => {
    return resolveUserContext(req.headers, getConfig());
  });

  app.get("/api/snapshot", async () => {
    return store.getSnapshot();
  });

  app.get("/api/stream", async (req, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    const writeEvent = (event: string, data: DashboardSnapshot) => {
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    writeEvent("snapshot", store.getSnapshot());

    const onUpdate = (snap: DashboardSnapshot) => {
      writeEvent("update", snap);
    };
    store.on("update", onUpdate);

    const heartbeat = setInterval(() => {
      reply.raw.write(": keepalive\n\n");
    }, 20_000);

    req.raw.on("close", () => {
      clearInterval(heartbeat);
      store.off("update", onUpdate);
    });

    return reply;
  });

  app.get("/api/metrics/history", async (req, reply) => {
    const q = (req.query || {}) as { range?: string };
    const range: HistoryResponse["range"] =
      q.range === "6h" || q.range === "24h" ? q.range : "1h";

    if (mockSim) {
      const snap = store.getSnapshot();
      const response: HistoryResponse = {
        range,
        series: snap.nodes.map((n) => ({
          node: n.name,
          cpu: n.history.map((p) => ({ ts: p.ts, value: p.cpuPct })),
          mem: n.history.map((p) => ({ ts: p.ts, value: p.memPct })),
          temp: n.history
            .filter((p) => p.tempC !== null)
            .map((p) => ({ ts: p.ts, value: p.tempC as number })),
        })),
        traefikRps: [],
      };
      return response;
    }

    if (!influxCollector) {
      reply.code(503);
      return { error: "InfluxDB collector unavailable" };
    }
    try {
      return await influxCollector.queryHistory(range);
    } catch (err) {
      reply.code(502);
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });

  app.get("/api/logs", async (req, reply) => {
    const q = (req.query || {}) as {
      type?: string;
      namespace?: string;
      pod?: string;
      container?: string;
      host?: string;
      unit?: string;
      filter?: string;
      minutes?: string;
      limit?: string;
    };

    const validFilters = new Set<IssueLogFilter>([
      "errors",
      "backup",
      "mariadb-backup",
      "ddns",
    ]);
    const filter =
      q.filter && validFilters.has(q.filter as IssueLogFilter)
        ? (q.filter as IssueLogFilter)
        : undefined;
    const parsedMinutes = q.minutes ? Number(q.minutes) : undefined;
    const minutes =
      parsedMinutes !== undefined && Number.isFinite(parsedMinutes)
        ? parsedMinutes
        : undefined;

    const type: LogsResponse["type"] =
      q.type === "systemd" || q.type === "ha" ? q.type : "pod";
    const target =
      type === "ha"
        ? "homeassistant"
        : type === "systemd"
          ? `${q.host || "node"}/${q.unit || "journal"}`
          : `${q.namespace || "default"}/${q.pod || "pod"}`;

    if (type === "ha") {
      const logs = store.getSnapshot().homeAssistant.systemLogs;
      return {
        type: "ha",
        target,
        lines: logs.map((l) => ({
          ts: l.timestamp,
          level: l.level.toLowerCase(),
          line: `[${l.name}] (${l.count}x) ${l.message}`,
        })),
      } satisfies LogsResponse;
    }

    if (mockSim) {
      return {
        type,
        target,
        lines: mockSim.getMockLogs(target),
      } satisfies LogsResponse;
    }

    if (!lokiCollector) {
      reply.code(503);
      return { error: "Loki collector unavailable" };
    }

    try {
      const lines = await lokiCollector.fetchLogs({
        type,
        namespace: q.namespace,
        pod: q.pod,
        container: q.container,
        host: q.host,
        unit: q.unit,
        filter,
        minutes,
        limit: q.limit ? Number(q.limit) : 100,
      });
      return { type, target, lines } satisfies LogsResponse;
    } catch (err) {
      reply.code(502);
      return { error: err instanceof Error ? err.message : String(err) };
    }
  });

  app.get("/api/audit", async (req) => {
    const q = (req.query || {}) as { limit?: string };
    return { entries: db.getAuditLogs(q.limit ? Number(q.limit) : 100) };
  });

  app.get("/api/history", async (req) => {
    const q = (req.query || {}) as { limit?: string };
    return {
      issues: db.getIssueHistory(q.limit ? Number(q.limit) : 100),
      ignores: db.getHaIgnores(),
    };
  });

  registerActionRoutes(app, {
    getConfig,
    db,
    store,
    k8sCollector,
    haCollector,
    mockSim,
    refreshAll,
  });

  // Serve built Vite SPA if present
  const publicDir = path.resolve(__dirname, "../public");
  if (fs.existsSync(publicDir)) {
    await app.register(fastifyStatic, {
      root: publicDir,
      prefix: "/",
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.url === "/healthz") {
        reply.code(404).send({ error: "Not found" });
        return;
      }
      return reply.sendFile("index.html");
    });
  }

  const stop = async () => {
    unwatchConfig();
    mockSim?.stop();
    k8sCollector?.stop();
    influxCollector?.stop();
    lokiCollector?.stop();
    haCollector?.stop();
    ecoCollector?.stop();
    storageCollector?.stop();
    securityCollector?.stop();
    probesCollector?.stop();
    await app.close();
    db.close();
  };

  return { app, store, db, mockSim, stop };
}

async function main() {
  const created = await createApp();
  const cfg = loadConfig();
  await created.app.listen({ port: cfg.port, host: "0.0.0.0" });
  console.log(
    `cluster-dashboard listening on :${cfg.port} (mockMode=${cfg.mockMode})`
  );

  const shutdown = async () => {
    await created.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((err) => {
    console.error("Fatal startup error:", err);
    process.exit(1);
  });
}
