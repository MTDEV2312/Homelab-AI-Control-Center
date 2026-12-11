import { describe, it, expect } from "vitest";
import { buildApp, EventBus } from "../src/app.ts";

describe("POST /api/services", () => {
  it("registers a valid Docker service", async () => {
    const app = buildApp({ authEnabled: false });
    const payload = {
      name: "jellyfin",
      externalId: "jellyfin-container",
      integration: "docker",
    };

    const response = await app.inject({
      method: "POST",
      url: "/api/services",
      payload,
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body).toMatchObject({
      name: "jellyfin",
      externalId: "jellyfin-container",
      integration: "docker",
    });
    expect(body.id).toBeDefined();
    expect(body.createdAt).toBeDefined();
  });
});

describe("GET /api/services", () => {
  it("returns registered services with mapped live Docker status and summary counts", async () => {
    const mockDocker = {
      getContainerStatus: async (containerId: string) => {
        if (containerId === "c-1") return "running" as const;
        if (containerId === "c-2") return "unhealthy" as const;
        return "stopped" as const;
      },
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker  });

    await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "srv-1", externalId: "c-1", integration: "docker" },
    });
    await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "srv-2", externalId: "c-2", integration: "docker" },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/services",
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();

    expect(body.summary).toEqual({
      total: 2,
      online: 1,
      unhealthy: 1,
    });

    expect(body.services).toHaveLength(2);
    expect(body.services[0]).toMatchObject({
      name: "srv-1",
      status: "running",
      integration: "docker",
    });
    expect(body.services[0].lastCheckedAt).toBeDefined();

    expect(body.services[1]).toMatchObject({
      name: "srv-2",
      status: "unhealthy",
      integration: "docker",
    });
  });

  it("returns services with fallback status and flags Docker integration unavailable when Docker fails", async () => {
    const mockFailingDocker = {
      getContainerStatus: async () => {
        throw new Error("Docker daemon connection failed");
      },
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockFailingDocker  });

    await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "srv-1", externalId: "c-1", integration: "docker" },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/services",
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();

    expect(body.integrationStatus).toEqual({
      docker: "unavailable",
    });
    expect(body.services).toHaveLength(1);
    expect(body.services[0]).toMatchObject({
      name: "srv-1",
      status: "unknown",
      integration: "docker",
    });
    expect(body.summary).toEqual({
      total: 1,
      online: 0,
      unhealthy: 0,
    });
  });

  it("reflects consecutive health check failures and marks service unhealthy in summary count", async () => {
    const mockDocker = {
      getContainerStatus: async () => "running" as const,
      checkHealth: async () => ({
        status: "unhealthy" as const,
        latencyMs: 150,
        errorCode: "HTTP_500",
      }),
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker  });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "srv-failing", externalId: "c-fail", integration: "docker" },
    });
    const created = createRes.json();

    await app.inject({
      method: "POST",
      url: `/api/services/${created.id}/health-check`,
    });
    await app.inject({
      method: "POST",
      url: `/api/services/${created.id}/health-check`,
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/services",
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();

    expect(body.summary).toEqual({
      total: 1,
      online: 0,
      unhealthy: 1,
    });

    expect(body.services[0]).toMatchObject({
      name: "srv-failing",
      status: "unhealthy",
      consecutiveFailures: 2,
    });
    expect(body.services[0].healthCheck).toMatchObject({
      status: "unhealthy",
      errorCode: "HTTP_500",
    });
  });
});

describe("GET /api/services/:id", () => {
  it("returns service details and live CPU, memory, and uptime metrics when container is running", async () => {
    const mockDocker = {
      getContainerStatus: async () => "running" as const,
      getContainerMetrics: async () => ({
        cpuPercent: 12.5,
        memoryUsedBytes: 536870912,
        memoryLimitBytes: 2147483648,
        uptimeSeconds: 86400,
      }),
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker  });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "jellyfin", externalId: "jellyfin-c", integration: "docker" },
    });
    const created = createRes.json();

    const response = await app.inject({
      method: "GET",
      url: `/api/services/${created.id}`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      id: created.id,
      name: "jellyfin",
      externalId: "jellyfin-c",
      integration: "docker",
      status: "running",
      metrics: {
        available: true,
        cpuPercent: 12.5,
        memoryUsedBytes: 536870912,
        memoryLimitBytes: 2147483648,
        uptimeSeconds: 86400,
      },
    });
  });

  it("returns service details with metrics marked unavailable when container is stopped or unreachable", async () => {
    const mockStoppedDocker = {
      getContainerStatus: async () => "stopped" as const,
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockStoppedDocker  });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "plex", externalId: "plex-c", integration: "docker" },
    });
    const created = createRes.json();

    const response = await app.inject({
      method: "GET",
      url: `/api/services/${created.id}`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      id: created.id,
      name: "plex",
      status: "stopped",
      metrics: {
        available: false,
        reason: "Container is not running",
      },
    });
  });
});

