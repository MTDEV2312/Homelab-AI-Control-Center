import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach } from "vitest";
import { buildApp } from "../../src/app.ts";
import { SqliteRepository } from "../../src/adapters/sqliteRepository.ts";
import { createAdaptersFromEnv } from "../../src/config/env.ts";

describe("SqliteRepository", () => {
  const tempFiles: string[] = [];

  function createTempDbPath(): string {
    const filePath = path.join(os.tmpdir(), `homelab-test-${crypto.randomUUID()}.sqlite`);
    tempFiles.push(filePath);
    return filePath;
  }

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

  it("persists services, health checks, incidents, audit trail, and monitor links across SQLite restarts", async () => {
    const dbPath = createTempDbPath();

    const mockDocker = {
      async getContainerStatus() {
        return "running" as const;
      },
      async checkHealth() {
        return { status: "healthy" as const, latencyMs: 12 };
      },
      async executeContainerAction() {},
    };

    const mockUptimeKuma = {
      async getMonitors() {
        return [
          {
            id: "mon-vw",
            name: "Vaultwarden HTTPS",
            status: "up" as const,
            uptimePercent: 99.9,
            latencyMs: 25,
            heartbeats: [{ status: "up" as const, timestamp: "2026-11-20T20:00:00Z", latencyMs: 25 }],
          },
        ];
      },
    };

    const repo1 = new SqliteRepository(dbPath);
    const app1 = buildApp({
      authEnabled: false,
      repository: repo1,
      dockerClient: mockDocker,
      uptimeKumaClient: mockUptimeKuma,
    });

    // 1. Register service
    const srvRes = await app1.inject({
      method: "POST",
      url: "/api/services",
      payload: {
        name: "vaultwarden",
        externalId: "vw-ctr",
        integration: "docker",
        allowedActions: ["restart"],
      },
    });
    const service = srvRes.json();

    // 2. Run health check
    const hcRes = await app1.inject({
      method: "POST",
      url: `/api/services/${service.id}/health-check`,
    });
    expect(hcRes.statusCode).toBe(200);

    // 3. Create & resolve incident
    const incRes = await app1.inject({
      method: "POST",
      url: "/api/incidents",
      payload: {
        serviceId: service.id,
        title: "Database locked",
        severity: "high",
        hypotheses: ["Concurrent backup lock"],
        evidence: ["HTTP 500 on /sync"],
      },
    });
    const incident = incRes.json();

    const patchRes = await app1.inject({
      method: "PATCH",
      url: `/api/incidents/${incident.id}`,
      payload: {
        status: "resolved",
        confirmedCause: "Stuck backup script",
        resolutionNotes: "Killed stale backup job",
        actions: ["restart"],
      },
    });
    expect(patchRes.statusCode).toBe(200);

    // 4. Request & confirm allowed operation + reject disallowed operation
    const reqOpRes = await app1.inject({
      method: "POST",
      url: "/api/operations/request",
      payload: { serviceId: service.id, action: "restart" },
    });
    const { operation } = reqOpRes.json();

    const confirmRes = await app1.inject({
      method: "POST",
      url: `/api/operations/${operation.id}/confirm`,
      payload: { confirmationToken: operation.confirmationToken },
    });
    expect(confirmRes.statusCode).toBe(200);

    const rejectRes = await app1.inject({
      method: "POST",
      url: "/api/operations/request",
      payload: { serviceId: service.id, action: "stop" },
    });
    expect(rejectRes.statusCode).toBe(403);

    // 5. Link Uptime Kuma monitor
    const linkRes = await app1.inject({
      method: "POST",
      url: "/api/uptime-kuma/monitors/mon-vw/link",
      payload: { serviceId: service.id },
    });
    expect(linkRes.statusCode).toBe(200);

    // Close DB and simulate server restart
    repo1.close();

    const repo2 = new SqliteRepository(dbPath);
    try {
      const app2 = buildApp({
      authEnabled: false,
        repository: repo2,
        dockerClient: mockDocker,
        uptimeKumaClient: mockUptimeKuma,
      });

      const listServicesRes = await app2.inject({ method: "GET", url: "/api/services" });
      expect(listServicesRes.statusCode).toBe(200);
      const servicesBody = listServicesRes.json();
      expect(servicesBody.services).toHaveLength(1);
      expect(servicesBody.services[0]).toMatchObject({
        id: service.id,
        name: "vaultwarden",
        allowedActions: ["restart"],
      });
      expect(servicesBody.services[0].uptimeKumaMonitor).toMatchObject({
        id: "mon-vw",
        serviceId: service.id,
      });

      const historyRes = await app2.inject({
        method: "GET",
        url: `/api/services/${service.id}/health-checks`,
      });
      expect(historyRes.json().history).toHaveLength(1);
      expect(historyRes.json().history[0].latencyMs).toBe(12);

      const incidentsRes = await app2.inject({
        method: "GET",
        url: `/api/incidents?serviceId=${service.id}`,
      });
      expect(incidentsRes.json()).toHaveLength(1);
      expect(incidentsRes.json()[0]).toMatchObject({
        id: incident.id,
        status: "resolved",
        hypotheses: ["Concurrent backup lock"],
        confirmedCause: "Stuck backup script",
        resolutionNotes: "Killed stale backup job",
      });

      const auditRes = await app2.inject({
        method: "GET",
        url: `/api/audit?serviceId=${service.id}`,
      });
      expect(auditRes.json()).toHaveLength(2);
      expect(auditRes.json().map((e: { outcome: string }) => e.outcome)).toEqual([
        "success",
        "rejected",
      ]);

      const monitorsRes = await app2.inject({ method: "GET", url: "/api/uptime-kuma/monitors" });
      expect(monitorsRes.json().monitors[0].serviceId).toBe(service.id);
    } finally {
      repo2.close();
    }
  });

  it("safely handles SQL injection payloads via parameterized statements", () => {
    const repo = new SqliteRepository(":memory:");
    try {
      const maliciousName = "jellyfin'; DROP TABLE services; --";
      repo.saveService({
        id: "srv-inj",
        name: maliciousName,
        externalId: "jf-ctr",
        integration: "docker",
        createdAt: "2026-11-20T20:00:00Z",
      });

      repo.saveIncident({
        id: "inc-inj",
        serviceId: "srv-inj",
        title: "Test'); DELETE FROM incidents; --",
        severity: "low",
        status: "open",
        startedAt: "2026-11-20T20:01:00Z",
        hypotheses: ["'; DROP TABLE incidents; --"],
        evidence: [],
        actions: [],
      });

      const services = repo.listServices();
      expect(services).toHaveLength(1);
      expect(services[0].name).toBe(maliciousName);

      const incidents = repo.listIncidents();
      expect(incidents).toHaveLength(1);
      expect(incidents[0].hypotheses).toEqual(["'; DROP TABLE incidents; --"]);
    } finally {
      repo.close();
    }
  });

  it("createAdaptersFromEnv wires SqliteRepository when SQLITE_DB_PATH is configured and omits it when unset or placeholder", () => {
    expect(
      createAdaptersFromEnv({ SQLITE_DB_PATH: "your_sqlite_database_file_path_here" }).repository
    ).toBeUndefined();

    const envAdapters = createAdaptersFromEnv({ SQLITE_DB_PATH: ":memory:" });
    try {
      expect(envAdapters.repository).toBeInstanceOf(SqliteRepository);
    } finally {
      envAdapters.repository?.close();
    }
  });

  it("SqliteRepository persists updated service metadata across restarts while preserving linked health checks, incidents, and monitor links", async () => {
    const dbPath = createTempDbPath();

    const mockDocker = {
      async getContainerStatus() {
        return "running" as const;
      },
      async checkHealth() {
        return { status: "healthy" as const, latencyMs: 15 };
      },
    };

    const mockUptimeKuma = {
      async getMonitors() {
        return [
          {
            id: "mon-vw",
            name: "Vaultwarden HTTPS",
            status: "up" as const,
            uptimePercent: 99.9,
            latencyMs: 25,
            heartbeats: [],
          },
        ];
      },
    };

    const repo1 = new SqliteRepository(dbPath);
    let repo1Closed = false;
    try {
      const app1 = buildApp({
        authEnabled: false,
        repository: repo1,
        dockerClient: mockDocker,
        uptimeKumaClient: mockUptimeKuma,
      });

      const srvRes = await app1.inject({
        method: "POST",
        url: "/api/services",
        payload: {
          name: "vaultwarden",
          externalId: "vw-ctr",
          integration: "docker",
          allowedActions: ["restart"],
        },
      });
      const service = srvRes.json();

      expect(
        (await app1.inject({ method: "POST", url: `/api/services/${service.id}/health-check` })).statusCode
      ).toBe(200);

      expect(
        (
          await app1.inject({
            method: "POST",
            url: "/api/incidents",
            payload: { serviceId: service.id, title: "Slow response", severity: "low" },
          })
        ).statusCode
      ).toBe(201);

      expect(
        (
          await app1.inject({
            method: "POST",
            url: "/api/uptime-kuma/monitors/mon-vw/link",
            payload: { serviceId: service.id },
          })
        ).statusCode
      ).toBe(200);

      const patchRes = await app1.inject({
        method: "PATCH",
        url: `/api/services/${service.id}`,
        payload: { name: "Vaultwarden Prod", externalId: "vaultwarden-prod" },
      });
      expect(patchRes.statusCode).toBe(200);

      repo1.close();
      repo1Closed = true;

      const repo2 = new SqliteRepository(dbPath);
      try {
        const app2 = buildApp({
          authEnabled: false,
          repository: repo2,
          dockerClient: mockDocker,
          uptimeKumaClient: mockUptimeKuma,
        });

        const listRes = await app2.inject({ method: "GET", url: "/api/services" });
        expect(listRes.statusCode).toBe(200);
        const servicesBody = listRes.json();
        expect(servicesBody.services).toHaveLength(1);
        expect(servicesBody.services[0]).toMatchObject({
          id: service.id,
          name: "Vaultwarden Prod",
          externalId: "vaultwarden-prod",
          allowedActions: ["restart"],
        });
        expect(servicesBody.services[0].uptimeKumaMonitor?.id).toBe("mon-vw");

        const historyRes = await app2.inject({
          method: "GET",
          url: `/api/services/${service.id}/health-checks`,
        });
        expect(historyRes.json().history).toHaveLength(1);

        const incidentsRes = await app2.inject({
          method: "GET",
          url: `/api/incidents?serviceId=${service.id}`,
        });
        expect(incidentsRes.json()).toHaveLength(1);
      } finally {
        repo2.close();
      }
    } finally {
      if (!repo1Closed) {
        repo1.close();
      }
    }
  });

  it("SqliteRepository deletes a service across restarts, cascades linked health checks, incidents, and monitor links, and preserves audit entries", async () => {
    const dbPath = createTempDbPath();

    const mockDocker = {
      async getContainerStatus() {
        return "running" as const;
      },
      async checkHealth() {
        return { status: "healthy" as const, latencyMs: 12 };
      },
      async executeContainerAction() {},
    };

    const mockUptimeKuma = {
      async getMonitors() {
        return [
          {
            id: "mon-vw",
            name: "Vaultwarden HTTPS",
            status: "up" as const,
            uptimePercent: 99.9,
            latencyMs: 25,
            heartbeats: [],
          },
        ];
      },
    };

    const repo1 = new SqliteRepository(dbPath);
    let repo1Closed = false;
    try {
      const app1 = buildApp({
        authEnabled: false,
        repository: repo1,
        dockerClient: mockDocker,
        uptimeKumaClient: mockUptimeKuma,
      });

      const srvRes = await app1.inject({
        method: "POST",
        url: "/api/services",
        payload: {
          name: "vaultwarden",
          externalId: "vw-ctr",
          integration: "docker",
          allowedActions: ["restart"],
        },
      });
      const service = srvRes.json();

      expect(
        (await app1.inject({ method: "POST", url: `/api/services/${service.id}/health-check` })).statusCode
      ).toBe(200);

      expect(
        (
          await app1.inject({
            method: "POST",
            url: "/api/incidents",
            payload: { serviceId: service.id, title: "Crash", severity: "high" },
          })
        ).statusCode
      ).toBe(201);

      const reqOpRes = await app1.inject({
        method: "POST",
        url: "/api/operations/request",
        payload: { serviceId: service.id, action: "restart" },
      });
      const { operation } = reqOpRes.json();
      expect(
        (
          await app1.inject({
            method: "POST",
            url: `/api/operations/${operation.id}/confirm`,
            payload: { confirmationToken: operation.confirmationToken },
          })
        ).statusCode
      ).toBe(200);

      expect(
        (
          await app1.inject({
            method: "POST",
            url: "/api/uptime-kuma/monitors/mon-vw/link",
            payload: { serviceId: service.id },
          })
        ).statusCode
      ).toBe(200);

      const delRes = await app1.inject({
        method: "DELETE",
        url: `/api/services/${service.id}`,
      });
      expect(delRes.statusCode).toBe(200);
      expect(delRes.json()).toEqual({ deleted: true, id: service.id });

      repo1.close();
      repo1Closed = true;

      const repo2 = new SqliteRepository(dbPath);
      try {
        const app2 = buildApp({
          authEnabled: false,
          repository: repo2,
          dockerClient: mockDocker,
          uptimeKumaClient: mockUptimeKuma,
        });

        const listRes = await app2.inject({ method: "GET", url: "/api/services" });
        expect(listRes.json().services).toEqual([]);

        expect(repo2.getHealthChecks(service.id)).toEqual([]);

        const incidentsRes = await app2.inject({
          method: "GET",
          url: `/api/incidents?serviceId=${service.id}`,
        });
        expect(incidentsRes.json()).toEqual([]);

        const monitorsRes = await app2.inject({ method: "GET", url: "/api/uptime-kuma/monitors" });
        expect(monitorsRes.json().monitors[0].serviceId).toBeUndefined();

        const auditRes = await app2.inject({
          method: "GET",
          url: `/api/audit?serviceId=${service.id}`,
        });
        expect(auditRes.json()).toHaveLength(1);
        expect(auditRes.json()[0].outcome).toBe("success");
      } finally {
        repo2.close();
      }
    } finally {
      if (!repo1Closed) {
        repo1.close();
      }
    }
  });

  it("SqliteRepository v3 migration persists and deletes n8n_execution_reviews across restarts", async () => {
    const dbPath = createTempDbPath();
    const mockN8n = {
      async getWorkflows() {
        return [];
      },
      async getExecutions() {
        return [
          {
            id: "ex-fail-1",
            workflowId: "wf-1",
            workflowName: "Alert Relay",
            status: "error" as const,
            startedAt: "2026-11-16T10:00:00Z",
            errorMessage: "Timeout",
          },
          {
            id: "ex-fail-2",
            workflowId: "wf-1",
            workflowName: "Alert Relay",
            status: "error" as const,
            startedAt: "2026-11-16T11:00:00Z",
            errorMessage: "502 Bad Gateway",
          },
        ];
      },
    };

    const repo1 = new SqliteRepository(dbPath);
    let repo1Closed = false;
    try {
      const app1 = buildApp({ authEnabled: false, repository: repo1, n8nClient: mockN8n });
      const reviewRes = await app1.inject({
        method: "POST",
        url: "/api/n8n/executions/ex-fail-1/review",
        payload: { notes: "Investigated timeout" },
      });
      expect(reviewRes.statusCode).toBe(200);

      repo1.close();
      repo1Closed = true;

      const repo2 = new SqliteRepository(dbPath);
      let repo2Closed = false;
      try {
        const app2 = buildApp({ authEnabled: false, repository: repo2, n8nClient: mockN8n });
        const listRes2 = await app2.inject({ method: "GET", url: "/api/n8n/executions" });
        expect(listRes2.statusCode).toBe(200);
        const body2 = listRes2.json();
        expect(body2.unreviewedFailures).toBe(1);
        expect(body2.executions.find((e: { id: string }) => e.id === "ex-fail-1")?.review).toMatchObject({
          executionId: "ex-fail-1",
          reviewedBy: "admin",
          notes: "Investigated timeout",
        });
        expect(body2.executions.find((e: { id: string }) => e.id === "ex-fail-2")?.review).toBeUndefined();

        const reopenRes = await app2.inject({
          method: "DELETE",
          url: "/api/n8n/executions/ex-fail-1/review",
        });
        expect(reopenRes.statusCode).toBe(200);
        expect(reopenRes.json()).toEqual({ executionId: "ex-fail-1", reopened: true });

        repo2.close();
        repo2Closed = true;

        const repo3 = new SqliteRepository(dbPath);
        try {
          const app3 = buildApp({ authEnabled: false, repository: repo3, n8nClient: mockN8n });
          const listRes3 = await app3.inject({ method: "GET", url: "/api/n8n/executions" });
          expect(listRes3.statusCode).toBe(200);
          const body3 = listRes3.json();
          expect(body3.unreviewedFailures).toBe(2);
          expect(body3.executions.find((e: { id: string }) => e.id === "ex-fail-1")?.review).toBeUndefined();
        } finally {
          repo3.close();
        }
      } finally {
        if (!repo2Closed) {
          repo2.close();
        }
      }
    } finally {
      if (!repo1Closed) {
        repo1.close();
      }
    }
  });
});
