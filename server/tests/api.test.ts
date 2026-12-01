import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp, type CreatedApp } from "../src/index.js";
import { loadConfig } from "../src/config.js";

describe("API integration, RBAC & audit log", () => {
  let created: CreatedApp;

  beforeEach(async () => {
    const cfg = loadConfig({
      MOCK_MODE: "true",
      ADMIN_USERS: "admin@example.com,admin",
    });
    created = await createApp({ config: cfg, dbPath: ":memory:" });
  });

  afterEach(async () => {
    await created.stop();
  });

  it("returns healthz and mock cluster snapshot", async () => {
    const health = await created.app.inject({ method: "GET", url: "/healthz" });
    expect(health.statusCode).toBe(200);
    expect(health.json().status).toBe("ok");

    const snapRes = await created.app.inject({ method: "GET", url: "/api/snapshot" });
    expect(snapRes.statusCode).toBe(200);
    const snap = snapRes.json();
    expect(snap.nodes).toHaveLength(6);
    expect(snap.issues.length).toBeGreaterThan(0);
    expect(snap.homeAssistant.energy.solarW).toBeTypeOf("number");
  });

  it("enforces admin vs viewer permissions using X-Forwarded-User", async () => {
    const viewerMe = await created.app.inject({
      method: "GET",
      url: "/api/me",
      headers: { "x-forwarded-user": "viewer@example.com" },
    });
    expect(viewerMe.json()).toEqual({ user: "viewer@example.com", role: "viewer" });

    const adminMe = await created.app.inject({
      method: "GET",
      url: "/api/me",
      headers: { "x-forwarded-user": "admin@example.com" },
    });
    expect(adminMe.json()).toEqual({ user: "admin@example.com", role: "admin" });

    // Viewer blocked from snoozing or mutating
    const forbidden = await created.app.inject({
      method: "POST",
      url: "/api/actions/issue/snooze",
      headers: { "x-forwarded-user": "viewer@example.com" },
      payload: { issueId: "ha:integration:cfg-tuya", minutes: 60 },
    });
    expect(forbidden.statusCode).toBe(403);

    // Admin allowed and recorded in audit log
    const allowed = await created.app.inject({
      method: "POST",
      url: "/api/actions/issue/snooze",
      headers: { "x-forwarded-user": "admin@example.com" },
      payload: { issueId: "ha:integration:cfg-tuya", minutes: 60 },
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().ok).toBe(true);

    const audit = await created.app.inject({ method: "GET", url: "/api/audit" });
    expect(audit.statusCode).toBe(200);
    const entries = audit.json().entries;
    expect(entries.length).toBe(1);
    expect(entries[0].user).toBe("admin@example.com");
    expect(entries[0].action).toBe("issue.snooze");
  });

  it("prevents anonymous admin access when MOCK_MODE=false", async () => {
    const prodCfg = loadConfig({
      MOCK_MODE: "false",
      ADMIN_USERS: "admin@example.com",
    });
    const prodApp = await createApp({
      config: prodCfg,
      dbPath: ":memory:",
      disableCollectors: true,
    });
    try {
      const me = await prodApp.app.inject({ method: "GET", url: "/api/me" });
      expect(me.json()).toEqual({ user: "anonymous", role: "viewer" });

      const act = await prodApp.app.inject({
        method: "POST",
        url: "/api/actions/refresh",
      });
      expect(act.statusCode).toBe(403);
    } finally {
      await prodApp.stop();
    }
  });

  it("prevents cordoning the last ready schedulable control-plane node", async () => {
    // Cordon first two control-plane nodes (allowed)
    const r1 = await created.app.inject({
      method: "POST",
      url: "/api/actions/k8s/node/cordon",
      headers: { "x-forwarded-user": "admin" },
      payload: { node: "node1", unschedulable: true },
    });
    expect(r1.statusCode).toBe(200);

    const r2 = await created.app.inject({
      method: "POST",
      url: "/api/actions/k8s/node/cordon",
      headers: { "x-forwarded-user": "admin" },
      payload: { node: "node2", unschedulable: true },
    });
    expect(r2.statusCode).toBe(200);

    // Third control-plane node must be refused
    const r3 = await created.app.inject({
      method: "POST",
      url: "/api/actions/k8s/node/cordon",
      headers: { "x-forwarded-user": "admin" },
      payload: { node: "node3", unschedulable: true },
    });
    expect(r3.statusCode).toBe(400);
    expect(r3.json().message).toContain("last ready schedulable control-plane node");
  });

  it("emits security headers on HTTP responses", async () => {
    const res = await created.app.inject({ method: "GET", url: "/healthz" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(res.headers["referrer-policy"]).toBe("same-origin");
    expect(res.headers["permissions-policy"]).toBe(
      "camera=(), microphone=(), geolocation=()"
    );
    expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
  });

  it("enforces CSRF and Content-Type protections on mutating actions", async () => {
    const crossSite = await created.app.inject({
      method: "POST",
      url: "/api/actions/refresh",
      headers: {
        "x-forwarded-user": "admin@example.com",
        "sec-fetch-site": "cross-site",
      },
    });
    expect(crossSite.statusCode).toBe(403);

    const noCors = await created.app.inject({
      method: "POST",
      url: "/api/actions/refresh",
      headers: {
        "x-forwarded-user": "admin@example.com",
        "sec-fetch-mode": "no-cors",
      },
    });
    expect(noCors.statusCode).toBe(403);

    const evilOrigin = await created.app.inject({
      method: "POST",
      url: "/api/actions/refresh",
      headers: {
        "x-forwarded-user": "admin@example.com",
        origin: "https://evil.example",
        host: "dash.example.com",
      },
    });
    expect(evilOrigin.statusCode).toBe(403);

    const wrongType = await created.app.inject({
      method: "POST",
      url: "/api/actions/refresh",
      headers: {
        "x-forwarded-user": "admin@example.com",
        "content-type": "text/plain",
      },
      payload: "plain-text",
    });
    expect(wrongType.statusCode).toBe(415);

    const cookieWithoutActionHeader = await created.app.inject({
      method: "POST",
      url: "/api/actions/refresh",
      headers: {
        "x-forwarded-user": "admin@example.com",
        cookie: "session=abc",
      },
    });
    expect(cookieWithoutActionHeader.statusCode).toBe(403);

    const validSameOrigin = await created.app.inject({
      method: "POST",
      url: "/api/actions/refresh",
      headers: {
        "x-forwarded-user": "admin@example.com",
        cookie: "session=abc",
        "x-cluster-pulse-action": "1",
        origin: "https://dash.example.com",
        host: "dash.example.com",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(validSameOrigin.statusCode).toBe(200);
    expect(validSameOrigin.json().ok).toBe(true);
  });

  it("requires valid target selectors on /api/logs and safe numeric limits", async () => {
    expect(
      (await created.app.inject({ method: "GET", url: "/api/logs?type=pod" })).statusCode
    ).toBe(400);
    expect(
      (
        await created.app.inject({
          method: "GET",
          url: "/api/logs?type=pod&pod=bad%22quote",
        })
      ).statusCode
    ).toBe(400);
    expect(
      (await created.app.inject({ method: "GET", url: "/api/logs?type=systemd" }))
        .statusCode
    ).toBe(400);

    const scopedPod = await created.app.inject({
      method: "GET",
      url: "/api/logs?type=pod&namespace=default&pod=nginx-0",
    });
    expect(scopedPod.statusCode).toBe(200);

    const haLogs = await created.app.inject({
      method: "GET",
      url: "/api/logs?type=ha",
    });
    expect(haLogs.statusCode).toBe(200);

    const auditNan = await created.app.inject({
      method: "GET",
      url: "/api/audit?limit=abc",
    });
    expect(auditNan.statusCode).toBe(200);
    expect(Array.isArray(auditNan.json().entries)).toBe(true);

    const historyNan = await created.app.inject({
      method: "GET",
      url: "/api/history?limit=NaN",
    });
    expect(historyNan.statusCode).toBe(200);
    expect(Array.isArray(historyNan.json().issues)).toBe(true);
  });

  it("validates HA YAML reload domains and rejects unsafe ignore regexes", async () => {
    const protoDomain = await created.app.inject({
      method: "POST",
      url: "/api/actions/ha/yaml/reload",
      headers: { "x-forwarded-user": "admin@example.com" },
      payload: { domain: "toString" },
    });
    expect(protoDomain.statusCode).toBe(400);

    const invalidDomain = await created.app.inject({
      method: "POST",
      url: "/api/actions/ha/yaml/reload",
      headers: { "x-forwarded-user": "admin@example.com" },
      payload: { domain: "invalid" },
    });
    expect(invalidDomain.statusCode).toBe(400);

    for (const badPattern of ["(a+)+$", "(?=a)+foo", "(a)\\1"]) {
      const badIgnore = await created.app.inject({
        method: "POST",
        url: "/api/actions/ha/ignore",
        headers: { "x-forwarded-user": "admin@example.com" },
        payload: { pattern: badPattern },
      });
      expect(badIgnore.statusCode).toBe(400);
    }

    const goodIgnore = await created.app.inject({
      method: "POST",
      url: "/api/actions/ha/ignore",
      headers: { "x-forwarded-user": "admin@example.com" },
      payload: {
        pattern: "^([^.]+\\.(office_)?device_|number\\.servo_[1-6]_position$)",
      },
    });
    expect(goodIgnore.statusCode).toBe(200);
  });
});
