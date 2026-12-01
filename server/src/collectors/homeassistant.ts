import WebSocket from "ws";
import type {
  HaBatteryItem,
  HaEnergyTelemetry,
  HaEntityItem,
  HaIntegrationItem,
  HaRepairItem,
  HaStaleSensorItem,
  HaSystemLogItem,
  HomeAssistantState,
} from "@cluster-dashboard/shared";
import type { AppConfig } from "../config.js";
import type { DashboardStore } from "../store.js";

const FAILED_ENTRY_STATES = new Set([
  "setup_error",
  "setup_retry",
  "failed_unload",
  "migration_error",
]);

interface HaRawState {
  entity_id: string;
  state: string;
  last_changed: string;
  last_updated?: string;
  attributes?: Record<string, any>;
}

const CORE_ENERGY_SENSORS = [
  "sensor.my_house_power",
  "sensor.my_grid_active_power",
  "sensor.modbus_grid_total_active_power",
];

export function isUnavailableHaState(state: string): boolean {
  return state === "unavailable";
}

export class HomeAssistantCollector {
  private readonly store: DashboardStore;
  private readonly getConfig: () => AppConfig;
  private ws: WebSocket | null = null;
  private stopped = false;
  private msgId = 1;
  private pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void }
  >();
  private reconnectDelayMs = 2000;
  private pollTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private emitTimer: NodeJS.Timeout | null = null;

  private statesMap = new Map<string, HaRawState>();
  private entityPlatformMap = new Map<string, string>();
  private integrations: HaIntegrationItem[] = [];
  private repairs: HaRepairItem[] = [];
  private systemLogs: HaSystemLogItem[] = [];
  private version: string | null = null;
  private connected = false;

  constructor(store: DashboardStore, getConfig: () => AppConfig) {
    this.store = store;
    this.getConfig = getConfig;
    this.store.registerCollector("homeassistant", "homeassistant");
  }

  start(): void {
    this.connect();
    this.pollTimer = setInterval(() => {
      if (this.connected) {
        void this.refreshMetadata();
      }
    }, 30_000);
    this.pollTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  private scheduleEmitState(delayMs = 1000): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emitState();
    }, delayMs);
    this.emitTimer.unref?.();
  }

  async refreshNow(): Promise<void> {
    if (!this.connected) return;
    await this.loadInitialSnapshot();
  }

  private connect(): void {
    if (this.stopped) return;
    const { wsUrl, token } = this.getConfig().ha;
    if (!token) {
      this.store.recordCollectorResult(
        "homeassistant",
        "homeassistant",
        false,
        0,
        "HA_TOKEN not configured"
      );
      return;
    }

    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        this.handleMessage(ws, msg, token);
      } catch (err) {
        console.warn("[ha-ws] Failed to parse message:", err);
      }
    });

    ws.on("close", () => {
      this.connected = false;
      for (const [, p] of this.pending) {
        p.reject(new Error("WebSocket closed"));
      }
      this.pending.clear();
      this.emitState();
      this.store.recordCollectorResult(
        "homeassistant",
        "homeassistant",
        false,
        0,
        "WebSocket disconnected"
      );
      if (!this.stopped) {
        this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelayMs);
        this.reconnectTimer.unref?.();
        this.reconnectDelayMs = Math.min(30_000, this.reconnectDelayMs * 2);
      }
    });

    ws.on("error", (err) => {
      this.store.recordCollectorResult(
        "homeassistant",
        "homeassistant",
        false,
        0,
        err.message
      );
    });
  }

  private handleMessage(ws: WebSocket, msg: any, token: string): void {
    if (msg.type === "auth_required") {
      this.version = msg.ha_version || this.version;
      ws.send(JSON.stringify({ type: "auth", access_token: token }));
      return;
    }

    if (msg.type === "auth_ok") {
      this.connected = true;
      this.reconnectDelayMs = 2000;
      this.version = msg.ha_version || this.version;
      void this.loadInitialSnapshot();
      return;
    }

    if (msg.type === "auth_invalid") {
      this.connected = false;
      this.store.recordCollectorResult(
        "homeassistant",
        "homeassistant",
        false,
        0,
        msg.message || "HA authentication rejected"
      );
      ws.close();
      return;
    }

    if (msg.type === "result" && typeof msg.id === "number") {
      const handler = this.pending.get(msg.id);
      if (handler) {
        this.pending.delete(msg.id);
        if (msg.success) {
          handler.resolve(msg.result);
        } else {
          handler.reject(new Error(msg.error?.message || "HA WS call failed"));
        }
      }
      return;
    }

    if (msg.type === "event" && msg.event) {
      const evType = msg.event.event_type;
      const data = msg.event.data;
      if (evType === "state_changed" && data?.entity_id) {
        if (data.new_state) {
          this.statesMap.set(data.entity_id, data.new_state);
        } else {
          this.statesMap.delete(data.entity_id);
        }
        this.scheduleEmitState();
      } else if (evType === "system_log_event" && data) {
        const entry: HaSystemLogItem = {
          timestamp: new Date(
            (data.timestamp ? data.timestamp * 1000 : Date.now())
          ).toISOString(),
          level: (String(data.level || "ERROR").toUpperCase() as HaSystemLogItem["level"]),
          name: data.name || "homeassistant",
          message: Array.isArray(data.message)
            ? data.message.join(" ")
            : String(data.message || ""),
          count: 1,
        };
        this.systemLogs = [entry, ...this.systemLogs].slice(0, 40);
        this.emitState();
      } else if (evType === "repairs_issue_registry_updated") {
        void this.refreshMetadata();
      }
    }
  }

  private callWs(type: string, extra: Record<string, any> = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error("HA WebSocket not open"));
        return;
      }
      const id = this.msgId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, type, ...extra }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`HA WS timeout for ${type}`));
        }
      }, 6000).unref?.();
    });
  }

  private async loadInitialSnapshot(): Promise<void> {
    const start = Date.now();
    try {
      const [states, entities] = await Promise.all([
        this.callWs("get_states"),
        this.callWs("config/entity_registry/list").catch(() => []),
      ]);

      this.statesMap.clear();
      for (const s of states || []) {
        if (s?.entity_id) this.statesMap.set(s.entity_id, s);
      }

      this.entityPlatformMap.clear();
      for (const e of entities || []) {
        if (e?.entity_id && e?.platform) {
          this.entityPlatformMap.set(e.entity_id, e.platform);
        }
      }

      await this.refreshMetadata();

      // Subscribe to live events
      await Promise.all([
        this.callWs("subscribe_events", { event_type: "state_changed" }),
        this.callWs("subscribe_events", { event_type: "system_log_event" }).catch(
          () => null
        ),
        this.callWs("subscribe_events", {
          event_type: "repairs_issue_registry_updated",
        }).catch(() => null),
      ]);

      this.emitState();
      this.store.recordCollectorResult(
        "homeassistant",
        "homeassistant",
        true,
        Date.now() - start
      );
    } catch (err) {
      this.store.recordCollectorResult(
        "homeassistant",
        "homeassistant",
        false,
        Date.now() - start,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private async refreshMetadata(): Promise<void> {
    const start = Date.now();
    try {
      const [entries, repairsRes, sysLogRes] = await Promise.all([
        this.callWs("config_entries/get").catch(() => []),
        this.callWs("repairs/list_issues").catch(() => ({ issues: [] })),
        this.callWs("system_log/list").catch(() => []),
      ]);

      this.integrations = (entries || []).map((e: any) => ({
        entryId: e.entry_id,
        domain: e.domain || "unknown",
        title: e.title || e.domain || "unknown",
        state: e.state || "unknown",
        reason: e.reason || undefined,
      }));

      this.repairs = ((repairsRes?.issues || []) as any[]).map((r) => ({
        domain: r.domain || "unknown",
        issueId: r.issue_id || "unknown",
        severity: r.severity || "warning",
        translationKey: r.translation_key,
        created: r.created,
        ignored: Boolean(r.ignored),
        detail: r.translation_placeholders
          ? JSON.stringify(r.translation_placeholders)
          : undefined,
      }));

      this.systemLogs = ((sysLogRes || []) as any[])
        .filter((l) => ["ERROR", "WARNING", "CRITICAL"].includes(String(l.level || "").toUpperCase()))
        .slice(0, 40)
        .map((l) => ({
          timestamp: new Date((l.timestamp ? l.timestamp * 1000 : Date.now())).toISOString(),
          level: String(l.level || "ERROR").toUpperCase() as HaSystemLogItem["level"],
          name: l.name || "homeassistant",
          message: Array.isArray(l.message)
            ? l.message.join(" ")
            : String(l.message || ""),
          count: Number(l.count || 1),
        }));

      this.emitState();
      this.store.recordCollectorResult(
        "homeassistant",
        "homeassistant",
        true,
        Date.now() - start
      );
    } catch (err) {
      this.store.recordCollectorResult(
        "homeassistant",
        "homeassistant",
        false,
        Date.now() - start,
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  private numState(entityIds: string[]): number | null {
    for (const id of entityIds) {
      const raw = this.statesMap.get(id);
      if (!raw) continue;
      const val = Number(raw.state);
      if (Number.isFinite(val)) return Math.round(val);
    }
    return null;
  }

  private emitState(): void {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    const unavailableEntities: HaEntityItem[] = [];
    const lowBatteries: HaBatteryItem[] = [];
    let totalEntities = 0;
    let onlineEntities = 0;

    for (const st of this.statesMap.values()) {
      totalEntities += 1;
      const domain = st.entity_id.split(".")[0] || "unknown";
      const friendlyName = String(st.attributes?.friendly_name || st.entity_id);
      if (isUnavailableHaState(st.state)) {
        unavailableEntities.push({
          entityId: st.entity_id,
          friendlyName,
          state: st.state,
          domain,
          integration: this.entityPlatformMap.get(st.entity_id),
          lastChanged: st.last_changed,
          ignored: false,
        });
      } else {
        onlineEntities += 1;
      }

      if (
        domain === "sensor" &&
        st.attributes?.device_class === "battery" &&
        st.attributes?.unit_of_measurement === "%"
      ) {
        const pct = Number(st.state);
        if (Number.isFinite(pct) && pct >= 0 && pct <= 100 && pct < 25) {
          lowBatteries.push({
            entityId: st.entity_id,
            friendlyName,
            levelPct: Math.round(pct),
            lastChanged: st.last_changed,
          });
        }
      }
    }

    lowBatteries.sort((a, b) => a.levelPct - b.levelPct);

    const nowMs = Date.now();
    const staleSensors: HaStaleSensorItem[] = [];
    for (const id of CORE_ENERGY_SENSORS) {
      const st = this.statesMap.get(id);
      if (!st || st.state === "unavailable" || st.state === "unknown") continue;
      const updated = st.last_updated || st.last_changed;
      const updatedMs = Date.parse(updated);
      if (!Number.isFinite(updatedMs)) continue;
      const staleMinutes = (nowMs - updatedMs) / 60_000;
      if (staleMinutes >= 5) {
        staleSensors.push({
          entityId: st.entity_id,
          friendlyName: String(st.attributes?.friendly_name || st.entity_id),
          state: st.state,
          lastUpdated: updated,
          staleMinutes: Math.round(staleMinutes),
        });
      }
    }

    const lights1 = this.numState(["sensor.lights_1_power"]);
    const lights2 = this.numState(["sensor.lights_2_power"]);
    const pp1 = this.numState(["sensor.powerpoints_1_power"]);
    const pp2 = this.numState(["sensor.powerpoints_2_power"]);

    const energy: HaEnergyTelemetry = {
      solarW: this.numState(["sensor.modbus_pv_power_total"]),
      batteryW: this.numState(["sensor.my_battery_power", "sensor.modbus_battery_power"]),
      batterySocPct: this.numState([
        "sensor.modbus_battery_soc",
        "sensor.battery_soc",
        "sensor.alphaess_battery_soc",
      ]),
      gridW: this.numState([
        "sensor.my_grid_active_power",
        "sensor.modbus_grid_total_active_power",
      ]),
      houseW: this.numState(["sensor.my_house_power", "sensor.house_consumption"]),
      circuits: {
        lightsW:
          lights1 !== null || lights2 !== null
            ? (lights1 || 0) + (lights2 || 0)
            : null,
        powerpointsW:
          pp1 !== null || pp2 !== null ? (pp1 || 0) + (pp2 || 0) : null,
        acW: this.numState(["sensor.ac_power"]),
        ovenW: this.numState(["sensor.kitchen_oven_power"]),
      },
      updatedAt: new Date().toISOString(),
    };

    const failedIntegrations = this.integrations.filter((i) =>
      FAILED_ENTRY_STATES.has(i.state)
    );

    const haState: HomeAssistantState = {
      connected: this.connected,
      version: this.version,
      totalEntities,
      onlineEntities,
      unavailableEntities,
      staleSensors,
      integrations: this.integrations,
      failedIntegrations,
      repairs: this.repairs,
      systemLogs: this.systemLogs,
      lowBatteries,
      energy,
    };

    this.store.setHomeAssistantState(haState);
  }
}
