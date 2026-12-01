import mqtt from "mqtt";
import mysql from "mysql2/promise";
import type { FrigateCameraStatus, HaEcosystemState } from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

export class HaEcosystemCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private timer: NodeJS.Timeout | null = null;
  private pollInFlight = false;
  private mqttClient: mqtt.MqttClient | null = null;
  private mariaPool: mysql.Pool | null = null;
  private mariaPoolKey = "";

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
    lowLqiDevices: [],
  };
  private z2mAvailability = new Map<string, string>();
  private z2mLqi = new Map<string, number>();
  private lastMqttPushKey = "";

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
    if (this.mariaPool) {
      void this.mariaPool.end().catch(() => null);
      this.mariaPool = null;
      this.mariaPoolKey = "";
    }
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
          "zigbee2mqtt/+/availability",
          "zigbee2mqtt/+",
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
        } else if (
          topic.startsWith("zigbee2mqtt/") &&
          topic.endsWith("/availability")
        ) {
          const devName = topic.slice(
            "zigbee2mqtt/".length,
            -"/availability".length
          );
          if (devName && devName !== "bridge") {
            let stateStr = txt.trim();
            try {
              const parsed = JSON.parse(txt);
              stateStr = String(parsed?.state || txt).trim();
            } catch {
              // plain string
            }
            this.z2mAvailability.set(devName, stateStr.toLowerCase());
            this.refreshZ2mDerivedFields();
          }
        } else if (
          topic.startsWith("zigbee2mqtt/") &&
          !topic.startsWith("zigbee2mqtt/bridge")
        ) {
          const devName = topic.slice("zigbee2mqtt/".length);
          if (devName && !devName.includes("/")) {
            try {
              const parsed = JSON.parse(txt);
              const lqi = Number(parsed?.linkquality);
              if (Number.isFinite(lqi) && lqi >= 0) {
                this.z2mLqi.set(devName, Math.round(lqi));
                this.refreshZ2mDerivedFields();
              }
            } catch {
              // ignore non-JSON payloads
            }
          }
        }
        const nextKey = JSON.stringify({
          m: this.mqttState,
          z: this.z2mState,
        });
        if (nextKey !== this.lastMqttPushKey) {
          this.lastMqttPushKey = nextKey;
          this.store.setHaEcosystemState({
            mqtt: { ...this.mqttState },
            zigbee2mqtt: { ...this.z2mState },
          });
        }
      });
    } catch {
      this.mqttState.online = false;
    }
  }

  private refreshZ2mDerivedFields(): void {
    const lowThresh = this.getConfig().thresholds.z2mLowLqiWarn;
    const devicesOffline = Array.from(this.z2mAvailability.entries())
      .filter(([, st]) => st === "offline")
      .map(([name]) => name)
      .sort((a, b) => a.localeCompare(b));

    const offlineSet = new Set(devicesOffline);
    const lowLqiDevices = Array.from(this.z2mLqi.entries())
      .filter(([name, lqi]) => !offlineSet.has(name) && lqi < lowThresh)
      .map(([name, lqi]) => ({ name, lqi }))
      .sort((a, b) => a.lqi - b.lqi || a.name.localeCompare(b.name));

    this.z2mState = {
      ...this.z2mState,
      devicesOffline,
      lowLqiDevices,
    };
  }

  async poll(): Promise<void> {
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    const start = Date.now();
    try {
      this.refreshZ2mDerivedFields();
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
    } finally {
      this.pollInFlight = false;
    }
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

      const detectorEntries = Object.entries(data.detectors || {}) as Array<
        [string, Record<string, any>]
      >;
      const detectorNames = detectorEntries.map(([name]) => name);
      const hasCoralDetector = detectorNames.some((n) =>
        n.toLowerCase().includes("coral")
      );
      const primaryDet =
        detectorEntries.find(([n]) => n.toLowerCase().includes("coral"))?.[1] ??
        detectorEntries[0]?.[1];

      const coralInferenceMs =
        primaryDet && Number.isFinite(Number(primaryDet.inference_speed))
          ? Number(Number(primaryDet.inference_speed).toFixed(1))
          : null;
      const coralTempC =
        primaryDet && Number.isFinite(Number(primaryDet.temperature))
          ? Number(Number(primaryDet.temperature).toFixed(1))
          : null;

      const recStore = data.service?.storage?.["/media/frigate/recordings"];
      const recTotalMb = Number(recStore?.total ?? 0);
      const recordingsPct =
        recTotalMb > 0 && Number.isFinite(Number(recStore?.used))
          ? Number(((Number(recStore.used) / recTotalMb) * 100).toFixed(1))
          : null;
      const recordingsFreeGiB =
        recTotalMb > 0 && Number.isFinite(Number(recStore?.free))
          ? Number((Number(recStore.free) / 1024).toFixed(1))
          : null;

      const shmStore = data.service?.storage?.["/dev/shm"];
      const shmTotalMb = Number(shmStore?.total ?? 0);
      const shmPct =
        shmTotalMb > 0 && Number.isFinite(Number(shmStore?.used))
          ? Number(((Number(shmStore.used) / shmTotalMb) * 100).toFixed(1))
          : null;
      const shmFreeMiB =
        shmTotalMb > 0 && Number.isFinite(Number(shmStore?.free))
          ? Math.round(Number(shmStore.free))
          : null;

      const cameras: FrigateCameraStatus[] = Object.entries(data.cameras || {}).map(
        ([name, c]: [string, any]) => {
          const fps = Number(c?.camera_fps ?? 0);
          return {
            name,
            fps: Number(fps.toFixed(1)),
            detectionFps: Number(Number(c?.detection_fps ?? 0).toFixed(1)),
            processFps: Number(Number(c?.process_fps ?? 0).toFixed(1)),
            skippedFps: Number(Number(c?.skipped_fps ?? 0).toFixed(1)),
            reconnects1h: Number.isFinite(Number(c?.reconnects_last_hour))
              ? Number(c.reconnects_last_hour)
              : 0,
            stalls1h: Number.isFinite(Number(c?.stalls_last_hour))
              ? Number(c.stalls_last_hour)
              : 0,
            connectionQuality:
              typeof c?.connection_quality === "string"
                ? c.connection_quality
                : undefined,
            capturePid: c?.pid ?? null,
            offline: fps <= 0,
          };
        }
      );

      return {
        online: true,
        coralInferenceMs,
        coralTempC,
        hasCoralDetector,
        detectorNames,
        recordingsPct,
        recordingsFreeGiB,
        shmPct,
        shmFreeMiB,
        memPct,
        memUsedMiB,
        memLimitMiB,
        cameras,
      };
    } catch {
      return {
        online: false,
        coralInferenceMs: null,
        coralTempC: null,
        hasCoralDetector: undefined,
        detectorNames: [],
        recordingsPct: null,
        recordingsFreeGiB: null,
        shmPct: null,
        shmFreeMiB: null,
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
    const buildersTotal = builders.length;

    try {
      const res = await fetch(`${this.getConfig().esphome.url}/devices`, {
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        configured?: Array<{
          name: string;
          state?: string;
          current_version?: string;
          deployed_version?: string;
          update_available?: boolean;
        }>;
        online?: Record<string, boolean>;
      };

      const configured = data.configured || [];
      const onlineMap = data.online || {};
      const devicesOffline: string[] = [];
      let devicesOnline = 0;
      let updatesAvailable = 0;

      for (const dev of configured) {
        const isOnline =
          dev.state === "online" ||
          (dev.state !== "offline" && onlineMap[dev.name] === true);
        const isOffline =
          dev.state === "offline" ||
          (dev.state !== "online" && onlineMap[dev.name] === false);

        if (isOffline) {
          devicesOffline.push(dev.name);
        } else if (isOnline) {
          devicesOnline += 1;
        }

        const hasUpdate =
          dev.update_available === true ||
          Boolean(
            dev.deployed_version &&
              dev.current_version &&
              dev.deployed_version !== dev.current_version
          );
        if (hasUpdate) updatesAvailable += 1;
      }

      return {
        online: true,
        devicesTotal: configured.length,
        devicesOnline,
        devicesOffline,
        updatesAvailable,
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

  private getMariaPool(dbCfg: AppConfig["mariadb"]): mysql.Pool {
    const key = `${dbCfg.host}:${dbCfg.port}:${dbCfg.user}:${dbCfg.password}:${dbCfg.database}`;
    if (!this.mariaPool || this.mariaPoolKey !== key) {
      if (this.mariaPool) {
        void this.mariaPool.end().catch(() => null);
      }
      this.mariaPoolKey = key;
      this.mariaPool = mysql.createPool({
        host: dbCfg.host,
        port: dbCfg.port,
        user: dbCfg.user,
        password: dbCfg.password,
        database: dbCfg.database,
        connectionLimit: 1,
        connectTimeout: 3000,
      });
    }
    return this.mariaPool;
  }

  private async pollMariaDb(): Promise<HaEcosystemState["mariadb"]> {
    const snap = this.store.getSnapshot();
    const pod = snap.kubernetes.pods.find((p) => p.name.startsWith("ha-mariadb"));
    const mainC = pod?.containers.find((c) => c.name === "ha-mariadb");
    const backupC = pod?.containers.find((c) => c.name === "ha-mariadb-backup");

    let online = Boolean(mainC?.ready);
    let connections: number | null = null;
    let threadsRunning: number | null = null;

    const dbCfg = this.getConfig().mariadb;
    if (dbCfg.user && dbCfg.password) {
      try {
        const pool = this.getMariaPool(dbCfg);
        const [rows] = (await pool.query(
          "SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected', 'Threads_running')"
        )) as [Array<{ Variable_name: string; Value: string }>, any];
        online = true;
        for (const r of rows) {
          if (r.Variable_name === "Threads_connected") connections = Number(r.Value);
          if (r.Variable_name === "Threads_running") threadsRunning = Number(r.Value);
        }
      } catch {
        online = Boolean(mainC?.ready);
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
