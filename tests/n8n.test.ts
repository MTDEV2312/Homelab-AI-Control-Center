import { describe, it, expect } from "vitest";
import { buildApp, EventBus } from "../src/app.ts";
import type { N8nClient } from "../src/interfaces/n8n.ts";
import type { ControlCenterEvent } from "../src/interfaces/events.ts";

describe("GET /api/n8n/workflows", () => {
  it("returns workflows with active status, last execution status, and summary counts", async () => {
    const mockN8nClient: N8nClient = {
      async getWorkflows() {
        return [
          {
            id: "wf-1",
            name: "Nightly Database Backup",
            active: true,
            lastExecutionStatus: "success",
            updatedAt: "2026-11-16T02:00:00Z",
          },
          {
            id: "wf-2",
            name: "Alert Webhook Relay",
            active: true,
            lastExecutionStatus: "error",
            updatedAt: "2026-11-16T22:00:00Z",
          },
          {
            id: "wf-3",
            name: "Legacy Cleanup",
            active: false,
            lastExecutionStatus: "canceled",
            updatedAt: "2026-11-10T10:00:00Z",
          },
        ];
      },
      async getExecutions() {
        return [
          {
            id: "ex-1",
            workflowId: "wf-1",
            workflowName: "Nightly Database Backup",
            status: "success",
            startedAt: "2026-11-16T02:00:00Z",
            stoppedAt: "2026-11-16T02:00:05Z",
          },
          {
            id: "ex-2",
            workflowId: "wf-2",
            workflowName: "Alert Webhook Relay",
            status: "error",
            startedAt: "2026-11-16T22:00:00Z",
            stoppedAt: "2026-11-16T22:00:02Z",
            errorMessage: "Connection timeout",
          },
        ];
      },
    };

    const app = buildApp({ authEnabled: false, n8nClient: mockN8nClient  });

    const res = await app.inject({
      method: "GET",
      url: "/api/n8n/workflows",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.integrationStatus).toBe("available");
    expect(body.summary).toEqual({
      total: 3,
      active: 2,
      failedExecutions: 1,
    });
    expect(body.workflows).toHaveLength(3);
    expect(body.workflows[0]).toMatchObject({
      id: "wf-1",
      name: "Nightly Database Backup",
      active: true,
      lastExecutionStatus: "success",
    });
    expect(body.workflows[1]).toMatchObject({
      id: "wf-2",
      name: "Alert Webhook Relay",
      active: true,
      lastExecutionStatus: "error",
    });
    expect(body.workflows[2]).toMatchObject({
      id: "wf-3",
      name: "Legacy Cleanup",
      active: false,
      lastExecutionStatus: "canceled",
    });
  });
});

describe("GET /api/n8n/executions/failed", () => {
  it("returns failed executions with redacted error messages and supports workflowId and since filtering", async () => {
    const mockN8nClient: N8nClient = {
      async getWorkflows() {
        return [];
      },
      async getExecutions() {
        return [
          {
            id: "ex-1",
            workflowId: "wf-1",
            workflowName: "Nightly Database Backup",
            status: "success",
            startedAt: "2026-11-16T10:00:00Z",
            stoppedAt: "2026-11-16T10:00:05Z",
          },
          {
            id: "ex-2",
            workflowId: "wf-2",
            workflowName: "Alert Webhook Relay",
            status: "error",
            startedAt: "2026-11-16T12:00:00Z",
            stoppedAt: "2026-11-16T12:00:03Z",
            errorMessage: "Webhook auth rejected: Bearer sample_bearer_value",
          },
          {
            id: "ex-3",
            workflowId: "wf-3",
            workflowName: "Backup Sync",
            status: "error",
            startedAt: "2026-11-16T20:00:00Z",
            stoppedAt: "2026-11-16T20:00:04Z",
            errorMessage: "Remote API rejected token=sample_token_value",
          },
        ];
      },
    };

    const app = buildApp({ authEnabled: false, n8nClient: mockN8nClient  });

    // 1. Unfiltered returns only failed executions with redacted error messages
    const allFailedRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions/failed",
    });
    expect(allFailedRes.statusCode).toBe(200);
    const allFailedBody = allFailedRes.json();
    expect(allFailedBody.integrationStatus).toBe("available");
    expect(allFailedBody.executions).toHaveLength(2);
    expect(allFailedBody.executions[0]).toMatchObject({
      id: "ex-2",
      workflowId: "wf-2",
      workflowName: "Alert Webhook Relay",
      status: "error",
      errorMessage: "Webhook auth rejected: Bearer [REDACTED]",
    });
    expect(allFailedBody.executions[1]).toMatchObject({
      id: "ex-3",
      workflowId: "wf-3",
      workflowName: "Backup Sync",
      status: "error",
      errorMessage: "Remote API rejected token=[REDACTED]",
    });

    // 2. Filter by workflowId
    const byWfRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions/failed?workflowId=wf-2",
    });
    expect(byWfRes.statusCode).toBe(200);
    expect(byWfRes.json().executions).toHaveLength(1);
    expect(byWfRes.json().executions[0].id).toBe("ex-2");

    // 3. Filter by since timestamp
    const sinceRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions/failed?since=2026-11-16T18:00:00Z",
    });
    expect(sinceRes.statusCode).toBe(200);
    expect(sinceRes.json().executions).toHaveLength(1);
    expect(sinceRes.json().executions[0].id).toBe("ex-3");
  });
});

