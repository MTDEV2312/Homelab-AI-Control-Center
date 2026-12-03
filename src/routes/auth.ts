import type { FastifyInstance, FastifyRequest } from "fastify";
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
  parseCookieHeader,
  type AuthService,
} from "../services/authService.ts";
import type { ApiTokenScope, UserRole } from "../interfaces/auth.ts";

function isSecureCookieRequest(request: FastifyRequest, configuredSecure: boolean): boolean {
  if (configuredSecure) return true;
  const proto = request.headers["x-forwarded-proto"];
  if (typeof proto === "string") {
    return proto.split(",")[0]?.trim().toLowerCase() === "https";
  }
  return false;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  options: { authService: AuthService }
) {
  const { authService } = options;

  app.get("/api/auth/status", async (request) => {
    const initialized = authService.isInitialized();
    const principal = request.authPrincipal;
    if (!principal || principal.kind !== "user") {
      return {
        initialized,
        authenticated: false,
        user: null,
      };
    }
    const user = authService.getPublicUserById(principal.userId);
    return {
      initialized,
      authenticated: Boolean(user),
      user,
    };
  });

  app.post<{ Body: { username?: string; password?: string } }>(
    "/api/auth/setup",
    async (request, reply) => {
      const { username, password } = request.body || {};
      if (!username || !password) {
        return reply.status(400).send({ error: "Username and password are required" });
      }

      const result = authService.setupInitialAdmin(username, password);
      if ("error" in result) {
        return reply.status(result.code).send({ error: result.error });
      }

      const secure = isSecureCookieRequest(request, authService.getCookieSecure());
      reply.header(
        "Set-Cookie",
        buildSessionCookie(result.sessionToken, {
          maxAgeSec: authService.getSessionMaxAgeSec(),
          secure,
        })
      );
      return reply.status(201).send({ user: result.user });
    }
  );

  app.post<{ Body: { username?: string; password?: string } }>(
    "/api/auth/login",
    async (request, reply) => {
      const { username, password } = request.body || {};
      if (!username || !password) {
        return reply.status(400).send({ error: "Username and password are required" });
      }

      const clientKey = request.ip || "default";
      const result = authService.login(username, password, clientKey);
      if ("error" in result) {
        return reply.status(result.code).send({ error: result.error });
      }

      const secure = isSecureCookieRequest(request, authService.getCookieSecure());
      reply.header(
        "Set-Cookie",
        buildSessionCookie(result.sessionToken, {
          maxAgeSec: authService.getSessionMaxAgeSec(),
          secure,
        })
      );
      return reply.status(200).send({ user: result.user });
    }
  );

  app.post("/api/auth/logout", async (request, reply) => {
    const cookies = parseCookieHeader(request.headers.cookie);
    authService.logout(cookies[SESSION_COOKIE_NAME]);
    const secure = isSecureCookieRequest(request, authService.getCookieSecure());
    reply.header("Set-Cookie", buildClearSessionCookie(secure));
    return reply.status(200).send({ ok: true });
  });

  app.get("/api/auth/me", async (request, reply) => {
    if (!request.authPrincipal || request.authPrincipal.kind !== "user") {
      return reply.status(403).send({ error: "Human user session required" });
    }
    const user = authService.getPublicUserById(request.authPrincipal.userId);
    if (!user) {
      return reply.status(401).send({ error: "Authentication required" });
    }
    return { user };
  });

  app.get("/api/auth/users", async () => {
    return authService.listUsers();
  });

  app.post<{ Body: { username?: string; password?: string; role?: UserRole } }>(
    "/api/auth/users",
    async (request, reply) => {
      const { username, password, role } = request.body || {};
      if (!username || !password || !role) {
        return reply.status(400).send({ error: "Missing required fields: username, password, role" });
      }
      const result = authService.createUser({ username, password, role });
      if ("error" in result) {
        return reply.status(result.code).send({ error: result.error });
      }
      return reply.status(201).send(result.user);
    }
  );

  app.patch<{
    Params: { id: string };
    Body: { role?: UserRole; disabled?: boolean; password?: string };
  }>("/api/auth/users/:id", async (request, reply) => {
    const result = authService.updateUser(request.params.id, request.body || {});
    if ("error" in result) {
      return reply.status(result.code).send({ error: result.error });
    }
    return reply.status(200).send(result.user);
  });

  app.delete<{ Params: { id: string } }>("/api/auth/users/:id", async (request, reply) => {
    const actorUserId =
      request.authPrincipal?.kind === "user" ? request.authPrincipal.userId : "";
    const result = authService.deleteUser(request.params.id, actorUserId);
    if ("error" in result) {
      return reply.status(result.code).send({ error: result.error });
    }
    return reply.status(204).send();
  });

  app.get("/api/auth/tokens", async () => {
    return authService.listApiTokens();
  });

  app.post<{ Body: { name?: string; scope?: ApiTokenScope; expiresInDays?: number } }>(
    "/api/auth/tokens",
    async (request, reply) => {
      const { name, scope, expiresInDays } = request.body || {};
      if (!name || !scope) {
        return reply.status(400).send({ error: "Missing required fields: name and scope" });
      }
      const createdBy =
        request.authPrincipal?.kind === "user" ? request.authPrincipal.userId : "";
      if (!createdBy) {
        return reply.status(403).send({ error: "Admin user session required" });
      }
      const result = authService.createApiToken({ name, scope, createdBy, expiresInDays });
      if ("error" in result) {
        return reply.status(result.code).send({ error: result.error });
      }
      return reply.status(201).send(result);
    }
  );

  app.delete<{ Params: { id: string } }>("/api/auth/tokens/:id", async (request, reply) => {
    const result = authService.revokeApiToken(request.params.id);
    if ("error" in result) {
      return reply.status(result.code).send({ error: result.error });
    }
    return reply.status(200).send(result);
  });
}
