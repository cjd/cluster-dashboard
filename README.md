# Cluster Pulse (`cluster-dashboard`)

Live, actionable NOC dashboard for K3s, Home Assistant, and host/network telemetry.

## Architecture

- **Workspaces**: `packages/shared` (TypeScript contracts), `server` (Fastify + SSE + SQLite + K8s/InfluxDB/Loki/HA/Scrutiny/CrowdSec collectors + admin actions), `web` (React 19 + Vite + Tailwind dark NOC SPA built into `server/public`).
- **Live Streaming**: Server-Sent Events (`/api/stream`) with 20s keepalive.
- **Auth & Safety**: Reads `X-Forwarded-User` injected by `traefik-sso`. Only users listed in `adminUsers` can invoke mutating actions; all actions require UI confirmation and are written to SQLite `audit_log`.

## Local Development (`MOCK_MODE`)

```bash
npm install
npm run dev:mock   # Backend on :8080 with realistic simulated cluster + faults
npm run dev:web    # Vite dev server on :5173 proxying /api -> :8080
```

## Configuration

All environment-specific endpoints, thresholds, ignore patterns, and deep links are configured externally via environment variables or a mounted YAML file (`CONFIG_PATH`):

- `CONFIG_PATH`: Path to an optional YAML configuration file (hot-reloaded every 10s). Supports `adminUsers`, `thresholds`, `nodeOverrides`, `cronJobMaxAgeHours`, `haIgnorePatterns`, `esphomeIgnoreDevices`, `ntfy`, `probes.registryProxyHost`, `volsyncAnnotation`, and `deepLinks`.
- `ADMIN_USERS`: Comma-separated admin identities matched against `X-Forwarded-User`.
- `NUT_HOST` / `NUT_PORT` / `NUT_ENABLED`: Optional NUT UPS TCP host/port (disabled when `NUT_HOST` is unset).
- `REGISTRY_PROXY_HOST`: Optional host/IP exposing pull-through registry caches on ports `5000`, `5001`, and `5002`.
- `VOLSYNC_ANNOTATION`: Pod annotation key inspected for VolSync sidecar backup coverage (defaults to `volsync.io/sync`).
- `deepLinks`: Base URLs plus optional `grafanaLokiUid` (default `"loki"`), `grafanaSystemStatsPath` (default `"/d/system-stats/system-stats"`), and `grafanaTraefikPath` (default `"/d/traefik/traefik"`).

## Build & Test

```bash
npm test
npm run build
docker build -t ghcr.io/cjd/cluster-dashboard:2026.11.29 .
```