describe("n8n graceful degradation", () => {
  it("reports n8n integrationStatus as unavailable when n8n fails without blocking Docker or Uptime Kuma", async () => {
    const failingN8nClient: N8nClient = {
      async getWorkflows() {
        throw new Error("n8n API connection refused");
      },
      async getExecutions() {
        throw new Error("n8n API connection refused");
      },
    };

    const app = buildApp({
      authEnabled: false,
      dockerClient: {
        async getContainerStatus() {
          return "running";
        },
      },
      uptimeKumaClient: {
        async getMonitors() {
          return [
            {
              id: "mon-1",
              name: "Jellyfin HTTPS",
              status: "up",
              uptimePercent: 99.9,
              latencyMs: 30,
              heartbeats: [],
            },
          ];
        },
      },
      n8nClient: failingN8nClient,
    });

    await app.inject({
      method: "POST",
      url: "/api/services",
      payload: { name: "jellyfin", externalId: "jf-ctr", integration: "docker" },
    });

    // 1. GET /api/n8n/workflows degrades gracefully
    const wfRes = await app.inject({
      method: "GET",
      url: "/api/n8n/workflows",
    });
    expect(wfRes.statusCode).toBe(200);
    expect(wfRes.json()).toEqual({
      integrationStatus: "unavailable",
      summary: { total: 0, active: 0, failedExecutions: 0 },
      workflows: [],
    });

    // 2. GET /api/n8n/executions/failed degrades gracefully
    const failedRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions/failed",
    });
    expect(failedRes.statusCode).toBe(200);
    expect(failedRes.json()).toEqual({
      integrationStatus: "unavailable",
      executions: [],
    });

    // 3. GET /api/services reports n8n: unavailable while Docker and Uptime Kuma remain available
    const servicesRes = await app.inject({
      method: "GET",
      url: "/api/services",
    });
    expect(servicesRes.statusCode).toBe(200);
    const servicesBody = servicesRes.json();
    expect(servicesBody.integrationStatus).toEqual({
      docker: "available",
      uptimeKuma: "available",
      n8n: "unavailable",
    });
    expect(servicesBody.summary).toEqual({
      total: 1,
      online: 1,
      unhealthy: 0,
    });
    expect(servicesBody.services[0]).toMatchObject({
      name: "jellyfin",
      status: "running",
    });
  });
});

