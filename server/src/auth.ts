import type { FastifyReply, FastifyRequest } from "fastify";
import type { UserContext } from "@cluster-dashboard/shared";
import type { AppConfig } from "./config.js";

function readHeaderValue(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0]?.trim() || "";
  return (val || "").trim();
}

export function resolveUserContext(
  headers: FastifyRequest["headers"],
  config: AppConfig
): UserContext {
  const forwarded = readHeaderValue(headers["x-forwarded-user"]);
  const user = forwarded || (config.mockMode ? config.mockUser : "anonymous");
  const adminSet = new Set(config.adminUsers.map((u) => u.trim().toLowerCase()));
  const isKnownAdmin =
    Boolean(user) && user !== "anonymous" && adminSet.has(user.toLowerCase());

  return {
    user,
    role: isKnownAdmin ? "admin" : "viewer",
  };
}

export function createRequireAdmin(getConfig: () => AppConfig) {
  return async function requireAdmin(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    const ctx = resolveUserContext(request.headers, getConfig());
    if (ctx.role !== "admin") {
      reply.code(403).send({
        error: "Admin privileges required for mutating operations",
        user: ctx.user,
        role: ctx.role,
      });
      return;
    }

    const contentType = readHeaderValue(request.headers["content-type"]).toLowerCase();
    if (contentType && !contentType.startsWith("application/json")) {
      reply.code(415).send({ error: "Content-Type must be application/json" });
      return;
    }

    const secFetchSite = readHeaderValue(request.headers["sec-fetch-site"]).toLowerCase();
    if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
      reply.code(403).send({ error: "Cross-site request blocked" });
      return;
    }

    const secFetchMode = readHeaderValue(request.headers["sec-fetch-mode"]).toLowerCase();
    if (secFetchMode === "no-cors") {
      reply.code(403).send({ error: "Cross-site no-cors request blocked" });
      return;
    }

    const origin = readHeaderValue(request.headers["origin"]);
    if (origin) {
      const expectedHost = (
        readHeaderValue(request.headers["x-forwarded-host"]) ||
        readHeaderValue(request.headers["host"])
      )
        .split(",")[0]
        .trim()
        .toLowerCase();
      let originHost = "";
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        originHost = "";
      }
      if (!originHost || !expectedHost || originHost !== expectedHost) {
        reply.code(403).send({ error: "Request origin mismatch" });
        return;
      }
    }

    const cookie = readHeaderValue(request.headers["cookie"]);
    if (
      cookie &&
      !contentType.startsWith("application/json") &&
      readHeaderValue(request.headers["x-cluster-pulse-action"]) !== "1"
    ) {
      reply.code(403).send({
        error: "Missing required JSON content-type or action header",
      });
      return;
    }
  };
}
