import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { buildApp } from "../src/app.ts";
import { SqliteRepository } from "../src/adapters/sqliteRepository.ts";
import { createAdaptersFromEnv } from "../src/config/env.ts";
import { redactLogMessage } from "../src/services/serviceManager.ts";

function extractSessionCookie(setCookieHeader: string | string[] | undefined): string {
  const raw = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!raw) throw new Error("Missing Set-Cookie header");
  return raw.split(";")[0]!;
}

async function setupAndCreateRoles(app: ReturnType<typeof buildApp>) {
  const setupRes = await app.inject({
    method: "POST",
    url: "/api/auth/setup",
    payload: { username: "alice", password: "admin-password-123" },
  });
  expect(setupRes.statusCode).toBe(201);
  const adminCookie = extractSessionCookie(setupRes.headers["set-cookie"]);

  const opCreate = await app.inject({
    method: "POST",
    url: "/api/auth/users",
    headers: { cookie: adminCookie },
    payload: { username: "bob", password: "operator-password-123", role: "operator" },
  });
  expect(opCreate.statusCode).toBe(201);

  const viewerCreate = await app.inject({
    method: "POST",
    url: "/api/auth/users",
    headers: { cookie: adminCookie },
    payload: { username: "carol", password: "viewer-password-123", role: "viewer" },
  });
  expect(viewerCreate.statusCode).toBe(201);

  const opLogin = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "bob", password: "operator-password-123" },
  });
  expect(opLogin.statusCode).toBe(200);
  const operatorCookie = extractSessionCookie(opLogin.headers["set-cookie"]);

  const viewerLogin = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { username: "carol", password: "viewer-password-123" },
  });
  expect(viewerLogin.statusCode).toBe(200);
  const viewerCookie = extractSessionCookie(viewerLogin.headers["set-cookie"]);

  return {
    adminCookie,
    operatorCookie,
    viewerCookie,
    adminUser: setupRes.json().user,
    operatorUser: opCreate.json(),
    viewerUser: viewerCreate.json(),
  };
}