describe("GET /api/n8n/executions", () => {
  it("GET /api/n8n/executions returns all workflow executions newest-first with redacted error messages and supports workflowId, status, and since filters", async () => {
    const mockN8nClient: N8nClient = {
      async getWorkflows() {
        return [];
      },
      async getExecutions() {
        return [
          {
            id: "ex-1",
            workflowId: "wf-1",
            workflowName: "Nightly Database Backup",
            status: "success",
            startedAt: "2026-11-16T10:00:00Z",
          },
          {
            id: "ex-3",
            workflowId: "wf-2",
            workflowName: "Alert Webhook Relay",
            status: "error",
            startedAt: "2026-11-16T18:00:00Z",
            errorMessage: "Webhook rejected Bearer secret_abc",
          },
          {
            id: "ex-2",
            workflowId: "wf-1",
            workflowName: "Nightly Database Backup",
            status: "running",
            startedAt: "2026-11-16T14:00:00Z",
          },
          {
            id: "ex-4",
            workflowId: "wf-2",
            workflowName: "Alert Webhook Relay",
            status: "canceled",
            startedAt: "2026-11-16T20:00:00Z",
          },
        ];
      },
    };

    const app = buildApp({ authEnabled: false, n8nClient: mockN8nClient });

    const allRes = await app.inject({ method: "GET", url: "/api/n8n/executions" });
    expect(allRes.statusCode).toBe(200);
    const allBody = allRes.json();
    expect(allBody.integrationStatus).toBe("available");
    expect(allBody.executions.map((e: { id: string }) => e.id)).toEqual([
      "ex-4",
      "ex-3",
      "ex-2",
      "ex-1",
    ]);
    expect(allBody.executions[1].errorMessage).toBe("Webhook rejected Bearer [REDACTED]");

    const wfRes = await app.inject({ method: "GET", url: "/api/n8n/executions?workflowId=wf-1" });
    expect(wfRes.statusCode).toBe(200);
    expect(wfRes.json().executions.map((e: { id: string }) => e.id)).toEqual(["ex-2", "ex-1"]);

    const statusRes = await app.inject({ method: "GET", url: "/api/n8n/executions?status=success" });
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.json().executions.map((e: { id: string }) => e.id)).toEqual(["ex-1"]);

    const combinedRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions?workflowId=wf-2&status=error",
    });
    expect(combinedRes.statusCode).toBe(200);
    expect(combinedRes.json().executions).toHaveLength(1);
    expect(combinedRes.json().executions[0]).toMatchObject({
      id: "ex-3",
      errorMessage: "Webhook rejected Bearer [REDACTED]",
    });

    const sinceRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions?since=2026-11-16T15:00:00Z",
    });
    expect(sinceRes.statusCode).toBe(200);
    expect(sinceRes.json().executions.map((e: { id: string }) => e.id)).toEqual(["ex-4", "ex-3"]);
  });

  it("GET /api/n8n/executions degrades gracefully to unavailable when the n8n client fails", async () => {
    const failingN8nClient: N8nClient = {
      async getWorkflows() {
        throw new Error("n8n unavailable");
      },
      async getExecutions() {
        throw new Error("n8n unavailable");
      },
    };

    const app = buildApp({ authEnabled: false, n8nClient: failingN8nClient });
    const res = await app.inject({ method: "GET", url: "/api/n8n/executions" });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      integrationStatus: "unavailable",
      executions: [],
    });
  });
});