describe("GET /api/services/:id/logs", () => {
  it("returns bounded list of log entries with timestamp, level, and message", async () => {
    const mockDocker = {
      getContainerStatus: async () => "running" as const,
      getContainerLogs: async () => [
        {
          timestamp: "2026-10-31T21:00:00.000Z",
          level: "info" as const,
          message: "Server started on port 8096",
        },
        {
          timestamp: "2026-10-31T21:01:00.000Z",
          level: "warn" as const,
          message: "High memory usage detected",
        },
      ],
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker  });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "jellyfin", externalId: "jellyfin-c", integration: "docker" },
    });
    const created = createRes.json();

    const response = await app.inject({
      method: "GET",
      url: `/api/services/${created.id}/logs`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.serviceId).toBe(created.id);
    expect(body.entries).toHaveLength(2);
    expect(body.entries[0]).toEqual({
      timestamp: "2026-10-31T21:00:00.000Z",
      level: "info",
      message: "Server started on port 8096",
    });
    expect(body.entries[1]).toEqual({
      timestamp: "2026-10-31T21:01:00.000Z",
      level: "warn",
      message: "High memory usage detected",
    });
  });

  it("filters entries by text query, level, and since timestamp, respecting limit", async () => {
    const rawLogs = [
      {
        timestamp: "2026-10-31T20:00:00.000Z",
        level: "info" as const,
        message: "Database connected",
      },
      {
        timestamp: "2026-10-31T21:00:00.000Z",
        level: "warn" as const,
        message: "Disk buffer low",
      },
      {
        timestamp: "2026-10-31T21:30:00.000Z",
        level: "error" as const,
        message: "Disk write failed",
      },
      {
        timestamp: "2026-10-31T21:45:00.000Z",
        level: "error" as const,
        message: "Connection timeout to redis",
      },
    ];

    const mockDocker = {
      getContainerStatus: async () => "running" as const,
      getContainerLogs: async () => rawLogs,
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker  });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "jellyfin", externalId: "jellyfin-c", integration: "docker" },
    });
    const created = createRes.json();

    const response = await app.inject({
      method: "GET",
      url: `/api/services/${created.id}/logs?query=disk&level=error&since=2026-10-31T21:00:00.000Z&limit=1`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toEqual({
      timestamp: "2026-10-31T21:30:00.000Z",
      level: "error",
      message: "Disk write failed",
    });
  });

  it("redacts sensitive data (tokens, keys, passwords) in log messages", async () => {
    const rawLogs = [
      {
        timestamp: "2026-10-31T22:00:00.000Z",
        level: "info" as const,
        message: "Auth header received: Bearer abc123secretToken",
      },
      {
        timestamp: "2026-10-31T22:01:00.000Z",
        level: "warn" as const,
        message: "Connecting with password=superSecretPassword&user=admin",
      },
      {
        timestamp: "2026-10-31T22:02:00.000Z",
        level: "error" as const,
        message: "Invalid api_key=key_999999",
      },
    ];

    const mockDocker = {
      getContainerStatus: async () => "running" as const,
      getContainerLogs: async () => rawLogs,
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker  });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "jellyfin", externalId: "jellyfin-c", integration: "docker" },
    });
    const created = createRes.json();

    const response = await app.inject({
      method: "GET",
      url: `/api/services/${created.id}/logs`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.entries[0].message).toBe("Auth header received: Bearer [REDACTED]");
    expect(body.entries[1].message).toBe("Connecting with password=[REDACTED]&user=admin");
    expect(body.entries[2].message).toBe("Invalid api_key=[REDACTED]");
  });
});

describe("POST /api/services/:id/health-check", () => {
  it("executes check, records latency in ms, and updates service health status", async () => {
    const mockDocker = {
      getContainerStatus: async () => "running" as const,
      checkHealth: async () => ({
        status: "healthy" as const,
        latencyMs: 42,
      }),
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker  });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "jellyfin", externalId: "jellyfin-c", integration: "docker" },
    });
    const created = createRes.json();

    const response = await app.inject({
      method: "POST",
      url: `/api/services/${created.id}/health-check`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      serviceId: created.id,
      status: "healthy",
      latencyMs: 42,
    });
    expect(body.checkedAt).toBeDefined();

    const getRes = await app.inject({
      method: "GET",
      url: `/api/services/${created.id}`,
    });
    const serviceBody = getRes.json();
    expect(serviceBody.healthCheck).toMatchObject({
      status: "healthy",
      latencyMs: 42,
    });
  });
});

