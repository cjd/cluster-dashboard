import { memo, useMemo } from "react";
import {
  BatteryCharging,
  Camera,
  Cpu,
  Database,
  ExternalLink,
  Home,
  PlugZap,
  RefreshCw,
  Sun,
  Wifi,
  Zap,
} from "lucide-react";
import type { DashboardSnapshot } from "@cluster-dashboard/shared";
import type { PendingAction } from "../../types";
import { formatWatts } from "../../utils/format";

interface Props {
  snapshot: DashboardSnapshot;
  isAdmin: boolean;
  onOpenHaDrawer: () => void;
  onTriggerAction: (action: PendingAction) => void;
}

export const HomeAssistantCard = memo(function HomeAssistantCard({
  snapshot,
  isAdmin,
  onOpenHaDrawer,
  onTriggerAction,
}: Props) {
  const ha = snapshot.homeAssistant;
  const eco = snapshot.haEcosystem;
  const unavailActive = useMemo(
    () => ha.unavailableEntities.filter((e) => !e.ignored),
    [ha.unavailableEntities]
  );

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/75 p-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Home className="h-4 w-4 text-cyan-400" />
          <h3 className="text-sm font-semibold text-slate-100">
            Home Assistant & Smart Home
          </h3>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
              ha.connected
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-rose-500/20 text-rose-300"
            }`}
          >
            {ha.connected ? ha.version || "ONLINE" : "OFFLINE"}
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <button
            onClick={onOpenHaDrawer}
            className="rounded bg-slate-800 px-2 py-0.5 text-slate-300 hover:bg-slate-700 hover:text-white"
          >
            Manage
          </button>
          <a
            href={snapshot.deepLinks.homeassistant}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-slate-400 hover:text-cyan-300"
          >
            HA <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {/* HA Entity & Integration Summary */}
      <div className="grid grid-cols-3 gap-2 font-mono text-xs tabular-nums">
        <button
          onClick={onOpenHaDrawer}
          className="rounded-lg bg-slate-950/80 p-2 text-center hover:bg-slate-800/70"
        >
          <div className="text-base font-bold text-slate-100">
            {ha.onlineEntities}
            <span className="text-xs font-normal text-slate-500">
              /{ha.totalEntities}
            </span>
          </div>
          <div
            className={`text-[10px] ${
              unavailActive.length > 0 || (ha.staleSensors?.length ?? 0) > 0
                ? "text-amber-400"
                : "text-slate-400"
            }`}
          >
            {unavailActive.length} unavail
            {(ha.staleSensors?.length ?? 0) > 0
              ? ` · ${ha.staleSensors?.length} stale`
              : ""}
          </div>
        </button>

        <button
          onClick={onOpenHaDrawer}
          className="rounded-lg bg-slate-950/80 p-2 text-center hover:bg-slate-800/70"
        >
          <div
            className={`text-base font-bold ${
              ha.failedIntegrations.length > 0
                ? "text-amber-400"
                : "text-emerald-400"
            }`}
          >
            {ha.integrations.length - ha.failedIntegrations.length}/
            {ha.integrations.length}
          </div>
          <div className="text-[10px] text-slate-400">Integrations</div>
        </button>

        <button
          onClick={onOpenHaDrawer}
          className="rounded-lg bg-slate-950/80 p-2 text-center hover:bg-slate-800/70"
        >
          <div
            className={`text-base font-bold ${
              ha.repairs.length > 0 || ha.lowBatteries.length > 0
                ? "text-amber-400"
                : "text-slate-300"
            }`}
          >
            {ha.repairs.length} / {ha.lowBatteries.length}
          </div>
          <div className="text-[10px] text-slate-400">Repairs / Low Bat</div>
        </button>
      </div>

      {/* Failed integrations quick reload */}
      {ha.failedIntegrations.length > 0 && (
        <div className="space-y-1">
          {ha.failedIntegrations.map((integ) => (
            <div
              key={integ.entryId}
              className="flex items-center justify-between rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-xs"
            >
              <div className="min-w-0">
                <span className="font-semibold text-amber-200">
                  {integ.title}
                </span>
                <span className="ml-2 font-mono text-[10px] text-amber-300/80">
                  {integ.state}
                </span>
              </div>
              {isAdmin && (
                <button
                  onClick={() =>
                    onTriggerAction({
                      title: "Reload HA Integration",
                      description: `Reload failed Home Assistant integration ${integ.title}.`,
                      targetLabel: integ.title,
                      endpoint: "/api/actions/ha/integration/reload",
                      payload: { entryId: integ.entryId, title: integ.title },
                    })
                  }
                  className="flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-200 hover:bg-amber-500/30"
                >
                  <RefreshCw className="h-3 w-3" /> Reload
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Live Energy / Solar / Battery / Grid */}
      <div className="rounded-lg border border-slate-800 bg-slate-950/80 p-3">
        <div className="mb-2 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          <span className="flex items-center gap-1">
            <Zap className="h-3.5 w-3.5 text-amber-400" /> Live Energy Flow
          </span>
          {ha.energy.batterySocPct !== null && (
            <span className="font-mono text-emerald-400">
              SOC {ha.energy.batterySocPct}%
            </span>
          )}
        </div>
        <div className="grid grid-cols-4 gap-2 text-center font-mono text-xs tabular-nums">
          <div className="rounded bg-slate-900/90 p-2">
            <Sun className="mx-auto mb-1 h-3.5 w-3.5 text-amber-400" />
            <div className="font-bold text-amber-300">
              {formatWatts(ha.energy.solarW)}
            </div>
            <div className="text-[10px] text-slate-500">Solar</div>
          </div>
          <div className="rounded bg-slate-900/90 p-2">
            <BatteryCharging className="mx-auto mb-1 h-3.5 w-3.5 text-emerald-400" />
            <div className="font-bold text-emerald-300">
              {formatWatts(ha.energy.batteryW)}
            </div>
            <div className="text-[10px] text-slate-500">
              {ha.energy.batteryW !== null && ha.energy.batteryW < 0
                ? "Charging"
                : "Battery"}
            </div>
          </div>
          <div className="rounded bg-slate-900/90 p-2">
            <PlugZap className="mx-auto mb-1 h-3.5 w-3.5 text-cyan-400" />
            <div
              className={`font-bold ${
                ha.energy.gridW !== null && ha.energy.gridW < 0
                  ? "text-emerald-300"
                  : "text-cyan-300"
              }`}
            >
              {formatWatts(ha.energy.gridW)}
            </div>
            <div className="text-[10px] text-slate-500">
              {ha.energy.gridW !== null && ha.energy.gridW < 0
                ? "Export"
                : "Grid"}
            </div>
          </div>
          <div className="rounded bg-slate-900/90 p-2">
            <Home className="mx-auto mb-1 h-3.5 w-3.5 text-slate-300" />
            <div className="font-bold text-slate-100">
              {formatWatts(ha.energy.houseW)}
            </div>
            <div className="text-[10px] text-slate-500">House</div>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap justify-between gap-2 border-t border-slate-800/70 pt-2 font-mono text-[10px] text-slate-400 tabular-nums">
          <span>Lights: {formatWatts(ha.energy.circuits.lightsW)}</span>
          <span>Power: {formatWatts(ha.energy.circuits.powerpointsW)}</span>
          <span>AC: {formatWatts(ha.energy.circuits.acW)}</span>
          <span>Oven: {formatWatts(ha.energy.circuits.ovenW)}</span>
        </div>
      </div>

      {/* Companion Services */}
      <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
        <a
          href={snapshot.deepLinks.frigate}
          target="_blank"
          rel="noreferrer"
          className="rounded-lg border border-slate-800 bg-slate-950/70 p-2 hover:border-slate-700"
        >
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1 font-semibold text-slate-200">
              <Camera className="h-3.5 w-3.5 text-cyan-400" /> Frigate
            </span>
            <span
              className={`h-2 w-2 rounded-full ${
                eco.frigate.online ? "bg-emerald-400" : "bg-rose-500"
              }`}
            />
          </div>
          <div className="mt-1 font-mono text-[10px] text-slate-400 tabular-nums">
            Coral{" "}
            {eco.frigate.coralInferenceMs !== null
              ? `${eco.frigate.coralInferenceMs}ms`
              : "—"}
            {eco.frigate.coralTempC !== null && eco.frigate.coralTempC !== undefined
              ? ` ${eco.frigate.coralTempC.toFixed(0)}°C`
              : ""}
            {" · "}
            {eco.frigate.cameras.filter((c) => !c.offline).length}/
            {eco.frigate.cameras.length} cams
          </div>
          {(eco.frigate.recordingsPct !== null && eco.frigate.recordingsPct !== undefined) ||
          (eco.frigate.shmPct !== null && eco.frigate.shmPct !== undefined) ? (
            <div className="mt-0.5 font-mono text-[10px] text-slate-500 tabular-nums">
              Rec {eco.frigate.recordingsPct?.toFixed(0) ?? "—"}% · shm{" "}
              {eco.frigate.shmPct?.toFixed(0) ?? "—"}%
            </div>
          ) : null}
        </a>

        <a
          href={snapshot.deepLinks.esphome}
          target="_blank"
          rel="noreferrer"
          className="rounded-lg border border-slate-800 bg-slate-950/70 p-2 hover:border-slate-700"
        >
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1 font-semibold text-slate-200">
              <Cpu className="h-3.5 w-3.5 text-cyan-400" /> ESPHome
            </span>
            <span
              className={`h-2 w-2 rounded-full ${
                eco.esphome.online ? "bg-emerald-400" : "bg-rose-500"
              }`}
            />
          </div>
          <div className="mt-1 font-mono text-[10px] text-slate-400 tabular-nums">
            {eco.esphome.devicesOnline}/{eco.esphome.devicesTotal} devs ·{" "}
            {eco.esphome.buildersReady}/{eco.esphome.buildersTotal} bld
            {eco.esphome.updatesAvailable > 0 && (
              <span className="ml-1 text-cyan-300">
                · +{eco.esphome.updatesAvailable} upd
              </span>
            )}
          </div>
        </a>

        <a
          href={snapshot.deepLinks.zigbee2mqtt}
          target="_blank"
          rel="noreferrer"
          className="rounded-lg border border-slate-800 bg-slate-950/70 p-2 hover:border-slate-700"
        >
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1 font-semibold text-slate-200">
              <Wifi className="h-3.5 w-3.5 text-cyan-400" /> Z2M / MQTT
            </span>
            <span
              className={`h-2 w-2 rounded-full ${
                eco.zigbee2mqtt.online && eco.mqtt.online
                  ? "bg-emerald-400"
                  : "bg-rose-500"
              }`}
            />
          </div>
          <div className="mt-1 font-mono text-[10px] text-slate-400 tabular-nums">
            Z2M {eco.zigbee2mqtt.devicesTotal} · MQTT{" "}
            {eco.mqtt.clientsConnected ?? "—"}
          </div>
          {(eco.zigbee2mqtt.devicesOffline.length > 0 ||
            (eco.zigbee2mqtt.lowLqiDevices?.length ?? 0) > 0) && (
            <div className="mt-0.5 font-mono text-[10px] text-amber-300 tabular-nums">
              {eco.zigbee2mqtt.devicesOffline.length > 0
                ? `${eco.zigbee2mqtt.devicesOffline.length} off`
                : ""}
              {eco.zigbee2mqtt.devicesOffline.length > 0 &&
              (eco.zigbee2mqtt.lowLqiDevices?.length ?? 0) > 0
                ? " · "
                : ""}
              {(eco.zigbee2mqtt.lowLqiDevices?.length ?? 0) > 0
                ? `${eco.zigbee2mqtt.lowLqiDevices?.length} low LQI`
                : ""}
            </div>
          )}
        </a>
      </div>

      <div className="flex items-center justify-between rounded-lg bg-slate-950/70 px-3 py-1.5 font-mono text-[11px] text-slate-400">
        <span className="flex items-center gap-1.5">
          <Database className="h-3.5 w-3.5 text-cyan-400" />
          MariaDB:{" "}
          <span
            className={
              eco.mariadb.online ? "text-emerald-400" : "text-rose-400"
            }
          >
            {eco.mariadb.online ? "Ready" : "Down"}
          </span>
        </span>
        <span>
          Backup sidecar:{" "}
          <span
            className={
              eco.mariadb.backupSidecarHealthy
                ? "text-emerald-400"
                : "text-amber-400"
            }
          >
            {eco.mariadb.backupSidecarHealthy ? "Healthy" : "Check"}
          </span>
        </span>
      </div>
    </div>
  );
});