describe("n8n failed execution reviews", () => {
  it("POST/DELETE /api/n8n/executions/:id/review marks and reopens failed executions with review metadata, updates unreviewedFailures, supports unreviewedOnly=true, and publishes n8n.execution.reviewed SSE", async () => {
    const mockN8nClient: N8nClient = {
      async getWorkflows() {
        return [];
      },
      async getExecutions() {
        return [
          {
            id: "ex-1",
            workflowId: "wf-1",
            workflowName: "Nightly Backup",
            status: "success",
            startedAt: "2026-11-16T10:00:00Z",
          },
          {
            id: "ex-2",
            workflowId: "wf-2",
            workflowName: "Alert Relay",
            status: "error",
            startedAt: "2026-11-16T12:00:00Z",
            errorMessage: "Timeout",
          },
          {
            id: "ex-3",
            workflowId: "wf-2",
            workflowName: "Alert Relay",
            status: "error",
            startedAt: "2026-11-16T14:00:00Z",
            errorMessage: "502 Bad Gateway",
          },
        ];
      },
    };

    const eventBus = new EventBus();
    const events: ControlCenterEvent[] = [];
    eventBus.subscribe((event) => {
      events.push(event);
    });

    const app = buildApp({ authEnabled: false, n8nClient: mockN8nClient, eventBus });

    // 1. Initial executions report 2 unreviewed failures
    const initialRes = await app.inject({ method: "GET", url: "/api/n8n/executions" });
    expect(initialRes.statusCode).toBe(200);
    const initialBody = initialRes.json();
    expect(initialBody.unreviewedFailures).toBe(2);
    expect(initialBody.executions.find((e: { id: string }) => e.id === "ex-2")?.review).toBeUndefined();
    expect(initialBody.executions.find((e: { id: string }) => e.id === "ex-3")?.review).toBeUndefined();

    // 2. Initial unreviewedOnly=true returns both failed executions newest-first
    const initialUnreviewedRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions?unreviewedOnly=true",
    });
    expect(initialUnreviewedRes.statusCode).toBe(200);
    expect(initialUnreviewedRes.json().executions.map((e: { id: string }) => e.id)).toEqual([
      "ex-3",
      "ex-2",
    ]);

    // 3. Mark ex-2 as reviewed with optional note
    const reviewRes = await app.inject({
      method: "POST",
      url: "/api/n8n/executions/ex-2/review",
      payload: { notes: "Rotated webhook token" },
    });
    expect(reviewRes.statusCode).toBe(200);
    const reviewBody = reviewRes.json();
    expect(reviewBody.review).toMatchObject({
      executionId: "ex-2",
      reviewedBy: "admin",
      notes: "Rotated webhook token",
    });
    expect(typeof reviewBody.review.reviewedAt).toBe("string");
    expect(Number.isNaN(Date.parse(reviewBody.review.reviewedAt))).toBe(false);

    // 4. Published SSE event
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "n8n.execution.reviewed",
        data: { executionId: "ex-2", reviewed: true, reviewedBy: "admin" },
      })
    );

    // 5. Subsequent GET shows decremented unreviewedFailures and attached review metadata
    const afterReviewRes = await app.inject({ method: "GET", url: "/api/n8n/executions" });
    expect(afterReviewRes.statusCode).toBe(200);
    const afterReviewBody = afterReviewRes.json();
    expect(afterReviewBody.unreviewedFailures).toBe(1);
    expect(afterReviewBody.executions.find((e: { id: string }) => e.id === "ex-2")?.review).toMatchObject({
      executionId: "ex-2",
      reviewedBy: "admin",
      notes: "Rotated webhook token",
    });
    expect(afterReviewBody.executions.find((e: { id: string }) => e.id === "ex-3")?.review).toBeUndefined();

    // 6. unreviewedOnly=true now returns only ex-3
    const afterUnreviewedRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions?unreviewedOnly=true",
    });
    expect(afterUnreviewedRes.statusCode).toBe(200);
    expect(afterUnreviewedRes.json().executions.map((e: { id: string }) => e.id)).toEqual(["ex-3"]);

    // 7. Reopen ex-2 via DELETE
    const reopenRes = await app.inject({
      method: "DELETE",
      url: "/api/n8n/executions/ex-2/review",
    });
    expect(reopenRes.statusCode).toBe(200);
    expect(reopenRes.json()).toEqual({ executionId: "ex-2", reopened: true });

    // 8. Published reopen SSE event
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "n8n.execution.reviewed",
        data: { executionId: "ex-2", reviewed: false },
      })
    );

    // 9. unreviewedFailures returns to 2 and ex-2 reappears in unreviewedOnly=true
    const afterReopenRes = await app.inject({ method: "GET", url: "/api/n8n/executions" });
    expect(afterReopenRes.statusCode).toBe(200);
    expect(afterReopenRes.json().unreviewedFailures).toBe(2);
    expect(afterReopenRes.json().executions.find((e: { id: string }) => e.id === "ex-2")?.review).toBeUndefined();

    const reopenedUnreviewedRes = await app.inject({
      method: "GET",
      url: "/api/n8n/executions?unreviewedOnly=true",
    });
    expect(reopenedUnreviewedRes.statusCode).toBe(200);
    expect(reopenedUnreviewedRes.json().executions.map((e: { id: string }) => e.id)).toEqual([
      "ex-3",
      "ex-2",
    ]);
  });
});