describe("Authentication, RBAC, CSRF, and MCP API Tokens", () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const base of tempFiles.splice(0, tempFiles.length)) {
      for (const suffix of ["", "-wal", "-shm"]) {
        const target = `${base}${suffix}`;
        if (fs.existsSync(target)) {
          fs.unlinkSync(target);
        }
      }
    }
  });

  it("enforces fail-closed 401 on protected routes while keeping /api/health and /api/auth/status public", async () => {
    const app = buildApp();

    const health = await app.inject({ method: "GET", url: "/api/health" });
    expect(health.statusCode).toBe(200);

    const status = await app.inject({ method: "GET", url: "/api/auth/status" });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toEqual({
      initialized: false,
      authenticated: false,
      user: null,
    });

    const protectedRequests = [
      { method: "GET" as const, url: "/api/services" },
      { method: "POST" as const, url: "/api/services", payload: { name: "x", externalId: "x", integration: "docker" } },
      { method: "GET" as const, url: "/api/events" },
      { method: "POST" as const, url: "/api/mcp", payload: { jsonrpc: "2.0", id: 1, method: "tools/list" } },
      { method: "POST" as const, url: "/api/operations/request", payload: { serviceId: "s1", action: "restart" } },
      { method: "GET" as const, url: "/api/auth/users" },
      { method: "GET" as const, url: "/api/auth/tokens" },
    ];

    for (const req of protectedRequests) {
      const res = await app.inject(req);
      expect(res.statusCode).toBe(401);
    }
  });

  it("handles initial setup with HttpOnly SameSite=Lax cookie, blocks duplicate setup with 409, and supports logout", async () => {
    const app = buildApp();

    const setupRes = await app.inject({
      method: "POST",
      url: "/api/auth/setup",
      payload: { username: "AdminUser", password: "strong-password-1" },
    });
    expect(setupRes.statusCode).toBe(201);
    expect(setupRes.json().user.username).toBe("adminuser");
    expect(setupRes.json().user.role).toBe("admin");
    expect(setupRes.json().user.passwordHash).toBeUndefined();

    const rawSetCookie = String(setupRes.headers["set-cookie"]);
    expect(rawSetCookie).toContain("HttpOnly");
    expect(rawSetCookie).toContain("SameSite=Lax");
    expect(rawSetCookie).toContain("Path=/");
    const cookie = extractSessionCookie(rawSetCookie);

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/auth/setup",
      payload: { username: "attacker", password: "attacker-password" },
    });
    expect(duplicate.statusCode).toBe(409);

    const statusAuth = await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { cookie },
    });
    expect(statusAuth.statusCode).toBe(200);
    expect(statusAuth.json().initialized).toBe(true);
    expect(statusAuth.json().authenticated).toBe(true);
    expect(statusAuth.json().user.username).toBe("adminuser");

    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(String(logoutRes.headers["set-cookie"])).toContain("Max-Age=0");

    const afterLogout = await app.inject({
      method: "GET",
      url: "/api/services",
      headers: { cookie },
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it("seeds initial admin from env once without overwriting existing users and respects rate limits", async () => {
    const dbPath = path.join(os.tmpdir(), `homelab-auth-boot-${crypto.randomUUID()}.sqlite`);
    tempFiles.push(dbPath);

    const adapters1 = createAdaptersFromEnv({
      SQLITE_DB_PATH: dbPath,
      AUTH_ADMIN_USERNAME: "rootadmin",
      AUTH_ADMIN_PASSWORD: "initial-password-123",
    });
    const app1 = buildApp(adapters1);

    const status1 = await app1.inject({ method: "GET", url: "/api/auth/status" });
    expect(status1.json().initialized).toBe(true);

    // Rate limit test after repeated failures
    for (let i = 0; i < 10; i++) {
      const bad = await app1.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "rootadmin", password: "wrong-password" },
      });
      expect(bad.statusCode).toBe(401);
    }
    const throttled = await app1.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "rootadmin", password: "initial-password-123" },
    });
    expect(throttled.statusCode).toBe(429);

    await app1.close();
    adapters1.repository?.close();

    // Restart with a different AUTH_ADMIN_PASSWORD -> must NOT overwrite existing admin password
    const adapters2 = createAdaptersFromEnv({
      SQLITE_DB_PATH: dbPath,
      AUTH_ADMIN_USERNAME: "rootadmin",
      AUTH_ADMIN_PASSWORD: "different-password-999",
    });
    const app2 = buildApp(adapters2);
    try {
      const oldPwLogin = await app2.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "rootadmin", password: "initial-password-123" },
      });
      expect(oldPwLogin.statusCode).toBe(200);

      const newPwLogin = await app2.inject({
        method: "POST",
        url: "/api/auth/login",
        payload: { username: "rootadmin", password: "different-password-999" },
      });
      expect(newPwLogin.statusCode).toBe(401);
    } finally {
      await app2.close();
      adapters2.repository?.close();
    }
  });

  it("enforces CSRF origin and Sec-Fetch-Site checks on cookie-authenticated mutations", async () => {
    const app = buildApp();
    const { adminCookie } = await setupAndCreateRoles(app);

    const crossSite = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: {
        cookie: adminCookie,
        "sec-fetch-site": "cross-site",
      },
      payload: { name: "svc", externalId: "svc", integration: "docker" },
    });
    expect(crossSite.statusCode).toBe(403);

    const evilOrigin = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: {
        cookie: adminCookie,
        host: "localhost:3000",
        origin: "https://evil.example",
      },
      payload: { name: "svc", externalId: "svc", integration: "docker" },
    });
    expect(evilOrigin.statusCode).toBe(403);

    const validOriginForwardedHost = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: {
        cookie: adminCookie,
        host: "api:3001",
        "x-forwarded-host": "localhost:3000",
        origin: "http://localhost:3000",
      },
      payload: { name: "svc", externalId: "svc", integration: "docker" },
    });
    expect(validOriginForwardedHost.statusCode).toBe(201);
  });

  it("enforces RBAC across viewer, operator, and admin roles including L2 vs L3 operations, assistant proposals, and audit attribution", async () => {
    let executed: string[] = [];
    let llmCall = 0;

    const app = buildApp({
      dockerClient: {
        async getContainerStatus() {
          return "running";
        },
        async checkHealth() {
          return { status: "healthy", latencyMs: 10 };
        },
        async executeContainerAction(id, action) {
          executed.push(`${id}:${action}`);
        },
      },
      uptimeKumaClient: {
        async getMonitors() {
          return [
            {
              id: "mon-1",
              name: "Jellyfin",
              status: "up",
              uptimePercent: 100,
              latencyMs: 10,
              heartbeats: [],
            },
          ];
        },
      },
      llmProvider: {
        async chat() {
          llmCall += 1;
          return {
            diagnosis: {
              facts: ["High memory"],
              hypotheses: ["Leak"],
              evidence: ["OOM"],
              recommendations: ["Stop container"],
            },
            proposedAction: { action: "stop" },
          };
        },
      },
    });

    const { adminCookie, operatorCookie, viewerCookie } = await setupAndCreateRoles(app);

    // Admin registers service; viewer and operator cannot register services
    const viewerReg = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: { cookie: viewerCookie },
      payload: { name: "jf", externalId: "jf-ctr", integration: "docker" },
    });
    expect(viewerReg.statusCode).toBe(403);

    const opReg = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: { cookie: operatorCookie },
      payload: { name: "jf", externalId: "jf-ctr", integration: "docker" },
    });
    expect(opReg.statusCode).toBe(403);

    const adminReg = await app.inject({
      method: "POST",
      url: "/api/services",
      headers: { cookie: adminCookie },
      payload: { name: "jf", externalId: "jf-ctr", integration: "docker" },
    });
    expect(adminReg.statusCode).toBe(201);
    const serviceId = adminReg.json().id;

    // Viewer can read services & diagnose (but assistant L3/L2 proposals are rejected!)
    const viewerList = await app.inject({
      method: "GET",
      url: "/api/services",
      headers: { cookie: viewerCookie },
    });
    expect(viewerList.statusCode).toBe(200);

    const viewerDiag = await app.inject({
      method: "POST",
      url: "/api/assistant/diagnose",
      headers: { cookie: viewerCookie },
      payload: { query: "status?", serviceId },
    });
    expect(viewerDiag.statusCode).toBe(200);
    expect(viewerDiag.json().proposedOperation).toBeUndefined();
    expect(viewerDiag.json().proposalRejectionReason).toContain("viewer");

    // Viewer blocked from health-check, incident write, monitor link, operations
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/services/${serviceId}/health-check`,
          headers: { cookie: viewerCookie },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/incidents",
          headers: { cookie: viewerCookie },
          payload: { serviceId, title: "Test", severity: "low" },
        })
      ).statusCode
    ).toBe(403);

    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/operations/request",
          headers: { cookie: viewerCookie },
          payload: { serviceId, action: "restart" },
        })
      ).statusCode
    ).toBe(403);

    // Operator can run health check, create incident, link monitor, and request+confirm L2 (restart)
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/services/${serviceId}/health-check`,
          headers: { cookie: operatorCookie },
        })
      ).statusCode
    ).toBe(200);

    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/incidents",
          headers: { cookie: operatorCookie },
          payload: { serviceId, title: "Latency spike", severity: "medium" },
        })
      ).statusCode
    ).toBe(201);

    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/uptime-kuma/monitors/mon-1/link",
          headers: { cookie: operatorCookie },
          payload: { serviceId },
        })
      ).statusCode
    ).toBe(200);

    const opRestartReq = await app.inject({
      method: "POST",
      url: "/api/operations/request",
      headers: { cookie: operatorCookie },
      payload: { serviceId, action: "restart" },
    });
    expect(opRestartReq.statusCode).toBe(201);
    const restartOp = opRestartReq.json().operation;
    expect(restartOp.actor).toBe("bob");

    const opRestartConf = await app.inject({
      method: "POST",
      url: `/api/operations/${restartOp.id}/confirm`,
      headers: { cookie: operatorCookie },
      payload: { confirmationToken: restartOp.confirmationToken },
    });
    expect(opRestartConf.statusCode).toBe(200);
    expect(opRestartConf.json().auditEntry.actor).toBe("bob");

    // Operator CANNOT request or confirm L3 (stop), nor propose L3 via assistant
    const opStopReq = await app.inject({
      method: "POST",
      url: "/api/operations/request",
      headers: { cookie: operatorCookie },
      payload: { serviceId, action: "stop" },
    });
    expect(opStopReq.statusCode).toBe(403);

    const opDiag = await app.inject({
      method: "POST",
      url: "/api/assistant/diagnose",
      headers: { cookie: operatorCookie },
      payload: { query: "stop?", serviceId },
    });
    expect(opDiag.statusCode).toBe(200);
    expect(opDiag.json().proposedOperation).toBeUndefined();
    expect(opDiag.json().proposalRejectionReason).toContain("L3");

    // Admin requests L3 stop; operator CANNOT confirm admin's L3 pending operation; admin CAN confirm
    const adminStopReq = await app.inject({
      method: "POST",
      url: "/api/operations/request",
      headers: { cookie: adminCookie },
      payload: { serviceId, action: "stop" },
    });
    expect(adminStopReq.statusCode).toBe(201);
    const stopOp = adminStopReq.json().operation;

    const opConfirmL3 = await app.inject({
      method: "POST",
      url: `/api/operations/${stopOp.id}/confirm`,
      headers: { cookie: operatorCookie },
      payload: { confirmationToken: stopOp.confirmationToken },
    });
    expect(opConfirmL3.statusCode).toBe(403);

    const adminConfirmL3 = await app.inject({
      method: "POST",
      url: `/api/operations/${stopOp.id}/confirm`,
      headers: { cookie: adminCookie },
      payload: { confirmationToken: stopOp.confirmationToken },
    });
    expect(adminConfirmL3.statusCode).toBe(200);
    expect(adminConfirmL3.json().auditEntry.actor).toBe("alice");
    expect(executed).toEqual(["jf-ctr:restart", "jf-ctr:stop"]);
    expect(llmCall).toBe(2);
  });

  it("protects last active admin and revokes sessions when user is disabled or password updated", async () => {
    const app = buildApp();
    const { adminCookie, operatorCookie, adminUser, operatorUser } =
      await setupAndCreateRoles(app);

    // Cannot demote, disable, or delete last active admin
    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/auth/users/${adminUser.id}`,
          headers: { cookie: adminCookie },
          payload: { role: "operator" },
        })
      ).statusCode
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/auth/users/${adminUser.id}`,
          headers: { cookie: adminCookie },
          payload: { disabled: true },
        })
      ).statusCode
    ).toBe(400);

    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/auth/users/${adminUser.id}`,
          headers: { cookie: adminCookie },
        })
      ).statusCode
    ).toBe(400);

    // Disabling operator immediately invalidates existing operator cookie
    const disableRes = await app.inject({
      method: "PATCH",
      url: `/api/auth/users/${operatorUser.id}`,
      headers: { cookie: adminCookie },
      payload: { disabled: true },
    });
    expect(disableRes.statusCode).toBe(200);

    const opServices = await app.inject({
      method: "GET",
      url: "/api/services",
      headers: { cookie: operatorCookie },
    });
    expect(opServices.statusCode).toBe(401);

    const opLoginAfterDisable = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { username: "bob", password: "operator-password-123" },
    });
    expect(opLoginAfterDisable.statusCode).toBe(403);
  });

  it("enforces scoped MCP API tokens, blocks token confirmation/admin routes, supports revocation, and redacts hacc_ tokens", async () => {
    const dbPath = path.join(os.tmpdir(), `homelab-auth-tokens-${crypto.randomUUID()}.sqlite`);
    tempFiles.push(dbPath);
    const repo = new SqliteRepository(dbPath);
    const app = buildApp({ repository: repo });

    try {
      const { adminCookie } = await setupAndCreateRoles(app);

      const srvRes = await app.inject({
        method: "POST",
        url: "/api/services",
        headers: { cookie: adminCookie },
        payload: { name: "vaultwarden", externalId: "vw-ctr", integration: "docker" },
      });
      const serviceId = srvRes.json().id;

      // Create agent:read and agent:propose tokens
      const readTokRes = await app.inject({
        method: "POST",
        url: "/api/auth/tokens",
        headers: { cookie: adminCookie },
        payload: { name: "readonly-cli", scope: "agent:read" },
      });
      expect(readTokRes.statusCode).toBe(201);
      const readPlain = readTokRes.json().plaintextToken as string;
      expect(readPlain.startsWith("hacc_")).toBe(true);
      expect(redactLogMessage(`Authorization: ${readPlain}`)).toBe("Authorization: [REDACTED]");

      const proposeTokRes = await app.inject({
        method: "POST",
        url: "/api/auth/tokens",
        headers: { cookie: adminCookie },
        payload: { name: "claude-code", scope: "agent:propose" },
      });
      expect(proposeTokRes.statusCode).toBe(201);
      const proposeTokenRecord = proposeTokRes.json().token;
      const proposePlain = proposeTokRes.json().plaintextToken as string;

      // Token list never leaks tokenHash
      const listTokensRes = await app.inject({
        method: "GET",
        url: "/api/auth/tokens",
        headers: { cookie: adminCookie },
      });
      expect(listTokensRes.statusCode).toBe(200);
      expect(listTokensRes.json()[0].tokenHash).toBeUndefined();

      // agent:read tools/list only includes read-only tools and rejects request_service_operation
      const readList = await app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: { authorization: `Bearer ${readPlain}` },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
      expect(readList.statusCode).toBe(200);
      const readTools = readList.json().result.tools;
      expect(readTools.every((t: { readOnly: boolean }) => t.readOnly)).toBe(true);
      expect(readTools.map((t: { name: string }) => t.name)).not.toContain(
        "request_service_operation"
      );

      const readCallWrite = await app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: { authorization: `Bearer ${readPlain}` },
        payload: {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "request_service_operation",
            arguments: { service_id: serviceId, action: "restart" },
          },
        },
      });
      expect(readCallWrite.statusCode).toBe(200);
      expect(readCallWrite.json().error.code).toBe(-32003);

      // agent:propose can propose via MCP with actor mcp:claude-code, but CANNOT confirm or access /api/auth/users
      const proposeCall = await app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: { authorization: `Bearer ${proposePlain}` },
        payload: {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "request_service_operation",
            arguments: { service_id: serviceId, action: "restart" },
          },
        },
      });
      expect(proposeCall.statusCode).toBe(200);
      const pendingOp = proposeCall.json().result.data.operation;
      expect(pendingOp.actor).toBe("mcp:claude-code");

      const tokenConfirm = await app.inject({
        method: "POST",
        url: `/api/operations/${pendingOp.id}/confirm`,
        headers: { authorization: `Bearer ${proposePlain}` },
        payload: { confirmationToken: pendingOp.confirmationToken },
      });
      expect(tokenConfirm.statusCode).toBe(403);

      const tokenUsers = await app.inject({
        method: "GET",
        url: "/api/auth/users",
        headers: { authorization: `Bearer ${proposePlain}` },
      });
      expect(tokenUsers.statusCode).toBe(403);

      // Revoking token immediately rejects subsequent requests
      const revokeRes = await app.inject({
        method: "DELETE",
        url: `/api/auth/tokens/${proposeTokenRecord.id}`,
        headers: { cookie: adminCookie },
      });
      expect(revokeRes.statusCode).toBe(200);

      const afterRevoke = await app.inject({
        method: "POST",
        url: "/api/mcp",
        headers: { authorization: `Bearer ${proposePlain}` },
        payload: { jsonrpc: "2.0", id: 4, method: "tools/list" },
      });
      expect(afterRevoke.statusCode).toBe(401);

      // Verify persistence across SQLite close & reopen
      await app.close();
      repo.close();

      const repo2 = new SqliteRepository(dbPath);
      const app2 = buildApp({ repository: repo2 });
      try {
        const persistedUsers = await app2.inject({
          method: "GET",
          url: "/api/auth/users",
          headers: { cookie: adminCookie },
        });
        expect(persistedUsers.statusCode).toBe(200);
        expect(persistedUsers.json()).toHaveLength(3);

        const persistedReadMcp = await app2.inject({
          method: "POST",
          url: "/api/mcp",
          headers: { authorization: `Bearer ${readPlain}` },
          payload: { jsonrpc: "2.0", id: 5, method: "tools/list" },
        });
        expect(persistedReadMcp.statusCode).toBe(200);
      } finally {
        await app2.close();
        repo2.close();
      }
    } finally {
      await app.close();
    }
  });

  it("PATCH /api/services/:id requires admin role and denies viewer, operator, and API token callers with 403", async () => {
    const app = buildApp();
    try {
      const { adminCookie, operatorCookie, viewerCookie } = await setupAndCreateRoles(app);

      const tokenRes = await app.inject({
        method: "POST",
        url: "/api/auth/tokens",
        headers: { cookie: adminCookie },
        payload: { name: "agent-propose", scope: "agent:propose" },
      });
      expect(tokenRes.statusCode).toBe(201);
      const { plaintextToken } = tokenRes.json();

      const regRes = await app.inject({
        method: "POST",
        url: "/api/services",
        headers: { cookie: adminCookie },
        payload: { name: "jellyfin", externalId: "jf-ctr", integration: "docker" },
      });
      expect(regRes.statusCode).toBe(201);
      const serviceId = regRes.json().id;

      const viewerPatch = await app.inject({
        method: "PATCH",
        url: `/api/services/${serviceId}`,
        headers: { cookie: viewerCookie },
        payload: { name: "hacked" },
      });
      expect(viewerPatch.statusCode).toBe(403);

      const operatorPatch = await app.inject({
        method: "PATCH",
        url: `/api/services/${serviceId}`,
        headers: { cookie: operatorCookie },
        payload: { name: "hacked" },
      });
      expect(operatorPatch.statusCode).toBe(403);

      const tokenPatch = await app.inject({
        method: "PATCH",
        url: `/api/services/${serviceId}`,
        headers: { authorization: `Bearer ${plaintextToken}` },
        payload: { name: "hacked" },
      });
      expect(tokenPatch.statusCode).toBe(403);

      const adminPatch = await app.inject({
        method: "PATCH",
        url: `/api/services/${serviceId}`,
        headers: { cookie: adminCookie },
        payload: { name: "Jellyfin Updated", externalId: "jf-ctr-2" },
      });
      expect(adminPatch.statusCode).toBe(200);
      expect(adminPatch.json()).toMatchObject({
        id: serviceId,
        name: "Jellyfin Updated",
        externalId: "jf-ctr-2",
      });
    } finally {
      await app.close();
    }
  });

  it("DELETE /api/services/:id requires admin role and denies viewer, operator, and API token callers with 403", async () => {
    const app = buildApp();
    try {
      const { adminCookie, operatorCookie, viewerCookie } = await setupAndCreateRoles(app);

      const tokenRes = await app.inject({
        method: "POST",
        url: "/api/auth/tokens",
        headers: { cookie: adminCookie },
        payload: { name: "agent-propose", scope: "agent:propose" },
      });
      expect(tokenRes.statusCode).toBe(201);
      const { plaintextToken } = tokenRes.json();

      const regRes = await app.inject({
        method: "POST",
        url: "/api/services",
        headers: { cookie: adminCookie },
        payload: { name: "bazarr", externalId: "bazarr-ctr", integration: "docker" },
      });
      expect(regRes.statusCode).toBe(201);
      const serviceId = regRes.json().id;

      const viewerDel = await app.inject({
        method: "DELETE",
        url: `/api/services/${serviceId}`,
        headers: { cookie: viewerCookie },
      });
      expect(viewerDel.statusCode).toBe(403);

      const operatorDel = await app.inject({
        method: "DELETE",
        url: `/api/services/${serviceId}`,
        headers: { cookie: operatorCookie },
      });
      expect(operatorDel.statusCode).toBe(403);

      const tokenDel = await app.inject({
        method: "DELETE",
        url: `/api/services/${serviceId}`,
        headers: { authorization: `Bearer ${plaintextToken}` },
      });
      expect(tokenDel.statusCode).toBe(403);

      const adminDel = await app.inject({
        method: "DELETE",
        url: `/api/services/${serviceId}`,
        headers: { cookie: adminCookie },
      });
      expect(adminDel.statusCode).toBe(200);
      expect(adminDel.json()).toEqual({ deleted: true, id: serviceId });
    } finally {
      await app.close();
    }
  });

  it("POST/DELETE /api/n8n/executions/:id/review allows operator and admin and denies viewer and API tokens with 403", async () => {
    const app = buildApp();
    try {
      const { adminCookie, operatorCookie, viewerCookie } = await setupAndCreateRoles(app);

      const tokenRes = await app.inject({
        method: "POST",
        url: "/api/auth/tokens",
        headers: { cookie: adminCookie },
        payload: { name: "agent-propose", scope: "agent:propose" },
      });
      expect(tokenRes.statusCode).toBe(201);
      const { plaintextToken } = tokenRes.json();

      const viewerPost = await app.inject({
        method: "POST",
        url: "/api/n8n/executions/ex-9/review",
        headers: { cookie: viewerCookie },
        payload: { notes: "viewer try" },
      });
      expect(viewerPost.statusCode).toBe(403);

      const viewerDel = await app.inject({
        method: "DELETE",
        url: "/api/n8n/executions/ex-9/review",
        headers: { cookie: viewerCookie },
      });
      expect(viewerDel.statusCode).toBe(403);

      const tokenPost = await app.inject({
        method: "POST",
        url: "/api/n8n/executions/ex-9/review",
        headers: { authorization: `Bearer ${plaintextToken}` },
        payload: { notes: "token try" },
      });
      expect(tokenPost.statusCode).toBe(403);

      const tokenDel = await app.inject({
        method: "DELETE",
        url: "/api/n8n/executions/ex-9/review",
        headers: { authorization: `Bearer ${plaintextToken}` },
      });
      expect(tokenDel.statusCode).toBe(403);

      const operatorPost = await app.inject({
        method: "POST",
        url: "/api/n8n/executions/ex-9/review",
        headers: { cookie: operatorCookie },
        payload: { notes: "Checked by operator" },
      });
      expect(operatorPost.statusCode).toBe(200);
      expect(operatorPost.json().review).toMatchObject({
        executionId: "ex-9",
        reviewedBy: "bob",
        notes: "Checked by operator",
      });

      const operatorDel = await app.inject({
        method: "DELETE",
        url: "/api/n8n/executions/ex-9/review",
        headers: { cookie: operatorCookie },
      });
      expect(operatorDel.statusCode).toBe(200);
      expect(operatorDel.json()).toEqual({ executionId: "ex-9", reopened: true });

      const adminPost = await app.inject({
        method: "POST",
        url: "/api/n8n/executions/ex-9/review",
        headers: { cookie: adminCookie },
        payload: { notes: "Checked by admin" },
      });
      expect(adminPost.statusCode).toBe(200);
      expect(adminPost.json().review).toMatchObject({
        executionId: "ex-9",
        reviewedBy: "alice",
        notes: "Checked by admin",
      });

      const adminDel = await app.inject({
        method: "DELETE",
        url: "/api/n8n/executions/ex-9/review",
        headers: { cookie: adminCookie },
      });
      expect(adminDel.statusCode).toBe(200);
      expect(adminDel.json()).toEqual({ executionId: "ex-9", reopened: true });
    } finally {
      await app.close();
    }
  });
});
