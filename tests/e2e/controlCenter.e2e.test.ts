import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { buildApp } from "../../src/app.ts";
import { createAdaptersFromEnv } from "../../src/config/env.ts";

interface SsePacket {
  id: string;
  event: string;
  data: any;
}

function encodeDockerFrame(streamType: 1 | 2, text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const header = Buffer.alloc(8);
  header[0] = streamType;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

function startHttpMock(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    bodyText: string
  ) => void | Promise<void>
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", async () => {
        const bodyText = Buffer.concat(chunks).toString("utf8");
        await handler(req, res, bodyText);
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}

function connectSseStream(url: string, cookie?: string) {
  const events: SsePacket[] = [];
  let buffer = "";
  let req: http.ClientRequest;
  let resRef: http.IncomingMessage | null = null;

  const ready = new Promise<void>((resolve, reject) => {
    req = http.get(
      url,
      cookie ? { headers: { Cookie: cookie } } : {},
      (res) => {
      resRef = res;
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          if (!frame.trim() || frame.startsWith(":")) continue;
          let id = "";
          let event = "";
          let dataRaw = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("id:")) id = line.slice(3).trim();
            else if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) dataRaw += line.slice(5).trim();
          }
          if (event && dataRaw) {
            events.push({ id, event, data: JSON.parse(dataRaw) });
          }
        }
      });
      resolve();
    });
    req.on("error", reject);
  });

  async function waitForEvent(
    type: string,
    predicate?: (ev: SsePacket) => boolean,
    timeoutMs = 3000
  ): Promise<SsePacket> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const match = events.find(
        (e) => e.event === type && (!predicate || predicate(e))
      );
      if (match) return match;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(
      `Timed out waiting for SSE event "${type}". Received: ${events.map((e) => e.event).join(", ")}`
    );
  }

  return {
    ready,
    events,
    waitForEvent,
    close: () => {
      resRef?.destroy();
      req?.destroy();
    },
  };
}