describe("GET /api/services/:id/health-checks", () => {
  it("returns bounded recent history with latency, timestamps, and error codes", async () => {
    let checkCount = 0;
    const mockDocker = {
      getContainerStatus: async () => "running" as const,
      checkHealth: async () => {
        checkCount++;
        if (checkCount === 1) {
          return { status: "healthy" as const, latencyMs: 25 };
        }
        return { status: "unhealthy" as const, latencyMs: 120, errorCode: "TIMEOUT" };
      },
    };

    const app = buildApp({ authEnabled: false, dockerClient: mockDocker  });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "jellyfin", externalId: "jellyfin-c", integration: "docker" },
    });
    const created = createRes.json();

    await app.inject({
      method: "POST",
      url: `/api/services/${created.id}/health-check`,
    });
    await app.inject({
      method: "POST",
      url: `/api/services/${created.id}/health-check`,
    });

    const response = await app.inject({
      method: "GET",
      url: `/api/services/${created.id}/health-checks`,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.serviceId).toBe(created.id);
    expect(body.history).toHaveLength(2);
    expect(body.history[0]).toMatchObject({
      status: "healthy",
      latencyMs: 25,
    });
    expect(body.history[1]).toMatchObject({
      status: "unhealthy",
      latencyMs: 120,
      errorCode: "TIMEOUT",
    });
  });
});

describe("PATCH /api/services/:id", () => {
  it("PATCH /api/services/:id updates a registered service's name and externalId, publishes service.updated, rejects blank input (400), and returns 404 for unknown IDs", async () => {
    const eventBus = new EventBus();
    const published: { type: string; data: Record<string, unknown> }[] = [];
    eventBus.subscribe((event) => {
      published.push({ type: event.type, data: event.data });
    });

    const mockDocker = {
      getContainerStatus: async (containerId: string) =>
        containerId === "jellyfin-v2" ? ("running" as const) : ("stopped" as const),
    };

    const app = buildApp({ authEnabled: false, eventBus, dockerClient: mockDocker });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "jellyfin", externalId: "jellyfin-v1", integration: "docker" },
    });
    const created = createRes.json();

    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/services/${created.id}`,
      payload: { name: "  Jellyfin Media  ", externalId: "  jellyfin-v2  " },
    });

    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json()).toMatchObject({
      id: created.id,
      name: "Jellyfin Media",
      externalId: "jellyfin-v2",
      integration: "docker",
      createdAt: created.createdAt,
    });

    expect(published).toContainEqual({
      type: "service.updated",
      data: {
        serviceId: created.id,
        name: "Jellyfin Media",
        externalId: "jellyfin-v2",
      },
    });

    const listRes = await app.inject({ method: "GET", url: "/api/services" });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().services[0]).toMatchObject({
      id: created.id,
      name: "Jellyfin Media",
      externalId: "jellyfin-v2",
      status: "running",
    });

    const blankNameRes = await app.inject({
      method: "PATCH",
      url: `/api/services/${created.id}`,
      payload: { name: "   " },
    });
    expect(blankNameRes.statusCode).toBe(400);

    const blankExtRes = await app.inject({
      method: "PATCH",
      url: `/api/services/${created.id}`,
      payload: { externalId: "" },
    });
    expect(blankExtRes.statusCode).toBe(400);

    const emptyRes = await app.inject({
      method: "PATCH",
      url: `/api/services/${created.id}`,
      payload: {},
    });
    expect(emptyRes.statusCode).toBe(400);

    const notFoundRes = await app.inject({
      method: "PATCH",
      url: "/api/services/non-existent-id",
      payload: { name: "foo" },
    });
    expect(notFoundRes.statusCode).toBe(404);
  });
});

describe("DELETE /api/services/:id", () => {
  it("DELETE /api/services/:id removes a registered service, cleans up its health checks, publishes service.deleted, and returns 404 for unknown IDs", async () => {
    const eventBus = new EventBus();
    const published: { type: string; data: Record<string, unknown> }[] = [];
    eventBus.subscribe((event) => {
      published.push({ type: event.type, data: event.data });
    });

    const mockDocker = {
      getContainerStatus: async () => "running" as const,
      checkHealth: async () => ({ status: "healthy" as const, latencyMs: 12 }),
    };

    const app = buildApp({ authEnabled: false, eventBus, dockerClient: mockDocker });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "bazarr", externalId: "bazarr-ctr", integration: "docker" },
    });
    const created = createRes.json();

    const hcRes = await app.inject({
      method: "POST",
      url: `/api/services/${created.id}/health-check`,
    });
    expect(hcRes.statusCode).toBe(200);

    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/api/services/${created.id}`,
    });
    expect(deleteRes.statusCode).toBe(200);
    expect(deleteRes.json()).toEqual({ deleted: true, id: created.id });

    expect(published).toContainEqual({
      type: "service.deleted",
      data: {
        serviceId: created.id,
        name: "bazarr",
      },
    });

    const listRes = await app.inject({ method: "GET", url: "/api/services" });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().services).toEqual([]);
    expect(listRes.json().summary.total).toBe(0);

    const getRes = await app.inject({ method: "GET", url: `/api/services/${created.id}` });
    expect(getRes.statusCode).toBe(404);

    const hcAfterRes = await app.inject({
      method: "GET",
      url: `/api/services/${created.id}/health-checks`,
    });
    expect(hcAfterRes.statusCode).toBe(404);

    const missingRes = await app.inject({
      method: "DELETE",
      url: "/api/services/non-existent-id",
    });
    expect(missingRes.statusCode).toBe(404);
  });
});
