import type { HomeAssistantCollector } from "../collectors/homeassistant.js";
import type { AppConfig } from "../config.js";
import type { MockClusterSimulator } from "../mock/mockData.js";

const ID_RE = /^[a-zA-Z0-9_-]+$/;

async function callHaRest(
  config: AppConfig,
  path: string,
  body: Record<string, any> = {}
): Promise<void> {
  if (!config.ha.token) {
    throw new Error("HA_TOKEN not configured");
  }
  const res = await fetch(`${config.ha.url}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.ha.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`Home Assistant HTTP ${res.status}: ${txt.slice(0, 120)}`);
  }
}

export async function haReloadIntegrationAction(
  haCollector: HomeAssistantCollector | null,
  mockSim: MockClusterSimulator | null,
  config: AppConfig,
  entryId: string
): Promise<string> {
  if (!entryId || !ID_RE.test(entryId)) {
    throw new Error(`Invalid Home Assistant config entry ID: "${entryId}"`);
  }
  if (mockSim) {
    return mockSim.reloadHaIntegration(entryId);
  }
  await callHaRest(config, `/api/config/config_entries/entry/${entryId}/reload`);
  void haCollector?.refreshNow();
  return `Reloaded Home Assistant config entry ${entryId}`;
}

export async function haReloadYamlAction(
  haCollector: HomeAssistantCollector | null,
  mockSim: MockClusterSimulator | null,
  config: AppConfig,
  domain: string
): Promise<string> {
  const serviceMap = {
    all: "/api/services/homeassistant/reload_all",
    core: "/api/services/homeassistant/reload_core_config",
    automation: "/api/services/automation/reload",
    script: "/api/services/script/reload",
    scene: "/api/services/scene/reload",
  } as const;
  if (!Object.hasOwn(serviceMap, domain)) {
    throw new Error(`Invalid Home Assistant reload domain: "${String(domain)}"`);
  }
  if (mockSim) {
    return `Reloaded mock Home Assistant ${domain} configuration`;
  }
  await callHaRest(config, serviceMap[domain as keyof typeof serviceMap]);
  void haCollector?.refreshNow();
  return `Reloaded Home Assistant ${domain} configuration`;
}

export async function haRestartCoreAction(
  mockSim: MockClusterSimulator | null,
  config: AppConfig
): Promise<string> {
  if (mockSim) {
    return "Triggered mock Home Assistant core restart";
  }
  await callHaRest(config, "/api/services/homeassistant/restart");
  return "Triggered Home Assistant core restart";
}