describe("Homelab AI Control Center Integrated End-to-End Flow", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("exercises full REST, SSE, Docker, Uptime Kuma, n8n, LLM, MCP, Operations, Incidents, and SQLite persistence", async () => {
    let containerRestartCount = 0;
    let llmCallCount = 0;

    // 1. Mock Docker Engine API
    const dockerMock = await startHttpMock((req, res) => {
      const url = req.url || "";
      if (req.method === "GET" && url === "/containers/vaultwarden-ctr/json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            State: {
              Running: true,
              Status: "running",
              StartedAt: new Date(Date.now() - 120_000).toISOString(),
            },
          })
        );
        return;
      }

      if (req.method === "GET" && url.startsWith("/containers/vaultwarden-ctr/stats")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            cpu_stats: {
              cpu_usage: { total_usage: 200_000_000, percpu_usage: [100_000_000, 100_000_000] },
              system_cpu_usage: 2_000_000_000,
              online_cpus: 2,
            },
            precpu_stats: {
              cpu_usage: { total_usage: 100_000_000 },
              system_cpu_usage: 1_000_000_000,
            },
            memory_stats: {
              usage: 256 * 1024 * 1024,
              limit: 1024 * 1024 * 1024,
              stats: { cache: 16 * 1024 * 1024 },
            },
          })
        );
        return;
      }

      if (req.method === "GET" && url.startsWith("/containers/vaultwarden-ctr/logs")) {
        const frame1 = encodeDockerFrame(
          1,
          "2026-11-28T15:00:00.000Z Server started with Bearer super-secret-token\n"
        );
        const frame2 = encodeDockerFrame(
          2,
          "2026-11-28T15:01:00.000Z ERROR database pool timeout\n"
        );
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.concat([frame1, frame2]));
        return;
      }

      if (req.method === "POST" && url === "/containers/vaultwarden-ctr/restart") {
        containerRestartCount += 1;
        res.writeHead(204);
        res.end();
        return;
      }

      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => dockerMock.close());

    // 2. Mock Uptime Kuma Status Page API
    const kumaMock = await startHttpMock((req, res) => {
      if (req.url === "/api/status-page/homelab") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            publicGroupList: [
              {
                id: 1,
                name: "Core",
                monitorList: [{ id: 42, name: "Vaultwarden Public" }],
              },
            ],
          })
        );
        return;
      }

      if (req.url === "/api/status-page/heartbeat/homelab") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            heartbeatList: {
              "42": [
                { status: 1, time: "2026-11-28T15:00:00Z", ping: 18, msg: "200 OK" },
              ],
            },
            uptimeList: { "42_24": 0.995 },
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => kumaMock.close());

    // 3. Mock n8n REST API
    const n8nMock = await startHttpMock((req, res) => {
      if (req.headers["x-n8n-api-key"] !== "n8n-e2e-key") {
        res.writeHead(401);
        res.end(JSON.stringify({ message: "Unauthorized" }));
        return;
      }

      if (req.url?.startsWith("/api/v1/workflows")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "wf-backup",
                name: "Nightly Vaultwarden Backup",
                active: true,
                updatedAt: "2026-11-28T12:00:00Z",
              },
            ],
          })
        );
        return;
      }

      if (req.url?.startsWith("/api/v1/executions")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "ex-99",
                workflowId: "wf-backup",
                status: "crashed",
                startedAt: "2026-11-28T13:00:00Z",
                stoppedAt: "2026-11-28T13:00:10Z",
                data: {
                  resultData: {
                    error: { message: "Webhook failed with token=secret-n8n-123" },
                  },
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => n8nMock.close());

    // 4. Mock OpenAI-compatible LLM API
    const llmMock = await startHttpMock((req, res, bodyText) => {
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        llmCallCount += 1;
        const parsed = JSON.parse(bodyText);
        const userMessage = parsed.messages?.find((m: any) => m.role === "user")?.content || "";
        const contextPayload = JSON.parse(userMessage);

        let contentObj: any;
        if (llmCallCount === 1) {
          contentObj = {
            toolCall: {
              tool: "search_logs",
              parameters: {
                service_id: contextPayload.serviceId,
                query: "error",
              },
            },
          };
        } else {
          contentObj = {
            diagnosis: {
              facts: ["Container logs report database pool timeout"],
              hypotheses: ["Transient SQLite lock or stale connection pool"],
              evidence: ["ERROR database pool timeout"],
              recommendations: ["Restart vaultwarden container with human approval"],
            },
            proposedAction: {
              action: "restart",
              serviceId: contextPayload.serviceId,
            },
          };
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: JSON.stringify(contentObj),
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
    cleanups.push(() => llmMock.close());

    // 5. Real SQLite DB + Env wiring
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "homelab-e2e-"));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const dbPath = path.join(tmpDir, "control-center.db");

    const env: NodeJS.ProcessEnv = {
      SQLITE_DB_PATH: dbPath,
      DOCKER_HOST: dockerMock.url,
      UPTIME_KUMA_URL: kumaMock.url,
      UPTIME_KUMA_SLUG: "homelab",
      N8N_URL: n8nMock.url,
      N8N_API_KEY: "n8n-e2e-key",
      LLM_BASE_URL: llmMock.url,
      LLM_MODEL: "qwen2.5-coder",
      AUTH_ADMIN_USERNAME: "e2eadmin",
      AUTH_ADMIN_PASSWORD: "e2e-admin-password-123",
    };

    const adapters = createAdaptersFromEnv(env);
    const app = buildApp({ ...adapters, sseHeartbeatMs: 60000 });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Verify fail-closed 401 before login
    const unauthServicesRes = await fetch(`${baseUrl}/api/services`);
    expect(unauthServicesRes.status).toBe(401);

    // Login as bootstrapped admin and retain session cookie
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "e2eadmin",
        password: "e2e-admin-password-123",
      }),
    });
    expect(loginRes.status).toBe(200);
    const rawCookie = loginRes.headers.get("set-cookie");
    expect(rawCookie).toBeTruthy();
    const sessionCookie = rawCookie!.split(";")[0]!;
    const authHeaders = { Cookie: sessionCookie };

    // Mint an agent:propose MCP API token
    const tokenRes = await fetch(`${baseUrl}/api/auth/tokens`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "e2e-agent", scope: "agent:propose" }),
    });
    expect(tokenRes.status).toBe(201);
    const mcpBearerToken = (await tokenRes.json()).plaintextToken as string;

    // Connect authenticated live SSE client
    const sse = connectSseStream(`${baseUrl}/api/events`, sessionCookie);
    await sse.ready;
    await sse.waitForEvent("connected");

    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = await healthRes.json();
    expect(healthJson.status).toBe("ok");
    expect(healthJson.sseClients).toBeGreaterThanOrEqual(1);

    // Register Docker service
    const regRes = await fetch(`${baseUrl}/api/services`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "vaultwarden",
        externalId: "vaultwarden-ctr",
        integration: "docker",
        allowedActions: ["start", "restart"],
      }),
    });
    expect(regRes.status).toBe(201);
    const service = await regRes.json();
    await sse.waitForEvent("service.registered", (e) => e.data.data.serviceId === service.id);

    // Fetch service list + detail metrics + redacted logs
    const listRes = await fetch(`${baseUrl}/api/services`, { headers: authHeaders });
    const listJson = await listRes.json();
    expect(listJson.summary).toEqual({ total: 1, online: 1, unhealthy: 0 });
    expect(listJson.integrationStatus).toEqual({
      docker: "available",
      uptimeKuma: "available",
      n8n: "available",
    });

    const detailRes = await fetch(`${baseUrl}/api/services/${service.id}`, {
      headers: authHeaders,
    });
    const detailJson = await detailRes.json();
    expect(detailJson.status).toBe("running");
    expect(detailJson.metrics.available).toBe(true);
    expect(detailJson.metrics.cpuPercent).toBe(20);

    const logsRes = await fetch(`${baseUrl}/api/services/${service.id}/logs`, {
      headers: authHeaders,
    });
    const logsJson = await logsRes.json();
    expect(logsJson.entries).toHaveLength(2);
    expect(logsJson.entries[0].message).toContain("Bearer [REDACTED]");
    expect(logsJson.entries[0].message).not.toContain("super-secret-token");

    // Health check + SSE event
    const hcRes = await fetch(`${baseUrl}/api/services/${service.id}/health-check`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(hcRes.status).toBe(200);
    const hcJson = await hcRes.json();
    expect(hcJson.status).toBe("healthy");
    await sse.waitForEvent("health.checked", (e) => e.data.data.serviceId === service.id);

    // Uptime Kuma monitors + link
    const monitorsRes = await fetch(`${baseUrl}/api/uptime-kuma/monitors`, {
      headers: authHeaders,
    });
    const monitorsJson = await monitorsRes.json();
    expect(monitorsJson.monitors).toHaveLength(1);
    const monitorId = monitorsJson.monitors[0].id;

    const linkRes = await fetch(`${baseUrl}/api/uptime-kuma/monitors/${monitorId}/link`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId: service.id }),
    });
    expect(linkRes.status).toBe(200);
    await sse.waitForEvent("monitor.linked", (e) => e.data.data.serviceId === service.id);

    const listAfterLink = await (
      await fetch(`${baseUrl}/api/services`, { headers: authHeaders })
    ).json();
    expect(listAfterLink.services[0].uptimeKumaMonitor?.id).toBe(monitorId);

    // n8n workflows & redacted failed executions
    const wfRes = await fetch(`${baseUrl}/api/n8n/workflows`, { headers: authHeaders });
    const wfJson = await wfRes.json();
    expect(wfJson.summary.total).toBe(1);

    const failedRes = await fetch(`${baseUrl}/api/n8n/executions/failed`, {
      headers: authHeaders,
    });
    const failedJson = await failedRes.json();
    expect(failedJson.executions).toHaveLength(1);
    expect(failedJson.executions[0].status).toBe("error");
    expect(failedJson.executions[0].errorMessage).toContain("token=[REDACTED]");

    // AI Assistant multi-step diagnosis + proposedOperation
    const diagRes = await fetch(`${baseUrl}/api/assistant/diagnose`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "Why is vaultwarden failing?",
        serviceId: service.id,
      }),
    });
    expect(diagRes.status).toBe(200);
    const diagJson = await diagRes.json();
    expect(diagJson.toolTraces).toHaveLength(1);
    expect(diagJson.toolTraces[0].tool).toBe("search_logs");
    expect(diagJson.proposedOperation?.action).toBe("restart");
    expect(diagJson.proposedOperation?.actor).toBe("assistant");
    expect(diagJson.proposedOperation?.riskLevel).toBe("L2");

    await sse.waitForEvent(
      "operation.requested",
      (e) => e.data.data.operationId === diagJson.proposedOperation.id
    );

    // MCP JSON-RPC authenticated with Bearer API token
    const mcpListRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mcpBearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const mcpListJson = await mcpListRes.json();
    expect(mcpListJson.result.tools).toHaveLength(5);

    const mcpOpRes = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${mcpBearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "request_service_operation",
          arguments: { service_id: service.id, action: "restart" },
        },
      }),
    });
    const mcpOpJson = await mcpOpRes.json();
    expect(mcpOpJson.result.data.operation.actor).toBe("mcp:e2e-agent");

    // Confirm assistant operation -> triggers Docker mock /restart + SSE + audit trail
    const confirmRes = await fetch(
      `${baseUrl}/api/operations/${diagJson.proposedOperation.id}/confirm`,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmationToken: diagJson.proposedOperation.confirmationToken,
        }),
      }
    );
    expect(confirmRes.status).toBe(200);
    expect(containerRestartCount).toBe(1);
    await sse.waitForEvent(
      "operation.confirmed",
      (e) => e.data.data.operationId === diagJson.proposedOperation.id
    );
    await sse.waitForEvent("audit.recorded", (e) => e.data.data.serviceId === service.id);

    // Create & resolve incident -> SSE events
    const incRes = await fetch(`${baseUrl}/api/incidents`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        serviceId: service.id,
        title: "Database pool timeout",
        severity: "high",
        evidence: ["ERROR database pool timeout"],
      }),
    });
    expect(incRes.status).toBe(201);
    const incident = await incRes.json();
    await sse.waitForEvent("incident.created", (e) => e.data.data.incidentId === incident.id);

    const resolveRes = await fetch(`${baseUrl}/api/incidents/${incident.id}`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "resolved",
        confirmedCause: "Connection pool saturation",
        resolutionNotes: "Restarted vaultwarden container",
      }),
    });
    expect(resolveRes.status).toBe(200);
    await sse.waitForEvent("incident.updated", (e) => e.data.data.status === "resolved");

    // Shut down SSE + app + SQLite DB to test cold restart persistence
    sse.close();
    await app.close();
    adapters.repository?.close();

    // Restart app against the exact same SQLite file
    const restartedAdapters = createAdaptersFromEnv(env);
    const restartedApp = buildApp({ ...restartedAdapters, sseHeartbeatMs: 60000 });
    cleanups.push(async () => {
      await restartedApp.close();
      restartedAdapters.repository?.close();
    });

    const persistedServices = (
      await restartedApp.inject({
        method: "GET",
        url: "/api/services",
        headers: { cookie: sessionCookie },
      })
    ).json();
    expect(persistedServices.services).toHaveLength(1);
    expect(persistedServices.services[0].id).toBe(service.id);
    expect(persistedServices.services[0].uptimeKumaMonitor?.id).toBe(monitorId);

    const persistedChecks = (
      await restartedApp.inject({
        method: "GET",
        url: `/api/services/${service.id}/health-checks`,
        headers: { cookie: sessionCookie },
      })
    ).json();
    expect(persistedChecks.history).toHaveLength(1);

    const persistedIncidents = (
      await restartedApp.inject({
        method: "GET",
        url: `/api/incidents?serviceId=${service.id}`,
        headers: { cookie: sessionCookie },
      })
    ).json();
    expect(persistedIncidents).toHaveLength(1);
    expect(persistedIncidents[0].status).toBe("resolved");

    const persistedAudit = (
      await restartedApp.inject({
        method: "GET",
        url: `/api/audit?serviceId=${service.id}`,
        headers: { cookie: sessionCookie },
      })
    ).json();
    expect(persistedAudit).toHaveLength(1);
    expect(persistedAudit[0].outcome).toBe("success");
    expect(persistedAudit[0].actor).toBe("e2eadmin");
  });
});
