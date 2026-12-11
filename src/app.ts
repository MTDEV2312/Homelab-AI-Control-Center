import Fastify from "fastify";
import { registerServicesRoutes } from "./routes/services.ts";
import { registerToolsRoutes } from "./routes/tools.ts";
import { registerAssistantRoutes } from "./routes/assistant.ts";
import { registerOperationsRoutes } from "./routes/operations.ts";
import { registerIncidentsRoutes } from "./routes/incidents.ts";
import { registerUptimeKumaRoutes } from "./routes/uptimeKuma.ts";
import { registerN8nRoutes } from "./routes/n8n.ts";
import { registerMcpRoutes } from "./routes/mcp.ts";
import { registerEventsRoutes } from "./routes/events.ts";
import { registerAuthRoutes } from "./routes/auth.ts";
import { EventBus } from "./services/eventBus.ts";
import { ServiceManager } from "./services/serviceManager.ts";
import { ToolService } from "./services/toolService.ts";
import { AssistantService } from "./services/assistantService.ts";
import { OperationService } from "./services/operationService.ts";
import { IncidentService } from "./services/incidentService.ts";
import { UptimeKumaService } from "./services/uptimeKumaService.ts";
import { N8nService } from "./services/n8nService.ts";
import { McpService } from "./services/mcpService.ts";
import {
  AuthService,
  SESSION_COOKIE_NAME,
  parseCookieHeader,
} from "./services/authService.ts";
import {
  isAdmin,
  isHumanUser,
  isOperatorOrAdmin,
  verifyCsrfHeaders,
} from "./services/authz.ts";
import type { AuthPrincipal } from "./interfaces/auth.ts";
import type { LlmProvider } from "./interfaces/assistant.ts";
import type { UptimeKumaClient } from "./interfaces/uptimeKuma.ts";
import type { N8nClient } from "./interfaces/n8n.ts";
import type { ControlCenterRepository } from "./interfaces/repository.ts";
import type {
  DockerClient,
  Service,
  ServiceStatus,
  IntegrationHealth,
  ContainerMetrics,
} from "./interfaces/service.ts";

declare module "fastify" {
  interface FastifyRequest {
    authPrincipal: AuthPrincipal | null;
    authMethod: "cookie" | "bearer" | null;
  }
}

export {
  EventBus,
  AuthService,
};

export type {
  DockerClient,
  Service,
  ServiceStatus,
  IntegrationHealth,
  ContainerMetrics,
  LlmProvider,
  UptimeKumaClient,
  N8nClient,
  ControlCenterRepository,
  AuthPrincipal,
};

export interface AppOptions {
  dockerClient?: DockerClient;
  repository?: ControlCenterRepository;
  eventBus?: EventBus;
  sseHeartbeatMs?: number;
  serviceManager?: ServiceManager;
  toolService?: ToolService;
  assistantService?: AssistantService;
  operationService?: OperationService;
  incidentService?: IncidentService;
  uptimeKumaClient?: UptimeKumaClient;
  uptimeKumaService?: UptimeKumaService;
  n8nClient?: N8nClient;
  n8nService?: N8nService;
  mcpService?: McpService;
  llmProvider?: LlmProvider;
  authService?: AuthService;
  authEnabled?: boolean;
  bootstrapAdmin?: { username: string; password: string };
  sessionTtlHours?: number;
  cookieSecure?: boolean;
}

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isPublicRoute(method: string, pathname: string): boolean {
  if (method === "GET" && (pathname === "/api/health" || pathname === "/api/auth/status")) {
    return true;
  }
  if (
    method === "POST" &&
    (pathname === "/api/auth/setup" ||
      pathname === "/api/auth/login" ||
      pathname === "/api/auth/logout")
  ) {
    return true;
  }
  return false;
}

function authorizeRoute(
  method: string,
  pathname: string,
  principal: AuthPrincipal
): string | null {
  if (pathname.startsWith("/api/auth/users") || pathname.startsWith("/api/auth/tokens")) {
    return isAdmin(principal) ? null : "Admin role required";
  }
  if (pathname === "/api/auth/me") {
    return isHumanUser(principal) ? null : "Human user session required";
  }
  if (
    (method === "POST" && pathname === "/api/services") ||
    ((method === "PATCH" || method === "DELETE") && /^\/api\/services\/[^/]+$/.test(pathname))
  ) {
    return isAdmin(principal) ? null : "Admin role required";
  }
  if (
    (method === "POST" && /^\/api\/services\/[^/]+\/health-check$/.test(pathname)) ||
    (method === "POST" && pathname === "/api/incidents") ||
    (method === "PATCH" && pathname.startsWith("/api/incidents/")) ||
    (method === "POST" && /^\/api\/uptime-kuma\/monitors\/[^/]+\/link$/.test(pathname)) ||
    ((method === "POST" || method === "DELETE") &&
      /^\/api\/n8n\/executions\/[^/]+\/review$/.test(pathname))
  ) {
    return isOperatorOrAdmin(principal) ? null : "Operator or admin role required";
  }
  if (method === "POST" && pathname === "/api/assistant/diagnose") {
    return isHumanUser(principal) ? null : "Human user session required";
  }
  if (
    method === "GET" &&
    (pathname === "/api/operations/pending" || pathname === "/api/audit")
  ) {
    return isHumanUser(principal) ? null : "Human user session required";
  }
  if (method === "POST" && pathname === "/api/operations/request") {
    return isOperatorOrAdmin(principal) ? null : "Operator or admin role required";
  }
  if (method === "POST" && /^\/api\/operations\/[^/]+\/confirm$/.test(pathname)) {
    return isOperatorOrAdmin(principal) ? null : "Operator or admin role required";
  }
  return null;
}

