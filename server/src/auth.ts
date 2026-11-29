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
  };
}
