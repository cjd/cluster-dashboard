# Cluster Pulse (`cluster-dashboard`)

Live, actionable NOC dashboard for Kubernetes (K3s), Home Assistant, and host/network telemetry.

---

## Features & Collectors

Cluster Pulse aggregates telemetry from **8 collectors** into a single real-time dashboard with rule-based alerting and triage workflows:

| Collector | Domain | Telemetry Collected |
| :--- | :--- | :--- |
| **`kubernetes`** | Kubernetes & Storage | Nodes, pods (per-container CPU/memory limits & recent restarts), Deployments/StatefulSets/DaemonSets, CronJobs, PVCs, Warning events, ArgoCD Applications, cert-manager Certificates, Longhorn volumes & node disks, and VolSync sidecars. |
| **`influxdb`** | System & Network | InfluxDB v2 (Flux) metrics for Telegraf hosts (CPU, iowait, memory, swap, disk, temp, load, net errors/drops), ZFS pool health & ARC hit/error stats, WireGuard peer handshakes, Traefik ingress RPS/p95/4xx/5xx per router, CoreDNS QPS/SERVFAIL/latency, and UniFi APs/switches/WAN. |
| **`loki`** | Logs | Error aggregation for pods, systemd journald units, VolSync/MariaDB backups, and DDNS containers, plus filtered log queries (`errors`, `backup`, `mariadb-backup`, `ddns`). |
| **`homeassistant`** | Home Automation | Persistent WebSocket subscription tracking entity availability, failed integrations (`setup_error`/`setup_retry`), repairs, system logs, low-battery sensors, stale core energy sensors, and live solar/battery/grid/house power telemetry. |
| **`ha-ecosystem`** | HA Ecosystem | Frigate NVR (Coral TPU inference/temp, recordings/SHM usage, per-camera FPS/stalls/reconnects/quality), ESPHome (online/offline devices, updates, builders), Zigbee2MQTT & Mosquitto MQTT broker stats, and MariaDB health/backup age. |
| **`scrutiny`** | Storage Health | S.M.A.R.T. drive status, temperatures, power-on hours, and stale collector detection. |
| **`crowdsec`** | Security | LAPI active bans, 15m ban surge rate, top scenarios, and recent ban decisions. |
| **`probes`** | Synthetic & Power | HTTP/TCP checks (Dex OIDC, Traefik SSO, NAS SSH, qBittorrent, NetAlertX UI, and optional pull-through registry caches), optional NUT `upsd` TCP polling, and NetAlertX Prometheus metrics. |