export function buildApp(options: AppOptions = {}) {
  const app = Fastify();
  const eventBus = options.eventBus ?? new EventBus();
  const authService =
    options.authService ??
    new AuthService({
      repository: options.repository,
      bootstrapAdmin: options.bootstrapAdmin,
      sessionTtlHours: options.sessionTtlHours,
      cookieSecure: options.cookieSecure,
    });

  app.decorateRequest("authPrincipal", null);
  app.decorateRequest("authMethod", null);

  if (options.authEnabled !== false) {
    app.addHook("onRequest", async (request, reply) => {
      const pathname = request.url.split("?")[0] || "/";
      if (!pathname.startsWith("/api/")) {
        return;
      }

      const authHeader = request.headers.authorization;
      if (typeof authHeader === "string" && /^Bearer\s+/i.test(authHeader)) {
        const bearerToken = authHeader.replace(/^Bearer\s+/i, "").trim();
        request.authPrincipal = authService.authenticateBearerToken(bearerToken);
        request.authMethod = "bearer";
      } else {
        const cookies = parseCookieHeader(request.headers.cookie);
        const sessionToken = cookies[SESSION_COOKIE_NAME];
        if (sessionToken) {
          request.authPrincipal = authService.authenticateSessionToken(sessionToken);
          if (request.authPrincipal) {
            request.authMethod = "cookie";
          }
        }
      }

      const method = request.method.toUpperCase();
      if (isPublicRoute(method, pathname)) {
        if (
          method === "POST" &&
          pathname === "/api/auth/logout" &&
          request.authMethod === "cookie" &&
          !verifyCsrfHeaders(request.headers)
        ) {
          return reply.status(403).send({ error: "CSRF validation failed" });
        }
        return;
      }

      if (!request.authPrincipal) {
        return reply.status(401).send({ error: "Authentication required" });
      }

      if (
        request.authMethod === "cookie" &&
        MUTATING_METHODS.has(method) &&
        !verifyCsrfHeaders(request.headers)
      ) {
        return reply.status(403).send({ error: "CSRF validation failed" });
      }

      const denialReason = authorizeRoute(method, pathname, request.authPrincipal);
      if (denialReason) {
        return reply.status(403).send({ error: denialReason });
      }
    });
  }

  const serviceManager =
    options.serviceManager ??
    new ServiceManager({
      dockerClient: options.dockerClient,
      repository: options.repository,
      eventBus,
    });
  const toolService =
    options.toolService ?? new ToolService(serviceManager);
  const operationService =
    options.operationService ??
    new OperationService(serviceManager, options.repository, eventBus);
  const incidentService =
    options.incidentService ??
    new IncidentService(serviceManager, options.repository, eventBus);
  const uptimeKumaService =
    options.uptimeKumaService ??
    new UptimeKumaService({
      client: options.uptimeKumaClient,
      serviceManager,
      repository: options.repository,
      eventBus,
    });
  serviceManager.setUptimeKumaService(uptimeKumaService);
  const n8nService =
    options.n8nService ??
    new N8nService({
      client: options.n8nClient,
      repository: options.repository,
      eventBus,
    });
  serviceManager.setN8nService(n8nService);
  const mcpService =
    options.mcpService ??
    new McpService({ toolService, incidentService, operationService });
  const assistantService =
    options.assistantService ??
    new AssistantService({
      toolService,
      operationService,
      llmProvider: options.llmProvider,
    });

  registerAuthRoutes(app, { authService });
  registerServicesRoutes(app, {
    serviceManager,
    heartbeatMs: options.sseHeartbeatMs,
  });
  registerToolsRoutes(app, { toolService });
  registerAssistantRoutes(app, { assistantService });
  registerOperationsRoutes(app, { operationService });
  registerIncidentsRoutes(app, { incidentService });
  registerUptimeKumaRoutes(app, { uptimeKumaService });
  registerN8nRoutes(app, { n8nService });
  registerMcpRoutes(app, { mcpService });
  registerEventsRoutes(app, {
    eventBus,
    heartbeatMs: options.sseHeartbeatMs,
  });

  return app;
}
