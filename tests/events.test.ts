import { describe, it, expect, afterEach } from "vitest";
import http from "node:http";
import { buildApp, EventBus, type DockerClient } from "../src/app.ts";
import type { AddressInfo } from "node:net";

interface ParsedSseEvent {
  id: string;
  event: string;
  data: any;
}

function connectSseClient(url: string) {
  const events: ParsedSseEvent[] = [];
  let buffer = "";
  let req: http.ClientRequest;
  let resRef: http.IncomingMessage | null = null;
  let headers: http.IncomingHttpHeaders = {};
  let statusCode = 0;

  const ready = new Promise<void>((resolve, reject) => {
    req = http.get(url, (res) => {
      resRef = res;
      statusCode = res.statusCode ?? 0;
      headers = res.headers;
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
    predicate: (ev: ParsedSseEvent) => boolean,
    timeoutMs = 2000
  ): Promise<ParsedSseEvent> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = events.find(predicate);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for SSE event. Received: ${events.map((e) => e.event).join(", ")}`);
  }

  function close() {
    resRef?.destroy();
    req?.destroy();
  }

  return {
    ready,
    events,
    waitForEvent,
    close,
    getStatusCode: () => statusCode,
    getHeaders: () => headers,
  };
}

describe("Real-time SSE & Health Endpoints", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("EventBus publishes events sequentially and isolates throwing subscribers", () => {
    const bus = new EventBus();
    const received: string[] = [];

    const unsubBad = bus.subscribe(() => {
      throw new Error("subscriber boom");
    });
    const unsubGood = bus.subscribe((ev) => {
      received.push(`${ev.id}:${ev.type}`);
    });

    expect(bus.getSubscriberCount()).toBe(2);

    bus.publish("service.registered", { serviceId: "srv-1" });
    bus.publish("health.checked", { serviceId: "srv-1" });

    expect(received).toEqual(["1:service.registered", "2:health.checked"]);

    unsubBad();
    unsubGood();
    unsubGood();
    expect(bus.getSubscriberCount()).toBe(0);
  });

  it("GET /api/health reports status ok and active SSE client count", async () => {
    const app = buildApp({ authEnabled: false });
    cleanups.push(() => app.close());

    const res = await app.inject({ method: "GET", url: "/api/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(body.sseClients).toBe(0);
    expect(typeof body.timestamp).toBe("string");
  });

  it("streams real-time events over GET /api/events and closes cleanly on app shutdown", async () => {
    const app = buildApp({ authEnabled: false, sseHeartbeatMs: 60000  });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const client = connectSseClient(`${baseUrl}/api/events`);
    cleanups.push(() => client.close());
    await client.ready;

    expect(client.getStatusCode()).toBe(200);
    expect(client.getHeaders()["content-type"]).toContain("text/event-stream");
    expect(client.getHeaders()["x-accel-buffering"]).toBe("no");

    const connectedEv = await client.waitForEvent((e) => e.event === "connected");
    expect(connectedEv.data.type).toBe("connected");

    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthJson = await healthRes.json();
    expect(healthJson.sseClients).toBe(1);

    // 1. Register service -> service.registered
    const regRes = await fetch(`${baseUrl}/api/services`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "caddy", externalId: "caddy-ctr", integration: "docker" }),
    });
    const service = await regRes.json();
    const regEv = await client.waitForEvent((e) => e.event === "service.registered");
    expect(regEv.data.data.serviceId).toBe(service.id);

    // 2. Run health check -> health.checked
    await fetch(`${baseUrl}/api/services/${service.id}/health-check`, { method: "POST" });
    const hcEv = await client.waitForEvent((e) => e.event === "health.checked");
    expect(hcEv.data.data.serviceId).toBe(service.id);

    // 3. Request & confirm operation -> operation.requested, operation.confirmed, audit.recorded
    const reqOpRes = await fetch(`${baseUrl}/api/operations/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId: service.id, action: "restart" }),
    });
    const { operation } = await reqOpRes.json();
    const opReqEv = await client.waitForEvent((e) => e.event === "operation.requested");
    expect(opReqEv.data.data.operationId).toBe(operation.id);

    await fetch(`${baseUrl}/api/operations/${operation.id}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmationToken: operation.confirmationToken }),
    });
    await client.waitForEvent((e) => e.event === "operation.confirmed");
    await client.waitForEvent((e) => e.event === "audit.recorded");

    // 4. Create & resolve incident -> incident.created, incident.updated
    const incRes = await fetch(`${baseUrl}/api/incidents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId: service.id, title: "502 Spike", severity: "high" }),
    });
    const incident = await incRes.json();
    await client.waitForEvent((e) => e.event === "incident.created");

    await fetch(`${baseUrl}/api/incidents/${incident.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    const incUpdEv = await client.waitForEvent((e) => e.event === "incident.updated");
    expect(incUpdEv.data.data.status).toBe("resolved");

    // Verify app.close() completes quickly even with an active SSE client open
    await app.close();
  });

  it("filters SSE stream events by ?serviceId= query parameter", async () => {
    const app = buildApp({ authEnabled: false, sseHeartbeatMs: 60000  });
    await app.listen({ port: 0, host: "127.0.0.1" });
    cleanups.push(() => app.close());
    const port = (app.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const s1Res = await fetch(`${baseUrl}/api/services`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "svc-one", externalId: "c1", integration: "docker" }),
    });
    const s1 = await s1Res.json();

    const s2Res = await fetch(`${baseUrl}/api/services`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "svc-two", externalId: "c2", integration: "docker" }),
    });
    const s2 = await s2Res.json();

    const client = connectSseClient(`${baseUrl}/api/events?serviceId=${s1.id}`);
    cleanups.push(() => client.close());
    await client.ready;
    await client.waitForEvent((e) => e.event === "connected");

    await fetch(`${baseUrl}/api/services/${s2.id}/health-check`, { method: "POST" });
    await fetch(`${baseUrl}/api/services/${s1.id}/health-check`, { method: "POST" });

    const hcEv = await client.waitForEvent((e) => e.event === "health.checked");
    expect(hcEv.data.data.serviceId).toBe(s1.id);
    const healthEvents = client.events.filter((e) => e.event === "health.checked");
    expect(healthEvents).toHaveLength(1);
  });

  it("streams redacted live container logs via GET /api/services/:id/logs/stream, handles filters, 404, and closes cleanly", async () => {
    let emitEntry: ((entry: any) => void) | null = null;
    let triggerEnd: (() => void) | null = null;
    let stoppedByServer = false;

    const mockDocker: DockerClient = {
      getContainerStatus: async () => "running",
      streamContainerLogs: (_containerId, onEntry, options) => {
        emitEntry = onEntry;
        triggerEnd = options?.onEnd ?? null;
        onEntry({
          timestamp: "2026-11-28T21:40:00.000Z",
          level: "info",
          message: "Initial auth Bearer secret-abc-123",
        });
        return () => {
          stoppedByServer = true;
        };
      },
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker, sseHeartbeatMs: 60000  });
    await app.listen({ port: 0, host: "127.0.0.1" });
    cleanups.push(() => app.close());
    const port = (app.server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 404 for unknown service
    const missing = await fetch(`${baseUrl}/api/services/non-existent/logs/stream`);
    expect(missing.status).toBe(404);

    // Register service
    const svcRes = await fetch(`${baseUrl}/api/services`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "jellyfin", externalId: "jf-ctr", integration: "docker" }),
    });
    const svc = await svcRes.json();

    const streamClient = connectSseClient(
      `${baseUrl}/api/services/${svc.id}/logs/stream?level=error&query=timeout`
    );
    cleanups.push(() => streamClient.close());
    await streamClient.ready;
    expect(streamClient.getStatusCode()).toBe(200);
    expect(streamClient.getHeaders()["content-type"]).toContain("text/event-stream");
    await streamClient.waitForEvent((e) => e.event === "connected");

    // Non-matching entry is filtered out; matching entry arrives redacted
    emitEntry!({
      timestamp: "2026-11-28T21:40:01.000Z",
      level: "info",
      message: "timeout ignored because level is info",
    });
    emitEntry!({
      timestamp: "2026-11-28T21:40:02.000Z",
      level: "error",
      message: "Database timeout with token=super-secret-xyz",
    });

    const logEv = await streamClient.waitForEvent((e) => e.event === "log");
    expect(logEv.data.level).toBe("error");
    expect(logEv.data.message).toBe("Database timeout with token=[REDACTED]");
    expect(streamClient.events.filter((e) => e.event === "log")).toHaveLength(1);

    // Stream ends when container stops/restarts
    triggerEnd!();
    const endedEv = await streamClient.waitForEvent((e) => e.event === "stream.ended");
    expect(endedEv.data.reason).toBe("container_stream_ended");

    // Verify app.close() stops active upstream stream cleanly
    const activeClient = connectSseClient(`${baseUrl}/api/services/${svc.id}/logs/stream`);
    cleanups.push(() => activeClient.close());
    await activeClient.ready;
    await activeClient.waitForEvent((e) => e.event === "connected");
    await app.close();
    expect(stoppedByServer).toBe(true);
  });
});