### Alerting, Deep-Linking & Triage
- **Hysteresis-Backed Rule Engine**: Evaluates sustained warnings/criticals, groups multi-item conditions cleanly, and automatically tracks first-seen and resolved timestamps in SQLite (`issue_history`).
- **Source Deep-Links**: Alerts link directly to their source view—pre-filled Grafana Explore LogQL queries, Grafana dashboards (`System Stats`, `Traefik`, `Backups`, `Kubernetes`, `Longhorn`), Headlamp resource pages, Longhorn volume/node views, Scrutiny drive pages, Home Assistant entity history/integrations/logs, Frigate cameras, and Traefik routers.
- **In-App Log Inspection**: Clicking **Inspect** on log-backed issues embeds a filtered `<LogViewer />` directly inside the Issue Drawer with a toggle between matching error lines and full logs.
- **Snooze, Acknowledge & Notifications**: Snooze noisy issues with reasons/expiry, acknowledge active incidents, manage Home Assistant ignore patterns (`haIgnorePatterns` + DB rules), and dispatch optional [`ntfy`](https://ntfy.sh) push notifications with per-issue cooldowns and warning-to-critical escalation.
- **Kiosk Mode & Time Ranges**: Full-screen kiosk mode (`Esc` to exit) and selectable `live`, `1h`, `6h`, and `24h` historical charts.

### RBAC & Audited Admin Actions
Authentication delegates to an SSO reverse proxy injecting the `X-Forwarded-User` header (for example Traefik ForwardAuth + Dex). Unauthenticated requests default to read-only `viewer` whenever `MOCK_MODE` is off.

Users listed in `adminUsers` / `ADMIN_USERS` can invoke confirmation-gated actions, all recorded in SQLite `audit_log`:
- **Kubernetes**: Restart (delete) pod, rollout restart Deployment/StatefulSet/DaemonSet, trigger CronJob, cordon/uncordon node (refuses cordoning the last ready schedulable control-plane node).
- **ArgoCD & Longhorn**: Refresh/sync ArgoCD Application; rebuild or salvage Longhorn volume.
- **Home Assistant**: Reload config entry integration, reload YAML domains (`all`, `automation`, `script`, `scene`, `core`), restart Home Assistant Core, add/remove HA entity ignore patterns.
- **Dashboard**: Snooze/unsnooze/acknowledge issues and force-refresh all collectors.

---

## Architecture

| Workspace | Stack | Purpose |
| :--- | :--- | :--- |
| `packages/shared` | TypeScript | Shared API, snapshot, rule, and telemetry contracts. |
| `server` | Node.js 22, Fastify, `ws`, `@kubernetes/client-node`, `better-sqlite3`, Vitest | Collectors, hysteresis rule engine, action handlers, SQLite persistence, static SPA hosting, and SSE (`/api/stream` with 20s keepalive). |
| `web` | React 19, Vite, Tailwind CSS, Lucide icons | Dark NOC SPA built into `server/public`. |

---

## Prerequisites & Local Development (`MOCK_MODE`)

- **Node.js 22+** (matching [Dockerfile](./Dockerfile))
- Build toolchain (`python3`, `make`, `g++`) for compiling the native `better-sqlite3` addon during `npm install`

Run locally without a cluster or external integrations using `MOCK_MODE=true`, which simulates a 6-node cluster (`node1`–`node4`, `remote1`, `cloud-1`), telemetry waves, sample faults, mock logs, and stateful action handlers:

```bash
npm install
npm run dev:mock   # Backend on :8080 with simulated cluster + faults
npm run dev:web    # Vite dev server on :5173 proxying /api -> :8080
```

> **Security Note**: Never enable `MOCK_MODE=true` in production—when `MOCK_MODE` is enabled, requests without `X-Forwarded-User` fall back to `MOCK_USER`.

---

## Configuration

Settings come from environment variables and an optional YAML file at `CONFIG_PATH` (hot-reloaded every 10 seconds when modified).

### Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `8080` | HTTP listen port. |
| `DATA_DIR` | `./data` | Writable directory for the SQLite database (`dashboard.db`). |
| `CONFIG_PATH` | *(unset)* | Optional path to a mounted `config.yaml` file (hot-reloaded every 10s). |
| `MOCK_MODE` | `"false"` | Set `"true"` to run the synthetic cluster simulator instead of live collectors. |
| `MOCK_USER` | `admin@example.com` | Fallback user identity when `MOCK_MODE=true` and `X-Forwarded-User` is absent. |
| `ADMIN_USERS` | `admin@example.com` | Comma-separated admin emails/usernames (overrides `adminUsers` in `config.yaml`). |
| `INFLUX_URL` | `http://influxdb.monitoring.svc:8086` | InfluxDB v2 base URL. |
| `INFLUX_ORG` | `Home` | InfluxDB v2 organization. |
| `INFLUX_TOKEN` | `""` | InfluxDB v2 read token. |
| `INFLUX_TELEGRAF_BUCKET` | `telegraf` | Bucket for host/ZFS/WireGuard metrics. |
| `INFLUX_UNIFI_BUCKET` | `unifi` | Bucket for `unpoller` UniFi metrics. |
| `INFLUX_TRAEFIK_BUCKET` | `traefik` | Bucket for Traefik metrics. |
| `INFLUX_COREDNS_BUCKET` | `coredns` | Bucket for CoreDNS metrics. |
| `LOKI_URL` | `http://loki.monitoring.svc:3100` | Loki query base URL. |
| `HA_URL` | `http://homeassist.default:80` | Home Assistant HTTP base URL. |
| `HA_WS_URL` | Derived from `HA_URL` (`/api/websocket`) | Explicit Home Assistant WebSocket URL override. |
| `HA_TOKEN` | `""` | Home Assistant Long-Lived Access Token. |
| `FRIGATE_URL` | `http://frigate.default.svc:5000` | Frigate HTTP API base URL. |
| `ESPHOME_URL` | `http://esphome.default.svc:6052` | ESPHome Dashboard URL. |
| `MQTT_URL` | `mqtt://mqtt.default.svc:1883` | MQTT broker URL for `$SYS` and `zigbee2mqtt/*` topics. |
| `MQTT_USER` | `""` | Optional MQTT username. |
| `MQTT_PASSWORD` | `""` | Optional MQTT password. |
| `MARIADB_HOST` | `ha-mariadb.default.svc` | Home Assistant MariaDB host (`GLOBAL STATUS` health check). |
| `MARIADB_PORT` | `3306` | MariaDB port. |
| `MARIADB_USER` | `""` | MariaDB username. |
| `MARIADB_PASSWORD` | `""` | MariaDB password. |
| `MARIADB_DATABASE` | `homeassistant` | MariaDB database name. |
| `SCRUTINY_URL` | `http://scrutiny.monitoring.svc:8080` | Scrutiny API base URL. |
| `LONGHORN_API_URL` | `http://longhorn-backend.longhorn-system.svc:9500` | Longhorn manager backend URL (used for rebuild/salvage actions). |
| `ARGOCD_URL` | `http://argocd-server.argocd.svc:80` | ArgoCD server URL. |
| `ARGOCD_TOKEN` | `""` | ArgoCD API bearer token for sync operations. |
| `CROWDSEC_URL` | `http://crowdsec-service.default.svc.cluster.local:8080` | CrowdSec LAPI URL. |
| `CROWDSEC_BOUNCER_KEY` | `""` | CrowdSec bouncer API key (`X-Api-Key`). |
| `NUT_ENABLED` | `true` when `NUT_HOST` is set | Set `"false"` to disable NUT UPS polling even if `NUT_HOST` is set. |
| `NUT_HOST` | `""` | NUT `upsd` TCP host; polling stays disabled unless set. |
| `NUT_PORT` | `3493` | NUT `upsd` TCP port. |
| `NETALERTX_URL` | `http://netalertx.default.svc:20212` | NetAlertX Prometheus metrics endpoint base URL. |
| `NETALERTX_UI_URL` | `http://netalertx.default.svc:20211` | NetAlertX web UI probe target. |
| `NETALERTX_API_TOKEN` | `""` | NetAlertX bearer token for `/metrics`. |
| `NTFY_ENABLED` | `"false"` | Set `"true"` to send push alerts to `ntfy`. |
| `NTFY_URL` | `http://ntfy.default.svc:80` | `ntfy` server base URL. |
| `NTFY_TOPIC` | `cluster-alerts` | `ntfy` topic name. |
| `NTFY_TOKEN` | `""` | Optional `ntfy` bearer token. |
| `NTFY_MIN_SEVERITY` | `critical` | Minimum alert severity (`critical`, `warning`, or `info`). |
| `NTFY_COOLDOWN_SECONDS` | `900` | Cooldown window per issue ID before re-sending (escalations bypass cooldown). |
| `REGISTRY_PROXY_HOST` | `""` | Optional host/IP running pull-through registry mirrors on ports `5000`, `5001`, `5002`. |
| `VOLSYNC_ANNOTATION` | `volsync.io/sync` | Pod annotation key inspected for VolSync sidecar coverage. |

### Example `config.yaml`

Mount this file (for example via a Kubernetes `ConfigMap`) and point `CONFIG_PATH=/config/config.yaml`:

```yaml
adminUsers:
  - admin@example.com

thresholds:
  nodeCpuWarnPct: 85
  nodeCpuCritPct: 95
  nodeMemWarnPct: 85
  nodeMemCritPct: 92
  nodeDiskWarnPct: 80
  nodeDiskCritPct: 90
  nodeTempWarnC: 75
  nodeTempCritC: 85
  podRestartsWarn: 3
  podRestartWindowMin: 60
  longhornVolFullWarnPct: 85
  longhornVolFullCritPct: 95
  lokiPodErrorsWarn15m: 25
  haBatteryLowPct: 20
  hysteresisSec: 90

nodeOverrides:
  node1:
    nodeTempWarnC: 82
    nodeTempCritC: 90

cronJobMaxAgeHours:
  backup-job: 26

haIgnorePatterns:
  - "^sensor\\..*_last_boot$"
  - "^update\\..*$"
  - "^media_player\\..*$"
  - "integration:mobile_app"

esphomeIgnoreDevices:
  - "holiday-lights"

ntfy:
  enabled: false
  url: "http://ntfy.default.svc:80"
  topic: "cluster-alerts"
  minSeverity: "critical"
  cooldownSeconds: 900

probes:
  registryProxyHost: "10.0.0.10"

volsyncAnnotation: "volsync.io/sync"

deepLinks:
  headlamp: "https://headlamp.example.com"
  grafana: "https://grafana.example.com"
  grafanaLokiUid: "loki"
  grafanaSystemStatsPath: "/d/system-stats/system-stats"
  grafanaTraefikPath: "/d/traefik/traefik"
  argocd: "https://argocd.example.com"
  longhorn: "https://longhorn.example.com"
  scrutiny: "https://scrutiny.example.com"
  homeassistant: "https://ha.example.com"
  frigate: "https://frigate.example.com"
  esphome: "https://esphome.example.com"
  zigbee2mqtt: "https://z2m.example.com"
  traefik: "https://traefik.example.com"
  unifi: "https://unifi.example.com"
```

---

## Kubernetes Deployment & RBAC

### Runtime Notes
- **Non-Root & Read-Only Root**: The container runs as UID/GID `1000` (`node`), exposes `:8080` (`/healthz` readiness/liveness probe), and supports `readOnlyRootFilesystem: true`.
- **Persistent Storage**: Mount a persistent volume at `/data` (`DATA_DIR=/data`) for `dashboard.db` (issue history, snoozes, HA ignores, `ntfy` state, and admin audit log).
- **Ingress Authentication**: Terminate SSO auth at your ingress/reverse proxy and forward `X-Forwarded-User` to `cluster-dashboard`.
- **Service Links**: Set `enableServiceLinks: false` on the Pod spec if your cluster has a Kubernetes `Service` named `PORT` or similarly colliding env names.

### Minimal `ClusterRole`
For full live telemetry and mutating admin actions, bind a `ServiceAccount` to the following `ClusterRole` (for a strictly read-only deployment, omit `delete`, `patch`, and `jobs` `create`):

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: cluster-dashboard
rules:
  - apiGroups: [""]
    resources:
      - namespaces
      - events
      - persistentvolumeclaims
      - persistentvolumes
      - services
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list", "watch", "delete"]
  - apiGroups: [""]
    resources: ["nodes"]
    verbs: ["get", "list", "watch", "patch"]
  - apiGroups: ["apps"]
    resources: ["deployments", "statefulsets", "daemonsets"]
    verbs: ["get", "list", "watch", "patch"]
  - apiGroups: ["batch"]
    resources: ["cronjobs"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["batch"]
    resources: ["jobs"]
    verbs: ["get", "list", "watch", "create"]
  - apiGroups: ["metrics.k8s.io"]
    resources: ["nodes", "pods"]
    verbs: ["get", "list"]
  - apiGroups: ["argoproj.io"]
    resources: ["applications"]
    verbs: ["get", "list", "watch", "patch"]
  - apiGroups: ["longhorn.io"]
    resources: ["volumes"]
    verbs: ["get", "list", "watch", "patch"]
  - apiGroups: ["longhorn.io"]
    resources: ["nodes", "engines", "replicas"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["cert-manager.io"]
    resources: ["certificates"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["traefik.io"]
    resources: ["ingressroutes"]
    verbs: ["get", "list", "watch"]
```

---

## API Reference

| Method & Path | Access | Description |
| :--- | :--- | :--- |
| `GET /healthz` | Public | Liveness/readiness check with uptime, `overallStatus`, and collector states. |
| `GET /api/me` | Public | Returns resolved user and role (`admin` \| `viewer`). |
| `GET /api/snapshot` | Public | Current full `DashboardSnapshot` JSON. |
| `GET /api/stream` | Public | Server-Sent Events stream (`snapshot` + `update` events, 20s keepalive). |
| `GET /api/metrics/history?range=1h\|6h\|24h` | Public | Per-node CPU/mem/temp series and Traefik RPS history. |
| `GET /api/logs` | Public | Fetches pod/systemd logs from Loki or HA `system_log` (`type`, `namespace`, `pod`, `container`, `host`, `unit`, `filter`, `minutes`, `limit`). |
| `GET /api/audit` | Public | Recent admin action audit log entries (`limit`). |
| `GET /api/history` | Public | Recent resolved/active `issue_history` entries and HA ignore patterns. |
| `POST /api/actions/k8s/pod/delete` | Admin | Delete/restart a pod (`{ namespace, pod }`). |
| `POST /api/actions/k8s/workload/restart` | Admin | Trigger rollout restart (`{ kind, namespace, name }`). |
| `POST /api/actions/k8s/cronjob/trigger` | Admin | Create an immediate manual Job from a CronJob (`{ namespace, name }`). |
| `POST /api/actions/k8s/node/cordon` | Admin | Cordon or uncordon a node (`{ node, unschedulable }`). |
| `POST /api/actions/argocd/refresh` | Admin | Request an ArgoCD hard refresh (`{ name, namespace }`). |
| `POST /api/actions/argocd/sync` | Admin | Trigger an ArgoCD Application sync (`{ name, namespace }`). |
| `POST /api/actions/longhorn/volume` | Admin | Rebuild or salvage a Longhorn volume (`{ volume, operation }`). |
| `POST /api/actions/ha/integration/reload` | Admin | Reload a Home Assistant config entry (`{ entryId, title }`). |
| `POST /api/actions/ha/yaml/reload` | Admin | Reload HA YAML domains (`{ domain }`). |
| `POST /api/actions/ha/core/restart` | Admin | Restart Home Assistant Core. |
| `POST /api/actions/issue/snooze` | Admin | Snooze an issue (`{ issueId, minutes, reason }`). |
| `POST /api/actions/issue/unsnooze` | Admin | Remove an active snooze (`{ issueId }`). |
| `POST /api/actions/issue/ack` | Admin | Acknowledge or unacknowledge an issue (`{ issueId, ack }`). |
| `POST /api/actions/ha/ignore` | Admin | Add or remove a persisted HA ignore pattern (`{ pattern, remove, note }`). |
| `POST /api/actions/refresh` | Admin | Force an immediate poll across all collectors. |

---

## Build & Test

```bash
npm test
npm run build
docker build -t ghcr.io/cjd/cluster-dashboard:latest .
```

---

## License

Licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`). See [LICENSE](./LICENSE) for the full text.
