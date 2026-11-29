import mqtt from "mqtt";
import mysql from "mysql2/promise";
import type { FrigateCameraStatus, HaEcosystemState } from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

export class HaEcosystemCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;
  private mqttClient: mqtt.MqttClient | null = null;

  private mqttState: HaEcosystemState["mqtt"] = {
    online: false,
    clientsConnected: null,
    messagesRatePerSec: null,
  };
  private z2mState: HaEcosystemState["zigbee2mqtt"] = {
    online: false,
    bridgeState: "unknown",
    devicesTotal: 0,
    devicesOffline: [],
  };

  constructor(store: DashboardStore, getConfig: () => AppConfig) {
    this.store = store;
    this.getConfig = getConfig;
    this.store.registerCollector("ha-ecosystem", "homeassistant");
  }

  start(): void {
    this.startMqtt();
    void this.poll();
    this.timer = setInterval(() => void this.poll(), 20_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.mqttClient?.end(true);
    this.mqttClient = null;
  }

  private startMqtt(): void {
    const { url, username, password } = this.getConfig().mqtt;
    try {
      const client = mqtt.connect(url, {
        reconnectPeriod: 10_000,
        connectTimeout: 4000,
        clientId: `cluster-dashboard-${Math.random().toString(16).slice(2, 8)}`,
        ...(username ? { username } : {}),
        ...(password ? { password } : {}),
      });
      this.mqttClient = client;

      client.on("connect", () => {
        this.mqttState = { ...this.mqttState, online: true };
        client.subscribe([
          "$SYS/broker/clients/connected",
          "$SYS/broker/load/messages/received/1min",
          "zigbee2mqtt/bridge/state",
          "zigbee2mqtt/bridge/devices",
        ]);
        this.store.setHaEcosystemState({
          mqtt: this.mqttState,
          zigbee2mqtt: this.z2mState,
        });
      });

      client.on("close", () => {
        this.mqttState = { ...this.mqttState, online: false };
        this.store.setHaEcosystemState({ mqtt: this.mqttState });
      });

      client.on("error", () => {
        this.mqttState = { ...this.mqttState, online: false };
      });

      client.on("message", (topic, payload) => {
        const txt = payload.toString();
        if (topic === "$SYS/broker/clients/connected") {
          const n = Number(txt);
          if (Number.isFinite(n)) this.mqttState.clientsConnected = n;
        } else if (topic === "$SYS/broker/load/messages/received/1min") {
          const perMin = Number(txt);
          if (Number.isFinite(perMin)) {
            this.mqttState.messagesRatePerSec = Number((perMin / 60).toFixed(1));
          }
        } else if (topic === "zigbee2mqtt/bridge/state") {
          let stateStr = txt;
          try {
            const parsed = JSON.parse(txt);
            stateStr = parsed?.state || txt;
          } catch {
            // plain string
          }
          this.z2mState = {
            ...this.z2mState,
            online: stateStr === "online",
            bridgeState: stateStr,
          };
        } else if (topic === "zigbee2mqtt/bridge/devices") {
          try {
            const devs = JSON.parse(txt);
            if (Array.isArray(devs)) {
              const filtered = devs.filter((d) => d.type !== "Coordinator");
              this.z2mState = {
                ...this.z2mState,
                online: this.z2mState.bridgeState !== "offline",
                devicesTotal: filtered.length,
              };
            }
          } catch {
            // ignore malformed JSON
          }
        }
        this.store.setHaEcosystemState({
          mqtt: { ...this.mqttState },
          zigbee2mqtt: { ...this.z2mState },
        });
      });
    } catch {
      this.mqttState.online = false;
    }
  }

  async poll(): Promise<void> {
    const start = Date.now();
    const [frigate, esphome, mariadb] = await Promise.all([
      this.pollFrigate(),
      this.pollEsphome(),
      this.pollMariaDb(),
    ]);

    // Check Z2M pod readiness as fallback if bridge/state hasn't published yet
    const snap = this.store.getSnapshot();
    const z2mPod = snap.kubernetes.pods.find((p) => p.name.startsWith("zigbee2mqtt"));
    if (this.z2mState.bridgeState === "unknown" && z2mPod) {
      this.z2mState = {
        ...this.z2mState,
        online: z2mPod.phase === "Running" && z2mPod.readyContainers > 0,
        bridgeState: z2mPod.phase === "Running" ? "running" : z2mPod.phase,
      };
    }

    this.store.setHaEcosystemState({
      frigate,
      esphome,
      mariadb,
      mqtt: { ...this.mqttState },
      zigbee2mqtt: { ...this.z2mState },
    });

    const anyUp = frigate.online || esphome.online || mariadb.online || this.mqttState.online;
    this.store.recordCollectorResult(
      "ha-ecosystem",
      "homeassistant",
      anyUp,
      Date.now() - start,
      anyUp ? null : "All HA companion endpoints unreachable"
    );
  }

  private async pollFrigate(): Promise<HaEcosystemState["frigate"]> {
    const snap = this.store.getSnapshot();
    const frigatePod = snap.kubernetes.pods.find((p) => p.name.startsWith("frigate"));
    const memUsedMiB = frigatePod?.memMiB ?? null;
    const memLimitMiB = frigatePod?.memLimitMiB ?? null;
    const memPct = frigatePod?.memLimitPct ?? null;

    try {
      const res = await fetch(`${this.getConfig().frigate.url}/api/stats`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Record<string, any>;

      const detectors = Object.values(data.detectors || {}) as Array<Record<string, any>>;
      const coralInferenceMs =
        detectors.length > 0 && Number.isFinite(Number(detectors[0].inference_speed))
          ? Number(Number(detectors[0].inference_speed).toFixed(1))
          : null;

      const cameras: FrigateCameraStatus[] = Object.entries(data.cameras || {}).map(
        ([name, c]: [string, any]) => {
          const fps = Number(c?.camera_fps ?? 0);
          return {
            name,
            fps: Number(fps.toFixed(1)),
            detectionFps: Number(Number(c?.detection_fps ?? 0).toFixed(1)),
            processFps: Number(Number(c?.process_fps ?? 0).toFixed(1)),
            capturePid: c?.pid ?? null,
            offline: fps <= 0,
          };
        }
      );

      return {
        online: true,
        coralInferenceMs,
        memPct,
        memUsedMiB,
        memLimitMiB,
        cameras,
      };
    } catch {
      return {
        online: false,
        coralInferenceMs: null,
        memPct,
        memUsedMiB,
        memLimitMiB,
        cameras: [],
      };
    }
  }

  private async pollEsphome(): Promise<HaEcosystemState["esphome"]> {
    const snap = this.store.getSnapshot();
    const builders = snap.kubernetes.workloads.filter((w) =>
      w.name.startsWith("esphome-builder-")
    );
    const buildersReady = builders.filter((b) => b.healthy).length;
    const buildersTotal = Math.max(builders.length, 3);

    try {
      const res = await fetch(`${this.getConfig().esphome.url}/devices`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        configured?: Array<{ name: string; current_version?: string }>;
        online?: Record<string, boolean>;
      };

      const configured = data.configured || [];
      const onlineMap = data.online || {};
      const devicesOffline: string[] = [];
      let devicesOnline = 0;

      for (const dev of configured) {
        if (onlineMap[dev.name] === false) {
          devicesOffline.push(dev.name);
        } else if (onlineMap[dev.name] === true) {
          devicesOnline += 1;
        }
      }

      return {
        online: true,
        devicesTotal: configured.length,
        devicesOnline,
        devicesOffline,
        updatesAvailable: 0,
        buildersReady,
        buildersTotal,
      };
    } catch {
      const esphomePod = snap.kubernetes.pods.find((p) => p.name === "esphome-0");
      return {
        online: Boolean(esphomePod && esphomePod.readyContainers > 0),
        devicesTotal: 0,
        devicesOnline: 0,
        devicesOffline: [],
        updatesAvailable: 0,
        buildersReady,
        buildersTotal,
      };
    }
  }

  private async pollMariaDb(): Promise<HaEcosystemState["mariadb"]> {
    const snap = this.store.getSnapshot();
    const pod = snap.kubernetes.pods.find((p) => p.name.startsWith("ha-mariadb-12"));
    const mainC = pod?.containers.find((c) => c.name === "ha-mariadb");
    const backupC = pod?.containers.find((c) => c.name === "ha-mariadb-backup");

    let online = Boolean(mainC?.ready);
    let connections: number | null = null;
    let threadsRunning: number | null = null;

    const dbCfg = this.getConfig().mariadb;
    if (dbCfg.user && dbCfg.password) {
      let conn: mysql.Connection | null = null;
      try {
        conn = await mysql.createConnection({
          host: dbCfg.host,
          port: dbCfg.port,
          user: dbCfg.user,
          password: dbCfg.password,
          database: dbCfg.database,
          connectTimeout: 3000,
        });
        const [rows] = (await conn.query(
          "SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected', 'Threads_running')"
        )) as [Array<{ Variable_name: string; Value: string }>, any];
        online = true;
        for (const r of rows) {
          if (r.Variable_name === "Threads_connected") connections = Number(r.Value);
          if (r.Variable_name === "Threads_running") threadsRunning = Number(r.Value);
        }
      } catch {
        online = Boolean(mainC?.ready);
      } finally {
        await conn?.end().catch(() => null);
      }
    }

    return {
      online,
      connections,
      threadsRunning,
      backupSidecarHealthy: Boolean(backupC?.ready),
      lastBackupAt: null,
    };
  }
}
