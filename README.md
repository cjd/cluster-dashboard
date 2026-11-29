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

## Build & Test

```bash
npm test
npm run build
docker build -t ghcr.io/cjd/cluster-dashboard:2026.11.29 .
```
